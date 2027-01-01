import { resolve } from "node:path";
import { loadPrismaDatabaseUrl } from "../src/config/prisma-env.js";
import { assertTestDatabaseName } from "./db-safety.js";

// The server/ folder, where .env.test lives.
export const SERVER_DIR = resolve(import.meta.dirname, "..");

// Reads the test database URL from server/.env.test, never from the shell.
//
// Reuses the Prisma CLI's loader (src/config/prisma-env.ts), so tests and
// `npm run db:migrate:test` apply the same rules: the file must exist, set
// NODE_ENV=test, and not point at the same database as .env. On top of that,
// the database name must be exactly snapurl_test.
//
// `serverDir` exists for this helper's own unit tests; real runs omit it.
export function loadTestEnv(serverDir: string = SERVER_DIR): { DATABASE_URL: string } {
  const databaseUrl = loadPrismaDatabaseUrl(serverDir, ".env.test");
  if (databaseUrl === undefined) {
    // Unreachable today (an explicit file must exist and define DATABASE_URL),
    // kept so a future change to the loader cannot silently return nothing.
    throw new Error(".env.test did not provide a DATABASE_URL.");
  }
  assertTestDatabaseName(databaseUrl);
  return { DATABASE_URL: databaseUrl };
}
