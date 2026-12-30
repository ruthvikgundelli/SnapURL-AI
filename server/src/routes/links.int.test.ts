import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-links-routes-key-0123456789abcdefg"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TEST_CLICKS = { record: () => {} };

// A user with a valid session cookie, created directly rather than through
// /api/auth/register, which is already tested and runs a slow password hash.
async function sessionCookieFor(prisma: PrismaClient, email: string): Promise<{ userId: string; cookie: string }> {
  const user = await prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });
  const token = await signSessionToken(AUTH, { userId: user.id, tokenVersion: 0 });
  return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

describe("POST /api/links (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let userId: string;
  let cookie: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  // A limit high enough that these tests never reach it; the limit itself is
  // tested in the block below.
  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 }, clickBuffer: TEST_CLICKS });
    ({ userId, cookie } = await sessionCookieFor(prisma, "alice@example.com"));
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // A logged-in request from our frontend, unless a test changes that.
  const createLinkRequest = (body: unknown, options: { cookie?: string | null; origin?: string } = {}) => {
    const req = request(app)
      .post("/api/links")
      .set("Origin", options.origin ?? APP_ORIGIN);
    const sessionCookie = options.cookie === undefined ? cookie : options.cookie;
    return (sessionCookie === null ? req : req.set("Cookie", sessionCookie)).send(body as object);
  };

  it("returns 201 with the link's public fields and stores it for the caller", async () => {
    const res = await createLinkRequest({ url: "https://Example.com/Page?x=1" });

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(["code", "createdAt", "expiresAt", "id", "originalUrl", "profileTitle", "shortUrl"]);
    expect(res.body.code).toMatch(/^[0-9a-z]{7}$/);
    expect(res.body.shortUrl).toBe(`${PUBLIC_BASE_URL}/${res.body.code}`);
    // Stored and returned exactly as submitted.
    expect(res.body.originalUrl).toBe("https://Example.com/Page?x=1");
    expect(res.body.expiresAt).toBeNull();
    expect(res.body.createdAt).toMatch(ISO_TIMESTAMP);

    const stored = await prisma.link.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(stored).toMatchObject({ userId, shortCode: res.body.code, originalUrl: "https://Example.com/Page?x=1" });
  });

  // S1: the expiry is stored as an instant and returned; it does not hide the link from the list.
  it("stores and returns expiresAt, and lists the link", async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const res = await createLinkRequest({ url: "https://example.com/soon", expiresAt });

    expect(res.status).toBe(201);
    expect(res.body.expiresAt).toBe(expiresAt);
    const stored = await prisma.link.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(stored.expiresAt?.toISOString()).toBe(expiresAt);

    const list = await request(app).get("/api/links").set("Cookie", cookie);
    expect(list.body.links.map((link: { id: string }) => link.id)).toEqual([res.body.id]);
  });

  it("creates a link at a custom alias, stored lowercase", async () => {
    const res = await createLinkRequest({ url: "https://example.com/", alias: "Spring-Sale" });

    expect(res.status).toBe(201);
    expect(res.body.code).toBe("spring-sale");
    expect(res.body.shortUrl).toBe(`${PUBLIC_BASE_URL}/spring-sale`);
    expect(await prisma.link.count({ where: { shortCode: "spring-sale", userId } })).toBe(1);
  });

  it("returns 409 when the alias is already taken, in any letter case", async () => {
    await createLinkRequest({ url: "https://example.com/", alias: "spring-sale" });
    const res = await createLinkRequest({ url: "https://example.org/", alias: "SPRING-SALE" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "This alias is already taken" });
    expect(await prisma.link.count()).toBe(1);
  });

  it("returns 400 for a reserved alias such as api", async () => {
    const res = await createLinkRequest({ url: "https://example.com/", alias: "api" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid request body",
      issues: [{ path: "alias", message: "This alias is reserved" }],
    });
    expect(await prisma.link.count()).toBe(0);
  });

  it("returns 400 with every issue for an invalid body, without echoing it", async () => {
    const res = await createLinkRequest({ url: "javascript:steal()", alias: "a" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    const paths = new Set(res.body.issues.map((issue: { path: string }) => issue.path));
    expect(paths).toEqual(new Set(["alias", "url"]));
    expect(res.text).not.toContain("steal");
    expect(await prisma.link.count()).toBe(0);
  });

  it("returns 400 for a URL on SnapURL's own host, on any port", async () => {
    for (const url of [`${PUBLIC_BASE_URL}/abc1234`, "https://snap.example:8443/abc1234"]) {
      const res = await createLinkRequest({ url });
      expect(res.status, url).toBe(400);
      expect(res.body.issues).toEqual([{ path: "url", message: "URL cannot point to SnapURL itself" }]);
    }
    expect(await prisma.link.count()).toBe(0);
  });

  it("returns 401 without a session, even for an invalid body, and creates nothing", async () => {
    for (const body of [{ url: "https://example.com/" }, { url: "javascript:steal()" }]) {
      const res = await createLinkRequest(body, { cookie: null });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "Authentication required" });
    }
    expect(await prisma.link.count()).toBe(0);
  });

  it("returns 403 for a foreign Origin, even with a valid session, and creates nothing", async () => {
    const res = await createLinkRequest({ url: "https://example.com/" }, { origin: "https://evil.example" });

    expect(res.status).toBe(403);
    expect(await prisma.link.count()).toBe(0);
  });
});

