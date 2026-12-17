import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import { createClickBuffer, type ClickEvent } from "../clicks/click-buffer.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-redirect-routes-key-0123456789abcd"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const NOT_FOUND = { error: "Short link not found" };
const LINKS = { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 };
const TEST_CLICKS = { record: () => {} };

// A user with a valid session cookie, created directly rather than through
// /api/auth/register, which is already tested and runs a slow password hash.
async function sessionCookieFor(prisma: PrismaClient, email: string): Promise<{ userId: string; cookie: string }> {
  const user = await prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });
  const token = await signSessionToken(AUTH, { userId: user.id, tokenVersion: 0 });
  return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

describe("GET /:code redirect (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: { userId: string; cookie: string };

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: TEST_CLICKS });
    alice = await sessionCookieFor(prisma, "alice@example.com");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Links are created through the real endpoint.
  async function createLink(body: { url: string; alias?: string }) {
    const res = await request(app).post("/api/links").set("Origin", APP_ORIGIN).set("Cookie", alice.cookie).send(body);
    expect(res.status).toBe(201);
    return res.body as { id: string; code: string };
  }

  it("redirects a random code with 302 to the exact destination", async () => {
    const link = await createLink({ url: "https://example.com/landing/page?ref=snap&x=1" });

    const res = await request(app).get(`/${link.code}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/landing/page?ref=snap&x=1");
  });

  // The real buffer, not started (no timer): the test flushes it by hand.
  it("records a GET click: 302 first, then one row with an origin-only referrer after flush", async () => {
    const link = await createLink({ url: "https://example.com/landing" });
    const clickBuffer = createClickBuffer({
      prisma,
      maxHeld: 100,
      flushIntervalMs: 60_000,
      maxBatch: 100,
      maxAttempts: 1,
      log: () => {},
    });
    const recordingApp = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer });
    const longUserAgent = `Mozilla/5.0 ${"x".repeat(600)}`;

    const res = await request(recordingApp)
      .get(`/${link.code}`)
      .set("User-Agent", longUserAgent)
      .set("Referer", "https://news.example/path?x=1#frag");

    expect(res.status).toBe(302);
    expect(await prisma.click.count({ where: { linkId: link.id } })).toBe(0); // not written during the request

    await clickBuffer.flush();

    const clicks = await prisma.click.findMany({ where: { linkId: link.id } });
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      linkId: link.id,
      referrer: "https://news.example",
      userAgent: longUserAgent.slice(0, 512),
      country: null,
    });
  });

  it("resolves an alias requested in any letter case", async () => {
    await createLink({ url: "https://example.com/sale", alias: "spring-sale" });

    const res = await request(app).get("/Spring-Sale");

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/sale");
  });

  it("returns 404 Short link not found for a valid code with no link", async () => {
    const res = await request(app).get("/abc1234");

    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
  });

  // Creation refuses reserved aliases; this row bypasses that on purpose.
  it("a link row with code api, inserted directly, shadows neither /api/health nor /api", async () => {
    await prisma.link.create({ data: { userId: alice.userId, shortCode: "api", originalUrl: "https://evil.example/" } });

    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok" });

    const bare = await request(app).get("/api");
    expect(bare.status).toBe(404);
    expect(bare.body).toEqual({ error: "Route not found: GET /api" });
  });

  it("leaves multi-segment paths to the app's 404 handler", async () => {
    const res = await request(app).get("/no/such/path");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Route not found: GET /no/such/path" });
  });

  it("follows a PATCH on the next visit, and 404s after DELETE", async () => {
    const link = await createLink({ url: "https://example.com/old" });
    expect((await request(app).get(`/${link.code}`)).headers.location).toBe("https://example.com/old");

    const patched = await request(app)
      .patch(`/api/links/${link.id}`)
      .set("Origin", APP_ORIGIN)
      .set("Cookie", alice.cookie)
      .send({ url: "https://example.com/new" });
    expect(patched.status).toBe(200);

    const afterPatch = await request(app).get(`/${link.code}`);
    expect(afterPatch.status).toBe(302);
    expect(afterPatch.headers.location).toBe("https://example.com/new");

    const deleted = await request(app).delete(`/api/links/${link.id}`).set("Origin", APP_ORIGIN).set("Cookie", alice.cookie);
    expect(deleted.status).toBe(204);

    const afterDelete = await request(app).get(`/${link.code}`);
    expect(afterDelete.status).toBe(404);
    expect(afterDelete.body).toEqual(NOT_FOUND);
  });

  // The API refuses past expiry times, so the expired link is set up directly in
  // the database. The real buffer, flushed by hand, shows no click was recorded.
  it("answers an expired link with 410 and records no click; a PATCH extending it redirects again", async () => {
    const link = await createLink({ url: "https://example.com/expiring" });
    const pastExpiry = new Date(Date.now() - 1000);
    await prisma.link.update({ where: { id: link.id }, data: { expiresAt: pastExpiry } });
    const clickBuffer = createClickBuffer({
      prisma,
      maxHeld: 100,
      flushIntervalMs: 60_000,
      maxBatch: 100,
      maxAttempts: 1,
      log: () => {},
    });
    const recordingApp = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer });

    const expired = await request(recordingApp).get(`/${link.code}`).set("User-Agent", "Mozilla/5.0");
    expect(expired.status).toBe(410);
    expect(expired.body).toEqual({ error: "Short link has expired" });
    await clickBuffer.flush();
    expect(await prisma.click.count({ where: { linkId: link.id } })).toBe(0);

    // S1: an expired link is still listed for its owner, with its expiry.
    const list = await request(app).get("/api/links").set("Cookie", alice.cookie);
    expect(list.status).toBe(200);
    const listed = list.body.links.find((item: { id: string }) => item.id === link.id);
    expect(listed?.expiresAt).toBe(pastExpiry.toISOString());

    const extended = await request(app)
      .patch(`/api/links/${link.id}`)
      .set("Origin", APP_ORIGIN)
      .set("Cookie", alice.cookie)
      .send({ expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() });
    expect(extended.status).toBe(200);

    const afterExtend = await request(app).get(`/${link.code}`);
    expect(afterExtend.status).toBe(302);
    expect(afterExtend.headers.location).toBe("https://example.com/expiring");
  });

  // Express routes HEAD to GET handlers.
  it("answers HEAD with 302 and the same Location", async () => {
    const link = await createLink({ url: "https://example.com/head" });

    const res = await request(app).head(`/${link.code}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/head");
  });

  it("gives a reserved word such as /dashboard the app's 404", async () => {
    const res = await request(app).get("/dashboard");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Route not found: GET /dashboard" });
  });

  // S2: these requests get the normal redirect, but no click is handed to the buffer.
  describe("click filtering", () => {
    const BROWSER_UA = "Mozilla/5.0";
    const DESTINATION = "https://example.com/filtered";
    let record: ReturnType<typeof vi.fn<(event: ClickEvent) => void>>;
    let recordingApp: ReturnType<typeof createApp>;
    let link: { id: string; code: string };

    beforeEach(async () => {
      record = vi.fn<(event: ClickEvent) => void>();
      recordingApp = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: { record } });
      link = await createLink({ url: DESTINATION });
    });

    // Headers to send; a missing User-Agent means none is set (supertest sends none by default).
    it.each<[string, Record<string, string>]>([
      ["Sec-Purpose: prefetch", { "User-Agent": BROWSER_UA, "Sec-Purpose": "prefetch" }],
      ["Purpose: prefetch", { "User-Agent": BROWSER_UA, Purpose: "prefetch" }],
      ["a missing User-Agent", {}],
      ["an empty User-Agent", { "User-Agent": "" }],
      ["the bot User-Agent curl/8.7.1", { "User-Agent": "curl/8.7.1" }],
    ])("redirects %s with 302 but records no click", async (_label, headers) => {
      const res = await request(recordingApp).get(`/${link.code}`).set(headers);

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(DESTINATION);
      expect(record).not.toHaveBeenCalled();
    });

    // Regression for D8 (T12).
    it("still records no click for HEAD", async () => {
      const res = await request(recordingApp).head(`/${link.code}`).set("User-Agent", BROWSER_UA);

      expect(res.status).toBe(302);
      expect(record).not.toHaveBeenCalled();
    });

    it("records one click for a GET from a browser User-Agent", async () => {
      const res = await request(recordingApp).get(`/${link.code}`).set("User-Agent", BROWSER_UA);

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(DESTINATION);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record.mock.calls[0]?.[0]).toMatchObject({ linkId: link.id, userAgent: BROWSER_UA });
    });
  });
});
