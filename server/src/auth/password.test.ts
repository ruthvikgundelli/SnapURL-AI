import { describe, expect, it } from "vitest";
import {
  countCodePoints,
  createPasswordHasher,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  normalizePassword,
  PasswordHasherBusyError,
  PasswordPolicyError,
  verifyPassword,
  type ScryptFunction,
} from "./password.js";

// Low-cost parameters so round-trip tests run quickly. Production defaults are
// checked separately below.
const fast = createPasswordHasher({ params: { N: 1024, r: 8, p: 1 } });

const PASSWORD = "correct horse battery";
const EMOJI = "\u{1F600}"; // 😀: one code point, two UTF-16 code units, four UTF-8 bytes

describe("normalizePassword and countCodePoints", () => {
  it("returns the NFC form, so composed and decomposed é are equal", () => {
    expect(normalizePassword("caf\u00E9")).toBe("caf\u00E9");
    expect(normalizePassword("cafe\u0301")).toBe("caf\u00E9");
  });

  it("does not trim or change case", () => {
    expect(normalizePassword("  PassWord  ")).toBe("  PassWord  ");
  });

  it("rejects a lone surrogate (not well-formed Unicode)", () => {
    expect(normalizePassword("abc\uD800defgh")).toBeNull();
    expect(normalizePassword("abc\uDC00defgh")).toBeNull();
  });

  it("accepts a correctly paired surrogate (an emoji)", () => {
    expect(normalizePassword(`abc${EMOJI}`)).toBe(`abc${EMOJI}`);
  });

  it("counts code points, not UTF-16 code units", () => {
    expect(EMOJI.repeat(4).length).toBe(8);
    expect(countCodePoints(EMOJI.repeat(4))).toBe(4);
    // A family emoji is 7 code points (documented: no grapheme counting).
    expect(countCodePoints("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}")).toBe(7);
  });
});

describe("hashPassword (registration rules)", () => {
  it("uses the self-describing format with the production parameters", async () => {
    const calls: Parameters<ScryptFunction>[] = [];
    const recording = createPasswordHasher({
      scrypt: async (...args) => {
        calls.push(args);
        return Buffer.alloc(args[2], 7);
      },
    });

    const stored = await recording.hashPassword(PASSWORD);

    expect(stored).toMatch(/^scrypt\$v=1\$N=131072,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    const [password, salt, keylen, options] = calls[0]!;
    expect(password.toString("utf8")).toBe(PASSWORD);
    expect(salt).toHaveLength(16);
    expect(keylen).toBe(64);
    expect(options).toEqual({ N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 });
  });

  it("uses a unique salt, so the same password hashes differently", async () => {
    const a = await fast.hashPassword(PASSWORD);
    const b = await fast.hashPassword(PASSWORD);
    expect(a).not.toBe(b);
    expect(a.split("$")[3]).not.toBe(b.split("$")[3]);
  });

  it("never includes the password in the stored string", async () => {
    expect(await fast.hashPassword(PASSWORD)).not.toContain(PASSWORD);
  });

  it("hashes the NFC form: an NFD password verifies against an NFC hash and vice versa", async () => {
    const fromNfc = await fast.hashPassword("p\u00E4ssw\u00F6rd");
    expect(await fast.verifyPassword("pa\u0308sswo\u0308rd", fromNfc)).toBe(true);

    const fromNfd = await fast.hashPassword("pa\u0308sswo\u0308rd");
    expect(await fast.verifyPassword("p\u00E4ssw\u00F6rd", fromNfd)).toBe(true);
  });

  it("rejects passwords shorter than 8 code points, counting emoji as one each", async () => {
    await expect(fast.hashPassword("1234567")).rejects.toBeInstanceOf(PasswordPolicyError);
    // 8 UTF-16 code units but only 4 code points.
    await expect(fast.hashPassword(EMOJI.repeat(4))).rejects.toThrow(/at least 8/);
    await expect(fast.hashPassword("12345678")).resolves.toMatch(/^scrypt\$/);
  });

  it("accepts 128 four-byte emoji and rejects 129", async () => {
    await expect(fast.hashPassword(EMOJI.repeat(128))).resolves.toMatch(/^scrypt\$/);
    await expect(fast.hashPassword(EMOJI.repeat(129))).rejects.toThrow(/at most 128/);
  });

  it("rejects a lone surrogate without echoing the password", async () => {
    const error = await fast.hashPassword("abc\uD800defgh").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PasswordPolicyError);
    expect((error as Error).message).not.toContain("abc");
  });
});