describe("POST /api/links rate limit (limit 2 through deps)", () => {
  const LINKS = { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 2 };
  const TOO_MANY = { error: "Too many requests, please try again later" };
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let cookie: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  // A new app per test, so every test starts with empty rate-limit counts.
  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: TEST_CLICKS });
    ({ cookie } = await sessionCookieFor(prisma, "alice@example.com"));
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const create = (
    body: unknown = { url: "https://example.com/" },
    options: { app?: ReturnType<typeof createApp>; cookie?: string | null } = {},
  ) => {
    const req = request(options.app ?? app)
      .post("/api/links")
      .set("Origin", APP_ORIGIN);
    const sessionCookie = options.cookie === undefined ? cookie : options.cookie;
    return (sessionCookie === null ? req : req.set("Cookie", sessionCookie)).send(body as object);
  };

  // Two creates are allowed; the third must be refused.
  async function useUpLimit(options: { app?: ReturnType<typeof createApp>; cookie?: string } = {}) {
    expect((await create(undefined, options)).status).toBe(201);
    expect((await create(undefined, options)).status).toBe(201);
    const refused = await create(undefined, options);
    expect(refused.status).toBe(429);
    return refused;
  }

  it("refuses the 3rd create in a minute with 429 and Retry-After, and stores nothing more", async () => {
    const refused = await useUpLimit();

    expect(refused.body).toEqual(TOO_MANY);
    const retryAfter = Number(refused.headers["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(await prisma.link.count()).toBe(2);
  });

  it("counts per user: a second user is unaffected", async () => {
    await useUpLimit();
    const bob = await sessionCookieFor(prisma, "bob@example.com");

    const res = await create(undefined, { cookie: bob.cookie });

    expect(res.status).toBe(201);
  });

  // Counts live in the app's memory, so a restart (a new app) starts a new window.
  it("starts with fresh counts in a new app", async () => {
    await useUpLimit();
    const restarted = createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: TEST_CLICKS });

    expect((await create(undefined, { app: restarted })).status).toBe(201);
  });

  it("counts requests before validating the body", async () => {
    expect((await create({ url: "javascript:steal()" })).status).toBe(400);
    expect((await create({})).status).toBe(400);

    const res = await create();

    expect(res.status).toBe(429);
    expect(await prisma.link.count()).toBe(0);
  });

  it("checks the session first: requests without one get 401 and are not counted", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await create(undefined, { cookie: null });
      expect(res.status).toBe(401);
    }

    expect((await create()).status).toBe(201);
  });
});

