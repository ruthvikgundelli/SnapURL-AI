import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

// Password hashing with Node's built-in scrypt: a deliberately slow,
// memory-hard function, so guessing passwords from a stolen database is costly.
//
// Stored format (self-describing, so parameters can change later):
//   scrypt$v=1$N=131072,r=8,p=1$<salt, base64url>$<key, base64url>

export const PASSWORD_MIN_LENGTH = 8; // code points, registration only
export const PASSWORD_MAX_LENGTH = 128; // code points, registration and login

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

// Production cost: 128 * N * r = 128 MiB of memory per hash.
const DEFAULT_PARAMS: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };
const SALT_BYTES = 16;
const KEY_BYTES = 64;
// Node's default limit is 32 MiB, which N=2^17, r=8 would exceed.
const MAX_MEMORY_BYTES = 192 * 1024 * 1024;

// Upper limits for any scrypt parameters, whether configured or read back from
// a stored hash, so a tampered row cannot force huge memory use or work.
// (Stored hashes also have a minimum: see meetsMinimumCost.)
const MAX_N = 2 ** 20;
const MAX_R = 16;
const MAX_P = 4;
const MAX_SALT_BYTES = 64;

const DEFAULT_MAX_CONCURRENT = 2; // about 256 MiB peak for hashing
const DEFAULT_MAX_QUEUE = 32;

export type ScryptFunction = (
  password: Buffer,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

// Thrown by hashPassword for a password that breaks the registration rules.
// The message never contains the password.
export class PasswordPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordPolicyError";
  }
}

// Thrown when too many hash or verify calls are already waiting.
// Routes map it to 503 with Retry-After.
export class PasswordHasherBusyError extends Error {
  constructor() {
    super("Password hasher is busy");
    this.name = "PasswordHasherBusyError";
  }
}

// Matches a lone (unpaired) surrogate. With the `u` flag, a correctly paired
// surrogate is one code point and does not match. Same result as
// String.prototype.isWellFormed(), which is not in this project's ES2023 types.
const LONE_SURROGATE = /\p{Surrogate}/u;

// The one normalisation used by registration, login and hashing: returns the
// NFC form, or null if the input is not well-formed Unicode. Lone surrogates
// are rejected because UTF-8 encoding would turn each into U+FFFD, so
// different inputs could hash the same. No trimming, no case folding.
export function normalizePassword(raw: string): string | null {
  if (LONE_SURROGATE.test(raw)) return null;
  return raw.normalize("NFC");
}

// Length in Unicode code points (an emoji counts once; a multi-code-point
// emoji such as a family counts each code point).
export function countCodePoints(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

export interface PasswordHasherOptions {
  // Cost for new hashes. Tests pass low values; production uses the default.
  params?: ScryptParams;
  scrypt?: ScryptFunction;
  maxConcurrent?: number;
  maxQueue?: number;
}

export interface PasswordHasher {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, stored: string): Promise<boolean>;
}

