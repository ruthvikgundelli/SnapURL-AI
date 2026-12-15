// Configuration for the Prisma CLI (generate, migrate, studio).
//
// Prisma 7 does not read .env files by itself, so this file loads one using
// Node built-ins instead of adding a dotenv dependency.
// - Default file: .env (development database).
// - PRISMA_ENV_FILE=.env.test selects the test database explicitly.
// Values from the chosen file override the shell, so an explicitly chosen
// file always wins over a stale DATABASE_URL left in the terminal.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "prisma/config";

const envFile = process.env.PRISMA_ENV_FILE ?? ".env";
if (existsSync(envFile)) {
  Object.assign(process.env, parseEnv(readFileSync(envFile, "utf8")));
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // process.env (not env()) so `prisma generate` works without a database URL.
    url: process.env.DATABASE_URL,
  },
});