describe("GET /api/links (cursor pagination)", () => {
  const BASE_TIME = Date.parse("2026-12-16T10:00:00.000Z");
  const LINK_FIELDS = ["code", "createdAt", "expiresAt", "id", "originalUrl", "profileTitle", "shortUrl"];
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: { userId: string; cookie: string };
  let bob: { userId: string; cookie: string };

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 }, clickBuffer: TEST_CLICKS });
    alice = await sessionCookieFor(prisma, "alice@example.com");
    bob = await sessionCookieFor(prisma, "bob@example.com");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // A valid UUIDv7-shaped id whose order is known: the owner tag ("aa" or "bb")
  // comes first in the last group, then n, so ids compare by (owner, n).
  const idFor = (owner: "aa" | "bb", n: number) =>
    `0190d6f6-0000-7000-8000-${owner}${n.toString(16).padStart(10, "0")}`;

  // Inserts links with explicit ids and timestamps, so the expected order is fixed.
  async function seed(userId: string, owner: "aa" | "bb", rows: { n: number; ms: number }[]) {
    await prisma.link.createMany({
      data: rows.map(({ n, ms }) => ({
        id: idFor(owner, n),
        userId,
        shortCode: `t6-${owner}-${n}`,
        originalUrl: `https://example.com/${owner}/${n}`,
        createdAt: new Date(BASE_TIME + ms),
      })),
    });
  }

  // How a client (or an attacker) could build a cursor by hand.
  const forgeCursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  const list = (query: Record<string, string> = {}, cookie: string | null = alice.cookie) => {
    const req = request(app).get("/api/links").query(query);
    return cookie === null ? req : req.set("Cookie", cookie);
  };

  // Follows nextCursor until it is null, returning every page's ids.
  async function allPages(limit: number, cookie = alice.cookie): Promise<string[][]> {
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const res = await list(cursor === null ? { limit: String(limit) } : { limit: String(limit), cursor }, cookie);
      expect(res.status).toBe(200);
      pages.push(res.body.links.map((link: { id: string }) => link.id));
      cursor = res.body.nextCursor;
    } while (cursor !== null && pages.length < 50);
    return pages;
  }

  it("returns an empty first page when the user has no links", async () => {
    const res = await list();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ links: [], nextCursor: null });
  });

  it("pages 25 links as 20 then 5, newest first, with no duplicates or gaps", async () => {
    await seed(alice.userId, "aa", Array.from({ length: 25 }, (_, i) => ({ n: i, ms: i })));
    const newestFirst = Array.from({ length: 25 }, (_, i) => idFor("aa", 24 - i));

    const first = await list();
    expect(first.status).toBe(200);
    expect(first.body.links).toHaveLength(20);
    expect(typeof first.body.nextCursor).toBe("string");
    expect(Object.keys(first.body.links[0]).sort()).toEqual(LINK_FIELDS);
    expect(first.body.links[0]).toMatchObject({
      code: "t6-aa-24",
      shortUrl: `${PUBLIC_BASE_URL}/t6-aa-24`,
      originalUrl: "https://example.com/aa/24",
      expiresAt: null,
      createdAt: new Date(BASE_TIME + 24).toISOString(),
    });

    const second = await list({ cursor: first.body.nextCursor });
    expect(second.status).toBe(200);
    expect(second.body.links).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();

    const ids = [...first.body.links, ...second.body.links].map((link: { id: string }) => link.id);
    expect(ids).toEqual(newestFirst);
  });

  it("returns nextCursor null when the last page is exactly full", async () => {
    await seed(alice.userId, "aa", Array.from({ length: 4 }, (_, i) => ({ n: i, ms: i })));

    expect(await allPages(2)).toEqual([
      [idFor("aa", 3), idFor("aa", 2)],
      [idFor("aa", 1), idFor("aa", 0)],
    ]);
  });

  // Same-millisecond creates are possible; the id breaks the tie.
  it("splits links with identical createdAt correctly by id", async () => {
    await seed(alice.userId, "aa", [1, 2, 3, 4, 5].map((n) => ({ n, ms: 0 })));

    expect(await allPages(2)).toEqual([
      [idFor("aa", 5), idFor("aa", 4)],
      [idFor("aa", 3), idFor("aa", 2)],
      [idFor("aa", 1)],
    ]);
  });

  it("splits correctly where a page boundary falls inside a group of equal timestamps", async () => {
    // n:0 at 0 ms; n:1..3 share 1 ms; n:4 at 2 ms.
    await seed(alice.userId, "aa", [
      { n: 0, ms: 0 },
      { n: 1, ms: 1 },
      { n: 2, ms: 1 },
      { n: 3, ms: 1 },
      { n: 4, ms: 2 },
    ]);

    expect((await allPages(2)).flat()).toEqual([4, 3, 2, 1, 0].map((n) => idFor("aa", n)));
  });

  it("never returns another user's links", async () => {
    await seed(alice.userId, "aa", Array.from({ length: 3 }, (_, i) => ({ n: i, ms: i * 2 })));
    await seed(bob.userId, "bb", Array.from({ length: 3 }, (_, i) => ({ n: i, ms: i * 2 + 1 })));

    expect((await allPages(2)).flat()).toEqual([2, 1, 0].map((n) => idFor("aa", n)));
    expect((await allPages(2, bob.cookie)).flat()).toEqual([2, 1, 0].map((n) => idFor("bb", n)));
  });

  // Authorization comes from the session, never from the cursor: a cursor taken
  // from Bob's link only sets where Alice's own list starts.
  it("with a cursor built from another user's link, returns only the caller's older links", async () => {
    await seed(alice.userId, "aa", Array.from({ length: 10 }, (_, i) => ({ n: i, ms: i })));
    await seed(bob.userId, "bb", [{ n: 0, ms: 5 }]);
    const fromBob = forgeCursor({ createdAt: new Date(BASE_TIME + 5).toISOString(), id: idFor("bb", 0) });

    const res = await list({ cursor: fromBob });

    expect(res.status).toBe(200);
    // Bob's id sorts above Alice's at the same instant, so Alice's 5 ms link is included.
    expect(res.body.links.map((link: { id: string }) => link.id)).toEqual(
      [5, 4, 3, 2, 1, 0].map((n) => idFor("aa", n)),
    );
    expect(res.body.nextCursor).toBeNull();
  });

  it.each(["0", "101", "abc"])("returns 400 for limit=%s", async (limit) => {
    const res = await list({ limit });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid query parameters");
    expect(res.body.issues[0].path).toBe("limit");
  });

  it.each([
    ["garbage", "@@@not-a-cursor@@@"],
    ["non-JSON", Buffer.from("not json").toString("base64url")],
    ["a bad UUID", forgeCursor({ createdAt: "2026-12-16T10:00:00.000Z", id: "not-a-uuid" })],
    ["a bad date", forgeCursor({ createdAt: "2026-02-30T00:00:00.000Z", id: "0190d6f6-0000-7000-8000-0000000000aa" })],
  ])("returns 400 for a cursor with %s, without echoing it", async (_label, cursor) => {
    const res = await list({ cursor });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid query parameters",
      issues: [{ path: "cursor", message: "Invalid cursor" }],
    });
  });

  it("returns 401 without a session", async () => {
    const res = await list({}, null);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Authentication required" });
  });
});

