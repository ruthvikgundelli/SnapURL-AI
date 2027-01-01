import { describe, expect, it } from "vitest";
import { EnvValidationError, parseDatabaseEnv, parseEnv } from "./env.js";

const DEV_URL = "postgresql://u:p@localhost:5432/snapurl_dev";
// A fixed, obviously fake 46-character value: never a real secret.
const TEST_JWT_SECRET = "test-jwt-secret-for-unit-tests-only-0123456789";
// The minimum a running server needs: DATABASE_URL and JWT_SECRET.
const APP_ENV = { DATABASE_URL: DEV_URL, JWT_SECRET: TEST_JWT_SECRET };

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
  it("applies defaults when only DATABASE_URL and JWT_SECRET are set", () => {
    expect(parseEnv(APP_ENV)).toEqual({
      NODE_ENV: "development",
      PORT: 5050,
      DATABASE_URL: DEV_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      APP_ORIGIN: "http://localhost:5173",
      PUBLIC_BASE_URL: "http://localhost:5050",
      LINK_CREATE_LIMIT_PER_MINUTE: 30,
      CLICK_BUFFER_MAX: 20_000,
      CLICK_FLUSH_INTERVAL_MS: 1_000,
      CLICK_FLUSH_MAX_BATCH: 500,
      CLICK_FLUSH_MAX_ATTEMPTS: 3,
      SHUTDOWN_TIMEOUT_MS: 10_000,
      GEMINI_MODEL: "gemini-3.5-flash-lite",
      AI_DAILY_LIMIT_TOTAL: 200,
      AI_DAILY_LIMIT_PER_USER: 10,
    });
  });

  it("parses PORT as a number", () => {
    expect(parseEnv({ ...APP_ENV, PORT: "8080" }).PORT).toBe(8080);
  });

  it("treats an empty PORT as unset and uses the default", () => {
    expect(parseEnv({ ...APP_ENV, PORT: "" }).PORT).toBe(5050);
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
    expect(parseEnv({ ...APP_ENV, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("accepts a percent-encoded password", () => {
    const url = "postgresql://u:p%40ss@localhost:5432/db";
    expect(parseEnv({ ...APP_ENV, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("rejects an unknown NODE_ENV", () => {
    const error = expectInvalid({ DATABASE_URL: DEV_URL, NODE_ENV: "staging" });
    expect(error.issues.some((issue) => issue.startsWith("NODE_ENV:"))).toBe(true);
  });

  it("reports every invalid variable at once", () => {
    const error = expectInvalid({ PORT: "abc", NODE_ENV: "staging" });
    expect(error.issues.map((issue) => issue.split(":")[0]).sort()).toEqual([
      "DATABASE_URL",
      "JWT_SECRET",
      "NODE_ENV",
      "PORT",
    ]);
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

// App-only variables (Task 4, D5 and D9). Errors name the rule, never the value.
describe("parseEnv: JWT_SECRET and APP_ORIGIN", () => {
  const issueFor = (error: EnvValidationError, name: string) =>
    error.issues.find((issue) => issue.startsWith(`${name}:`));

  it("rejects a missing JWT_SECRET with a safe issue", () => {
    const error = expectInvalid({ DATABASE_URL: DEV_URL });
    expect(issueFor(error, "JWT_SECRET")).toBeDefined();
  });

  it("rejects a JWT_SECRET shorter than 43 characters and accepts exactly 43", () => {
    expect(issueFor(expectInvalid({ ...APP_ENV, JWT_SECRET: "a".repeat(42) }), "JWT_SECRET")).toBeDefined();
    expect(parseEnv({ ...APP_ENV, JWT_SECRET: "a".repeat(43) }).JWT_SECRET).toBe("a".repeat(43));
  });

  it.each([`CHANGE_ME${"q".repeat(40)}`, `${"q".repeat(40)}CHANGE_ME`, "your-secret-key-here"])(
    "rejects the placeholder JWT_SECRET %s",
    (secret) => {
      expect(issueFor(expectInvalid({ ...APP_ENV, JWT_SECRET: secret }), "JWT_SECRET")).toBeDefined();
    },
  );

  it.each(["ShortJwtS3cret", `CHANGE_ME-JwtS3cret-${"q".repeat(30)}`])(
    "never includes the JWT_SECRET value in errors (%s)",
    (secret) => {
      const error = expectInvalid({ ...APP_ENV, JWT_SECRET: secret });
      expect(error.message).not.toContain(secret);
      expect(error.message).not.toContain("JwtS3cret");
      for (const issue of error.issues) expect(issue).not.toContain("JwtS3cret");
    },
  );

  it("requires APP_ORIGIN in production", () => {
    const error = expectInvalid({ ...APP_ENV, NODE_ENV: "production" });
    expect(issueFor(error, "APP_ORIGIN")).toBeDefined();
  });

  it("accepts APP_ORIGIN in production and stores it as a normalised origin", () => {
    const env = parseEnv({
      ...APP_ENV,
      NODE_ENV: "production",
      APP_ORIGIN: "HTTPS://SnapURL.Example:443",
      PUBLIC_BASE_URL: "https://snap.example",
    });
    expect(env.APP_ORIGIN).toBe("https://snapurl.example");
  });

  it("accepts a trailing slash and normalises it away", () => {
    expect(parseEnv({ ...APP_ENV, APP_ORIGIN: "https://example.com/" }).APP_ORIGIN).toBe(
      "https://example.com",
    );
  });

  it("rejects an APP_ORIGIN with embedded credentials, without echoing them", () => {
    const error = expectInvalid({ ...APP_ENV, APP_ORIGIN: "https://user:password@example.com" });
    expect(issueFor(error, "APP_ORIGIN")).toBeDefined();
    expect(error.message).not.toContain("user:password");
  });

  it("defaults APP_ORIGIN to http://localhost:5173 when NODE_ENV is test", () => {
    expect(parseEnv({ ...APP_ENV, NODE_ENV: "test" }).APP_ORIGIN).toBe("http://localhost:5173");
  });

  it.each([
    "http://localhost:5173/app",
    "http://localhost:5173?next=1",
    "http://localhost:5173#top",
    "ftp://localhost:5173",
    "not a url",
  ])("rejects APP_ORIGIN=%s (must be a bare http(s) origin)", (origin) => {
    const error = expectInvalid({ ...APP_ENV, APP_ORIGIN: origin });
    expect(issueFor(error, "APP_ORIGIN")).toBeDefined();
  });
});

// The public origin short links are served from (Milestone 3, D2).
describe("parseEnv: PUBLIC_BASE_URL", () => {
  const issueFor = (error: EnvValidationError, name: string) =>
    error.issues.find((issue) => issue.startsWith(`${name}:`));

  it("defaults to http://localhost:5050 outside production", () => {
    expect(parseEnv({ ...APP_ENV, NODE_ENV: "test" }).PUBLIC_BASE_URL).toBe("http://localhost:5050");
    expect(parseEnv({ ...APP_ENV, PUBLIC_BASE_URL: "" }).PUBLIC_BASE_URL).toBe("http://localhost:5050");
  });

  it("requires PUBLIC_BASE_URL in production", () => {
    const error = expectInvalid({ ...APP_ENV, NODE_ENV: "production", APP_ORIGIN: "https://app.example" });
    expect(error.issues).toEqual(["PUBLIC_BASE_URL: is required when NODE_ENV=production"]);
  });

  it("stores it as a normalised origin, without a trailing slash", () => {
    expect(parseEnv({ ...APP_ENV, PUBLIC_BASE_URL: "HTTPS://Snap.Example:443/" }).PUBLIC_BASE_URL).toBe(
      "https://snap.example",
    );
  });

  it.each([
    "https://snap.example/links",
    "https://snap.example?x=1",
    "https://user:password@snap.example",
    "ftp://snap.example",
    "not a url",
  ])("rejects PUBLIC_BASE_URL=%s (must be a bare http(s) origin) without echoing it", (value) => {
    const error = expectInvalid({ ...APP_ENV, PUBLIC_BASE_URL: value });
    expect(issueFor(error, "PUBLIC_BASE_URL")).toBeDefined();
    expect(error.message).not.toContain(value);
  });
});

// Link creations allowed per user per minute (Milestone 3, M7).
describe("parseEnv: LINK_CREATE_LIMIT_PER_MINUTE", () => {
  it("defaults to 30, including when empty", () => {
    expect(parseEnv(APP_ENV).LINK_CREATE_LIMIT_PER_MINUTE).toBe(30);
    expect(parseEnv({ ...APP_ENV, LINK_CREATE_LIMIT_PER_MINUTE: "" }).LINK_CREATE_LIMIT_PER_MINUTE).toBe(30);
  });

  it("parses a positive integer", () => {
    expect(parseEnv({ ...APP_ENV, LINK_CREATE_LIMIT_PER_MINUTE: "10" }).LINK_CREATE_LIMIT_PER_MINUTE).toBe(10);
  });

  it.each(["0", "-1", "1.5", "abc"])("rejects LINK_CREATE_LIMIT_PER_MINUTE=%s (must be a positive integer)", (value) => {
    const error = expectInvalid({ ...APP_ENV, LINK_CREATE_LIMIT_PER_MINUTE: value });
    expect(error.issues.some((issue) => issue.startsWith("LINK_CREATE_LIMIT_PER_MINUTE:"))).toBe(true);
  });
});

// Click buffer and shutdown settings (Milestone 3, M5, M6, D3): positive whole numbers with defaults.
describe.each([
  ["CLICK_BUFFER_MAX", 20_000],
  ["CLICK_FLUSH_INTERVAL_MS", 1_000],
  ["CLICK_FLUSH_MAX_BATCH", 500],
  ["CLICK_FLUSH_MAX_ATTEMPTS", 3],
  ["SHUTDOWN_TIMEOUT_MS", 10_000],
  ["AI_DAILY_LIMIT_TOTAL", 200],
  ["AI_DAILY_LIMIT_PER_USER", 10],
] as const)("parseEnv: %s", (name, defaultValue) => {
  it(`defaults to ${defaultValue}, including when empty`, () => {
    expect(parseEnv(APP_ENV)[name]).toBe(defaultValue);
    expect(parseEnv({ ...APP_ENV, [name]: "" })[name]).toBe(defaultValue);
  });

  it("parses a positive integer", () => {
    expect(parseEnv({ ...APP_ENV, [name]: "7" })[name]).toBe(7);
  });

  it.each(["0", "-1", "1.5", "abc"])(`rejects ${name}=%s (must be a positive integer)`, (value) => {
    const error = expectInvalid({ ...APP_ENV, [name]: value });
    expect(error.issues.some((issue) => issue.startsWith(`${name}:`))).toBe(true);
  });
});

// Gemini settings (Milestone 5, C4). The key is optional: without it AI analysis is off.
describe("parseEnv: Gemini settings", () => {
  it("leaves the key unset when it is missing or empty", () => {
    expect(parseEnv(APP_ENV).GEMINI_API_KEY).toBeUndefined();
    expect(parseEnv({ ...APP_ENV, GEMINI_API_KEY: "" }).GEMINI_API_KEY).toBeUndefined();
  });

  it("accepts a key", () => {
    expect(parseEnv({ ...APP_ENV, GEMINI_API_KEY: "fake-key_1.a" }).GEMINI_API_KEY).toBe("fake-key_1.a");
  });

  it.each([
    ["a placeholder", "CHANGE_ME"],
    ["a space inside", "fake key"],
    ["a line break", "fake\nkey"],
    ["a non-ASCII character", "fake-k\u00e9y"],
  ])("rejects a key with %s, without repeating its value", (_case, value) => {
    const error = expectInvalid({ ...APP_ENV, GEMINI_API_KEY: value });
    expect(error.issues).toHaveLength(1);
    expect(error.issues[0]).toMatch(/^GEMINI_API_KEY: must /);
    expect(error.message).not.toContain(value);
  });

  it("uses the default model when it is empty, and accepts another", () => {
    expect(parseEnv({ ...APP_ENV, GEMINI_MODEL: "" }).GEMINI_MODEL).toBe("gemini-3.5-flash-lite");
    expect(parseEnv({ ...APP_ENV, GEMINI_MODEL: "other-model" }).GEMINI_MODEL).toBe("other-model");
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

  it("ignores JWT_SECRET and APP_ORIGIN entirely, even in production", () => {
    expect(
      parseDatabaseEnv({
        NODE_ENV: "production",
        DATABASE_URL: DEV_URL,
        JWT_SECRET: "CHANGE_ME",
        APP_ORIGIN: "http://localhost:5173/path",
      }),
    ).toEqual({ NODE_ENV: "production", DATABASE_URL: DEV_URL });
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
