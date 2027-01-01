import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import { createClickBuffer, insertClicks, type BufferedClick, type ClickEvent } from "../clicks/click-buffer.js";
import { createPrismaClient } from "../db/create-prisma.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { uuidv7 } from "../lib/uuidv7.js";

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

// The buffer's insert must behave exactly like the Prisma createMany it replaced,
// so every test runs against both: createMany is the reference.
const INSERTERS: [string, (prisma: PrismaClient, batch: BufferedClick[]) => Promise<number>][] = [
  [
    "createMany (reference)",
    async (prisma, batch) => (await prisma.click.createMany({ data: batch, skipDuplicates: true })).count,
  ],
  ["insertClicks", (prisma, batch) => insertClicks(prisma, batch)],
];

describe.each(INSERTERS)("click batch insert: %s (real snapurl_test database)", (_name, insert) => {
  let prisma: PrismaClient;
  let linkId: string;
  let otherLinkId: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    const user = await prisma.user.create({ data: { email: "clicks@example.com", passwordHash: "not-a-real-hash" } });
    const newLink = (shortCode: string) =>
      prisma.link.create({ data: { userId: user.id, shortCode, originalUrl: "https://example.com/" } });
    linkId = (await newLink("clicks1")).id;
    otherLinkId = (await newLink("clicks2")).id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const click = (overrides: Partial<BufferedClick> = {}): BufferedClick => ({
    id: uuidv7(),
    linkId,
    clickedAt: new Date("2026-03-01T10:20:30.123Z"),
    referrer: "https://news.example",
    userAgent: "Mozilla/5.0",
    country: null,
    ...overrides,
  });
  const byId = (a: BufferedClick, b: BufferedClick) => a.id.localeCompare(b.id);
  const stored = async () => (await prisma.click.findMany()).sort(byId);

  it("writes 500 clicks with every field in its own row, and returns 500", async () => {
    const batch = Array.from({ length: 500 }, (_, i) =>
      click({
        linkId: i % 3 === 0 ? otherLinkId : linkId,
        clickedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_007),
        referrer: i % 4 === 0 ? null : `https://site-${i}.example`,
        userAgent: i % 5 === 0 ? null : `Agent/${i}`,
        country: i % 2 === 0 ? "IN" : null,
      }),
    );

    expect(await insert(prisma, batch)).toBe(500);

    expect(await stored()).toEqual([...batch].sort(byId));
  });

  it("stores null referrers and User-Agents as NULL, even when a whole batch is null", async () => {
    const batch = [click({ referrer: null, userAgent: null }), click({ referrer: null, userAgent: null })];

    expect(await insert(prisma, batch)).toBe(2);

    expect(await prisma.click.count({ where: { referrer: null, userAgent: null, country: null } })).toBe(2);
  });

  // Characters with a meaning in SQL or in PostgreSQL's array syntax.
  it.each(["NULL", "null", "", " ", '{a,"b"}', "a,b", "back\\slash", `it's "quoted"`, "'); DROP TABLE clicks; --", "$1", "é😀", "tab\tline\n"])(
    "stores %j as plain text",
    async (text) => {
      const batch = [click({ referrer: text, userAgent: text }), click({ referrer: null, userAgent: text })].sort(byId);

      expect(await insert(prisma, batch)).toBe(2);

      expect(await stored()).toEqual(batch);
    },
  );

  it("keeps timestamps to the millisecond, in UTC", async () => {
    const times = ["1970-01-01T00:00:00.001Z", "2026-03-29T01:00:00.999Z", "2026-12-31T23:59:59.999Z", "2028-02-29T12:00:00.000Z"];

    await insert(prisma, times.map((time) => click({ clickedAt: new Date(time) })));

    const rows = await prisma.$queryRaw<{ time: string }[]>`
      SELECT to_char(clicked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS time FROM clicks ORDER BY clicked_at`;
    expect(rows.map((row) => row.time)).toEqual(times.map((time) => time.replace("Z", "000")));
  });

  it("skips ids that are already stored, keeps the stored row, and counts only new rows", async () => {
    const first = click({ userAgent: "original" });
    expect(await insert(prisma, [first])).toBe(1);
    const second = click();

    expect(await insert(prisma, [{ ...first, userAgent: "changed" }, second])).toBe(1);
    expect(await insert(prisma, [first, second])).toBe(0);

    expect(await stored()).toEqual([first, second].sort(byId));
  });

  it("keeps the first of two clicks with the same id in one batch", async () => {
    const first = click({ userAgent: "first" });

    expect(await insert(prisma, [first, { ...first, userAgent: "second" }])).toBe(1);

    expect(await stored()).toEqual([first]);
  });

  it("fails with P2003 and writes nothing when one link was deleted", async () => {
    await prisma.link.delete({ where: { id: otherLinkId } });

    await expect(insert(prisma, [click(), click({ linkId: otherLinkId }), click()])).rejects.toMatchObject({
      name: "PrismaClientKnownRequestError",
      code: "P2003",
    });

    expect(await prisma.click.count()).toBe(0);
  });

  it("fails with another error, and writes nothing, when a value is too long for its column", async () => {
    const error: unknown = await insert(prisma, [click(), click({ userAgent: "x".repeat(513) })]).catch((e: unknown) => e);

    expect(error).toMatchObject({ name: "PrismaClientKnownRequestError" });
    expect(error).not.toMatchObject({ code: "P2003" });
    expect(await prisma.click.count()).toBe(0);
  });

  // The whole buffer over the same database: the deleted link's clicks go, the rest are written.
  it("the buffer drops only the deleted link's clicks and writes the rest on the next flush", async () => {
    const log = vi.fn();
    const buffer = createClickBuffer({ prisma, maxHeld: 100, flushIntervalMs: 60_000, maxBatch: 100, maxAttempts: 1, log });
    for (const id of [linkId, otherLinkId, linkId]) buffer.record(click({ linkId: id }));
    await prisma.link.delete({ where: { id: otherLinkId } });

    await buffer.flush();
    await buffer.flush();

    expect(buffer.stats()).toMatchObject({ written: 2, droppedMissingLink: 1, droppedAfterRetries: 0, held: 0 });
    expect(await prisma.click.count({ where: { linkId } })).toBe(2);
    expect(log.mock.calls).toEqual([
      ["Click buffer: dropped 1 clicks for deleted links (PrismaClientKnownRequestError: P2003)"],
    ]);
  });
});

