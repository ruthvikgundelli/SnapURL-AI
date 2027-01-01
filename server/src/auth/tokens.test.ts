import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken, type SessionTokenConfig } from "./tokens.js";

// A fixed, obviously fake key and a fixed clock: never a real secret.
const KEY = new TextEncoder().encode("test-only-session-token-key-0123456789abcdef");
const OTHER_KEY = new TextEncoder().encode("another-test-only-key-0123456789abcdefghijk");
const NOW = new Date("2026-06-01T12:00:00Z");
const NOW_S = NOW.getTime() / 1000;
const DAY = 24 * 60 * 60;
const USER_ID = "0190d6f6-1234-7abc-8def-0123456789ab";

const at = (seconds: number): SessionTokenConfig => ({
  key: KEY,
  now: () => new Date((NOW_S + seconds) * 1000),
});
const config = at(0);
const verify = (token: string) => verifySessionToken(config, token);
const sign = (seconds = 0) => signSessionToken(at(seconds), { userId: USER_ID, tokenVersion: 3 });

// Builds tokens by hand with node:crypto, independent of jose, so the tests
// can create headers and claims that jose's own signer would refuse to make.
const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const HS256 = { alg: "HS256", typ: "JWT" };
function forge(payload: object, header: object = HS256, key = KEY, hash = "sha256"): string {
  const input = `${segment(header)}.${segment(payload)}`;
  return `${input}.${createHmac(hash, key).update(input).digest("base64url")}`;
}
const claims = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  sub: USER_ID,
  ver: 0,
  iat: NOW_S,
  exp: NOW_S + 7 * DAY,
  iss: "snapurl-api",
  aud: "snapurl-web",
  ...overrides,
});
const without = (name: string) => {
  const { [name]: _removed, ...rest } = claims();
  return rest;
};
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

describe("signSessionToken / verifySessionToken", () => {
  it("round-trips the user id and token version", async () => {
    expect(await verify(await sign())).toEqual({ userId: USER_ID, tokenVersion: 3 });
  });

  it("signs an HS256 JWT with exactly the agreed claims and a 7-day lifetime", async () => {
    const [header, payload] = (await sign()).split(".");
    expect(decode(header!)).toEqual(HS256);
    expect(decode(payload!)).toEqual(claims({ ver: 3 }));
  });

  it("accepts a forged-by-hand token with valid claims (sanity check for the helper)", async () => {
    expect(await verify(forge(claims()))).toEqual({ userId: USER_ID, tokenVersion: 0 });
  });

  describe("expiry and clock tolerance (5 s)", () => {
    it("rejects a token expired by 6 s", async () => {
      expect(await verify(await sign(-7 * DAY - 6))).toBeNull();
    });

    it("accepts a token expired by 4 s", async () => {
      expect(await verify(await sign(-7 * DAY - 4))).not.toBeNull();
    });

    it("rejects a token whose exp is exactly now - 5 s", async () => {
      expect(await verify(forge(claims({ iat: NOW_S - 5 - 7 * DAY, exp: NOW_S - 5 })))).toBeNull();
    });

    it("rejects an iat 10 s in the future, even though our key signed it", async () => {
      expect(await verify(await sign(10))).toBeNull();
    });

    it("accepts an iat 4 s in the future", async () => {
      expect(await verify(await sign(4))).not.toBeNull();
    });

    it("rejects a lifetime longer than 7 days", async () => {
      expect(await verify(forge(claims({ exp: NOW_S + 30 * DAY })))).toBeNull();
    });

    it("rejects an nbf in the future", async () => {
      expect(await verify(forge(claims({ nbf: NOW_S + 60 })))).toBeNull();
    });

    it("accepts an nbf exactly 5 s in the future (the tolerance boundary)", async () => {
      expect(await verify(forge(claims({ nbf: NOW_S + 5 })))).not.toBeNull();
    });

    it.each([
      ["a string", String(NOW_S)],
      ["a fractional number", NOW_S - 0.5],
    ])("rejects an nbf that is %s", async (_label, nbf) => {
      expect(await verify(forge(claims({ nbf })))).toBeNull();
    });
  });

  it.each(["iat", "exp", "sub", "ver", "iss", "aud"])("rejects a token missing %s", async (name) => {
    expect(await verify(forge(without(name)))).toBeNull();
  });

  it.each([
    ["exp as a string", { exp: String(NOW_S + DAY) }],
    ["iat as a string", { iat: String(NOW_S) }],
    ["ver 1.5", { ver: 1.5 }],
    ['ver "0"', { ver: "0" }],
    ["ver -1", { ver: -1 }],
    ["ver 2^31", { ver: 2 ** 31 }],
    ["sub that is not a UUID", { sub: "not-a-uuid" }],
    ["aud as an array", { aud: ["snapurl-web"] }],
    ["the wrong iss", { iss: "someone-else" }],
    ["the wrong aud", { aud: "someone-else" }],
  ])("rejects %s", async (_label, overrides) => {
    expect(await verify(forge(claims(overrides)))).toBeNull();
  });

  describe("header", () => {
    it('rejects alg "none"', async () => {
      const unsigned = `${segment({ alg: "none", typ: "JWT" })}.${segment(claims())}.`;
      expect(await verify(unsigned)).toBeNull();
    });

    it("rejects HS512 signed with the same key", async () => {
      expect(await verify(forge(claims(), { alg: "HS512", typ: "JWT" }, KEY, "sha512"))).toBeNull();
    });

    it.each([[{ alg: "HS256" }], [{ alg: "HS256", typ: "at+jwt" }]])(
      "rejects a missing or wrong typ (%o)",
      async (header) => {
        expect(await verify(forge(claims(), header))).toBeNull();
      },
    );
  });

  describe("integrity", () => {
    it("rejects a token signed with a different key", async () => {
      expect(await verify(forge(claims(), HS256, OTHER_KEY))).toBeNull();
    });

    it("rejects a tampered payload", async () => {
      const [header, , signature] = (await sign()).split(".");
      expect(await verify(`${header}.${segment(claims({ ver: 99 }))}.${signature}`)).toBeNull();
    });

    it("rejects a tampered signature", async () => {
      // Change a middle character: the last one can carry unused padding bits.
      const [header, payload, signature] = (await sign()).split(".");
      const changed = signature![5] === "A" ? "B" : "A";
      const tampered = `${signature!.slice(0, 5)}${changed}${signature!.slice(6)}`;
      expect(await verify(`${header}.${payload}.${tampered}`)).toBeNull();
    });
  });

  it.each([
    ["an empty string", ""],
    ["a non-JWT string", "not-a-jwt"],
    ["a 5 KB string", "a".repeat(5 * 1024)],
  ])("returns null without throwing for %s", async (_label, token) => {
    await expect(verify(token)).resolves.toBeNull();
  });

  it("returns null for a token with an extra segment", async () => {
    await expect(verify(`${await sign()}.extra`)).resolves.toBeNull();
  });

  it("accepts unknown extra claims but returns only userId and tokenVersion", async () => {
    const result = await verify(forge(claims({ jti: "abc", role: "admin" })));
    expect(result).toEqual({ userId: USER_ID, tokenVersion: 0 });
    expect(Object.keys(result ?? {}).sort()).toEqual(["tokenVersion", "userId"]);
  });
});
