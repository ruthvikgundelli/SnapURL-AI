import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-analytics-routes-key-0123456789abcd"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};
const LINKS = { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 };
const TEST_CLICKS = { record: () => {} };
const MISSING_ID = "00000000-0000-7000-8000-000000000000";
const RAW_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const NOT_FOUND = { error: "Link not found" };
const TOO_MANY = { error: "Too many requests, please try again later" };
const REPORT_KEYS = ["browsers", "devices", "link", "otherReferrerClicks", "range", "referrers", "series", "totals"];
const LINK_KEYS = ["code", "createdAt", "expiresAt", "id", "originalUrl", "profileTitle", "shortUrl"];

// A user with a valid session cookie, created directly (as in links.int.test.ts).
async function sessionCookieFor(prisma: PrismaClient, email: string): Promise<{ userId: string; cookie: string }> {
  const user = await prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });
  const token = await signSessionToken(AUTH, { userId: user.id, tokenVersion: 0 });
  return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

describe("GET /api/analytics/links/:id (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let userId: string;
  let cookie: string;
  let linkId: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: TEST_CLICKS });
    ({ userId, cookie } = await sessionCookieFor(prisma, "alice@example.com"));
    const link = await prisma.link.create({
      data: { userId, shortCode: "spring", originalUrl: "https://spring.example/" },
    });
    linkId = link.id;
    await prisma.click.create({
      data: { linkId, clickedAt: new Date(), referrer: "https://news.example/", userAgent: RAW_USER_AGENT },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const report = (id: string, query: string = "timeZone=UTC", sessionCookie: string | null = cookie) => {
    const req = request(app).get(`/api/analytics/links/${id}?${query}`);
    return sessionCookie === null ? req : req.set("Cookie", sessionCookie);
  };

  describe("success", () => {
    it("returns 200 with the report, the public link fields and no-store", async () => {
      const res = await report(linkId, "timeZone=Asia/Kolkata&days=7&interval=day");

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(Object.keys(res.body).sort()).toEqual(REPORT_KEYS);
      expect(Object.keys(res.body.link).sort()).toEqual(LINK_KEYS);
      expect(res.body.link).toMatchObject({ id: linkId, code: "spring", shortUrl: `${PUBLIC_BASE_URL}/spring` });
      expect(res.body.range).toMatchObject({ timeZone: "Asia/Kolkata", interval: "day" });
      expect(res.body.series).toHaveLength(7);
      expect(res.body.totals).toEqual({ inRange: 1, allTime: 1 });
      expect(res.body.referrers).toEqual([{ referrer: "https://news.example/", clicks: 1 }]);
      expect(res.body.otherReferrerClicks).toBe(0);
      expect(res.body.devices).toEqual([{ name: "Desktop", clicks: 1 }]);
      expect(res.body.browsers).toEqual([{ name: "Chrome", clicks: 1 }]);
    });

    it("applies the defaults: 30 days, daily", async () => {
      const res = await report(linkId);

      expect(res.status).toBe(200);
      expect(res.body.range.interval).toBe("day");
      expect(res.body.series).toHaveLength(30);
      expect(res.body.series.at(-1).date).toBe(res.body.range.to);
    });
  });

  describe("privacy", () => {
    it("never returns the owner's id or a raw User-Agent", async () => {
      const res = await report(linkId);
      const text = JSON.stringify(res.body);

      expect(res.status).toBe(200);
      expect(text).not.toContain("userId");
      expect(text).not.toContain(userId);
      expect(text).not.toContain("Mozilla");
      expect(text).not.toContain(RAW_USER_AGENT);
    });
  });

  describe("authentication", () => {
    it("answers 401 without a session, with no-store", async () => {
      const res = await report(linkId, "timeZone=UTC", null);

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "Authentication required" });
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("answers 401 for a forged session cookie", async () => {
      const res = await report(linkId, "timeZone=UTC", `${SESSION_COOKIE_NAME}=not-a-token`);

      expect(res.status).toBe(401);
    });
  });

  describe("validation", () => {
    it.each([
      ["no timeZone", "", "timeZone"],
      ["an abbreviation", "timeZone=IST", "timeZone"],
      ["an unknown zone", "timeZone=Nope/Zone", "timeZone"],
      ["days 0", "timeZone=UTC&days=0", "days"],
      ["days 366", "timeZone=UTC&days=366", "days"],
      ["days not a number", "timeZone=UTC&days=1e2", "days"],
      ["a repeated parameter", "timeZone=UTC&days=7&days=8", "days"],
      ["an unknown interval", "timeZone=UTC&interval=year", "interval"],
    ])("answers 400 for %s without echoing the value", async (_case, query, path) => {
      const res = await report(linkId, query);

      expect(res.status).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body.error).toBe("Invalid query parameters");
      expect(res.body.issues.map((issue: { path: string }) => issue.path)).toContain(path);
      for (const value of ["IST", "Nope", "1e2", "366", "year"]) expect(JSON.stringify(res.body)).not.toContain(value);
    });

    it("checks the id before the query: a malformed id with a bad query is 404", async () => {
      const res = await report("not-a-uuid", "timeZone=IST");

      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
    });
  });

  describe("ownership", () => {
    it("gives the same 404 for a malformed id, a missing link and another user's link", async () => {
      const bob = await sessionCookieFor(prisma, "bob@example.com");

      const responses = [await report("not-a-uuid"), await report(MISSING_ID), await report(linkId, "timeZone=UTC", bob.cookie)];

      for (const res of responses) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
        expect(res.headers["cache-control"]).toBe("no-store");
      }
    });

    it("does not echo the requested id", async () => {
      const res = await report(MISSING_ID);

      expect(JSON.stringify(res.body)).not.toContain(MISSING_ID);
    });
  });

  describe("rate limit", () => {
    // Malformed ids answer quickly, and are still counted: the limit comes before the id check.
    async function useUpLimit() {
      for (let i = 0; i < 60; i++) expect((await report("not-a-uuid")).status).toBe(404);
      return report(linkId);
    }

    it("refuses the 61st request in a minute with 429 and Retry-After", async () => {
      const refused = await useUpLimit();

      expect(refused.status).toBe(429);
      expect(refused.body).toEqual(TOO_MANY);
      expect(refused.headers["cache-control"]).toBe("no-store");
      const retryAfter = Number(refused.headers["retry-after"]);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
    });

    it("counts per user: a second user is unaffected", async () => {
      await useUpLimit();
      const bob = await sessionCookieFor(prisma, "bob@example.com");
      const bobLink = await prisma.link.create({
        data: { userId: bob.userId, shortCode: "bobs", originalUrl: "https://bob.example/" },
      });

      const res = await report(bobLink.id, "timeZone=UTC", bob.cookie);

      expect(res.status).toBe(200);
    });

    it("checks the session first: requests without one get 401 and are not counted", async () => {
      for (let i = 0; i < 61; i++) expect((await report(linkId, "timeZone=UTC", null)).status).toBe(401);

      expect((await report(linkId)).status).toBe(200);
    });
  });
});

