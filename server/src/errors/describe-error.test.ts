import { describe, expect, it } from "vitest";
import { describeError } from "./describe-error.js";

// An Error whose (mutable) name has been replaced.
const withName = (name: string, code?: string): Error =>
  Object.assign(new Error("message is never logged"), { name }, code === undefined ? {} : { code });

describe("describeError", () => {
  it("labels built-in errors by name", () => {
    expect(describeError(new Error("x"))).toBe("Error");
    expect(describeError(new TypeError("x"))).toBe("TypeError");
  });

  it("keeps Prisma error identification, with a plain code", () => {
    expect(describeError(withName("PrismaClientKnownRequestError", "P2002"))).toBe(
      "PrismaClientKnownRequestError: P2002",
    );
    expect(describeError(withName("PrismaClientInitializationError"))).toBe(
      "PrismaClientInitializationError",
    );
    expect(describeError(withName("DriverAdapterError"))).toBe("DriverAdapterError");
  });

  it("keeps a plain code on an error with an allowed name", () => {
    expect(describeError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(
      "Error: ECONNREFUSED",
    );
  });

  it("drops a code that is not a plain identifier", () => {
    expect(describeError(Object.assign(new Error("x"), { code: "postgresql://u:S3cretPw@h/db" }))).toBe(
      "Error",
    );
  });

  it("never logs a name containing a password", () => {
    const label = describeError(withName("password=S3cretPw"));
    expect(label).toBe("UnlistedError");
    expect(label).not.toContain("S3cretPw");
  });

  it("never logs a name containing newlines (log injection)", () => {
    const label = describeError(withName("Error\nINFO forged log line\r\nS3cretPw"));
    expect(label).toBe("UnlistedError");
    expect(label).not.toMatch(/[\r\n]/);
    expect(label).not.toContain("forged");
  });

  it("never logs an unusually long name", () => {
    const longName = "A".repeat(10_000);
    const label = describeError(withName(longName, "P2002"));
    expect(label).toBe("UnlistedError: P2002");
    expect(label.length).toBeLessThan(40);
  });

  it("does not trust a near-miss of an allowed name", () => {
    expect(describeError(withName("PrismaClientKnownRequestError S3cretPw"))).toBe("UnlistedError");
    expect(describeError(withName(" Error"))).toBe("UnlistedError");
  });

  it("labels non-Error values without reading them", () => {
    expect(describeError("S3cretPw")).toBe("unknown error");
    expect(describeError({ name: "S3cretPw", code: "P2002" })).toBe("unknown error");
    expect(describeError(undefined)).toBe("unknown error");
  });

  it("handles a name that is not a string", () => {
    const error = new Error("x");
    Object.defineProperty(error, "name", { value: { toString: () => "S3cretPw" } });
    expect(describeError(error)).toBe("UnlistedError");
  });
});
