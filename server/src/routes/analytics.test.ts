import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TIME_ZONE_RULE } from "../analytics/analytics-query.js";
import { createApp } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

// A fixed, obviously fake signing key: never a real secret.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-analytics-unit-key-0123456789abcdef"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};
const TEST_LINKS = { publicBaseUrl: "https://snap.example", createLimitPerMinute: 30 };
const USER_ID = "00000000-0000-7000-8000-0000000000aa";
const LINK_ID = "00000000-0000-7000-8000-0000000000bb";

// What the pg driver adapter raises for a failed raw query: Prisma's P2010 with
// the PostgreSQL SQLSTATE inside.
function rawQueryError(sqlState: string) {
  return new Prisma.PrismaClientKnownRequestError("Raw query failed", {
    code: "P2010",
    clientVersion: "test",
    meta: { driverAdapterError: { cause: { originalCode: sqlState } } },
  });
}

// A stand-in for Prisma: the session lookup, the ownership lookup, and every
// raw query (the first one, the period, is where the zone is checked).
function fakePrisma(queryRaw: ReturnType<typeof vi.fn>): PrismaClient {
  return {
    user: { findUnique: vi.fn().mockResolvedValue({ id: USER_ID, email: "a@example.com", name: null, createdAt: new Date(), tokenVersion: 0 }) },
    link: { findFirst: vi.fn().mockResolvedValue({ id: LINK_ID, userId: USER_ID, shortCode: "spring", originalUrl: "https://spring.example/", expiresAt: null, createdAt: new Date() }) },
    $queryRaw: queryRaw,
  } as unknown as PrismaClient;
}

// The link report and the account report (A6) share the zone handling.
describe.each([
  ["/api/analytics/links/:id", `/api/analytics/links/${LINK_ID}`],
  ["/api/analytics", "/api/analytics"],
])("GET %s (fake Prisma)", (_route, path) => {
  let cookie: string;

  beforeEach(async () => {
    cookie = `${SESSION_COOKIE_NAME}=${await signSessionToken(TEST_AUTH, { userId: USER_ID, tokenVersion: 0 })}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const get = (queryRaw: ReturnType<typeof vi.fn>) =>
    request(createApp({ prisma: fakePrisma(queryRaw), auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: { record: () => {} } }))
      .get(`${path}?timeZone=Europe/Paris`)
      .set("Cookie", cookie);

  // Node and PostgreSQL ship their own zone lists, so a name can pass the
  // format check and still be refused by the database, whatever versions run.
  it("answers 400 when PostgreSQL refuses a zone Node accepted (22023)", async () => {
    const res = await get(vi.fn().mockRejectedValue(rawQueryError("22023")));

    expect(res.status).toBe(400);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ error: "Invalid query parameters", issues: [{ path: "timeZone", message: TIME_ZONE_RULE }] });
    expect(JSON.stringify(res.body)).not.toContain("Paris");
  });

  it("answers 500 for any other database error, such as the 5-second limit (57014)", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await get(vi.fn().mockRejectedValue(rawQueryError("57014")));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal server error" });
    expect(consoleError).toHaveBeenCalledTimes(1);
  });
});
