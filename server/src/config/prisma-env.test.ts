import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPrismaDatabaseUrl } from "./prisma-env.js";

const DEV_URL = "postgresql://snapurl:DevS3cret@localhost:5432/snapurl_dev";
const TEST_URL = "postgresql://snapurl:TestS3cret@localhost:5432/snapurl_test";
const SHELL_URL = "postgresql://other:ShellS3cret@localhost:5432/shell_db";

describe("loadPrismaDatabaseUrl", () => {
  let configDir: string;
  const originalShellUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    // A throwaway folder standing in for server/, with its own env files.
    configDir = mkdtempSync(join(tmpdir(), "prisma-env-"));
    process.env.DATABASE_URL = SHELL_URL;
  });

  afterEach(() => {
    rmSync(configDir, { recursive: true, force: true });
    if (originalShellUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalShellUrl;
  });

  // .env.test must declare NODE_ENV=test; every other file defaults to development.
  const writeEnv = (
    name: string,
    url: string,
    nodeEnv: string = name === ".env.test" ? "test" : "development",
  ) => writeFileSync(join(configDir, name), `NODE_ENV=${nodeEnv}\nDATABASE_URL=${url}\n`);

  const errorMessage = (run: () => unknown): string => {
    try {
      run();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected the call to throw");
  };

  describe(".env.test safety guards", () => {
    it("rejects .env.test when NODE_ENV is not test", () => {
      writeEnv(".env.test", TEST_URL, "development");
      expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(
        /\.env\.test must set NODE_ENV=test/,
      );
    });

    it("rejects .env.test when NODE_ENV is missing", () => {
      writeFileSync(join(configDir, ".env.test"), `DATABASE_URL=${TEST_URL}\n`);
      expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(
        /\.env\.test must set NODE_ENV=test/,
      );
    });

    it("rejects .env.test when it points at the same database as .env", () => {
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", "postgresql://snapurl:TestS3cret@localhost:5432/snapurl_dev");
      expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(
        /\.env\.test and \.env point at the same database/,
      );
    });

    it("treats a different user, password, loopback alias or omitted default port as the same database", () => {
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", "postgresql://tester:OtherS3cret@127.0.0.1/snapurl_dev");
      expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(/same database/);
    });

    it("never includes either password in the same-database error", () => {
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", "postgresql://snapurl:TestS3cret@localhost:5432/snapurl_dev");
      const message = errorMessage(() => loadPrismaDatabaseUrl(configDir, ".env.test"));
      expect(message).not.toContain("DevS3cret");
      expect(message).not.toContain("TestS3cret");
    });

    it("accepts .env.test on a different database name", () => {
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", TEST_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
    });

    it("accepts the same database name on a different port", () => {
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", "postgresql://snapurl:TestS3cret@localhost:5433/snapurl_dev");
      expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toContain(":5433/");
    });

    it("accepts .env.test when there is no .env to compare against", () => {
      writeEnv(".env.test", TEST_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
    });

    it("rejects .env.test when .env exists but is invalid, without echoing secrets", () => {
      writeEnv(".env", "mysql://u:MySqlS3cret@localhost/db");
      writeEnv(".env.test", TEST_URL);
      const message = errorMessage(() => loadPrismaDatabaseUrl(configDir, ".env.test"));
      expect(message).toMatch(/\.env could not be read for the same-database check/);
      expect(message).not.toContain("MySqlS3cret");
      expect(message).not.toContain("TestS3cret");
    });

    it("does not apply the test guards to .env", () => {
      // .env is the development file: NODE_ENV=development is expected there.
      writeEnv(".env", DEV_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env")).toBe(DEV_URL);
    });
  });

  it("uses .env when no file is requested", () => {
    writeEnv(".env", DEV_URL);
    writeEnv(".env.test", TEST_URL);
    expect(loadPrismaDatabaseUrl(configDir, undefined)).toBe(DEV_URL);
  });

  it("uses exactly the requested file", () => {
    writeEnv(".env", DEV_URL);
    writeEnv(".env.test", TEST_URL);
    expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
    expect(loadPrismaDatabaseUrl(configDir, ".env")).toBe(DEV_URL);
  });

  it("ignores a shell DATABASE_URL when the file has one", () => {
    writeEnv(".env.test", TEST_URL);
    expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
  });

  it("fails when an explicitly requested file is missing, instead of using the shell URL", () => {
    writeEnv(".env", DEV_URL);
    expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(
      /PRISMA_ENV_FILE ".env.test" was not found/,
    );
  });

  it("does not fall back to .env when the requested file is missing", () => {
    writeEnv(".env", DEV_URL);
    expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow();
  });

  it("returns no URL (never the shell URL) when the default .env is missing", () => {
    // `prisma generate` must still work on a fresh clone with no .env.
    expect(loadPrismaDatabaseUrl(configDir, undefined)).toBeUndefined();
  });

  it("treats an empty PRISMA_ENV_FILE like an unset one", () => {
    writeEnv(".env", DEV_URL);
    expect(loadPrismaDatabaseUrl(configDir, "")).toBe(DEV_URL);
  });

  it("resolves the file relative to the config folder, not the current directory", () => {
    writeEnv(".env.test", TEST_URL);
    // The test runner's cwd is server/, which has a real .env.test;
    // only the temporary folder's file may be used.
    expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
  });

  it("rejects a file without DATABASE_URL and never falls back to the shell", () => {
    writeFileSync(join(configDir, ".env.test"), "NODE_ENV=test\n");
    expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(/DATABASE_URL/);
  });

  it("validates the file with the Zod env schema without echoing secrets", () => {
    writeEnv(".env", "mysql://u:MySqlS3cret@localhost/db");
    let message = "";
    try {
      loadPrismaDatabaseUrl(configDir, undefined);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/DATABASE_URL: must be a postgresql:\/\/ or postgres:\/\/ URL/);
    expect(message).not.toContain("MySqlS3cret");
  });

  it("never includes the shell URL in errors", () => {
    try {
      loadPrismaDatabaseUrl(configDir, ".env.test");
    } catch (error) {
      expect((error as Error).message).not.toContain("ShellS3cret");
    }
  });

  // The Prisma CLI and the test setup only need NODE_ENV and DATABASE_URL.
  // Variables that only the running app uses (PORT today; JWT_SECRET and
  // APP_ORIGIN from Milestone 2) must never stop a Prisma command.
  describe("app-only variables", () => {
    const appendLine = (name: string, line: string) =>
      writeFileSync(join(configDir, name), `${line}\n`, { flag: "a" });

    it("ignores app-only variables: loads a file whose PORT is invalid", () => {
      writeEnv(".env", DEV_URL);
      appendLine(".env", "PORT=abc");
      expect(loadPrismaDatabaseUrl(configDir, ".env")).toBe(DEV_URL);
    });

    it("does not require JWT_SECRET or any other app-only variable", () => {
      // Only NODE_ENV and DATABASE_URL: no PORT, JWT_SECRET or APP_ORIGIN.
      writeEnv(".env", DEV_URL);
      writeEnv(".env.test", TEST_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env")).toBe(DEV_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
    });

    it("loads a .env.test with no JWT_SECRET while .env has invalid JWT_SECRET and APP_ORIGIN", () => {
      writeEnv(".env", DEV_URL);
      appendLine(".env", "JWT_SECRET=CHANGE_ME");
      appendLine(".env", "APP_ORIGIN=http://localhost:5173/path");
      writeEnv(".env.test", TEST_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env.test")).toBe(TEST_URL);
      expect(loadPrismaDatabaseUrl(configDir, ".env")).toBe(DEV_URL);
    });

    it("still runs the .env.test same-database check when .env has an invalid app-only variable", () => {
      writeEnv(".env", DEV_URL);
      appendLine(".env", "PORT=abc");
      writeEnv(".env.test", "postgresql://snapurl:TestS3cret@localhost:5432/snapurl_dev");
      expect(() => loadPrismaDatabaseUrl(configDir, ".env.test")).toThrow(
        /\.env\.test and \.env point at the same database/,
      );
    });
  });
});