describe("verifyPassword (login rules)", () => {
  it("is true for the right password and false for a wrong one", async () => {
    const stored = await fast.hashPassword(PASSWORD);
    expect(await fast.verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await fast.verifyPassword("wrong horse battery", stored)).toBe(false);
  });

  it("is case-sensitive and treats leading and trailing spaces as significant", async () => {
    const stored = await fast.hashPassword(PASSWORD);
    expect(await fast.verifyPassword(PASSWORD.toUpperCase(), stored)).toBe(false);
    expect(await fast.verifyPassword(` ${PASSWORD}`, stored)).toBe(false);
    expect(await fast.verifyPassword(`${PASSWORD} `, stored)).toBe(false);
  });

  it("has no minimum length at login: a short password simply does not match", async () => {
    const stored = await fast.hashPassword(PASSWORD);
    await expect(fast.verifyPassword("x", stored)).resolves.toBe(false);
    await expect(fast.verifyPassword("", stored)).resolves.toBe(false);
  });

  it("returns false for more than 128 code points or a lone surrogate", async () => {
    const stored = await fast.hashPassword(EMOJI.repeat(128));
    expect(await fast.verifyPassword(EMOJI.repeat(128), stored)).toBe(true);
    expect(await fast.verifyPassword(EMOJI.repeat(129), stored)).toBe(false);
    expect(await fast.verifyPassword(`${EMOJI.repeat(127)}\uD800`, stored)).toBe(false);
  });

  it("returns false, without throwing, for malformed or tampered stored strings", async () => {
    const stored = await fast.hashPassword(PASSWORD);
    const [, , , salt, key] = stored.split("$") as [string, string, string, string, string];
    const tampered = [
      "",
      "not a hash",
      stored.replace("scrypt$", "bcrypt$"),
      stored.replace("v=1", "v=2"),
      `${stored}$extra`,
      `scrypt$v=1$N=1000,r=8,p=1$${salt}$${key}`, // N not a power of two
      `scrypt$v=1$N=2097152,r=8,p=1$${salt}$${key}`, // N = 2^21, over 2^20
      `scrypt$v=1$N=1024,r=17,p=1$${salt}$${key}`, // r over 16
      `scrypt$v=1$N=1024,r=8,p=5$${salt}$${key}`, // p over 4
      `scrypt$v=1$N=1024,r=8,p=1,x=1$${salt}$${key}`, // unexpected parameter
      `scrypt$v=1$N=01024,r=8,p=1$${salt}$${key}`, // leading zero
      `scrypt$v=1$N=1024,r=8,p=1$${salt.slice(0, 20)}$${key}`, // salt under 16 bytes
      `scrypt$v=1$N=1024,r=8,p=1$${salt}$${key.slice(0, 80)}`, // truncated key
      `scrypt$v=1$N=1024,r=8,p=1$${salt.slice(0, -2)}!!$${key}`, // non-base64url salt
      `scrypt$v=1$N=1024,r=8,p=1$${salt}=$${key}`, // padding is not canonical base64url
    ];
    for (const value of tampered) {
      await expect(fast.verifyPassword(PASSWORD, value), value).resolves.toBe(false);
    }
  });

  it("returns false for allowlisted parameters whose memory would exceed maxmem", async () => {
    // N = 2^20, r = 16 needs 2 GiB: refused before scrypt runs.
    let called = false;
    const spy = createPasswordHasher({
      scrypt: async (_p, _s, keylen) => {
        called = true;
        return Buffer.alloc(keylen);
      },
    });
    const stored = await fast.hashPassword(PASSWORD);
    const [, , , salt, key] = stored.split("$") as [string, string, string, string, string];
    called = false;
    expect(await spy.verifyPassword(PASSWORD, `scrypt$v=1$N=1048576,r=16,p=1$${salt}$${key}`)).toBe(
      false,
    );
    expect(called).toBe(false);
  });

  it("re-derives with the (stronger) parameters stored in the hash", async () => {
    // Stored with N=2048; the verifier's own cost (and so its minimum) is N=1024.
    const stored = await createPasswordHasher({ params: { N: 2048, r: 8, p: 1 } }).hashPassword(
      PASSWORD,
    );
    expect(await fast.verifyPassword(PASSWORD, stored)).toBe(true);
  });
});

