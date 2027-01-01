import express from "express";
import { readFileSync } from "node:fs";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createApp, errorHandler } from "./app.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { API_PREFIX, RESERVED_SEGMENTS } from "./routes/reserved-paths.js";
import { createRouteRegistry } from "./routes/route-registry.js";

// The app needs auth settings; these routes never use them. A fixed, obviously fake key.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};

// Link settings for createApp; these tests never create links.
const TEST_LINKS = { publicBaseUrl: "http://localhost:5050", createLimitPerMinute: 30 };
const TEST_CLICKS = { record: () => {} };

describe("SnapURL-AI API", () => {
  // These routes never use the database; the fake only satisfies createApp's deps.
  const queryRaw = vi.fn();
  const app = createApp({ prisma: { $queryRaw: queryRaw } as unknown as PrismaClient, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS });

  it("does not query the database while building the app", () => {
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("GET /api/health returns 200 with status ok", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: "Route not found: GET /api/does-not-exist",
    });
  });

  it("returns a JSON 400 for malformed JSON bodies", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{not valid json");

    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty("error");
  });

  it("never echoes the request body when JSON is malformed", async () => {
    // Node's JSON.parse messages can quote the input, which may hold a password.
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      // An unquoted value: Node's message quotes it ('..."password":S3cretPw}"').
      .send('{"email":"a@b.co","password":S3cretPw}');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Malformed JSON request body" });
    expect(res.text).not.toContain("S3cretPw");
  });

  it("rejects bodies over the 100 KB limit with a fixed 413 message", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ padding: "x".repeat(110 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: "Payload Too Large" });
  });
});

describe("top-level routes", () => {
  const fakePrisma = { $queryRaw: vi.fn() } as unknown as PrismaClient;

  // Every top-level path the app claims is reserved, so no short code or alias
  // can be created at it, and no short link can hide one of these routes.
  it("mounts only reserved segments, with /api exactly once", () => {
    const registry = createRouteRegistry();
    createApp({ prisma: fakePrisma, auth: TEST_AUTH, links: TEST_LINKS, routeRegistry: registry, clickBuffer: TEST_CLICKS });

    const mounted = registry.mountedSegments();
    expect(mounted.filter((segment) => segment === API_PREFIX)).toHaveLength(1);
    for (const segment of mounted) expect(RESERVED_SEGMENTS.has(segment), segment).toBe(true);
  });

  it("throws at startup if something else is already mounted at /api", () => {
    const registry = createRouteRegistry();
    registry.mount(express(), API_PREFIX, (_req, _res, next) => next());

    expect(() => createApp({ prisma: fakePrisma, auth: TEST_AUTH, links: TEST_LINKS, routeRegistry: registry, clickBuffer: TEST_CLICKS })).toThrow(
      '"/api" mounted twice',
    );
  });

  it("serves the API subrouters under /api (auth answers 401, not a 404)", async () => {
    const res = await request(createApp({ prisma: fakePrisma, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS })).get("/api/auth/me");

    expect(res.status).toBe(401);
  });

  it("still applies the CSRF guard to every unsafe /api request", async () => {
    const app = createApp({ prisma: fakePrisma, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS });

    for (const path of ["/api/auth/logout", "/api/not-a-route"]) {
      const res = await request(app).post(path).set("Origin", "https://evil.example");
      expect(res.status, path).toBe(403);
    }
  });

  // A convention check on the source, independent of Express internals: a
  // literal top-level path in app.ts would bypass the registry.
  it("app.ts mounts no literal top-level path outside the registry", () => {
    const source = readFileSync(new URL("./app.ts", import.meta.url), "utf8");

    expect(source).not.toMatch(/app\.(use|all|get|post|put|patch|delete|head|options|route)\(\s*["'`]\//);
  });
});

describe("errorHandler", () => {
  // A minimal app whose only route fails with the given error.
  const appThrowing = (error: unknown) => {
    const failing = express();
    failing.get("/boom", () => {
      throw error;
    });
    failing.use(errorHandler);
    return failing;
  };

  let consoleError: MockInstance<typeof console.error>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    consoleError.mockRestore();
  });

  const loggedText = () => consoleError.mock.calls.flat().map(String).join("\n");

  it("returns a generic 500 and logs only the error name", async () => {
    const res = await request(appThrowing(new Error("row: password_hash=S3cretPw"))).get("/boom");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal server error" });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith("Unhandled error (Error)");
    expect(loggedText()).not.toContain("S3cretPw");
    expect(res.text).not.toContain("S3cretPw");
  });

  it("logs a database error's name and plain code, never its message or data", async () => {
    // Shaped like a Prisma error: the message embeds the failing row.
    const prismaLike = Object.assign(new Error('Unique constraint failed: {"password_hash":"S3cretPw"}'), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { target: ["email"], row: { password_hash: "S3cretPw" } },
    });
    const res = await request(appThrowing(prismaLike)).get("/boom");

    expect(res.status).toBe(500);
    expect(consoleError).toHaveBeenCalledWith("Unhandled error (PrismaClientKnownRequestError: P2002)");
    expect(loggedText()).not.toContain("S3cretPw");
  });

  it("never logs a forged error name (password, newlines or a very long value)", async () => {
    const forgedNames = [
      "password=S3cretPw",
      "Error\nINFO forged log line S3cretPw",
      `${"A".repeat(10_000)}S3cretPw`,
    ];
    for (const name of forgedNames) {
      const forged = Object.assign(new Error("x"), { name });
      const res = await request(appThrowing(forged)).get("/boom");
      expect(res.status).toBe(500);
      expect(res.text).not.toContain("S3cretPw");
    }

    expect(consoleError).toHaveBeenCalledTimes(3);
    for (const call of consoleError.mock.calls) {
      expect(call).toEqual(["Unhandled error (UnlistedError)"]);
    }
    expect(loggedText()).not.toContain("S3cretPw");
    expect(loggedText()).not.toContain("forged");
    expect(loggedText()).not.toContain("AAAA");
  });

  it("handles thrown non-Error values without leaking them", async () => {
    const res = await request(appThrowing("S3cretPw")).get("/boom");

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal server error" });
    expect(consoleError).toHaveBeenCalledWith("Unhandled error (unknown error)");
    expect(loggedText()).not.toContain("S3cretPw");
  });

  it("returns a fixed message for client errors instead of the error's own message", async () => {
    const clientError = Object.assign(new Error("bad input S3cretPw"), { status: 400 });
    const res = await request(appThrowing(clientError)).get("/boom");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Bad Request" });
    expect(res.text).not.toContain("S3cretPw");
    expect(consoleError).not.toHaveBeenCalled();
  });
});
