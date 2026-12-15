import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import type { PrismaClient } from "./generated/prisma/client.js";

describe("SnapURL-AI API", () => {
  // These routes never use the database; the fake only satisfies createApp's deps.
  const queryRaw = vi.fn();
  const app = createApp({ prisma: { $queryRaw: queryRaw } as unknown as PrismaClient });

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
});
