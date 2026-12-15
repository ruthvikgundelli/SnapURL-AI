import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestPrisma } from "../../test/test-db.js";
import { createApp } from "../app.js";
import type { PrismaClient } from "../generated/prisma/client.js";

describe("GET /api/health/db against the real test database", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("returns 200 when PostgreSQL answers", async () => {
    const res = await request(createApp({ prisma })).get("/api/health/db");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "ok" });
  });
});
