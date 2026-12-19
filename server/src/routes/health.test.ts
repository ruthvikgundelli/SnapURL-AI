import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { PrismaClient } from "../generated/prisma/client.js";

// The app needs auth settings; these routes never use them. A fixed, obviously fake key.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};

// Link settings for createApp; these tests never create links.
const TEST_LINKS = { publicBaseUrl: "http://localhost:5050", createLimitPerMinute: 30 };
const TEST_CLICKS = { record: () => {} };

const SECRET = "S3cretPw";

// A stand-in for Prisma: only `$queryRaw` is used by the health check.
function fakePrisma(queryRaw: ReturnType<typeof vi.fn>): PrismaClient {
  return { $queryRaw: queryRaw } as unknown as PrismaClient;
}

// Everything passed to console.error, flattened to text (Errors include their message).
function loggedText(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.flat().map(String).join("\n");
}

describe("health endpoints", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /api/health/db returns 200 when the database answers", async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ "?column?": 1 }]);
    const app = createApp({ auth: TEST_AUTH, links: TEST_LINKS, prisma: fakePrisma(queryRaw), clickBuffer: TEST_CLICKS });

    const res = await request(app).get("/api/health/db");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "ok" });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("GET /api/health/db returns 503 without leaking the connection URL", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = Object.assign(
      new Error(`connect ECONNREFUSED postgresql://u:${SECRET}@h/db`),
      { code: "ECONNREFUSED" },
    );
    const app = createApp({ auth: TEST_AUTH, links: TEST_LINKS, prisma: fakePrisma(vi.fn().mockRejectedValue(failure)), clickBuffer: TEST_CLICKS });

    const res = await request(app).get("/api/health/db");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "error", database: "unreachable" });
    expect(res.text).not.toContain(SECRET);
    expect(loggedText(consoleError)).toContain("Database health check failed");
    expect(loggedText(consoleError)).toContain("ECONNREFUSED");
    expect(loggedText(consoleError)).not.toContain(SECRET);
  });

  it("does not log an error code that is not a plain code", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = Object.assign(new Error("boom"), {
      code: `postgresql://u:${SECRET}@h/db`,
    });
    const app = createApp({ auth: TEST_AUTH, links: TEST_LINKS, prisma: fakePrisma(vi.fn().mockRejectedValue(failure)), clickBuffer: TEST_CLICKS });

    const res = await request(app).get("/api/health/db");

    expect(res.status).toBe(503);
    expect(loggedText(consoleError)).not.toContain(SECRET);
  });

  it("GET /api/health returns exactly {status: ok} and never touches the database", async () => {
    const queryRaw = vi.fn();
    const app = createApp({ auth: TEST_AUTH, links: TEST_LINKS, prisma: fakePrisma(queryRaw), clickBuffer: TEST_CLICKS });

    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
