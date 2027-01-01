import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { RESERVED_SEGMENTS } from "./reserved-paths.js";
import { createRouteRegistry } from "./route-registry.js";

describe("createRouteRegistry", () => {
  it("mounts a reserved segment and records it", async () => {
    const app = express();
    const registry = createRouteRegistry();

    registry.mount(app, "api", (_req, res) => {
      res.json({ mounted: true });
    });

    expect(registry.mountedSegments()).toEqual(["api"]);
    const res = await request(app).get("/api/anything");
    expect(res.body).toEqual({ mounted: true });
  });

  // The point of the registry: a new top-level route can only be added at a
  // reserved segment, so it can never take the path of an existing short link
  // (and no short link can later be created at its path).
  it("refuses a segment that could be a short code or alias", () => {
    const registry = createRouteRegistry();

    for (const segment of ["abc1234", "promo", "spring-sale"]) {
      expect(RESERVED_SEGMENTS.has(segment)).toBe(false);
      expect(() => registry.mount(express(), segment, (_req, _res, next) => next())).toThrow(
        `Top-level path "/${segment}" is not reserved`,
      );
    }
    expect(registry.mountedSegments()).toEqual([]);
  });

  it("refuses to mount the same segment twice", () => {
    const app = express();
    const registry = createRouteRegistry();
    registry.mount(app, "api", (_req, _res, next) => next());

    expect(() => registry.mount(app, "api", (_req, _res, next) => next())).toThrow('"/api" mounted twice');
  });

  it("matches segments exactly, without changing case", () => {
    const registry = createRouteRegistry();

    expect(() => registry.mount(express(), "API", (_req, _res, next) => next())).toThrow("is not reserved");
  });

  it("returns a copy, so callers cannot change what was recorded", () => {
    const registry = createRouteRegistry();
    registry.mount(express(), "api", (_req, _res, next) => next());

    (registry.mountedSegments() as string[]).push("promo");

    expect(registry.mountedSegments()).toEqual(["api"]);
  });
});