describe("minimum stored-hash cost", () => {
  // A verifier with production defaults and a fake scrypt that records calls.
  function productionVerifier() {
    const calls: ScryptOptionsSeen[] = [];
    const hasher = createPasswordHasher({
      scrypt: async (_p, _s, keylen, options) => {
        calls.push({ N: options.N, r: options.r, p: options.p });
        return Buffer.alloc(keylen);
      },
    });
    return { hasher, calls };
  }
  type ScryptOptionsSeen = { N?: number; r?: number; p?: number };

  const SALT = Buffer.alloc(16, 1).toString("base64url");
  const KEY = Buffer.alloc(64, 2).toString("base64url");
  const storedWith = (params: string) => `scrypt$v=1$${params}$${SALT}$${KEY}`;

  it("rejects parameters below the production cost before scrypt is called", async () => {
    const { hasher, calls } = productionVerifier();
    const weak = [
      "N=2,r=1,p=1", // the extreme case
      "N=1024,r=8,p=1", // test-level cost
      "N=65536,r=8,p=1", // N one step below 2^17
      "N=131072,r=7,p=1", // r below 8
      "N=131072,r=1,p=4", // more parallelism does not make up for a lower r
    ];
    for (const params of weak) {
      expect(await hasher.verifyPassword(PASSWORD, storedWith(params)), params).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("accepts stored parameters at or above the production cost", async () => {
    const { hasher, calls } = productionVerifier();
    // Wrong key, so false, but scrypt ran with the stored parameters.
    expect(await hasher.verifyPassword(PASSWORD, storedWith("N=131072,r=8,p=1"))).toBe(false);
    expect(await hasher.verifyPassword(PASSWORD, storedWith("N=131072,r=8,p=2"))).toBe(false);
    expect(calls).toEqual([
      { N: 131072, r: 8, p: 1 },
      { N: 131072, r: 8, p: 2 },
    ]);
  });

  it("uses the hasher's own cost as the minimum: a cheaper hash is rejected", async () => {
    const weaker = await createPasswordHasher({ params: { N: 512, r: 8, p: 1 } }).hashPassword(
      PASSWORD,
    );
    expect(await fast.verifyPassword(PASSWORD, weaker)).toBe(false);
  });
});

describe("createPasswordHasher option validation", () => {
  it("accepts the production defaults and the test cost", () => {
    expect(() => createPasswordHasher()).not.toThrow();
    expect(() => createPasswordHasher({ params: { N: 1024, r: 8, p: 1 } })).not.toThrow();
    expect(() => createPasswordHasher({ maxConcurrent: 1, maxQueue: 0 })).not.toThrow();
  });

  it("keeps the validated params when the caller mutates its object afterwards", async () => {
    const seen: Array<{ N?: number; r?: number; p?: number }> = [];
    const params = { N: 1024, r: 8, p: 1 };
    const hasher = createPasswordHasher({
      params,
      scrypt: async (_p, _s, keylen, options) => {
        seen.push({ N: options.N, r: options.r, p: options.p });
        return Buffer.alloc(keylen);
      },
    });

    // After construction: weaken the cost (and, for N, make it invalid).
    params.N = 2;
    params.r = 1;
    params.p = 4;

    // Hashing still uses the original parameters.
    const stored = await hasher.hashPassword(PASSWORD);
    expect(stored.startsWith("scrypt$v=1$N=1024,r=8,p=1$")).toBe(true);
    expect(seen).toEqual([{ N: 1024, r: 8, p: 1 }]);

    // The minimum cost for verification is still N=1024, r=8, p=1: a weaker
    // stored hash is rejected without calling scrypt...
    const weaker = await createPasswordHasher({ params: { N: 512, r: 8, p: 1 } }).hashPassword(
      PASSWORD,
    );
    expect(await hasher.verifyPassword(PASSWORD, weaker)).toBe(false);
    expect(seen).toHaveLength(1);

    // ...and a hash at the original cost is still verified with its own params.
    await hasher.verifyPassword(PASSWORD, stored);
    expect(seen).toEqual([
      { N: 1024, r: 8, p: 1 },
      { N: 1024, r: 8, p: 1 },
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects maxConcurrent=%s immediately",
    (maxConcurrent) => {
      expect(() => createPasswordHasher({ maxConcurrent })).toThrow(
        /maxConcurrent must be a positive integer/,
      );
    },
  );

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects maxQueue=%s immediately",
    (maxQueue) => {
      expect(() => createPasswordHasher({ maxQueue })).toThrow(
        /maxQueue must be a non-negative integer/,
      );
    },
  );

  it.each([
    ["N not a power of two", { N: 1000, r: 8, p: 1 }],
    ["N of 1", { N: 1, r: 8, p: 1 }],
    ["N over 2^20", { N: 2 ** 21, r: 8, p: 1 }],
    ["fractional N", { N: 1024.5, r: 8, p: 1 }],
    ["NaN N", { N: Number.NaN, r: 8, p: 1 }],
    ["r of 0", { N: 1024, r: 0, p: 1 }],
    ["r over 16", { N: 1024, r: 17, p: 1 }],
    ["fractional r", { N: 1024, r: 1.5, p: 1 }],
    ["negative r", { N: 1024, r: -8, p: 1 }],
    ["p of 0", { N: 1024, r: 8, p: 0 }],
    ["p over 4", { N: 1024, r: 8, p: 5 }],
    ["fractional p", { N: 1024, r: 8, p: 0.5 }],
    ["memory over maxmem (N=2^18, r=8 needs 256 MiB)", { N: 2 ** 18, r: 8, p: 1 }],
    ["memory over maxmem (N=2^17, r=16 needs 256 MiB)", { N: 2 ** 17, r: 16, p: 1 }],
    ["N too large for r (scrypt needs N < 2^(16r))", { N: 2 ** 16, r: 1, p: 1 }],
  ])("rejects params with %s immediately", (_label, params) => {
    expect(() => createPasswordHasher({ params })).toThrow(/params must be/);
  });

  it("with maxQueue=0, a second concurrent call is rejected instead of queued", async () => {
    let release = () => {};
    const hasher = createPasswordHasher({
      maxConcurrent: 1,
      maxQueue: 0,
      scrypt: (_p, _s, keylen) =>
        new Promise((resolve) => {
          release = () => resolve(Buffer.alloc(keylen));
        }),
    });
    const first = hasher.hashPassword(PASSWORD);
    await expect(hasher.hashPassword(PASSWORD)).rejects.toBeInstanceOf(PasswordHasherBusyError);
    release();
    await expect(first).resolves.toMatch(/^scrypt\$/);
  });
});

describe("DUMMY_PASSWORD_HASH", () => {
  it("is a well-formed production-parameter hash that never matches", async () => {
    expect(DUMMY_PASSWORD_HASH).toMatch(/^scrypt\$v=1\$N=131072,r=8,p=1\$/);

    let derived = 0;
    const counting = createPasswordHasher({
      scrypt: async (_p, _s, keylen, options) => {
        derived += 1;
        expect(options).toMatchObject({ N: 131072, r: 8, p: 1 });
        return Buffer.alloc(keylen);
      },
    });
    // Same work as a real verification (one full-cost derivation), then false.
    expect(await counting.verifyPassword(PASSWORD, DUMMY_PASSWORD_HASH)).toBe(false);
    expect(derived).toBe(1);
  });
});

describe("concurrency cap", () => {
  // A fake scrypt whose calls stay pending until released.
  function controlledScrypt() {
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const scrypt: ScryptFunction = (_p, _s, keylen) =>
      new Promise((resolve) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        pending.push(() => {
          active -= 1;
          resolve(Buffer.alloc(keylen));
        });
      });
    return {
      scrypt,
      releaseOne: () => pending.shift()?.(),
      get started() {
        return pending.length;
      },
      get maxActive() {
        return maxActive;
      },
    };
  }

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it("runs at most 2 derivations at once and queues the rest", async () => {
    const fake = controlledScrypt();
    const hasher = createPasswordHasher({ scrypt: fake.scrypt });

    const calls = Array.from({ length: 5 }, () => hasher.hashPassword(PASSWORD));
    await flush();
    expect(fake.started).toBe(2);

    for (let i = 0; i < 5; i += 1) {
      fake.releaseOne();
      await flush();
    }
    await expect(Promise.all(calls)).resolves.toHaveLength(5);
    expect(fake.maxActive).toBe(2);
  });

  it("rejects with PasswordHasherBusyError once 32 calls are already waiting", async () => {
    const fake = controlledScrypt();
    const hasher = createPasswordHasher({ scrypt: fake.scrypt });

    // 2 running + 32 waiting.
    const accepted = Array.from({ length: 34 }, () => hasher.hashPassword(PASSWORD));
    await flush();

    await expect(hasher.hashPassword(PASSWORD)).rejects.toBeInstanceOf(PasswordHasherBusyError);
    // Verification shares the same cap.
    await expect(hasher.verifyPassword(PASSWORD, DUMMY_PASSWORD_HASH)).rejects.toBeInstanceOf(
      PasswordHasherBusyError,
    );

    // Queued calls run as slots free up; then new calls are accepted again.
    for (let i = 0; i < 34; i += 1) {
      fake.releaseOne();
      await flush();
    }
    await expect(Promise.all(accepted)).resolves.toHaveLength(34);
    expect(fake.maxActive).toBe(2);

    const next = hasher.hashPassword(PASSWORD);
    await flush();
    fake.releaseOne();
    await expect(next).resolves.toMatch(/^scrypt\$/);
  });

  it("frees the slot when a derivation fails", async () => {
    let calls = 0;
    const hasher = createPasswordHasher({
      maxConcurrent: 1,
      scrypt: async (_p, _s, keylen) => {
        calls += 1;
        if (calls === 1) throw new Error("scrypt failed");
        return Buffer.alloc(keylen);
      },
    });
    await expect(hasher.hashPassword(PASSWORD)).rejects.toThrow("scrypt failed");
    await expect(hasher.hashPassword(PASSWORD)).resolves.toMatch(/^scrypt\$/);
  });
});

describe("production defaults with real scrypt", () => {
  // One real full-cost round trip: proves maxmem is large enough for N=2^17,
  // r=8 (Node's 32 MiB default would throw).
  it("hashes and verifies with N=131072, r=8, p=1", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored.startsWith("scrypt$v=1$N=131072,r=8,p=1$")).toBe(true);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
  }, 20_000);
});
