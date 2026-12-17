import request from "supertest";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createApp } from "../app.js";
import type { ClickEvent } from "../clicks/click-buffer.js";
import type { PrismaClient } from "../generated/prisma/client.js";

// The app needs auth settings; the redirect never uses them. A fixed, obviously fake key.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};

const TEST_LINKS = { publicBaseUrl: "http://localhost:5050", createLimitPerMinute: 30 };
const TEST_CLICKS = { record: () => {} };

// A stand-in for Prisma: the redirect only uses link.findUnique.
function fakePrisma(findUnique: ReturnType<typeof vi.fn>, queryRaw = vi.fn()): PrismaClient {
  return { $queryRaw: queryRaw, link: { findUnique } } as unknown as PrismaClient;
}

describe("GET /:code (fake Prisma)", () => {
  let findUnique: ReturnType<typeof vi.fn>;
  let record: Mock<(event: ClickEvent) => void>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    findUnique = vi.fn();
    record = vi.fn<(event: ClickEvent) => void>();
    app = createApp({ prisma: fakePrisma(findUnique), auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: { record } });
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
      expect(record).not.toHaveBeenCalled();
    },
  );

  it("looks the code up in lowercase, selecting only the id, destination and expiry", async () => {
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x" });

    await request(app).get("/AbC1234");

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { shortCode: "abc1234" },
      select: { id: true, originalUrl: true, expiresAt: true },
    });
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
    expect(record).not.toHaveBeenCalled();
  });

  it("records one click for a GET, with the link id (a link without expiry)", async () => {
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x", expiresAt: null });

    const res = await request(app).get("/abc1234").set("User-Agent", "Mozilla/5.0");

    expect(res.status).toBe(302);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0]).toMatchObject({ linkId: "link-1", userAgent: "Mozilla/5.0" });
  });

  it("redirects a link whose expiry is still in the future, and records the click", async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x", expiresAt });

    const res = await request(app).get("/abc1234").set("User-Agent", "Mozilla/5.0");

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/x");
    expect(record).toHaveBeenCalledTimes(1);
  });

  // S1: expired when expiresAt <= now. 410, never cached (D11), and no click.
  it("answers an expired link with 410, no-store and no click", async () => {
    const expiresAt = new Date(Date.now() - 1000);
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x", expiresAt });

    const res = await request(app).get("/abc1234");

    expect(res.status).toBe(410);
    expect(res.body).toEqual({ error: "Short link has expired" });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers.location).toBeUndefined();
    expect(record).not.toHaveBeenCalled();
  });

  // Express routes HEAD to GET handlers; HEAD is redirected but never counted (D8).
  it("redirects a HEAD request without recording a click", async () => {
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x" });

    const res = await request(app).head("/abc1234");

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/x");
    expect(record).not.toHaveBeenCalled();
  });

  it("still redirects when recording the click throws", async () => {
    findUnique.mockResolvedValue({ id: "link-1", originalUrl: "https://example.com/x" });
    record.mockImplementation(() => {
      throw new Error("id generation failed");
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await request(app).get("/abc1234").set("User-Agent", "Mozilla/5.0");

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("https://example.com/x");
    expect(consoleError).toHaveBeenCalledWith("Click not recorded (Error)");
    consoleError.mockRestore();
  });

  it("does not query the database while building the app", () => {
    const queryRaw = vi.fn();
    const lookup = vi.fn();
    createApp({ prisma: fakePrisma(lookup, queryRaw), auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS });

    expect(lookup).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
