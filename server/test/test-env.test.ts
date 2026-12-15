import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnsafeTestDatabaseError } from "./db-safety.js";
import { loadTestEnv } from "./test-env.js";

const SECRET = "TestS3cret";
const TEST_URL = `postgresql://snapurl:${SECRET}@localhost:5432/snapurl_test`;
const DEV_URL = "postgresql://snapurl:DevS3cret@localhost:5432/snapurl_dev";

// Runs `run`, expecting it to throw, and returns the error.
function caught(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the call to throw");
}

describe("loadTestEnv", () => {
  let serverDir: string;

  beforeEach(() => {
    serverDir = mkdtempSync(join(tmpdir(), "snapurl-test-env-"));
  });

  afterEach(() => {
    rmSync(serverDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const writeEnv = (name: string, url: string, nodeEnv = "test") =>
    writeFileSync(join(serverDir, name), `NODE_ENV=${nodeEnv}\nDATABASE_URL=${url}\n`);

  it("returns exactly the DATABASE_URL from .env.test", () => {
    writeEnv(".env.test", TEST_URL);
    expect(loadTestEnv(serverDir)).toEqual({ DATABASE_URL: TEST_URL });
  });

  it("uses the file's URL even when the shell DATABASE_URL points at the dev database", () => {
    vi.stubEnv("DATABASE_URL", DEV_URL);
    writeEnv(".env.test", TEST_URL);
    expect(loadTestEnv(serverDir).DATABASE_URL).toBe(TEST_URL);
  });

  it("loads a .env.test with no JWT_SECRET, even when none is set in the shell", () => {
    // JWT_SECRET is app-only (D5): the integration setup must never need it.
    vi.stubEnv("JWT_SECRET", undefined);
    writeEnv(".env", DEV_URL, "development");
    writeFileSync(join(serverDir, ".env"), "JWT_SECRET=CHANGE_ME\n", { flag: "a" });
    writeEnv(".env.test", TEST_URL);
    expect(loadTestEnv(serverDir)).toEqual({ DATABASE_URL: TEST_URL });
  });

  it("fails clearly when .env.test is missing, without using the shell URL", () => {
    vi.stubEnv("DATABASE_URL", DEV_URL);
    expect(() => loadTestEnv(serverDir)).toThrow(/"\.env\.test" was not found/);
  });

  it("rejects a .env.test that names snapurl_dev", () => {
    writeEnv(".env.test", "postgresql://snapurl:TestS3cret@localhost:5432/snapurl_dev");
    expect(() => loadTestEnv(serverDir)).toThrow(UnsafeTestDatabaseError);
  });

  it("rejects any database name other than exactly snapurl_test", () => {
    for (const name of ["postgres", "snapurl_test_copy", "SNAPURL_TEST"]) {
      writeEnv(".env.test", `postgresql://snapurl:${SECRET}@localhost:5432/${name}`);
      expect(() => loadTestEnv(serverDir), name).toThrow(UnsafeTestDatabaseError);
    }
  });

  it("rejects a URL with no database name", () => {
    writeEnv(".env.test", `postgresql://snapurl:${SECRET}@localhost:5432`);
    expect(() => loadTestEnv(serverDir)).toThrow(UnsafeTestDatabaseError);
  });

  it("rejects a .env.test whose NODE_ENV is not test", () => {
    writeEnv(".env.test", TEST_URL, "development");
    expect(() => loadTestEnv(serverDir)).toThrow(/NODE_ENV=test/);
  });

  it("rejects a .env.test that points at the same database as .env", () => {
    writeEnv(".env", TEST_URL, "development");
    writeEnv(".env.test", TEST_URL);
    expect(() => loadTestEnv(serverDir)).toThrow(/same database/);
  });

  it("never includes the password in its errors", () => {
    writeEnv(".env.test", `postgresql://snapurl:${SECRET}@localhost:5432/snapurl_dev`);
    expect(caught(() => loadTestEnv(serverDir)).message).not.toContain(SECRET);

    writeEnv(".env.test", TEST_URL, "development");
    expect(caught(() => loadTestEnv(serverDir)).message).not.toContain(SECRET);
  });
});
