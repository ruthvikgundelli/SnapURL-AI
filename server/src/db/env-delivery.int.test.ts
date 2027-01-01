import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestPrisma } from "../../test/test-db.js";
import type { PrismaClient } from "../generated/prisma/client.js";

// Proves the integration config delivered .env.test to this worker, whatever
// DATABASE_URL the shell had.
describe("test environment delivery", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("gives the worker NODE_ENV=test and a DATABASE_URL naming snapurl_test", () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(new URL(process.env.DATABASE_URL ?? "").pathname).toBe("/snapurl_test");
  });

  it("is really connected to snapurl_test", async () => {
    const rows = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
    expect(rows[0]?.current_database).toBe("snapurl_test");
  });
});
