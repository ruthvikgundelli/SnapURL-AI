import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseEnv as parseDotenv } from "node:util";
import { parseDatabaseEnv, type DatabaseEnv } from "./env.js";

const DEV_ENV_FILE = ".env";
const TEST_ENV_FILE = ".env.test";
const DEFAULT_POSTGRES_PORT = "5432";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

// Chooses the database URL for the Prisma CLI (used by prisma.config.ts).
//
// Rules, so that dev and test databases can never be mixed up:
// - The URL comes ONLY from the selected env file. A DATABASE_URL exported in
//   the shell is never used, so a stale terminal variable cannot redirect a
//   migration.
// - `requestedFile` (PRISMA_ENV_FILE) selects the file, e.g. ".env.test".
//   If it is set and the file is missing, this throws: no fallback.
// - With nothing requested, ".env" is used if it exists. If it does not
//   (e.g. a fresh clone running `prisma generate` on install), no URL is
//   returned and any command that needs a database fails in Prisma.
// - Files are resolved relative to `configDir` (the server/ folder), not the
//   current working directory.
// - Only NODE_ENV and DATABASE_URL are validated (parseDatabaseEnv), with
//   errors that never include values. App-only variables such as PORT are
//   ignored, so a missing or invalid one never breaks a Prisma command.
// - When ".env.test" is selected it must set NODE_ENV=test and must not point
//   at the same database as ".env" (see assertSafeTestDatabase).
//
// shortcut: Prisma CLI commands load DATABASE_URL only from the selected env file, never from the shell/process environment, so a host that injects DATABASE_URL as a real environment variable with no env file (e.g. Railway) gets no URL for `prisma migrate deploy`; add an explicit, opt-in way to use the process environment before the first deployment (Milestone 7).
export function loadPrismaDatabaseUrl(
  configDir: string,
  requestedFile: string | undefined,
): string | undefined {
  const isExplicit = requestedFile !== undefined && requestedFile !== "";
  const fileName = isExplicit ? requestedFile : DEV_ENV_FILE;
  const filePath = resolve(configDir, fileName);

  if (!existsSync(filePath)) {
    if (!isExplicit) return undefined;
    throw new Error(
      `PRISMA_ENV_FILE "${fileName}" was not found in ${configDir}. ` +
        "Create it from .env.example; the shell DATABASE_URL is never used as a fallback.",
    );
  }

  const env = readEnvFile(filePath);
  if (basename(filePath) === TEST_ENV_FILE) {
    assertSafeTestDatabase(configDir, env);
  }
  return env.DATABASE_URL;
}

function readEnvFile(filePath: string): DatabaseEnv {
  return parseDatabaseEnv(parseDotenv(readFileSync(filePath, "utf8")));
}

// Guards against running test commands (which will later reset data) against
// the development database.
function assertSafeTestDatabase(configDir: string, testEnv: DatabaseEnv): void {
  if (testEnv.NODE_ENV !== "test") {
    throw new Error(`${TEST_ENV_FILE} must set NODE_ENV=test (found "${testEnv.NODE_ENV}").`);
  }

  // Without a .env (e.g. CI with only a test database) there is nothing to compare.
  const devFilePath = resolve(configDir, DEV_ENV_FILE);
  if (!existsSync(devFilePath)) return;

  let devEnv: DatabaseEnv;
  try {
    devEnv = readEnvFile(devFilePath);
  } catch (error) {
    // The Zod error lists variable names and rules only, never values.
    throw new Error(
      `${DEV_ENV_FILE} could not be read for the same-database check:\n${(error as Error).message}`,
    );
  }

  const testDb = databaseIdentity(testEnv.DATABASE_URL);
  const devDb = databaseIdentity(devEnv.DATABASE_URL);
  if (
    testDb.host === devDb.host &&
    testDb.port === devDb.port &&
    testDb.database === devDb.database
  ) {
    // Only host, port and database name are shown: never users or passwords.
    throw new Error(
      `${TEST_ENV_FILE} and ${DEV_ENV_FILE} point at the same database ` +
        `("${testDb.database}" on ${testDb.host}:${testDb.port}). ` +
        `Give ${TEST_ENV_FILE} its own database, e.g. snapurl_test.`,
    );
  }
}

// Which database a URL refers to: host, port and database name.
// User and password are deliberately ignored, so two logins to the same
// database still count as the same database.
// shortcut: compares URL parts only (loopback aliases and the default port are normalised; ?host= socket paths and DNS aliases are not), upgrade to asking each server for current_database() if databases ever live behind aliases.
function databaseIdentity(databaseUrl: string): { host: string; port: string; database: string } {
  const url = new URL(databaseUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const host = LOOPBACK_HOSTS.has(hostname) ? "localhost" : hostname;
  // PostgreSQL connects to a database named after the user when none is given.
  const database = decodeURIComponent(url.pathname.slice(1)) || decodeURIComponent(url.username);
  return { host, port: url.port || DEFAULT_POSTGRES_PORT, database };
}
