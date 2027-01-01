import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestPrisma } from "../../test/test-db.js";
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

describe("GET /api/health/db against the real test database", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("returns 200 when PostgreSQL answers", async () => {
    const res = await request(createApp({ prisma, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: TEST_CLICKS })).get("/api/health/db");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "ok" });
  });
});
