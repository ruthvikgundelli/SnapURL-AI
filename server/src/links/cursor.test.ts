import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, InvalidCursorError } from "./cursor.js";

const ID = "0190d6f6-0000-7000-8000-0000000000aa";
const CREATED_AT = new Date("2026-12-16T10:00:00.123Z");

// Base64URL of a string, or of a value's JSON: how a forged cursor is built.
const base64url = (value: unknown) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

const expectInvalid = (raw: string) => expect(() => decodeCursor(raw)).toThrow(InvalidCursorError);

describe("encodeCursor and decodeCursor", () => {
  it("round-trips the exact instant and id", () => {
    const decoded = decodeCursor(encodeCursor({ createdAt: CREATED_AT, id: ID }));

    expect(decoded).toEqual({ createdAt: CREATED_AT, id: ID });
    expect(decoded.createdAt.getTime()).toBe(CREATED_AT.getTime());
  });

  it("produces Base64URL of the JSON { createdAt, id }, safe in a query string", () => {
    const raw = encodeCursor({ createdAt: CREATED_AT, id: ID });

    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))).toEqual({
      createdAt: "2026-12-16T10:00:00.123Z",
      id: ID,
    });
  });
});

describe("decodeCursor rejects anything we did not issue", () => {
  // Buffer.from(raw, "base64url") ignores such characters instead of failing.
  it.each(["", "@@@", "ab+/", "abc=", "has space", "%7B%7D"])("malformed Base64URL %j", (raw) => {
    expectInvalid(raw);
  });

  it.each(["not json", "{", "{'createdAt': 1}"])("valid Base64URL holding non-JSON %j", (text) => {
    expectInvalid(base64url(text));
  });

  it.each([[[]], [null], ["a string"], [42]])("JSON that is not an object: %j", (value) => {
    expectInvalid(base64url(value));
  });

  it("a missing createdAt or id", () => {
    expectInvalid(base64url({ id: ID }));
    expectInvalid(base64url({ createdAt: CREATED_AT.toISOString() }));
    expectInvalid(base64url({}));
  });

  it.each(["not-a-uuid", "0190d6f6-0000-7000-8000-0000000000a", "0190d6f6000070008000000000000000aa", 42])(
    "an invalid id %j",
    (id) => {
      expectInvalid(base64url({ createdAt: CREATED_AT.toISOString(), id }));
    },
  );

  // Only the canonical form we issue (Date#toISOString) is accepted, so a
  // rolled-over date such as 30 February can never be read as 2 March.
  it.each([
    "yesterday",
    "2026-02-30T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000+05:30",
    "2026-01-01T00:00:00Z",
    "2026-01-01",
    1767225600000,
  ])("an invalid or non-canonical createdAt %j", (createdAt) => {
    expectInvalid(base64url({ createdAt, id: ID }));
  });

  it("does not echo the cursor in the error message", () => {
    const raw = base64url({ createdAt: "secret-looking-value", id: ID });
    try {
      decodeCursor(raw);
      expect.unreachable("decodeCursor should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidCursorError);
      expect((error as Error).message).not.toContain(raw);
      expect((error as Error).message).not.toContain("secret-looking-value");
    }
  });
});