// Real errors, so a change in Prisma's error shape fails here. Each batch is still
// retried once and then dropped; only the log line says what went wrong.
describe("click buffer diagnostics for failed inserts", () => {
  async function dropLog(prisma: PrismaClient, userAgent: string): Promise<unknown[][]> {
    const log = vi.fn();
    const buffer = createClickBuffer({ prisma, maxHeld: 100, flushIntervalMs: 60_000, maxBatch: 100, maxAttempts: 2, log });
    buffer.record({ linkId: uuidv7(), clickedAt: new Date(), referrer: null, userAgent, country: null });

    await buffer.flush();
    expect(buffer.stats()).toMatchObject({ held: 1, droppedAfterRetries: 0 });
    expect(log).not.toHaveBeenCalled();
    await buffer.flush();

    expect(buffer.stats()).toMatchObject({ held: 0, droppedAfterRetries: 1, written: 0 });
    await prisma.$disconnect();
    return log.mock.calls;
  }

  it("names an unreachable database", async () => {
    // Nothing listens on port 1, so the connection is refused.
    const unreachable = createPrismaClient("postgresql://nobody:nothing@127.0.0.1:1/none");

    expect(await dropLog(unreachable, "Mozilla/5.0")).toEqual([
      ["Click buffer: dropped 1 clicks after 2 failed attempts (PrismaClientKnownRequestError: P2010, DatabaseNotReachable)"],
    ]);
  });

  it("names a rejected value with its SQLSTATE, without the value", async () => {
    expect(await dropLog(await getTestPrisma(), "x".repeat(513))).toEqual([
      ["Click buffer: dropped 1 clicks after 2 failed attempts (PrismaClientKnownRequestError: P2010, LengthMismatch 22001)"],
    ]);
  });
});
