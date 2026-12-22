import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import type { Request } from "express";
import { toClickEvent } from "../clicks/click-event.js";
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

    it("has a nullable timestamptz expires_at and a millisecond-precision created_at", async () => {
      const columns = await prisma.$queryRaw<
        { column_name: string; data_type: string; is_nullable: string; datetime_precision: number }[]
      >`
        SELECT column_name, data_type, is_nullable, datetime_precision FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'links' AND column_name IN ('expires_at', 'created_at')
        ORDER BY column_name`;
      expect(columns).toEqual([
        { column_name: "created_at", data_type: "timestamp with time zone", is_nullable: "NO", datetime_precision: 3 },
        { column_name: "expires_at", data_type: "timestamp with time zone", is_nullable: "YES", datetime_precision: 6 },
      ]);
    });

    it("gives a new link no expiry, and stores one when given", async () => {
      const user = await createUser();
      expect((await createLink(user.id)).expiresAt).toBeNull();

      const expiresAt = new Date("2030-01-01T00:00:00.000Z");
      const link = await prisma.link.create({
        data: { userId: user.id, shortCode: "expiring", originalUrl: "https://example.com/", expiresAt },
      });
      expect(link.expiresAt?.toISOString()).toBe(expiresAt.toISOString());
    });

    // PostgreSQL rounds (not truncates) to the column's precision. Written and
    // read in SQL, as UTC text, so the check does not depend on time zones.
    it("rounds created_at to the nearest millisecond", async () => {
      const user = await createUser();
      await prisma.$executeRaw`
        INSERT INTO links (id, user_id, short_code, original_url, created_at, updated_at)
        VALUES ('0190d6f6-0000-7000-8000-000000000001'::uuid, ${user.id}::uuid, 'rounded', 'https://example.com/',
                '2026-12-16T10:00:00.1236Z', now())`;

      const [stored] = await prisma.$queryRaw<{ created_utc: string }[]>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_utc
        FROM links WHERE short_code = 'rounded'`;
      expect(stored?.created_utc).toBe("2026-12-16T10:00:00.124000");
    });

    it("indexes links by (user_id, created_at DESC, id DESC) for the owner's list, replacing the plain user_id index", async () => {
      const indexes = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'links' AND indexname LIKE 'links_user_id%'`;
      expect(indexes).toEqual([
        {
          indexname: "links_user_id_created_at_id_idx",
          indexdef:
            "CREATE INDEX links_user_id_created_at_id_idx ON public.links USING btree (user_id, created_at DESC, id DESC)",
        },
      ]);
    });
  });

  it("keeps every hand-written CHECK constraint", async () => {
    const constraints = await prisma.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace
      ORDER BY conname`;
    expect(constraints.map((constraint) => constraint.conname)).toEqual([
      "clicks_country_format_chk",
      "links_short_code_lowercase_chk",
      "users_email_lowercase_chk",
      "users_token_version_nonnegative_chk",
    ]);
  });

  // @prisma/adapter-pg sends and parses timestamps without a UTC offset, so it
  // is only correct in a UTC session. These fail by the server's offset (e.g.
  // 5 h 30 m under Asia/Kolkata) if createPrismaClient stops forcing UTC.
  describe("time zones", () => {
    it("runs the database session in UTC", async () => {
      const [session] = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
      expect(session?.tz).toBe("UTC");
    });

    it("stores a Date written through Prisma at the same instant", async () => {
      const user = await createUser();
      await prisma.link.create({
        data: {
          userId: user.id,
          shortCode: "tzwrite",
          originalUrl: "https://example.com/",
          expiresAt: new Date("2030-01-01T00:00:00.000Z"),
        },
      });

      const [stored] = await prisma.$queryRaw<{ expires_utc: string }[]>`
        SELECT to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS expires_utc
        FROM links WHERE short_code = 'tzwrite'`;
      expect(stored?.expires_utc).toBe("2030-01-01T00:00:00");
    });

    it("reads a timestamp written in SQL as the same instant", async () => {
      const [row] = await prisma.$queryRaw<{ value: Date }[]>`SELECT '2030-01-01T00:00:00Z'::timestamptz AS value`;
      expect(row?.value.toISOString()).toBe("2030-01-01T00:00:00.000Z");
    });

    it("reads the database clock in agreement with the JavaScript clock", async () => {
      const [row] = await prisma.$queryRaw<{ dbNow: Date }[]>`SELECT now() AS "dbNow"`;
      expect(Math.abs((row?.dbNow.getTime() ?? 0) - Date.now())).toBeLessThan(5_000);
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

    // Fails if a later migration drops referrer or user_agent from the index, or adds a second one.
    it("indexes clicks by (link_id, clicked_at) once, covering referrer and user_agent", async () => {
      const indexes = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'clicks' AND indexname <> 'clicks_pkey'`;
      expect(indexes).toEqual([
        {
          indexname: "clicks_link_id_clicked_at_idx",
          indexdef:
            "CREATE INDEX clicks_link_id_clicked_at_idx ON public.clicks USING btree (link_id, clicked_at, referrer, user_agent)",
        },
      ]);
    });

    // A B-tree entry must fit in 2,704 bytes. The longest referrer origin click
    // recording keeps (1,024 ASCII characters) plus a 512-character User-Agent of
    // two-byte characters is the largest index entry a real click can make.
    it("stores the largest click recording allows, within the index entry limit", async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      const origin = `https://${"a".repeat(1024 - "https://".length - ".example".length)}.example`;
      const headers: Record<string, string> = { referer: `${origin}/path`, "user-agent": "\u00e9".repeat(600) };
      const event = toClickEvent(link.id, { get: (name: string) => headers[name.toLowerCase()] } as unknown as Request);

      await prisma.click.create({ data: event });
      const [stored] = await prisma.$queryRaw<{ referrer_bytes: number; user_agent_bytes: number }[]>`
        SELECT octet_length(referrer) AS referrer_bytes, octet_length(user_agent) AS user_agent_bytes FROM clicks`;
      expect(stored).toEqual({ referrer_bytes: 1024, user_agent_bytes: 1024 });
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