describe("GET/PATCH/DELETE /api/links/:id", () => {
  const LINK_FIELDS = ["code", "createdAt", "expiresAt", "id", "originalUrl", "profileTitle", "shortUrl"];
  const NOT_FOUND = { error: "Link not found" };
  // Well-formed, but no link has it.
  const MISSING_ID = "0190d6f6-0000-7000-8000-00000000dead";
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: { userId: string; cookie: string };
  let bob: { userId: string; cookie: string };

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 }, clickBuffer: TEST_CLICKS });
    alice = await sessionCookieFor(prisma, "alice@example.com");
    bob = await sessionCookieFor(prisma, "bob@example.com");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Links are created through the real endpoint.
  async function createLink(body: { url: string; alias?: string }, cookie = alice.cookie) {
    const res = await request(app).post("/api/links").set("Origin", APP_ORIGIN).set("Cookie", cookie).send(body);
    expect(res.status).toBe(201);
    return res.body as { id: string; code: string; originalUrl: string; createdAt: string };
  }

  type Options = { cookie?: string | null; origin?: string };
  const withSession = (req: request.Test, options: Options) => {
    const cookie = options.cookie === undefined ? alice.cookie : options.cookie;
    return cookie === null ? req : req.set("Cookie", cookie);
  };
  const getLink = (id: string, options: Options = {}) => withSession(request(app).get(`/api/links/${id}`), options);
  const patchLink = (id: string, body: unknown, options: Options = {}) =>
    withSession(request(app).patch(`/api/links/${id}`).set("Origin", options.origin ?? APP_ORIGIN), options).send(
      body as object,
    );
  const deleteLink = (id: string, options: Options = {}) =>
    withSession(request(app).delete(`/api/links/${id}`).set("Origin", options.origin ?? APP_ORIGIN), options);

  const storedRow = (id: string) => prisma.link.findUnique({ where: { id } });

  it("GET returns the owner's link with the public fields", async () => {
    const created = await createLink({ url: "https://example.com/a", alias: "my-link" });

    const res = await getLink(created.id);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(LINK_FIELDS);
    expect(res.body).toEqual({
      id: created.id,
      code: "my-link",
      shortUrl: `${PUBLIC_BASE_URL}/my-link`,
      originalUrl: "https://example.com/a",
      expiresAt: null,
      profileTitle: null,
      createdAt: created.createdAt,
    });
  });

  it("PATCH changes only the URL and returns 200 with the updated link", async () => {
    const created = await createLink({ url: "https://example.com/old", alias: "my-link" });

    const res = await patchLink(created.id, { url: "  https://Example.org/New?x=1  " });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(LINK_FIELDS);
    expect(res.body).toMatchObject({
      id: created.id,
      code: "my-link",
      shortUrl: `${PUBLIC_BASE_URL}/my-link`,
      originalUrl: "https://Example.org/New?x=1",
      createdAt: created.createdAt,
    });
    expect((await getLink(created.id)).body.originalUrl).toBe("https://Example.org/New?x=1");
    expect(await storedRow(created.id)).toMatchObject({
      userId: alice.userId,
      shortCode: "my-link",
      originalUrl: "https://Example.org/New?x=1",
    });
  });

  it("DELETE returns 204 with no body, and the link is gone", async () => {
    const created = await createLink({ url: "https://example.com/a" });

    const res = await deleteLink(created.id);

    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    const after = await getLink(created.id);
    expect(after.status).toBe(404);
    expect(after.body).toEqual(NOT_FOUND);
    expect(await storedRow(created.id)).toBeNull();
  });

  // 404, not 403, so other users' links stay hidden (D4).
  it("returns 404 to another user for GET, PATCH and DELETE, and leaves the link unchanged", async () => {
    const created = await createLink({ url: "https://example.com/alice" });
    const before = await storedRow(created.id);
    const asBob = { cookie: bob.cookie };

    for (const [method, res] of [
      ["GET", await getLink(created.id, asBob)],
      ["PATCH", await patchLink(created.id, { url: "https://evil.example/" }, asBob)],
      ["DELETE", await deleteLink(created.id, asBob)],
    ] as const) {
      expect(res.status, method).toBe(404);
      expect(res.body, method).toEqual(NOT_FOUND);
    }
    expect(await storedRow(created.id)).toEqual(before);
  });

  it.each([
    ["a malformed id", "not-a-uuid"],
    ["a well-formed id that does not exist", MISSING_ID],
  ])("returns 404 for %s with all three methods", async (_label, id) => {
    for (const [method, res] of [
      ["GET", await getLink(id)],
      ["PATCH", await patchLink(id, { url: "https://example.com/" })],
      ["DELETE", await deleteLink(id)],
    ] as const) {
      expect(res.status, method).toBe(404);
      expect(res.body, method).toEqual(NOT_FOUND);
    }
  });

  it.each([
    ["alias", { url: "https://example.com/new", alias: "other" }],
    ["code", { url: "https://example.com/new", code: "abc1234" }],
  ])("PATCH with %s returns 400 and changes nothing", async (_label, body) => {
    const created = await createLink({ url: "https://example.com/old", alias: "my-link" });
    const before = await storedRow(created.id);

    const res = await patchLink(created.id, body);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(await storedRow(created.id)).toEqual(before);
  });

  it.each([
    ["a non-http URL", "javascript:alert(1)", "URL must start with http:// or https://"],
    ["SnapURL's own host", `${PUBLIC_BASE_URL}/abc1234`, "URL cannot point to SnapURL itself"],
  ])("PATCH with %s returns 400 and changes nothing", async (_label, url, message) => {
    const created = await createLink({ url: "https://example.com/old" });
    const before = await storedRow(created.id);

    const res = await patchLink(created.id, { url });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Invalid request body", issues: [{ path: "url", message }] });
    expect(await storedRow(created.id)).toEqual(before);
  });

  // Clicks go through the database's ON DELETE CASCADE, not application code.
  it("DELETE removes the link's clicks and leaves other links' clicks", async () => {
    const doomed = await createLink({ url: "https://example.com/doomed" });
    const kept = await createLink({ url: "https://example.com/kept" });
    await prisma.click.createMany({
      data: [{ linkId: doomed.id }, { linkId: doomed.id }, { linkId: doomed.id }, { linkId: kept.id }],
    });

    expect((await deleteLink(doomed.id)).status).toBe(204);

    expect(await prisma.click.count({ where: { linkId: doomed.id } })).toBe(0);
    expect(await prisma.click.count({ where: { linkId: kept.id } })).toBe(1);
  });

  // A documented consequence of M3: the code becomes free again.
  it("after DELETE, the same alias can be created again", async () => {
    const first = await createLink({ url: "https://example.com/first", alias: "spring-sale" });
    expect((await deleteLink(first.id)).status).toBe(204);

    const second = await createLink({ url: "https://example.com/second", alias: "spring-sale" });

    expect(second.code).toBe("spring-sale");
    expect(second.id).not.toBe(first.id);
  });

  it("returns 401 without a session for all three methods, and changes nothing", async () => {
    const created = await createLink({ url: "https://example.com/a" });
    const before = await storedRow(created.id);
    const anonymous = { cookie: null };

    for (const [method, res] of [
      ["GET", await getLink(created.id, anonymous)],
      ["PATCH", await patchLink(created.id, { url: "https://example.com/b" }, anonymous)],
      ["DELETE", await deleteLink(created.id, anonymous)],
    ] as const) {
      expect(res.status, method).toBe(401);
      expect(res.body, method).toEqual({ error: "Authentication required" });
    }
    expect(await storedRow(created.id)).toEqual(before);
  });

  it("returns 403 for PATCH and DELETE from a foreign Origin, and changes nothing", async () => {
    const created = await createLink({ url: "https://example.com/a" });
    const before = await storedRow(created.id);
    const foreign = { origin: "https://evil.example" };

    expect((await patchLink(created.id, { url: "https://example.com/b" }, foreign)).status).toBe(403);
    expect((await deleteLink(created.id, foreign)).status).toBe(403);
    expect(await storedRow(created.id)).toEqual(before);
  });
});

