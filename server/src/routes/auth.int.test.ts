import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import type { PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-auth-routes-key-0123456789abcdefgh"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const EMAIL = "alice@example.com";
const PASSWORD = "correct horse battery";

describe("auth routes (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    prisma = await getTestPrisma();
    app = createApp({ prisma, auth: AUTH });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Every unsafe request sends our frontend's Origin unless a test is about Origin.
  const post = (path: string, body?: object) => request(app).post(path).set("Origin", APP_ORIGIN).send(body);
  const register = () => post("/api/auth/register", { email: EMAIL, password: PASSWORD, name: "Alice" });
  const login = (password = PASSWORD, email = EMAIL) => post("/api/auth/login", { email, password });
  const me = (cookie?: string) => {
    const req = request(app).get("/api/auth/me");
    return cookie === undefined ? req : req.set("Cookie", cookie);
  };
  // "snapurl_session=<token>" from a response, ready to send back.
  const sessionCookie = (res: request.Response) => String(res.headers["set-cookie"]).split(";")[0]!;
  const clearsCookie = (res: request.Response) =>
    String(res.headers["set-cookie"]).startsWith("snapurl_session=;") &&
    String(res.headers["set-cookie"]).includes("Expires=Thu, 01 Jan 1970");
  const storedVersion = async () => (await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } })).tokenVersion;

  describe("POST /api/auth/register", () => {
    it("creates the user, sets the session cookie and returns 201 with safe fields", async () => {
      const res = await register();

      expect(res.status).toBe(201);
      expect(Object.keys(res.body.user).sort()).toEqual(["createdAt", "email", "id", "name"]);
      const cookie = String(res.headers["set-cookie"]);
      expect(cookie).toMatch(/^snapurl_session=[^;]+;/);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).not.toContain("Secure");
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
      expect(stored.passwordHash).toMatch(/^scrypt\$/);
    });

    it("returns 400 for an invalid body without echoing the password", async () => {
      const res = await post("/api/auth/register", { email: "not-an-email", password: "Short1!" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(res.body.issues.map((issue: { path: string }) => issue.path).sort()).toEqual(["email", "password"]);
      expect(res.text).not.toContain("Short1!");
    });

    it("returns 409 for an email that is already registered, in any letter case", async () => {
      await register();
      const res = await post("/api/auth/register", { email: "Alice@Example.COM", password: PASSWORD });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: "An account with this email already exists" });
      expect(await prisma.user.count()).toBe(1);
    });
  });

  describe("POST /api/auth/login", () => {
    it("returns 200 with the user and sets the session cookie", async () => {
      await register();
      const res = await login();

      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe(EMAIL);
      expect(res.body.user).not.toHaveProperty("passwordHash");
      expect(sessionCookie(res)).toMatch(/^snapurl_session=.+/);
    });

    it("returns the same 401 for a wrong password and an unknown email", async () => {
      await register();
      const wrongPassword = await login("wrong password");
      const unknownEmail = await login(PASSWORD, "nobody@example.com");

      for (const res of [wrongPassword, unknownEmail]) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: "Invalid email or password" });
        expect(res.headers["set-cookie"]).toBeUndefined();
      }
    });
  });

  describe("GET /api/auth/me", () => {
    it("returns the user for a valid session", async () => {
      const cookie = sessionCookie(await register());
      const res = await me(cookie);

      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email: EMAIL, name: "Alice" });
      expect(res.body.user).not.toHaveProperty("tokenVersion");
    });

    it("returns 401 and clears the cookie without a session or with a tampered one", async () => {
      for (const res of [await me(), await me("snapurl_session=not-a-token")]) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: "Authentication required" });
        expect(clearsCookie(res)).toBe(true);
      }
    });
  });

  describe("POST /api/auth/logout", () => {
    it("clears the cookie and revokes every session of the user", async () => {
      const first = sessionCookie(await register());
      const second = sessionCookie(await login());

      const res = await request(app).post("/api/auth/logout").set("Origin", APP_ORIGIN).set("Cookie", first);

      expect(res.status).toBe(204);
      expect(clearsCookie(res)).toBe(true);
      expect((await me(first)).status).toBe(401);
      expect((await me(second)).status).toBe(401);
      expect(await storedVersion()).toBe(1);
    });

    it("returns 204 and clears the cookie even without a session", async () => {
      const res = await post("/api/auth/logout");
      expect(res.status).toBe(204);
      expect(clearsCookie(res)).toBe(true);
    });
  });

  describe("CSRF guard", () => {
    it("blocks a registration from another origin and creates no user", async () => {
      const res = await request(app)
        .post("/api/auth/register")
        .set("Origin", "https://evil.example")
        .send({ email: EMAIL, password: PASSWORD });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Request origin not allowed" });
      expect(await prisma.user.count()).toBe(0);
    });

    it("blocks a logout without an Origin and leaves the session valid", async () => {
      const cookie = sessionCookie(await register());
      const res = await request(app).post("/api/auth/logout").set("Cookie", cookie);

      expect(res.status).toBe(403);
      expect(await storedVersion()).toBe(0);
      expect((await me(cookie)).status).toBe(200);
    });
  });
});
