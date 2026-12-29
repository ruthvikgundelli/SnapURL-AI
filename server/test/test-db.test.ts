import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { UnsafeTestDatabaseError } from "./db-safety.js";
import { getTestPrisma, resetDatabase } from "./test-db.js";

const TEST_URL = "postgresql://snapurl:ResetS3cret@localhost:5432/snapurl_test";
const DEV_URL = "postgresql://snapurl:ResetS3cret@localhost:5432/snapurl_dev";

function fakePrisma(liveName: string) {
  const queryRaw = vi.fn().mockResolvedValue([{ current_database: liveName }]);
  const executeRaw = vi.fn().mockResolvedValue(0);
  const prisma = { $queryRaw: queryRaw, $executeRaw: executeRaw } as unknown as PrismaClient;
  return { prisma, queryRaw, executeRaw };
}

describe("resetDatabase", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DATABASE_URL", TEST_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("truncates only after the live guard passed", async () => {
    const { prisma, queryRaw, executeRaw } = fakePrisma("snapurl_test");

    await resetDatabase(prisma);

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      executeRaw.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("truncates exactly the six app tables and never the migrations table", async () => {
    const { prisma, executeRaw } = fakePrisma("snapurl_test");

    await resetDatabase(prisma);

    const sql = (executeRaw.mock.calls[0]?.[0] as TemplateStringsArray).join("?");
    expect(sql).toMatch(/^TRUNCATE TABLE/);
    expect(sql.match(/"[^"]+"/g)?.sort()).toEqual([
      '"ai_usage_counters"',
      '"clicks"',
      '"link_analyses"',
      '"links"',
      '"profiles"',
      '"users"',
    ]);
    expect(sql).not.toContain("_prisma_migrations");
  });

  it("never truncates when the live database is not snapurl_test", async () => {
    const { prisma, executeRaw } = fakePrisma("snapurl_dev");
    await expect(resetDatabase(prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("never truncates when NODE_ENV is not test", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { prisma, executeRaw } = fakePrisma("snapurl_test");
    await expect(resetDatabase(prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("never truncates when the worker's DATABASE_URL names another database", async () => {
    vi.stubEnv("DATABASE_URL", DEV_URL);
    const { prisma, executeRaw } = fakePrisma("snapurl_test");
    await expect(resetDatabase(prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("never truncates when the worker has no DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    const { prisma, queryRaw, executeRaw } = fakePrisma("snapurl_test");
    await expect(resetDatabase(prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });
});

describe("getTestPrisma", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // The name check fails before any query, so no database is contacted.
  it("refuses a worker DATABASE_URL that names snapurl_dev", async () => {
    vi.stubEnv("DATABASE_URL", DEV_URL);
    await expect(getTestPrisma()).rejects.toThrow(UnsafeTestDatabaseError);
  });

  it("refuses to run without a DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    await expect(getTestPrisma()).rejects.toThrow(UnsafeTestDatabaseError);
  });
});
