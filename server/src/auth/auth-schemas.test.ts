import { describe, expect, it } from "vitest";
import { loginBody, registerBody } from "./auth-schemas.js";

const PASSWORD = "correct horse battery";
// "é" written two ways: one code point (NFC), or "e" plus a combining accent (NFD).
const E_ACUTE_NFC = String.fromCharCode(0xe9);
const E_ACUTE_NFD = `e${String.fromCharCode(0x301)}`;

// The issue paths of a failed parse, e.g. ["password"].
const failedPaths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join(".")) ?? [];

describe("registerBody", () => {
  it("accepts a valid body and returns the normalised values", () => {
    expect(registerBody.parse({ email: "alice@example.com", password: PASSWORD, name: " Alice " })).toEqual({
      email: "alice@example.com",
      password: PASSWORD,
      name: "Alice",
    });
  });

  it("trims and lowercases the email", () => {
    expect(registerBody.parse({ email: "  Alice@Example.COM ", password: PASSWORD }).email).toBe(
      "alice@example.com",
    );
  });

  it("normalises the password to NFC", () => {
    const result = registerBody.parse({ email: "a@example.com", password: `caf${E_ACUTE_NFD}-password` });
    expect(result.password).toBe(`caf${E_ACUTE_NFC}-password`);
  });

  it("rejects an invalid email", () => {
    expect(failedPaths(registerBody.safeParse({ email: "not-an-email", password: PASSWORD }))).toEqual(["email"]);
  });

  it("rejects a password shorter than 8 characters without echoing it", () => {
    const result = registerBody.safeParse({ email: "a@example.com", password: "Short1!" });
    expect(failedPaths(result)).toEqual(["password"]);
    expect(JSON.stringify(result.error?.issues)).not.toContain("Short1!");
  });

  it("rejects a missing password", () => {
    expect(failedPaths(registerBody.safeParse({ email: "a@example.com" }))).toEqual(["password"]);
  });

  it("rejects unknown keys", () => {
    const result = registerBody.safeParse({ email: "a@example.com", password: PASSWORD, role: "admin" });
    expect(result.success).toBe(false);
  });
});

describe("loginBody", () => {
  it("accepts any non-empty password and normalises the email", () => {
    expect(loginBody.parse({ email: " Alice@Example.com", password: "x" })).toEqual({
      email: "alice@example.com",
      password: "x",
    });
  });

  it("rejects an empty or missing password", () => {
    expect(failedPaths(loginBody.safeParse({ email: "a@example.com", password: "" }))).toEqual(["password"]);
    expect(failedPaths(loginBody.safeParse({ email: "a@example.com" }))).toEqual(["password"]);
  });

  it("rejects unknown keys", () => {
    expect(loginBody.safeParse({ email: "a@example.com", password: PASSWORD, name: "A" }).success).toBe(false);
  });
});