// Throws immediately on invalid options, rather than hanging the queue later
// (maxConcurrent 0) or failing inside scrypt (impossible parameters).
//
// `params` is both the cost of new hashes and the minimum cost a stored hash
// must have to be verified: in production, the approved N=2^17, r=8, p=1.
export function createPasswordHasher(options: PasswordHasherOptions = {}): PasswordHasher {
  // Private snapshot, taken before validation: each value is read exactly once,
  // so what is validated is what is used, even if the caller later mutates its
  // object (or a getter returns different values on each read).
  const source = options.params ?? DEFAULT_PARAMS;
  const params: ScryptParams = { N: source.N, r: source.r, p: source.p };
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const maxQueue = options.maxQueue ?? DEFAULT_MAX_QUEUE;
  if (!isValidParams(params)) {
    throw new RangeError(
      `Invalid password hasher option: params must be integers with N a power of two from 2 to ${MAX_N}, ` +
        `r from 1 to ${MAX_R}, p from 1 to ${MAX_P}, N < 2^(16r), and at most ${MAX_MEMORY_BYTES} bytes of memory`,
    );
  }
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError("Invalid password hasher option: maxConcurrent must be a positive integer");
  }
  if (!Number.isSafeInteger(maxQueue) || maxQueue < 0) {
    throw new RangeError("Invalid password hasher option: maxQueue must be a non-negative integer");
  }

  const derive = options.scrypt ?? nodeScrypt;
  const limit = createConcurrencyLimit(maxConcurrent, maxQueue);

  const deriveKey = (password: string, salt: Buffer, keylen: number, cost: ScryptParams) =>
    limit(() =>
      derive(Buffer.from(password, "utf8"), salt, keylen, { ...cost, maxmem: MAX_MEMORY_BYTES }),
    );

  return {
    async hashPassword(password) {
      const normalized = normalizePassword(password);
      if (normalized === null) {
        throw new PasswordPolicyError("Password must be valid Unicode text");
      }
      const length = countCodePoints(normalized);
      if (length < PASSWORD_MIN_LENGTH) {
        throw new PasswordPolicyError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
      }
      if (length > PASSWORD_MAX_LENGTH) {
        throw new PasswordPolicyError(`Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
      }

      const salt = randomBytes(SALT_BYTES);
      const key = await deriveKey(normalized, salt, KEY_BYTES, params);
      return formatHash(params, salt, key);
    },

    async verifyPassword(password, stored) {
      // Login rules: same normalisation, at most 128 code points, no minimum.
      const normalized = normalizePassword(password);
      if (normalized === null || countCodePoints(normalized) > PASSWORD_MAX_LENGTH) return false;

      const parsed = parseHash(stored);
      if (parsed === null || !meetsMinimumCost(parsed.params, params)) return false;

      const key = await deriveKey(normalized, parsed.salt, parsed.key.length, parsed.params);
      return timingSafeEqual(key, parsed.key);
    },
  };
}

const defaultHasher = createPasswordHasher();
export const hashPassword = defaultHasher.hashPassword;
export const verifyPassword = defaultHasher.verifyPassword;

// Verified against when a login email is unknown, so the response takes the
// same time as a wrong password. Production parameters with a random salt and
// random key: verifying costs one full derivation and can never match.
export const DUMMY_PASSWORD_HASH = formatHash(
  DEFAULT_PARAMS,
  randomBytes(SALT_BYTES),
  randomBytes(KEY_BYTES),
);

function formatHash(params: ScryptParams, salt: Buffer, key: Buffer): string {
  const { N, r, p } = params;
  return `scrypt$v=1$N=${N},r=${r},p=${p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

const PARAMS_PATTERN = /^N=([1-9]\d{0,7}),r=([1-9]\d?),p=([1-9])$/;

// Parses a stored hash, or returns null for anything malformed or outside the
// allowed parameter ranges. Never throws.
function parseHash(stored: string): { params: ScryptParams; salt: Buffer; key: Buffer } | null {
  const parts = stored.split("$");
  if (parts.length !== 5) return null;
  const [algorithm, version, paramText, saltText, keyText] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (algorithm !== "scrypt" || version !== "v=1") return null;

  const match = PARAMS_PATTERN.exec(paramText);
  if (match === null) return null;
  const params = { N: Number(match[1]), r: Number(match[2]), p: Number(match[3]) };
  if (!isValidParams(params)) return null;

  const salt = decodeBase64url(saltText);
  const key = decodeBase64url(keyText);
  if (salt === null || salt.length < SALT_BYTES || salt.length > MAX_SALT_BYTES) return null;
  if (key === null || key.length !== KEY_BYTES) return null;

  return { params, salt, key };
}

// Parameters scrypt can run within our limits. Used for configured parameters
// and for parameters read from a stored hash.
function isValidParams({ N, r, p }: ScryptParams): boolean {
  if (!Number.isSafeInteger(N) || !Number.isSafeInteger(r) || !Number.isSafeInteger(p)) {
    return false;
  }
  // N <= 2^20, so the bitwise power-of-two test is safe (32-bit range).
  if (N < 2 || N > MAX_N || (N & (N - 1)) !== 0) return false;
  if (r < 1 || r > MAX_R || p < 1 || p > MAX_P) return false;
  // scrypt itself requires N < 2^(128 * r / 8); only reachable for r = 1.
  if (N >= 2 ** (16 * r)) return false;
  // Memory scrypt needs (as OpenSSL computes it). Over the limit, scrypt would
  // throw, so refuse here instead.
  return 128 * r * (N + 2) + 128 * r * p <= MAX_MEMORY_BYTES;
}

// A stored hash is verified only if each parameter is at least the hasher's
// own (in production: N=2^17, r=8, p=1). Anything weaker is treated as a
// tampered row: it would let a stolen-database attacker guess cheaply, and
// none can exist legitimately because every hash so far used these values.
// Compared per parameter rather than by total work, so a lower N or r cannot
// be "made up" with a higher p.
function meetsMinimumCost(stored: ScryptParams, minimum: ScryptParams): boolean {
  return stored.N >= minimum.N && stored.r >= minimum.r && stored.p >= minimum.p;
}

// Strict base64url: only the URL-safe alphabet, no padding, canonical form.
function decodeBase64url(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : null;
}

function nodeScrypt(
  password: Buffer,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

// A small semaphore: at most `maxConcurrent` tasks run at once, at most
// `maxQueue` wait, and anything beyond that is rejected immediately.
// shortcut: per-process cap, tune to the host's memory at deployment (Milestone 7).
function createConcurrencyLimit(maxConcurrent: number, maxQueue: number) {
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = () => {
    const next = waiting.shift();
    if (next) next(); // hand the slot straight to the next waiter
    else active -= 1;
  };

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < maxConcurrent) {
      active += 1;
    } else {
      if (waiting.length >= maxQueue) throw new PasswordHasherBusyError();
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      release();
    }
  };
}
