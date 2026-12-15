import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { clearSessionCookie, readCookie, SESSION_COOKIE_NAME, setSessionCookie } from "./cookies.js";

describe("readCookie", () => {
  it("finds a cookie among several", () => {
    expect(readCookie("a=1; snapurl_session=abc.def.ghi; b=2", SESSION_COOKIE_NAME)).toBe("abc.def.ghi");
  });

  it("returns undefined when the cookie or the header is missing", () => {
    expect(readCookie("a=1; b=2", SESSION_COOKIE_NAME)).toBeUndefined();
    expect(readCookie(undefined, SESSION_COOKIE_NAME)).toBeUndefined();
  });
});

describe("session cookie", () => {
  // A tiny app whose routes only set or clear the cookie.
  const appWith = (secureCookie: boolean) => {
    const app = express();
    app.get("/set", (_req, res) => {
      setSessionCookie(res, "token-value", { secureCookie });
      res.sendStatus(204);
    });
    app.get("/clear", (_req, res) => {
      clearSessionCookie(res, { secureCookie });
      res.sendStatus(204);
    });
    return app;
  };
  const setCookieHeader = async (app: express.Express, path: string) =>
    String((await request(app).get(path)).headers["set-cookie"]);

  it("sets HttpOnly, SameSite=Lax, Path=/ and a 7-day Max-Age, without Secure outside production", async () => {
    const header = await setCookieHeader(appWith(false), "/set");
    expect(header).toMatch(/^snapurl_session=token-value;/);
    expect(header).toContain("Max-Age=604800");
    expect(header).toContain("Path=/");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("Secure");
  });

  it("adds Secure in production", async () => {
    expect(await setCookieHeader(appWith(true), "/set")).toContain("Secure");
  });

  it("clears with an expiry in the past, no 7-day Max-Age, and the same Path, HttpOnly and SameSite", async () => {
    const header = await setCookieHeader(appWith(false), "/clear");
    expect(header).toMatch(/^snapurl_session=;/);
    expect(header).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(header).not.toContain("Max-Age=604800");
    expect(header).toContain("Path=/");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
  });
});
