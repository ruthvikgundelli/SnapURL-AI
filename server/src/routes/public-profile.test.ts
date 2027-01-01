import http from "node:http";
import type { AddressInfo } from "node:net";
import request, { type Response } from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
// A fixed, obviously fake signing key: never a real secret.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const NOT_FOUND = { error: "Profile not found" };
const TOO_MANY = { error: "Too many requests, please try again later" };

describe("GET /api/profiles/:username (fake Prisma)", () => {
  let findProfile: ReturnType<typeof vi.fn>;
  let findLinks: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createApp>;
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    findProfile = vi.fn(async ({ where }) =>
      where.username === "alice" ? { userId: "secret-user-id", username: "alice", displayName: "Alice", bio: null } : null,
    );
    findLinks = vi.fn(async () => [{ shortCode: "blog", originalUrl: "https://example.com/private?token=1", profileTitle: "My blog" }]);
    app = createApp({
      // Only these two queries exist, so any other one would be a 500.
      prisma: { profile: { findFirst: findProfile }, link: { findMany: findLinks } } as unknown as PrismaClient,
      auth: TEST_AUTH,
      links: { publicBaseUrl: "https://snap.example", createLimitPerMinute: 30 },
      clickBuffer: { record: () => {} },
    });
  });

  afterEach(() => {
    logged.mockRestore();
  });

  const get = (path: string) => request(app).get(`/api/profiles${path}`);
  // Everything a client can compare, except the time.
  const visible = ({ status, text, headers }: Response) => {
    const { date: _date, ...rest } = headers;
    return { status, text, headers: rest };
  };
  const expectHeaders = (res: Response) => {
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-robots-tag"]).toBe("noindex");
  };
  const expectFixedNotFound = async (res: Response) => {
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
    expectHeaders(res);
    expect(visible(res)).toEqual(visible(await get("/unknown")));
  };

  it("returns exactly the public fields", async () => {
    const res = await get("/alice");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      username: "alice",
      displayName: "Alice",
      bio: null,
      links: [{ title: "My blog", shortUrl: "https://snap.example/blog", destination: "example.com" }],
    });
    expectHeaders(res);
  });

  it("looks up uppercase ASCII in lowercase, and only public profiles", async () => {
    expect((await get("/ALICE")).status).toBe(200);

    expect(findProfile).toHaveBeenCalledTimes(1);
    expect(findProfile.mock.calls[0]![0].where).toEqual({ username: "alice", isPublic: true });
  });

  it("gives an unknown name the fixed 404", async () => {
    await expectFixedNotFound(await get("/missing"));
    expect(findLinks).not.toHaveBeenCalled();
  });

  it.each([
    // Express cannot decode these.
    "%zz", "%", "alice%", "%E0%A4%A", "%C0%AF", "%FF",
    // An encoded slash, NUL and line breaks.
    "a%2Fb", "alice%2F", "a%00b", "%00", "alice%00", "alice%0A", "alice%0D", "alice%0D%0A", "alice%E2%80%A8", "alice%E2%80%A9",
    // SQL.
    "alice'%20OR%201=1--", "alice';DROP%20TABLE%20profiles;--",
    // The Kelvin sign + "elvin", an accented letter, a full-width letter.
    "%E2%84%AAelvin", "%C3%A1lice", "%EF%BD%81lice",
    // Length, hyphens and other characters.
    "ab", "a".repeat(33), "a".repeat(5000), "-alice", "alice-", "%20alice", "alice%20", "al_ice", "alice.json",
  ])("gives the malformed name %s the fixed 404 without a lookup", async (name) => {
    const res = await get(`/${name}`);

    expect(findProfile).not.toHaveBeenCalled();
    await expectFixedNotFound(res);
  });

  it.each(["", "/", "/alice/x", "/alice/x/y", "//alice", "/alice//", "/%zz/x", "/alice/%zz"])(
    "gives the unmatched path /api/profiles%s the fixed 404, without repeating it",
    async (path) => {
      const res = await get(path);

      expect(findProfile).not.toHaveBeenCalled();
      await expectFixedNotFound(res);
    },
  );

  it.each(["post", "put", "patch", "delete", "options"] as const)("gives %s the fixed 404", async (method) => {
    const res = await request(app)[method]("/api/profiles/alice").set("Origin", APP_ORIGIN);

    expect(findProfile).not.toHaveBeenCalled();
    await expectFixedNotFound(res);
  });

  it("refuses a POST from a foreign origin, with both headers", async () => {
    const res = await request(app).post("/api/profiles/alice").set("Origin", "https://evil.example");

    expect(res.status).toBe(403);
    expectHeaders(res);
  });

  describe("errors", () => {
    const badDecode = () => {
      try {
        return decodeURIComponent("%zz");
      } catch (error) {
        return error;
      }
    };

    it.each([
      ["our own URIError with status 400", Object.assign(new URIError("alice secret"), { status: 400, statusCode: 400 }), 400],
      ["an exact copy of Express's decoding error", Object.assign(new URIError("Failed to decode param 'alice secret'"), { status: 400, statusCode: 400 }), 400],
      ["Express's text without its status", new URIError("Failed to decode param 'alice secret'"), 500],
      ["Express's text and status on another error type", Object.assign(new Error("Failed to decode param 'alice secret'"), { status: 400, statusCode: 400 }), 400],
      ["a failed decodeURIComponent", badDecode(), 500],
      ["another 400", Object.assign(new Error("alice secret"), { status: 400 }), 400],
      ["a 413", Object.assign(new Error("alice secret"), { status: 413 }), 413],
      ["a database error", Object.assign(new Error("alice secret at db.internal"), { code: "P1001" }), 500],
      ["a TypeError", new TypeError("alice secret"), 500],
    ])("does not turn %s into a 404", async (_label, error, status) => {
      for (const query of [findProfile, findLinks]) {
        query.mockRejectedValueOnce(error);
        const res = await get("/alice");

        expect(res.status).toBe(status);
        if (status === 500) expect(res.body).toEqual({ error: "Internal server error" });
        expectHeaders(res);
        expect(res.text).not.toMatch(/alice|secret|internal\b(?! server)|decode/);
      }
      expect(logged.mock.calls.flat().join("\n")).not.toMatch(/alice|secret|db\.internal|decode/);
    });

    // The limiter reads req.ip before any route is matched, so req.route is not set yet
    // and only the error's type, status and message can tell it from Express's own.
    it.each([
      ["a TypeError", new TypeError("alice secret"), 500],
      ["a plain URIError", new URIError("alice secret"), 500],
      ["Express's text without a status", new URIError("Failed to decode param 'alice secret'"), 500],
      ["Express's text with only status", Object.assign(new URIError("Failed to decode param 'alice secret'"), { status: 400 }), 400],
      ["Express's text with only statusCode", Object.assign(new URIError("Failed to decode param 'alice secret'"), { statusCode: 400 }), 500],
      ["a URIError with another text", Object.assign(new URIError("alice secret"), { status: 400, statusCode: 400 }), 400],
      ["another error type that copies Express", Object.assign(new Error("Failed to decode param 'alice secret'"), { status: 400, statusCode: 400 }), 400],
    ])("does not turn %s thrown before the route into a 404", async (_label, error, status) => {
      Object.defineProperty(app.request, "ip", { get: () => { throw error; } });

      const res = await get("/alice");

      expect(res.status).toBe(status);
      expect(res.body).toEqual({ error: status === 500 ? "Internal server error" : "Bad Request" });
      expectHeaders(res);
      expect(findProfile).not.toHaveBeenCalled();
      expect(logged.mock.calls.flat().join("\n")).not.toMatch(/alice|secret|decode/);
    });
  });

  describe("the limit of 60 views per minute and address", () => {
    const views = async (count: number, path = "/alice") => {
      for (let i = 0; i < count; i++) await get(path);
    };
    // Express reads req.ip from this object; there is no other way to choose the address here.
    const setAddress = (address: (req: http.IncomingMessage) => string | undefined) =>
      Object.defineProperty(app.request, "ip", { get: function (this: http.IncomingMessage) { return address(this); } });

    it("refuses the 61st request, whatever it asks for", async () => {
      // Unknown, malformed, undecodable and unmatched ones all count.
      for (const path of ["/alice", "/missing", "/ab", "/%zz", "/alice/x", ""]) await views(10, path);

      findProfile.mockClear();
      for (const path of ["/alice", "/missing", "/ab", "/%zz", "/alice/x"]) {
        const res = await get(path);
        expect(res.status, path).toBe(429);
        expect(res.body).toEqual(TOO_MANY);
        expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
        expect(Number(res.headers["retry-after"])).toBeLessThanOrEqual(60);
        expectHeaders(res);
      }
      expect(findProfile).not.toHaveBeenCalled();
    });

    it("ignores forged address headers", async () => {
      const forged = (i: number) =>
        get("/alice").set("X-Forwarded-For", `203.0.113.${i}`).set("X-Real-IP", `203.0.113.${i}`).set("Forwarded", `for=203.0.113.${i}`);
      for (let i = 0; i < 60; i++) expect((await forged(i)).status).toBe(200);

      expect((await forged(60)).status).toBe(429);
    });

    it("counts requests without an address together", async () => {
      setAddress(() => undefined);
      await views(60);

      expect((await get("/alice")).status).toBe(429);
    });

    it("is separate from the login limit", async () => {
      const login = () => request(app).post("/api/auth/login").set("Origin", APP_ORIGIN).send({});
      await views(61);
      expect((await login()).status).toBe(400);

      setAddress(() => "192.0.2.1");
      for (let i = 0; i < 50; i++) await login();
      expect((await login()).status).toBe(429);
      expect((await get("/alice")).status).toBe(200);
    });

    it("tracks at most 10,000 addresses, and keeps serving the known ones", async () => {
      setAddress((req) => String(req.headers["x-test-address"]));
      const server = app.listen(0, "127.0.0.1");
      const agent = new http.Agent({ keepAlive: true, maxSockets: 20 });
      try {
        await new Promise((resolve) => server.once("listening", resolve));
        const { port } = server.address() as AddressInfo;
        const visit = (address: string) =>
          new Promise<number | undefined>((resolve, reject) => {
            const options = { port, host: "127.0.0.1", path: "/api/profiles/ab", agent, headers: { "x-test-address": address } };
            http.get(options, (res) => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject);
          });
        for (let i = 0; i < 10_000; i += 100) {
          const statuses = await Promise.all(Array.from({ length: 100 }, (_, j) => visit(`visitor-${i + j}`)));
          expect(new Set(statuses)).toEqual(new Set([404]));
        }

        expect(await visit("one more")).toBe(429);
        expect(await visit("visitor-0")).toBe(404);
      } finally {
        agent.destroy();
        server.close();
      }
    });
  });
});
