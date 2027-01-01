// Configuration for the Prisma CLI (generate, migrate, studio).
//
// Prisma 7 does not read .env files by itself. The database URL comes only
// from the env file selected by PRISMA_ENV_FILE (default: .env), never from a
// DATABASE_URL exported in the shell. A requested file that is missing is an
// error. See src/config/prisma-env.ts for the exact rules.
// - npm run db:migrate       → PRISMA_ENV_FILE=.env      (development database)
// - npm run db:migrate:test  → PRISMA_ENV_FILE=.env.test (test database)
import { defineConfig } from "prisma/config";
import { loadPrismaDatabaseUrl } from "./src/config/prisma-env.js";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // May be undefined when no .env exists, so `prisma generate` still works.
    url: loadPrismaDatabaseUrl(import.meta.dirname, process.env.PRISMA_ENV_FILE),
  },
});
