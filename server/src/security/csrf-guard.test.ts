import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createCsrfGuard } from "./csrf-guard.js";

const APP_ORIGIN = "http://localhost:5173";

// A tiny app: the guard, then one GET and one POST route that just answer 200.
const app = express();
app.use(createCsrfGuard(APP_ORIGIN));
app.get("/thing", (_req, res) => {
  res.json({ ok: true });
});
app.post("/thing", (_req, res) => {
  res.json({ ok: true });
});

describe("createCsrfGuard", () => {
  it("lets a POST from the allowed origin through", async () => {
    const res = await request(app).post("/thing").set("Origin", APP_ORIGIN);
    expect(res.status).toBe(200);
  });

  it("lets it through with Sec-Fetch-Site: same-origin too", async () => {
    const res = await request(app)
      .post("/thing")
      .set("Origin", APP_ORIGIN)
      .set("Sec-Fetch-Site", "same-origin");
    expect(res.status).toBe(200);
  });

  it.each([
    ["a foreign origin", "https://evil.example"],
    ["a lookalike origin", "http://localhost:5173.evil.com"],
    ["a null origin", "null"],
  ])("blocks a POST from %s with 403", async (_label, origin) => {
    const res = await request(app).post("/thing").set("Origin", origin);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Request origin not allowed" });
  });

  it("blocks a POST with no Origin header", async () => {
    expect((await request(app).post("/thing")).status).toBe(403);
  });

  it("blocks Sec-Fetch-Site: cross-site even with the allowed Origin", async () => {
    const res = await request(app)
      .post("/thing")
      .set("Origin", APP_ORIGIN)
      .set("Sec-Fetch-Site", "cross-site");
    expect(res.status).toBe(403);
  });

  it("never checks GET requests", async () => {
    const res = await request(app).get("/thing").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
  });
});
