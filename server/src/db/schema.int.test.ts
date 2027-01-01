import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import type { Request } from "express";
import { toClickEvent } from "../clicks/click-event.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { SHORT_CODE_PATTERN } from "../links/short-code.js";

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

describe("database schema", () => {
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

    it("is not on the profile until it has a title, which holds 80 characters", async () => {
      const { id: userId } = await createUser();
      const { id, profileTitle } = await createLink(userId);
      expect(profileTitle).toBeNull();

      const setTitle = (length: number) =>
        prisma.link.update({ where: { id }, data: { profileTitle: "t".repeat(length) } });
      expect((await setTitle(80)).profileTitle).toHaveLength(80);
      await expectPrismaError(setTitle(81), "P2000");
    });
  });

  describe("profiles", () => {
    const createProfile = async (data: { username?: string; displayName?: string; bio?: string } = {}) => {
      const { id } = await createUser();
      return prisma.profile.create({ data: { userId: id, username: "dave", ...data } });
    };

    it("is private, with no display name or bio, unless the owner says otherwise", async () => {
      const profile = await createProfile();
      expect(profile).toMatchObject({ username: "dave", isPublic: false, displayName: null, bio: null });
      expect(profile.createdAt).toBeInstanceOf(Date);
      expect(profile.updatedAt).toBeInstanceOf(Date);
    });

    it("allows one profile per user (primary key, P2002)", async () => {
      const { userId } = await createProfile();
      await expectPrismaError(prisma.profile.create({ data: { userId, username: "erin" } }), "P2002");
    });

    it("rejects a username another profile uses (unique, P2002)", async () => {
      await createProfile();
      const other = await createUser("bob@example.com");
      await expectPrismaError(prisma.profile.create({ data: { userId: other.id, username: "dave" } }), "P2002");
    });

    it("rejects a profile whose user does not exist (foreign key, P2003)", async () => {
      await expectPrismaError(
        prisma.profile.create({ data: { userId: MISSING_USER_ID, username: "dave" } }),
        "P2003",
        "profiles_user_id_fkey",
      );
    });

    it("is deleted with its user", async () => {
      const { userId } = await createProfile();
      await prisma.user.delete({ where: { id: userId } });
      expect(await prisma.profile.count()).toBe(0);
    });

    it.each(["abc", "a".repeat(32), "a--b", "007"])("accepts the username %s", async (username) => {
      expect((await createProfile({ username })).username).toBe(username);
    });

    it.each(["Alice", "ab", "-alice", "alice-", "al ice", "al_ice", "álice", "", "alice\n"])(
      "rejects the username %j (CHECK profiles_username_format_chk)",
      async (username) => {
        expect(SHORT_CODE_PATTERN.test(username)).toBe(false); // the code and the database agree
        await expectPrismaError(createProfile({ username }), "P2039", "profiles_username_format_chk");
      },
    );

    it("holds a 50-character display name and a 300-character bio, and nothing longer", async () => {
      const profile = await createProfile({ displayName: "n".repeat(50), bio: "b".repeat(300) });
      const update = (data: object) => prisma.profile.update({ where: { userId: profile.userId }, data });
      await expectPrismaError(update({ displayName: "n".repeat(51) }), "P2000");
      await expectPrismaError(update({ bio: "b".repeat(301) }), "P2000");
    });

    describe("previous_usernames (CHECK profiles_previous_usernames_chk)", () => {
      const LONGEST = "a".repeat(32);

      const ACCEPTED: [string, string[]][] = [
        ["an empty list", []],
        ["one name", ["alice"]],
        ["two names", ["alice", "bob"]],
        ["three names", ["alice", "bob", "charlie"]],
        ["the shortest and longest names", ["abc", LONGEST]],
        ["digits and inner hyphens", ["1a2", "a--b", "007"]],
        ["the name null, which is not NULL", ["null"]],
        ["names that only contain the current one", ["dave1", "a-dave"]],
      ];

      const INVALID = [
        "Alice", "ab", "a".repeat(33), "-alice", "alice-", "al ice", " alice", "al_ice", "álice", "аlice", // the last starts with a Cyrillic а
        "", "alice\n", "\nalice", "bob\nalice",
      ];

      const REFUSED: [string, string | null][] = [
        // NULL
        ["a NULL list", null],
        ["only NULL", "{NULL}"],
        ["three NULLs", "{NULL,NULL,NULL}"],
        ["NULL first", "{NULL,alice}"],
        ["NULL in the middle", "{alice,NULL,bob}"],
        ["NULL last", "{alice,bob,NULL}"],
        ["NULL in 4th place", "{alice,bob,charlie,NULL}"],
        // limit
        ["four names", "{alice,bob,charlie,erin}"],
        ["five names", "{alice,bob,charlie,erin,frank}"],
        // duplicates
        ["a duplicate in a list of two", "{alice,alice}"],
        ["a duplicate at 1 and 2", "{alice,alice,bob}"],
        ["a duplicate at 1 and 3", "{alice,bob,alice}"],
        ["a duplicate at 2 and 3", "{alice,bob,bob}"],
        ["the same name three times", "{alice,alice,alice}"],
        // the current name, dave
        ["the current name alone", "{dave}"],
        ["the current name last of two", "{alice,dave}"],
        ["the current name at 1", "{dave,alice,bob}"],
        ["the current name at 2", "{alice,dave,bob}"],
        ["the current name at 3", "{alice,bob,dave}"],
        // more than one dimension
        ["1 x 1", "{{alice}}"],
        ["1 x 2", "{{alice,bob}}"],
        ["1 x 3", "{{alice,bob,charlie}}"],
        ["2 x 1", "{{alice},{bob}}"],
        ["3 x 1", "{{alice},{bob},{charlie}}"],
        ["2 x 2", "{{alice,bob},{charlie,erin}}"],
        ["1 x 1 with an invalid name", "{{BAD}}"],
        ["1 x 1 with NULL", "{{NULL}}"],
        ["1 x 1 x 1", "{{{alice}}}"],
        ["six dimensions", "{{{{{{alice}}}}}}"],
        ["two dimensions, first starting at 2", "[2:2][1:1]={{alice}}"],
        ["two dimensions, second starting at 2", "[1:1][2:2]={{alice}}"],
        // one dimension, not starting at 1
        ["starting at -1", "[-1:1]={BAD,bob,alice}"],
        ["starting at 0", "[0:1]={alice,bob}"],
        ["starting at 0, three names", "[0:2]={BAD,alice,bob}"],
        ["starting at 2, one name", "[2:2]={alice}"],
        ["starting at 2, two names", "[2:3]={alice,bob}"],
        ["starting at 2, an invalid name in 4th place", "[2:4]={alice,bob,BAD}"],
        ["starting at 3", "[3:3]={alice}"],
        ["starting at 5", "[5:5]={BAD}"],
      ];

      const EMPTY = ["{}", "{{}}"]; // PostgreSQL stores both as an empty list

      // The list is a string[] or a PostgreSQL array literal, e.g. "[2:3]={alice,bob}".
      const insert = async (list: string | string[] | null) => {
        const { id } = await createUser();
        await prisma.$executeRaw`
          INSERT INTO profiles (user_id, username, previous_usernames, updated_at)
          VALUES (${id}::uuid, 'dave', ${list}::text[], now())`;
        return prisma.profile.findUniqueOrThrow({ where: { userId: id } });
      };
      const expectRefused = async (list: string | string[] | null) => {
        await expect(insert(list)).rejects.toThrow("profiles_previous_usernames_chk");
        expect(await prisma.profile.count()).toBe(0);
      };

      it("starts as an empty list when none is given", async () => {
        const { id } = await createUser();
        const profile = await prisma.profile.create({ data: { userId: id, username: "dave" } });
        expect(profile.previousUsernames).toEqual([]);
      });

      it.each(EMPTY)("accepts %s as an empty list", async (list) => {
        expect((await insert(list)).previousUsernames).toEqual([]);
      });

      it.each(ACCEPTED)("accepts %s", async (_name, list) => {
        expect((await insert(list)).previousUsernames).toEqual(list);
      });

      it.each(INVALID.flatMap((name) => [1, 2, 3].map((position) => ({ name, position }))))(
        "refuses $name at position $position",
        async ({ name, position }) => {
          expect(SHORT_CODE_PATTERN.test(name)).toBe(false); // the code and the database agree
          await expectRefused(["bob", "charlie", "erin"].with(position - 1, name));
        },
      );

      it.each(INVALID)("refuses %j as the only name", (name) => expectRefused([name]));

      it.each(REFUSED)("refuses %s", (_name, list) => expectRefused(list));

      it("refuses making an old name current while it is still in the list", async () => {
        const { userId } = await insert(["alice"]);
        const change = prisma.$executeRaw`UPDATE profiles SET username = 'alice' WHERE user_id = ${userId}::uuid`;
        await expect(change).rejects.toThrow("profiles_previous_usernames_chk");
      });

      it("refuses changing a valid list into a nested one", async () => {
        const { userId } = await insert(["alice"]);
        const change = prisma.$executeRaw`UPDATE profiles SET previous_usernames = '{{alice}}' WHERE user_id = ${userId}::uuid`;
        await expect(change).rejects.toThrow("profiles_previous_usernames_chk");
      });

      it("accepts swapping the current and an old name in one update", async () => {
        const { userId } = await insert(["alice"]);
        await prisma.$executeRaw`
          UPDATE profiles SET username = 'alice', previous_usernames = '{dave}' WHERE user_id = ${userId}::uuid`;
        const { username, previousUsernames } = await prisma.profile.findUniqueOrThrow({ where: { userId } });
        expect({ username, previousUsernames }).toEqual({ username: "alice", previousUsernames: ["dave"] });
      });
    });
  });

  it("keeps every hand-written CHECK constraint", async () => {
    const constraints = await prisma.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace
      ORDER BY conname`;
    expect(constraints.map((constraint) => constraint.conname)).toEqual([
      "clicks_country_format_chk",
      "link_analyses_error_only_when_failed_chk",
      "link_analyses_lease_only_when_running_chk",
      "link_analyses_result_complete_chk",
      "link_analyses_status_chk",
      "link_analyses_succeeded_has_result_chk",
      "links_short_code_lowercase_chk",
      "profiles_previous_usernames_chk",
      "profiles_username_format_chk",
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

  describe("link_analyses", () => {
    const LEASE = { leaseToken: MISSING_USER_ID, leaseUntil: new Date("2030-01-01T00:02:00.000Z") };
    const RESULT = {
      summary: "A page about examples.",
      category: "article",
      topics: ["examples"],
      resultUrl: "https://example.com/page",
      analysedAt: new Date("2030-01-01T00:00:00.000Z"),
      model: "test-model",
    };

    const createAnalysis = async (data: object = {}) => {
      const user = await createUser();
      const link = await createLink(user.id);
      return prisma.linkAnalysis.create({
        data: { linkId: link.id, requestedUrl: "https://example.com/page", ...data },
      });
    };

    it("stores a new job as queued, with no attempts, lease, error or result", async () => {
      const job = await createAnalysis();
      expect(job).toMatchObject({
        requestedUrl: "https://example.com/page",
        status: "queued",
        attempts: 0,
        leaseToken: null,
        leaseUntil: null,
        errorCode: null,
        summary: null,
        category: null,
        resultUrl: null,
        analysedAt: null,
        model: null,
        inputTokens: null,
        outputTokens: null,
      });
      expect(job.runAfter).toBeInstanceOf(Date);
      expect(job.requestedAt).toBeInstanceOf(Date);

      // Prisma reads a NULL list as [], so "no topics yet" is checked in SQL.
      const [stored] = await prisma.$queryRaw<{ absent: boolean }[]>`
        SELECT topics IS NULL AS absent FROM link_analyses`;
      expect(stored?.absent).toBe(true);
    });

    it.each([
      ["running with a lease", { status: "running", ...LEASE }],
      ["failed with an error code", { status: "failed", errorCode: "page_unreachable" }],
      ["succeeded with a result", { status: "succeeded", ...RESULT }],
      ["succeeded with an empty topic list", { status: "succeeded", ...RESULT, topics: [] }],
      ["succeeded with token counts", { status: "succeeded", ...RESULT, inputTokens: 6000, outputTokens: 400 }],
      ["queued again, keeping the last result", { status: "queued", ...RESULT }],
      ["running again, keeping the last result", { status: "running", ...LEASE, ...RESULT }],
      ["failed, keeping the last result", { status: "failed", errorCode: "interrupted", ...RESULT }],
    ])("accepts a job that is %s", async (_name, data) => {
      expect(await createAnalysis(data)).toMatchObject(data);
    });

    it("rejects an unknown status", async () => {
      await expectPrismaError(createAnalysis({ status: "paused" }), "P2039", "link_analyses_status_chk");
    });

    it.each([
      ["queued with a lease", { status: "queued", ...LEASE }],
      ["failed with a lease", { status: "failed", errorCode: "interrupted", ...LEASE }],
      ["succeeded with a lease", { status: "succeeded", ...RESULT, ...LEASE }],
      ["queued with only a lease token", { status: "queued", leaseToken: LEASE.leaseToken }],
      ["queued with only a lease end", { status: "queued", leaseUntil: LEASE.leaseUntil }],
      ["running without a lease", { status: "running" }],
      ["running without a lease token", { status: "running", leaseUntil: LEASE.leaseUntil }],
      ["running without a lease end", { status: "running", leaseToken: LEASE.leaseToken }],
    ])("rejects a job that is %s", async (_name, data) => {
      await expectPrismaError(createAnalysis(data), "P2039", "link_analyses_lease_only_when_running_chk");
    });

    it.each([
      ["queued with an error code", { status: "queued", errorCode: "interrupted" }],
      ["running with an error code", { status: "running", ...LEASE, errorCode: "interrupted" }],
      ["succeeded with an error code", { status: "succeeded", ...RESULT, errorCode: "interrupted" }],
      ["failed without an error code", { status: "failed" }],
    ])("rejects a job that is %s", async (_name, data) => {
      await expectPrismaError(createAnalysis(data), "P2039", "link_analyses_error_only_when_failed_chk");
    });

    it.each(Object.keys(RESULT))("rejects a result without %s", async (field) => {
      const data = Object.fromEntries(Object.entries(RESULT).filter(([name]) => name !== field));
      await expectPrismaError(createAnalysis(data), "P2039", "link_analyses_result_complete_chk");
    });

    it.each(Object.entries(RESULT))("rejects %s on its own", async (field, value) => {
      await expectPrismaError(createAnalysis({ [field]: value }), "P2039", "link_analyses_result_complete_chk");
    });

    it("rejects a succeeded job without a result", async () => {
      await expectPrismaError(
        createAnalysis({ status: "succeeded" }),
        "P2039",
        "link_analyses_succeeded_has_result_chk",
      );
    });

    it("allows one analysis per link (primary key, P2002)", async () => {
      const { linkId } = await createAnalysis();
      await expectPrismaError(
        prisma.linkAnalysis.create({ data: { linkId, requestedUrl: "https://example.com/other" } }),
        "P2002",
      );
    });

    it("rejects an analysis of a link that does not exist (foreign key, P2003)", async () => {
      await expectPrismaError(
        prisma.linkAnalysis.create({ data: { linkId: MISSING_USER_ID, requestedUrl: "https://example.com/" } }),
        "P2003",
        "link_analyses_link_id_fkey",
      );
    });

    it("is deleted with its link (cascade)", async () => {
      const { linkId } = await createAnalysis();
      await prisma.link.delete({ where: { id: linkId } });
      expect(await prisma.linkAnalysis.count()).toBe(0);
    });

    it("indexes jobs by (status, run_after)", async () => {
      const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'link_analyses' AND indexname <> 'link_analyses_pkey'`;
      expect(indexes).toEqual([
        {
          indexdef:
            "CREATE INDEX link_analyses_status_run_after_idx ON public.link_analyses USING btree (status, run_after)",
        },
      ]);
    });
  });

  describe("ai_usage_counters", () => {
    const day = new Date("2030-01-01T00:00:00.000Z");
    const nextDay = new Date("2030-01-02T00:00:00.000Z");

    it("keeps one count per day and scope (primary key, P2002)", async () => {
      await prisma.aiUsageCounter.createMany({
        data: [
          { day, scope: "global", count: 1 },
          { day, scope: MISSING_USER_ID, count: 2 },
          { day: nextDay, scope: "global", count: 3 },
        ],
      });
      await expectPrismaError(prisma.aiUsageCounter.create({ data: { day, scope: "global", count: 1 } }), "P2002");

      const stored = await prisma.aiUsageCounter.findMany({ orderBy: { count: "asc" } });
      expect(stored).toEqual([
        { day, scope: "global", count: 1 },
        { day, scope: MISSING_USER_ID, count: 2 },
        { day: nextDay, scope: "global", count: 3 },
      ]);
    });

    // Otherwise deleting an account or link would reset its limit.
    it("keeps a user's count when the user is deleted", async () => {
      const user = await createUser();
      await prisma.aiUsageCounter.create({ data: { day, scope: user.id, count: 10 } });
      await prisma.user.delete({ where: { id: user.id } });
      expect(await prisma.aiUsageCounter.count()).toBe(1);
    });

    it("is emptied by resetDatabase, although no foreign key links it to users", async () => {
      await prisma.aiUsageCounter.create({ data: { day, scope: "global", count: 1 } });
      await resetDatabase(prisma);
      expect(await prisma.aiUsageCounter.count()).toBe(0);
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
