import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createPrismaClient } from "../src/db/create-prisma.js";
import { assertTestDatabase, UnsafeTestDatabaseError } from "./db-safety.js";

// The worker's test database URL. vitest.integration.config.ts sets it from
// .env.test through `test.env`; anything else (e.g. running an integration file
// with the unit config) is refused rather than guessed.
function workerDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === "") {
    throw new UnsafeTestDatabaseError(
      "DATABASE_URL is not set in this test worker. Run integration tests with `npm run test:integration`.",
    );
  }
  return databaseUrl;
}

// The only way integration tests get a real client. It is verified against the
// live database before being returned; on failure it is disconnected first.
export async function getTestPrisma(): Promise<PrismaClient> {
  const databaseUrl = workerDatabaseUrl();
  const prisma = createPrismaClient(databaseUrl);
  try {
    await assertTestDatabase(databaseUrl, prisma);
  } catch (error) {
    await prisma.$disconnect();
    throw error;
  }
  return prisma;
}

// Empties the app tables between tests. The guard runs inside this function on
// every call, so no caller can truncate without it. _prisma_migrations is kept.
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await assertTestDatabase(workerDatabaseUrl(), prisma);
  await prisma.$executeRaw`TRUNCATE TABLE "ai_usage_counters", "link_analyses", "clicks", "links", "profiles", "users" CASCADE`;
}
