import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { PrismaClient } from "../generated/prisma/client.js";

// The app needs auth settings; the redirect never uses them. A fixed, obviously fake key.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};

const TEST_LINKS = { publicBaseUrl: "http://localhost:5050", createLimitPerMinute: 30 };

// A stand-in for Prisma: the redirect only uses link.findUnique.
function fakePrisma(findUnique: ReturnType<typeof vi.fn>, queryRaw = vi.fn()): PrismaClient {
  return { $queryRaw: queryRaw, link: { findUnique } } as unknown as PrismaClient;
}

describe("GET /:code (fake Prisma)", () => {
  let findUnique: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    findUnique = vi.fn();
    app = createApp({ prisma: fakePrisma(findUnique), auth: TEST_AUTH, links: TEST_LINKS });
  });

  // Reserved words and malformed codes never reach the database; they fall
  // through to the app's 404 handler.
  it.each(["api", "dashboard", "a", "has.dot", "-abc"])(
    "gives /%s the app's 404 without a lookup",
    async (code) => {
      const res = await request(app).get(`/${code}`);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: `Route not found: GET /${code}` });
      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it("looks the code up in lowercase, selecting only the destination", async () => {
    findUnique.mockResolvedValue({ originalUrl: "https://example.com/x" });

    await request(app).get("/AbC1234");

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({ where: { shortCode: "abc1234" }, select: { originalUrl: true } });
  });

  it("redirects a found code with 302 to its destination", async () => {
    findUnique.mockResolvedValue({ originalUrl: "https://example.com/landing?ref=snap" });

    const res = await request(app).get("/abc1234");

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/landing?ref=snap");
  });

  it("returns 404 Short link not found for a valid code with no link", async () => {
    findUnique.mockResolvedValue(null);

    const res = await request(app).get("/abc1234");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Short link not found" });
  });

  it("does not query the database while building the app", () => {
    const queryRaw = vi.fn();
    const lookup = vi.fn();
    createApp({ prisma: fakePrisma(lookup, queryRaw), auth: TEST_AUTH, links: TEST_LINKS });

    expect(lookup).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
