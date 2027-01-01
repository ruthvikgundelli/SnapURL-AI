import type { PrismaClient } from "../src/generated/prisma/client.js";

// The only database the test suite may change or delete data in.
export const TEST_DATABASE_NAME = "snapurl_test";

export class UnsafeTestDatabaseError extends Error {
  constructor(message: string) {
    super(`Refusing to touch the database: ${message}`);
    this.name = "UnsafeTestDatabaseError";
  }
}

// Checks the database name in a URL, without connecting. Error messages show
// database names only, never the URL (it contains the password).
export function assertTestDatabaseName(databaseUrl: string): void {
  let name: string;
  try {
    name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  } catch {
    throw new UnsafeTestDatabaseError("the test DATABASE_URL is not a valid URL.");
  }
  if (name !== TEST_DATABASE_NAME) {
    throw new UnsafeTestDatabaseError(
      `the test DATABASE_URL names database "${name}", not "${TEST_DATABASE_NAME}".`,
    );
  }
}

// Must pass immediately before every destructive operation (migrations,
// TRUNCATE). All three checks are independent, and the cheap ones run first,
// so a wrong environment or URL never reaches the database at all:
// 1. NODE_ENV is "test";
// 2. the URL names exactly snapurl_test;
// 3. the live connection reports current_database() = snapurl_test, which
//    catches what a URL cannot (a proxy or alias pointing elsewhere).
export async function assertTestDatabase(
  databaseUrl: string,
  prisma: PrismaClient,
): Promise<void> {
  if (process.env.NODE_ENV !== "test") {
    throw new UnsafeTestDatabaseError(
      `NODE_ENV must be "test" (found "${process.env.NODE_ENV ?? "unset"}").`,
    );
  }

  assertTestDatabaseName(databaseUrl);

  let liveName: string | undefined;
  try {
    const rows = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
    liveName = rows[0]?.current_database;
  } catch (error) {
    // Only the error's name: driver messages can contain the connection URL.
    throw new UnsafeTestDatabaseError(
      `could not confirm the live database (${error instanceof Error ? error.name : "unknown error"}).`,
    );
  }

  if (liveName !== TEST_DATABASE_NAME) {
    throw new UnsafeTestDatabaseError(
      `the live connection is to "${liveName ?? "unknown"}", not "${TEST_DATABASE_NAME}".`,
    );
  }
}
