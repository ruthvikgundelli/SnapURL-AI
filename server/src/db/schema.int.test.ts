import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISSING_USER_ID = "0190d6f6-0000-7000-8000-000000000000";

// Asserts a Prisma error by its code and, where given, the constraint it names.
// Observed with Prisma 7.10.1 + adapter-pg: unique → P2002, foreign key → P2003,
// CHECK → P2039 with the PostgreSQL code 23514 and the constraint in the message.
async function expectPrismaError(
  operation: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<void> {
  const error = await operation.then(
    () => {
      throw new Error(`expected Prisma error ${code}, but the operation succeeded`);
    },
    (caught: unknown) => caught as { code?: unknown; message?: unknown },
  );
  expect(error.code).toBe(code);
  if (constraint !== undefined) expect(String(error.message)).toContain(constraint);
}

describe("database schema (users, links, clicks)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const createUser = (email = "alice@example.com") =>
    prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });

  const createLink = (userId: string, shortCode = "abc12345") =>
    prisma.link.create({ data: { userId, shortCode, originalUrl: "https://example.com/page" } });

  describe("users", () => {
    it("stores a user and reads it back with a UUID id and timestamps", async () => {
      const created = await createUser();

      const found = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
      expect(found.id).toMatch(UUID);
      expect(found.email).toBe("alice@example.com");
      expect(found.name).toBeNull();
      expect(found.createdAt).toBeInstanceOf(Date);
      expect(found.updatedAt).toBeInstanceOf(Date);
    });

    it("rejects a mixed-case email (CHECK users_email_lowercase_chk)", async () => {
      await expectPrismaError(createUser("Alice@Example.com"), "P2039", "users_email_lowercase_chk");
      expect(await prisma.user.count()).toBe(0);
    });

    it("rejects a duplicate email (unique, P2002)", async () => {
      await createUser();
      await expectPrismaError(createUser(), "P2002");
    });

    it("gives a new user tokenVersion 0", async () => {
      const created = await createUser();
      expect(created.tokenVersion).toBe(0);
    });

    it("increments tokenVersion by 1 with { increment: 1 }", async () => {
      const user = await createUser();
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { tokenVersion: { increment: 1 } },
      });
      expect(updated.tokenVersion).toBe(1);
    });

    it("rejects a negative tokenVersion (CHECK users_token_version_nonnegative_chk)", async () => {
      const user = await createUser();
      await expectPrismaError(
        prisma.user.update({ where: { id: user.id }, data: { tokenVersion: -1 } }),
        "P2039",
        "users_token_version_nonnegative_chk",
      );
    });
  });

  describe("links", () => {
    it("stores a link for its owner and reads it back with the user", async () => {
      const user = await createUser();
      const link = await createLink(user.id);

      const found = await prisma.link.findUniqueOrThrow({
        where: { id: link.id },
        include: { user: true },
      });
      expect(found.id).toMatch(UUID);
      expect(found.shortCode).toBe("abc12345");
      expect(found.user.email).toBe("alice@example.com");
    });

    it("rejects a link whose owner does not exist (foreign key, P2003)", async () => {
      await expectPrismaError(createLink(MISSING_USER_ID), "P2003", "links_user_id_fkey");
    });

    it("rejects a duplicate short code (unique, P2002)", async () => {
      const user = await createUser();
      await createLink(user.id);
      await expectPrismaError(createLink(user.id), "P2002");
    });

    it("rejects an uppercase short code (CHECK links_short_code_lowercase_chk)", async () => {
      const user = await createUser();
      await expectPrismaError(
        createLink(user.id, "ABC12345"),
        "P2039",
        "links_short_code_lowercase_chk",
      );
    });

    it("advances updatedAt when a link changes", async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await new Promise((done) => setTimeout(done, 5));

      const updated = await prisma.link.update({
        where: { id: link.id },
        data: { originalUrl: "https://example.com/other" },
      });
      expect(updated.updatedAt.getTime()).toBeGreaterThan(link.updatedAt.getTime());
      expect(updated.createdAt.getTime()).toBe(link.createdAt.getTime());
    });
  });

  describe("clicks", () => {
    it("stores a click with country, referrer and user agent, and no IP field", async () => {
      const user = await createUser();
      const link = await createLink(user.id);

      const click = await prisma.click.create({
        data: {
          linkId: link.id,
          country: "IN",
          referrer: "https://news.example.org/",
          userAgent: "Mozilla/5.0 (test)",
        },
      });
      expect(click.country).toBe("IN");
      expect(click.clickedAt).toBeInstanceOf(Date);
      expect(Object.keys(click)).not.toContain("ip");
    });

    it("has no IP address column in the clicks table", async () => {
      const columns = await prisma.$queryRaw<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'clicks'`;
      const names = columns.map((column) => column.column_name);
      expect(names).toContain("country");
      expect(names.filter((name) => /ip/i.test(name))).toEqual([]);
    });

    it("rejects a lowercase country code (CHECK clicks_country_format_chk)", async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await expectPrismaError(
        prisma.click.create({ data: { linkId: link.id, country: "in" } }),
        "P2039",
        "clicks_country_format_chk",
      );
    });

    it("accepts a click with no country", async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      const click = await prisma.click.create({ data: { linkId: link.id } });
      expect(click.country).toBeNull();
    });
  });

  it("deletes a user's links and their clicks when the user is deleted (cascade)", async () => {
    const user = await createUser();
    const link = await createLink(user.id);
    await prisma.click.create({ data: { linkId: link.id, country: "IN" } });

    await prisma.user.delete({ where: { id: user.id } });

    expect(await prisma.link.count()).toBe(0);
    expect(await prisma.click.count()).toBe(0);
  });
});