describe("GET /api/analytics (whole account, real snapurl_test database)", () => {
  const ACCOUNT_KEYS = ["browsers", "devices", "otherReferrerClicks", "range", "referrers", "series", "topLinks", "totals"];
  const TOP_LINK_KEYS = ["clicks", "code", "id", "originalUrl"];
  const DAY_MS = 24 * 60 * 60 * 1000;
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: { userId: string; cookie: string };
  let bob: { userId: string; cookie: string };

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  async function linkWithClicks(userId: string, shortCode: string, clickTimes: Date[]) {
    const link = await prisma.link.create({ data: { userId, shortCode, originalUrl: `https://${shortCode}.example/` } });
    await prisma.click.createMany({
      data: clickTimes.map((clickedAt) => ({ linkId: link.id, clickedAt, referrer: "https://news.example/", userAgent: RAW_USER_AGENT })),
    });
    return link;
  }

  // Alice: spring 2 clicks, summer 1 click today and 1 from 60 days ago, idle none.
  // Bob: one link with 1 click. Nobody's report may include the other's.
  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: TEST_CLICKS });
    alice = await sessionCookieFor(prisma, "alice@example.com");
    bob = await sessionCookieFor(prisma, "bob@example.com");
    const now = new Date();
    await linkWithClicks(alice.userId, "spring", [now, now]);
    await linkWithClicks(alice.userId, "summer", [now, new Date(now.getTime() - 60 * DAY_MS)]);
    await linkWithClicks(alice.userId, "idle", []);
    await linkWithClicks(bob.userId, "bobs", [now]);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const account = (query: string = "timeZone=UTC", sessionCookie: string | null = alice.cookie) => {
    const req = request(app).get(`/api/analytics?${query}`);
    return sessionCookie === null ? req : req.set("Cookie", sessionCookie);
  };

  describe("success", () => {
    it("adds up clicks across the user's links, with the exact keys and no-store", async () => {
      const res = await account("timeZone=Asia/Kolkata&days=7&interval=day");

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(Object.keys(res.body).sort()).toEqual(ACCOUNT_KEYS);
      expect(res.body.range).toMatchObject({ timeZone: "Asia/Kolkata", interval: "day" });
      expect(res.body.series).toHaveLength(7);
      expect(res.body.totals).toEqual({ inRange: 3, allTime: 4 });
      expect(res.body.referrers).toEqual([{ referrer: "https://news.example/", clicks: 3 }]);
      expect(res.body.devices).toEqual([{ name: "Desktop", clicks: 3 }]);
      expect(res.body.browsers).toEqual([{ name: "Chrome", clicks: 3 }]);
    });

    it("lists top links by clicks in the period, with only public fields and no zero-click links", async () => {
      const res = await account();

      expect(res.body.topLinks.map((l: { code: string; clicks: number }) => [l.code, l.clicks])).toEqual([["spring", 2], ["summer", 1]]);
      for (const link of res.body.topLinks) expect(Object.keys(link).sort()).toEqual(TOP_LINK_KEYS);
      expect(res.body.topLinks[0].originalUrl).toBe("https://spring.example/");
    });

    it("caps top links at 10, busiest first", async () => {
      const now = new Date();
      for (let i = 1; i <= 12; i++) await linkWithClicks(alice.userId, `many${i}`, Array.from({ length: i + 2 }, () => now));

      const res = await account();

      expect(res.body.topLinks).toHaveLength(10);
      expect(res.body.topLinks.map((l: { code: string }) => l.code)).toEqual(
        Array.from({ length: 10 }, (_, i) => `many${12 - i}`),
      );
    });

    it("gives a new user zeros and empty lists", async () => {
      const carol = await sessionCookieFor(prisma, "carol@example.com");

      const res = await account("timeZone=UTC", carol.cookie);

      expect(res.status).toBe(200);
      expect(res.body.totals).toEqual({ inRange: 0, allTime: 0 });
      expect(res.body.series).toHaveLength(30);
      expect(res.body.series.every((point: { clicks: number }) => point.clicks === 0)).toBe(true);
      expect(res.body).toMatchObject({ referrers: [], otherReferrerClicks: 0, devices: [], browsers: [], topLinks: [] });
    });

    it("keeps two users' data apart", async () => {
      const bobs = await account("timeZone=UTC", bob.cookie);
      const alices = await account();

      expect(bobs.body.totals).toEqual({ inRange: 1, allTime: 1 });
      expect(bobs.body.topLinks.map((l: { code: string }) => l.code)).toEqual(["bobs"]);
      expect(alices.body.topLinks.map((l: { code: string }) => l.code)).not.toContain("bobs");
    });
  });

  describe("privacy", () => {
    it("never returns user ids, raw User-Agents or private link fields", async () => {
      const res = await account();
      const text = JSON.stringify(res.body);

      expect(res.status).toBe(200);
      for (const hidden of ["userId", alice.userId, bob.userId, "Mozilla", "passwordHash", "createdAt"]) {
        expect(text).not.toContain(hidden);
      }
    });
  });

  describe("errors", () => {
    it("answers 401 without a session, with no-store", async () => {
      const res = await account("timeZone=UTC", null);

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "Authentication required" });
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it.each([
      ["no timeZone", "", "timeZone"],
      ["an unknown zone", "timeZone=Nope/Zone", "timeZone"],
      ["days 366", "timeZone=UTC&days=366", "days"],
      ["an unknown interval", "timeZone=UTC&interval=year", "interval"],
    ])("answers 400 for %s without echoing the value", async (_case, query, path) => {
      const res = await account(query);

      expect(res.status).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body.error).toBe("Invalid query parameters");
      expect(res.body.issues.map((issue: { path: string }) => issue.path)).toContain(path);
      for (const value of ["Nope", "366", "year"]) expect(JSON.stringify(res.body)).not.toContain(value);
    });

    it("shares one 60-per-minute limit with the link report", async () => {
      const [spring] = await prisma.link.findMany({ where: { shortCode: "spring" } });
      for (let i = 0; i < 30; i++) expect((await account()).status).toBe(200);
      for (let i = 0; i < 30; i++) {
        expect((await request(app).get(`/api/analytics/links/${spring!.id}?timeZone=UTC`).set("Cookie", alice.cookie)).status).toBe(200);
      }

      const refused = await account();

      expect(refused.status).toBe(429);
      expect(refused.body).toEqual(TOO_MANY);
      expect(refused.headers["cache-control"]).toBe("no-store");
      const retryAfter = Number(refused.headers["retry-after"]);
      expect(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60).toBe(true);
      expect((await account("timeZone=UTC", bob.cookie)).status).toBe(200);
    });
  });

  describe("concurrent report limit", () => {
    // Locking the clicks table stops every running report inside its
    // transaction, so each one keeps its connection. 12 reports would take the
    // whole pool of 10 without the limit, and the redirect could not run.
    it("keeps redirects working and holds only 2 connections while 12 reports are requested", async () => {
      const observer = await getTestPrisma();
      const blockedReports = async () => {
        const [row] = await observer.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%clicks%'`;
        return row!.count;
      };
      try {
        let reports: Promise<Awaited<ReturnType<typeof account>>[]> | undefined;
        await observer.$transaction(
          async (tx) => {
            await tx.$executeRaw`LOCK TABLE "clicks" IN ACCESS EXCLUSIVE MODE`;
            reports = Promise.all(Array.from({ length: 12 }, (_, i) => account("timeZone=UTC", i % 2 ? alice.cookie : bob.cookie)));
            await vi.waitFor(async () => expect(await blockedReports()).toBeGreaterThanOrEqual(2), { timeout: 3_000 });
            await new Promise((resolve) => setTimeout(resolve, 200)); // time for any extra report to start

            expect(await blockedReports()).toBe(2);
            const redirect = await request(app).get("/spring").timeout(2_000);
            expect(redirect.status).toBe(302);
            expect(redirect.headers.location).toBe("https://spring.example/");
          },
          { timeout: 10_000 },
        );

        const finished = await reports!;
        expect(finished.map((res) => res.status)).toEqual(Array(12).fill(200));
        expect(finished.map((res) => res.body.totals.inRange)).toEqual(Array.from({ length: 12 }, (_, i) => (i % 2 ? 3 : 1)));
      } finally {
        await observer.$disconnect();
      }
    });
  });
});