describe("PATCH /api/links/:id with profileTitle", () => {
  const LIMIT = 50;
  const FULL = { error: "Your profile already shows 50 links. Remove one before adding another." };
  const NOT_FOUND = { error: "Link not found" };
  const MISSING_ID = "0190d6f6-0000-7000-8000-00000000dead";
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: { userId: string; cookie: string };
  let bob: { userId: string; cookie: string };

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({ prisma, auth: AUTH, links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 }, clickBuffer: TEST_CLICKS });
    alice = await sessionCookieFor(prisma, "alice@example.com");
    bob = await sessionCookieFor(prisma, "bob@example.com");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Rows are written directly, because many tests need a nearly full profile.
  // Codes start with the owner's first letters, so two owners never clash.
  const addLinks = async (owner: { userId: string }, prefix: string, count: number, data: object = {}) =>
    (
      await prisma.link.createManyAndReturn({
        data: Array.from({ length: count }, (_, i) => ({
          userId: owner.userId,
          shortCode: `${prefix}-${i}`,
          originalUrl: `https://example.com/${prefix}/${i}`,
          ...data,
        })),
        select: { id: true },
      })
    ).map((link) => link.id);
  const addLink = async (owner: { userId: string }, prefix: string, data: object = {}) =>
    (await addLinks(owner, prefix, 1, data))[0]!;

  // .then() makes supertest send at once, so several calls really overlap.
  const patch = (id: string, body: object, cookie = alice.cookie) =>
    request(app).patch(`/api/links/${id}`).set("Origin", APP_ORIGIN).set("Cookie", cookie).send(body).then((res) => res);
  const stored = (id: string) => prisma.link.findUniqueOrThrow({ where: { id } });
  const shownBy = (owner: { userId: string }) =>
    prisma.link.count({ where: { userId: owner.userId, profileTitle: { not: null } } });

  it("shows, renames and hides a link, and changes nothing else", async () => {
    const id = await addLink(alice, "a");
    const before = await stored(id);

    for (const [sent, kept] of [["  My blog ", "My blog"], ["Our blog", "Our blog"], [null, null]] as const) {
      const res = await patch(id, { profileTitle: sent });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, originalUrl: before.originalUrl, profileTitle: kept });
      expect(await stored(id)).toEqual({ ...before, profileTitle: kept, updatedAt: expect.any(Date) });
    }
  });

  it("returns the title from GET /api/links/:id and the list", async () => {
    const id = await addLink(alice, "a", { profileTitle: "My blog" });
    const get = (path: string) => request(app).get(path).set("Cookie", alice.cookie);

    expect((await get(`/api/links/${id}`)).body.profileTitle).toBe("My blog");
    expect((await get("/api/links")).body.links[0].profileTitle).toBe("My blog");
  });

  it("keeps the title when only the URL changes, and changes both when both are sent", async () => {
    const id = await addLink(alice, "a", { profileTitle: "My blog" });

    expect((await patch(id, { url: "https://example.com/new" })).body.profileTitle).toBe("My blog");
    const res = await patch(id, { url: "https://example.com/newer", profileTitle: "New blog" });
    expect(res.body).toMatchObject({ originalUrl: "https://example.com/newer", profileTitle: "New blog" });
  });

  it.each([
    ["a line break", "secret\nvalue"],
    ["a NUL", "secret\u0000value"],
    ["only spaces", "   "],
    ["81 characters", "secret".padEnd(81, "x")],
    ["a number", 42],
  ])("returns 400 for %s, without repeating it, and changes nothing", async (_label, profileTitle) => {
    const id = await addLink(alice, "a", { profileTitle: "My blog" });
    const before = await stored(id);

    const res = await patch(id, { profileTitle });

    expect(res.status).toBe(400);
    expect(res.body.issues.map((issue: { path: string }) => issue.path)).toEqual(["profileTitle"]);
    expect(res.text).not.toContain("secret");
    expect(await stored(id)).toEqual(before);
  });

  it("returns 404 for another user's link or a missing one, even when the caller's profile is full", async () => {
    const bobs = await addLink(bob, "b", { profileTitle: "Bob's link" });
    const before = await stored(bobs);
    await addLinks(alice, "a", LIMIT, { profileTitle: "Shown" });

    for (const id of [bobs, MISSING_ID]) {
      for (const profileTitle of ["Stolen", null]) {
        const res = await patch(id, { profileTitle });
        expect(res.status).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
      }
    }
    expect(await stored(bobs)).toEqual(before);
  });

  it("does not show a new link that reuses the alias of a deleted one", async () => {
    const id = await addLink(alice, "a", { profileTitle: "My blog" });
    await request(app).delete(`/api/links/${id}`).set("Origin", APP_ORIGIN).set("Cookie", alice.cookie);

    const res = await request(app)
      .post("/api/links")
      .set("Origin", APP_ORIGIN)
      .set("Cookie", bob.cookie)
      .send({ url: "https://example.com/", alias: "a-0" });

    expect(res.status).toBe(201);
    expect(res.body.profileTitle).toBeNull();
  });

  // Short URLs come only from the configured origin, never from the request.
  it("ignores forged Host headers when building the short URL", async () => {
    const id = await addLink(alice, "a");
    const normal = await patch(id, { profileTitle: "My blog" });

    const forged = await request(app)
      .patch(`/api/links/${id}`)
      .set("Origin", APP_ORIGIN)
      .set("Cookie", alice.cookie)
      .set("Host", "evil.example")
      .set("X-Forwarded-Host", "evil.example")
      .send({ profileTitle: "My blog" });

    expect(forged.status).toBe(200);
    expect(forged.body).toEqual(normal.body);
    expect(forged.body.shortUrl).toBe(`${PUBLIC_BASE_URL}/a-0`);
    expect(forged.text + JSON.stringify(forged.headers)).not.toContain("evil.example");
  });

  describe("the limit of 50 links", () => {
    it("allows the 50th link and refuses the 51st with 409, changing nothing", async () => {
      await addLinks(alice, "a", LIMIT - 1, { profileTitle: "Shown" });
      const [last, extra] = (await addLinks(alice, "x", 2)) as [string, string];
      const before = await stored(extra);

      expect((await patch(last, { profileTitle: "Number 50" })).status).toBe(200);
      const res = await patch(extra, { profileTitle: "Number 51", url: "https://example.com/changed" });

      expect(res.status).toBe(409);
      expect(res.body).toEqual(FULL);
      expect(await stored(extra)).toEqual(before);
      expect(await shownBy(alice)).toBe(LIMIT);
    });

    it("still allows renaming, other changes and hiding when full, and hiding or deleting makes room", async () => {
      const [first, second] = (await addLinks(alice, "a", LIMIT, { profileTitle: "Shown" })) as [string, string];
      const [x, y] = (await addLinks(alice, "x", 2)) as [string, string];

      expect((await patch(first, { profileTitle: "Renamed" })).status).toBe(200);
      expect((await patch(x, { url: "https://example.com/changed" })).status).toBe(200);
      expect((await patch(first, { profileTitle: null })).status).toBe(200);
      expect((await patch(x, { profileTitle: "In its place" })).status).toBe(200);
      expect((await patch(y, { profileTitle: "Too many" })).status).toBe(409);
      await prisma.link.delete({ where: { id: second } });
      expect((await patch(y, { profileTitle: "Fits now" })).status).toBe(200);
      expect(await shownBy(alice)).toBe(LIMIT);
    });

    it("counts expired links, which can come back, but not hidden links or other users' links", async () => {
      await addLinks(bob, "b", LIMIT, { profileTitle: "Bob's" });
      await addLinks(alice, "h", 5);
      await addLinks(alice, "a", LIMIT - 1, { profileTitle: "Expired", expiresAt: new Date(0) });
      const [last, extra] = (await addLinks(alice, "x", 2)) as [string, string];

      expect((await patch(last, { profileTitle: "Number 50" })).status).toBe(200);
      expect((await patch(extra, { profileTitle: "Number 51" })).status).toBe(409);
    });
  });

  describe("simultaneous requests", () => {
    const statusCounts = (responses: { status: number }[]) => {
      const counts: Record<number, number> = {};
      for (const { status } of responses) counts[status] = (counts[status] ?? 0) + 1;
      return counts;
    };

    // How many connections wait for a lock now. Clearing the snapshot is needed
    // because PostgreSQL otherwise repeats the first answer within a transaction.
    const waitingForLocks = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
      const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return row?.waiting;
    };

    it.each([
      { shown: 49, sent: 10, expected: { 200: 1, 409: 9 } },
      { shown: 45, sent: 10, expected: { 200: 5, 409: 5 } },
      { shown: 40, sent: 30, expected: { 200: 10, 409: 20 } },
    ])("with $shown shown, $sent at once end at exactly 50", async ({ shown, sent, expected }) => {
      await addLinks(alice, "a", shown, { profileTitle: "Shown" });
      const ids = await addLinks(alice, "x", sent);

      // Holding the links' rows stops every request just before its write, so they
      // certainly overlap: without the lock, all of them have counted by then.
      let sending: ReturnType<typeof patch>[] = [];
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM links WHERE id = ANY(${ids}::uuid[]) FOR UPDATE`;
        sending = ids.map((id) => patch(id, { profileTitle: "Me too" }));
        await expect.poll(() => waitingForLocks(tx)).toBe(9); // the pool's other 9 connections
      });
      const responses = await Promise.all(sending);

      expect(statusCounts(responses)).toEqual(expected);
      expect(await shownBy(alice)).toBe(LIMIT);
      for (const res of responses.filter((r) => r.status === 409)) expect(res.body).toEqual(FULL);
    });

    it("counts one link once, however many requests show it", async () => {
      await addLinks(alice, "a", LIMIT - 1, { profileTitle: "Shown" });
      const id = await addLink(alice, "x");

      const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => patch(id, { profileTitle: `Name ${i}` })));

      expect(statusCounts(responses)).toEqual({ 200: 10 });
      expect(await shownBy(alice)).toBe(LIMIT);
    });

    // Holds the owner's row, as a title change in progress does.
    it("makes a second title change by the same user wait, and nothing else", async () => {
      const [a, b] = (await addLinks(alice, "a", 2)) as [string, string];
      const shown = await addLink(alice, "s", { profileTitle: "Shown" });
      const bobs = await addLink(bob, "b");
      let finished = false;
      let waiting: Promise<{ status: number }> | undefined;

      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${alice.userId}::uuid FOR NO KEY UPDATE`;
          waiting = patch(a, { profileTitle: "Waits" }).finally(() => (finished = true));
          await expect.poll(() => waitingForLocks(tx)).toBe(1);

          expect((await patch(b, { url: "https://example.com/changed" })).status).toBe(200);
          expect((await patch(shown, { profileTitle: null })).status).toBe(200);
          expect((await patch(bobs, { profileTitle: "Bob's" }, bob.cookie)).status).toBe(200);
          const created = await request(app)
            .post("/api/links")
            .set("Origin", APP_ORIGIN)
            .set("Cookie", alice.cookie)
            .send({ url: "https://example.com/created" });
          expect(created.status).toBe(201);
          expect(finished).toBe(false);
          expect((await stored(a)).profileTitle).toBeNull();
        },
        { timeout: 10_000 },
      );

      expect((await waiting)?.status).toBe(200);
      expect((await stored(a)).profileTitle).toBe("Waits");
    });

    it("does not wait for a link the same user is creating", async () => {
      const id = await addLink(alice, "a");

      await prisma.$transaction(async (tx) => {
        await tx.link.create({ data: { userId: alice.userId, shortCode: "creating", originalUrl: "https://example.com/" } });
        expect((await patch(id, { profileTitle: "My blog" })).status).toBe(200);
      });
    });
  });

  describe("the limit of 30 title changes per minute", () => {
    it("answers the 31st with 429 and Retry-After, and leaves other changes and other users alone", async () => {
      const id = await addLink(alice, "a");
      const bobs = await addLink(bob, "b");
      for (let i = 1; i <= 30; i++) {
        expect((await patch(id, { profileTitle: i % 3 === 0 ? null : `Name ${i}` })).status, `change ${i}`).toBe(200);
      }
      const before = await stored(id);

      for (const profileTitle of ["Name 31", null]) {
        const res = await patch(id, { profileTitle });
        expect(res.status).toBe(429);
        expect(res.body).toEqual({ error: "Too many requests, please try again later" });
        expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
        expect(Number(res.headers["retry-after"])).toBeLessThanOrEqual(60);
      }
      expect(await stored(id)).toEqual(before);

      expect((await patch(id, { url: "https://example.com/changed" })).status).toBe(200);
      expect((await patch(bobs, { profileTitle: "Bob's" }, bob.cookie)).status).toBe(200);
    });

    it("does not count requests that are refused as invalid, or changes without a title", async () => {
      const id = await addLink(alice, "a");
      for (let i = 0; i < 31; i++) {
        expect((await patch(id, { profileTitle: "" })).status).toBe(400);
        expect((await patch(id, { url: `https://example.com/${i}` })).status).toBe(200);
      }

      expect((await patch(id, { profileTitle: "My blog" })).status).toBe(200);
    });
  });
});
