import { randomInt as cryptoRandomInt } from "node:crypto";
import { z } from "zod";
import { RESERVED_SEGMENTS } from "../routes/reserved-paths.js";

// What a short code may look like, for both generated codes and aliases:
// 3 to 32 lowercase letters, digits and hyphens, with no hyphen at either end.
// Generated codes (7 base36 characters) always match it, so the redirect needs
// only this one check before looking a code up.
export const SHORT_CODE_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const GENERATED_LENGTH = 7;

// A random 7-character base36 code from a cryptographically secure source
// (36^7, about 78 billion codes). A code that is a reserved word is replaced.
// Uniqueness is left to the database: the caller retries on a unique-constraint clash.
export function generateShortCode(randomInt: (max: number) => number = cryptoRandomInt): string {
  let code: string;
  do {
    code = "";
    for (let i = 0; i < GENERATED_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  } while (RESERVED_SEGMENTS.has(code));
  return code;
}

// A custom alias from a request body: trimmed and lowercased first (codes are
// stored lowercase), then checked. Messages never include the submitted value.
export const aliasSchema = z
  .string({ error: "Alias must be a string" })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .string()
      .min(3, { error: "Alias must be 3 to 32 characters" })
      .max(32, { error: "Alias must be 3 to 32 characters" })
      .regex(SHORT_CODE_PATTERN, {
        error: "Alias may only use letters, digits and hyphens, and cannot start or end with a hyphen",
      })
      .refine((alias) => !RESERVED_SEGMENTS.has(alias), { error: "This alias is reserved" }),
  );

// True when a lowercased path segment could be a stored code. The redirect
// answers 404 without a database lookup when this is false.
export function isLookupableCode(code: string): boolean {
  return SHORT_CODE_PATTERN.test(code) && !RESERVED_SEGMENTS.has(code);
}
