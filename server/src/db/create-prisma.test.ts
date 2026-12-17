import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { createPrismaClient } from "./create-prisma.js";

// The app needs auth settings; these routes never use them. A fixed, obviously fake key.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-key-not-used-by-these-routes-0123456789"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};

// Link settings for createApp; these tests never create links.
const TEST_LINKS = { publicBaseUrl: "http://localhost:5050", createLimitPerMinute: 30 };
const TEST_CLICKS = { record: () => {} };

// Nothing listens on loopback port 1, so connecting fails at once (ECONNREFUSED).
// These tests use the real Prisma client and pg driver but no database.
const SECRET = "ClosedPortS3cret";
const CLOSED_PORT_URL = `postgresql://snapurl:${SECRET}@127.0.0.1:1/snapurl_none`;

describe("createPrismaClient", () => {
  it("creates a client without connecting", async () => {
    const prisma = createPrismaClient(CLOSED_PORT_URL);
    try {
      // Proves only that creating a client with nothing listening does not throw.
      // It cannot detect a background connection attempt; lazy connecting is
      // shown by the server starting while PostgreSQL is unreachable.
      expect(typeof prisma.$queryRaw).toBe("function");
    } finally {
      await prisma.$disconnect();
    }
  });

  it(
    "makes /api/health/db answer 503 quickly when PostgreSQL is unreachable",
    { timeout: 10_000 },
    async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const prisma = createPrismaClient(CLOSED_PORT_URL);
      try {
        const started = Date.now();
        const res = await request(createApp({ prisma, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS })).get("/api/health/db");

        expect(res.status).toBe(503);
        expect(res.body).toEqual({ status: "error", database: "unreachable" });
        expect(Date.now() - started).toBeLessThan(6_000);
        expect(res.text).not.toContain(SECRET);
        const logged = consoleError.mock.calls.flat().map(String).join("\n");
        expect(logged).toContain("Database health check failed");
        expect(logged).not.toContain(SECRET);
      } finally {
        // Runs even when an assertion above fails, so no pool is left open.
        consoleError.mockRestore();
        await prisma.$disconnect();
      }
    },
  );
});
