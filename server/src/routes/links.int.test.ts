import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-links-routes-key-0123456789abcdefg"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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
    app = createApp({ prisma, auth: AUTH, links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 } });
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
    expect(Object.keys(res.body).sort()).toEqual(["code", "createdAt", "expiresAt", "id", "originalUrl", "shortUrl"]);
    expect(res.body.code).toMatch(/^[0-9a-z]{7}$/);
    expect(res.body.shortUrl).toBe(`${PUBLIC_BASE_URL}/${res.body.code}`);
    // Stored and returned exactly as submitted.
    expect(res.body.originalUrl).toBe("https://Example.com/Page?x=1");
    expect(res.body.expiresAt).toBeNull();
    expect(res.body.createdAt).toMatch(ISO_TIMESTAMP);

    const stored = await prisma.link.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(stored).toMatchObject({ userId, shortCode: res.body.code, originalUrl: "https://Example.com/Page?x=1" });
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
    app = createApp({ prisma, auth: AUTH, links: LINKS });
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
    const restarted = createApp({ prisma, auth: AUTH, links: LINKS });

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
