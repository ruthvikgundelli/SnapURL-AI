import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { createPrismaClient } from "../src/db/create-prisma.js";
import { assertTestDatabase } from "./db-safety.js";
import { loadTestEnv, SERVER_DIR } from "./test-env.js";

// Runs once in Vitest's main process before any integration test file.
// It does not rely on the config's `test.env` (that only configures workers):
// it loads .env.test and sets NODE_ENV itself.
export default async function setup(): Promise<void> {
  const { DATABASE_URL } = loadTestEnv();
  process.env.NODE_ENV = "test";

  // Live guard immediately before the destructive step (schema migration).
  const prisma = createPrismaClient(DATABASE_URL);
  try {
    await assertTestDatabase(DATABASE_URL, prisma);
  } finally {
    await prisma.$disconnect();
  }

  // The Prisma CLI selects its URL from the file named by PRISMA_ENV_FILE and
  // re-applies the same .env.test checks. DATABASE_URL is removed so the child
  // process has exactly one source for the URL.
  const childEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", PRISMA_ENV_FILE: ".env.test" };
  delete childEnv.DATABASE_URL;
  // shortcut: calls node_modules/.bin/prisma directly (POSIX layout, like the npm scripts), switch to a cross-platform spawn if Windows support is needed.
  execFileSync(resolve(SERVER_DIR, "node_modules/.bin/prisma"), ["migrate", "deploy"], {
    cwd: SERVER_DIR,
    env: childEnv,
    stdio: "inherit",
  });
}
