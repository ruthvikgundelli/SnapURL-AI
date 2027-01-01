import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { assertTestDatabase, UnsafeTestDatabaseError } from "./db-safety.js";

const SECRET = "GuardS3cret";
const TEST_URL = `postgresql://snapurl:${SECRET}@localhost:5432/snapurl_test`;
const DEV_URL = `postgresql://snapurl:${SECRET}@localhost:5432/snapurl_dev`;

// A fake client whose `SELECT current_database()` reports `liveName`.
function fakePrisma(liveName: string | undefined) {
  const queryRaw = vi
    .fn()
    .mockResolvedValue(liveName === undefined ? [] : [{ current_database: liveName }]);
  return { queryRaw, prisma: { $queryRaw: queryRaw } as unknown as PrismaClient };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}

describe("assertTestDatabase", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves when NODE_ENV, the URL and the live database are all snapurl_test", async () => {
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    await expect(assertTestDatabase(TEST_URL, prisma)).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("rejects when NODE_ENV is not test, before any query", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(/NODE_ENV/);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects when NODE_ENV is unset, before any query", async () => {
    vi.stubEnv("NODE_ENV", undefined);
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects a URL naming snapurl_dev, before any query", async () => {
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    await expect(assertTestDatabase(DEV_URL, prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("requires the URL's database name to be exactly snapurl_test", async () => {
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    for (const name of ["snapurl_test_copy", "SNAPURL_TEST", ""]) {
      const url = `postgresql://snapurl:${SECRET}@localhost:5432/${name}`;
      await expect(assertTestDatabase(url, prisma), name).rejects.toThrow(UnsafeTestDatabaseError);
    }
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects an unparseable URL without echoing it", async () => {
    const { prisma, queryRaw } = fakePrisma("snapurl_test");
    const error = await rejection(assertTestDatabase(`not a url ${SECRET}`, prisma));
    expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
    expect(error.message).not.toContain(SECRET);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects when the URL says snapurl_test but the live database is snapurl_dev", async () => {
    const { prisma } = fakePrisma("snapurl_dev");
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(UnsafeTestDatabaseError);
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(/snapurl_dev/);
  });

  it("rejects when the live database name cannot be read", async () => {
    const { prisma } = fakePrisma(undefined);
    await expect(assertTestDatabase(TEST_URL, prisma)).rejects.toThrow(UnsafeTestDatabaseError);
  });

  it("treats a failing identity query as unsafe, without leaking its message", async () => {
    const queryRaw = vi
      .fn()
      .mockRejectedValue(new Error(`connect ECONNREFUSED postgresql://snapurl:${SECRET}@h/db`));
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaClient;
    const error = await rejection(assertTestDatabase(TEST_URL, prisma));
    expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
    expect(error.message).not.toContain(SECRET);
  });

  it("never includes the password in its errors", async () => {
    const { prisma } = fakePrisma("snapurl_dev");
    expect((await rejection(assertTestDatabase(DEV_URL, prisma))).message).not.toContain(SECRET);
    expect((await rejection(assertTestDatabase(TEST_URL, prisma))).message).not.toContain(SECRET);
  });
});
