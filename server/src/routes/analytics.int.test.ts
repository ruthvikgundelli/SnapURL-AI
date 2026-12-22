import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
const LINK_KEYS = ["code", "createdAt", "expiresAt", "id", "originalUrl", "shortUrl"];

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
