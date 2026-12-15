import { describe, expect, it } from "vitest";
import { EnvValidationError, parseDatabaseEnv, parseEnv } from "./env.js";

const DEV_URL = "postgresql://u:p@localhost:5432/snapurl_dev";

// Runs parseEnv and returns the validation error it throws.
function expectInvalid(source: NodeJS.ProcessEnv): EnvValidationError {
  try {
    parseEnv(source);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return error as EnvValidationError;
  }
  throw new Error("Expected parseEnv to throw an EnvValidationError");
}

describe("parseEnv", () => {
  it("applies defaults when only DATABASE_URL is set", () => {
    expect(parseEnv({ DATABASE_URL: DEV_URL })).toEqual({
      NODE_ENV: "development",
      PORT: 5050,
      DATABASE_URL: DEV_URL,
    });
  });

  it("parses PORT as a number", () => {
    expect(parseEnv({ DATABASE_URL: DEV_URL, PORT: "8080" }).PORT).toBe(8080);
  });

  it("treats an empty PORT as unset and uses the default", () => {
    expect(parseEnv({ DATABASE_URL: DEV_URL, PORT: "" }).PORT).toBe(5050);
  });

  it.each(["abc", "0", "70000", "50.5"])("rejects PORT=%s", (port) => {
    const error = expectInvalid({ DATABASE_URL: DEV_URL, PORT: port });
    expect(error.issues.some((issue) => issue.startsWith("PORT:"))).toBe(true);
  });

  it("rejects a missing DATABASE_URL", () => {
    const error = expectInvalid({});
    expect(error.issues.some((issue) => issue.startsWith("DATABASE_URL:"))).toBe(true);
  });

  it("rejects a non-PostgreSQL DATABASE_URL", () => {
    const error = expectInvalid({ DATABASE_URL: "mysql://x" });
    expect(error.issues.some((issue) => issue.startsWith("DATABASE_URL:"))).toBe(true);
  });

  it("rejects a DATABASE_URL that is not a URL", () => {
    const error = expectInvalid({ DATABASE_URL: "not a url" });
    expect(error.issues.some((issue) => issue.startsWith("DATABASE_URL:"))).toBe(true);
  });

  it("accepts the postgres:// scheme", () => {
    const url = "postgres://u:p@localhost:5432/snapurl_dev";
    expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("accepts a percent-encoded password", () => {
    const url = "postgresql://u:p%40ss@localhost:5432/db";
    expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("rejects an unknown NODE_ENV", () => {
    const error = expectInvalid({ DATABASE_URL: DEV_URL, NODE_ENV: "staging" });
    expect(error.issues.some((issue) => issue.startsWith("NODE_ENV:"))).toBe(true);
  });

  it("reports every invalid variable at once", () => {
    const error = expectInvalid({ PORT: "abc", NODE_ENV: "staging" });
    expect(error.issues).toHaveLength(3);
  });

  it("never includes secret values in the error", () => {
    const error = expectInvalid({
      DATABASE_URL: "postgresql://u:S3cretPw@localhost:5432/db",
      PORT: "abc",
    });
    expect(error.message).not.toContain("S3cretPw");
    for (const issue of error.issues) {
      expect(issue).not.toContain("S3cretPw");
    }
  });

  it("never echoes an invalid DATABASE_URL back", () => {
    const error = expectInvalid({ DATABASE_URL: "mysql://u:S3cretPw@host/db" });
    expect(error.message).not.toContain("S3cretPw");
    expect(error.message).not.toContain("mysql://");
  });

  it("starts the message with a clear summary line", () => {
    const error = expectInvalid({});
    expect(error.message.startsWith("Invalid environment configuration:")).toBe(true);
  });
});

// The database-only subset used by the Prisma CLI and the test setup.
describe("parseDatabaseEnv", () => {
  function expectInvalidDatabaseEnv(source: NodeJS.ProcessEnv): EnvValidationError {
    try {
      parseDatabaseEnv(source);
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      return error as EnvValidationError;
    }
    throw new Error("Expected parseDatabaseEnv to throw an EnvValidationError");
  }

  it("returns only NODE_ENV and DATABASE_URL", () => {
    expect(parseDatabaseEnv({ NODE_ENV: "test", DATABASE_URL: DEV_URL })).toEqual({
      NODE_ENV: "test",
      DATABASE_URL: DEV_URL,
    });
  });

  it("applies the same NODE_ENV default as the app", () => {
    expect(parseDatabaseEnv({ DATABASE_URL: DEV_URL }).NODE_ENV).toBe("development");
  });

  it("ignores app-only variables, even invalid ones", () => {
    expect(
      parseDatabaseEnv({ DATABASE_URL: DEV_URL, PORT: "abc", JWT_SECRET: "x" }),
    ).toEqual({ NODE_ENV: "development", DATABASE_URL: DEV_URL });
  });

  it("still rejects a bad DATABASE_URL without echoing it", () => {
    const error = expectInvalidDatabaseEnv({ DATABASE_URL: "mysql://u:S3cretPw@host/db" });
    expect(error.issues).toEqual(["DATABASE_URL: must be a postgresql:// or postgres:// URL"]);
    expect(error.message).not.toContain("S3cretPw");
  });

  it("still rejects a missing DATABASE_URL and an unknown NODE_ENV", () => {
    const error = expectInvalidDatabaseEnv({ NODE_ENV: "staging" });
    expect(error.issues.map((issue) => issue.split(":")[0]).sort()).toEqual([
      "DATABASE_URL",
      "NODE_ENV",
    ]);
  });
});
