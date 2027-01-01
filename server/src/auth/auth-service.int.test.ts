import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { EmailTakenError, getCurrentUser, login, logout, register, type AuthServiceDeps } from "./auth-service.js";
import { verifySessionToken } from "./tokens.js";

// A fixed, obviously fake signing key: never a real secret.
const KEY = new TextEncoder().encode("test-only-auth-service-key-0123456789abcdefgh");
const EMAIL = "alice@example.com";
const PASSWORD = "correct horse battery";

describe("auth service (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let deps: AuthServiceDeps;

  beforeAll(async () => {
    prisma = await getTestPrisma();
    deps = { prisma, tokens: { key: KEY } };
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const registerAlice = () => register(deps, { email: EMAIL, password: PASSWORD, name: "Alice" });
  const storedUser = () => prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });

  it("register stores a scrypt hash and returns only safe fields plus a valid token", async () => {
    const { user, token } = await registerAlice();

    expect(Object.keys(user).sort()).toEqual(["createdAt", "email", "id", "name"]);
    expect(user).toMatchObject({ email: EMAIL, name: "Alice" });
    expect((await storedUser()).passwordHash).toMatch(/^scrypt\$/);
    expect(await verifySessionToken(deps.tokens, token)).toEqual({ userId: user.id, tokenVersion: 0 });
  });

  it("register throws EmailTakenError for an email that already exists", async () => {
    await registerAlice();
    await expect(registerAlice()).rejects.toBeInstanceOf(EmailTakenError);
    expect(await prisma.user.count()).toBe(1);
  });

  it("login returns the user and a token for the correct password", async () => {
    const { user } = await registerAlice();
    const result = await login(deps, { email: EMAIL, password: PASSWORD });

    expect(result?.user).toEqual(user);
    expect(Object.keys(result?.user ?? {})).not.toContain("passwordHash");
  });

  it("login returns null for a wrong password and for an unknown email", async () => {
    await registerAlice();
    expect(await login(deps, { email: EMAIL, password: "wrong password" })).toBeNull();
    expect(await login(deps, { email: "nobody@example.com", password: PASSWORD })).toBeNull();
  });

  it("getCurrentUser returns the user for a valid token and null for garbage", async () => {
    const { user, token } = await registerAlice();
    expect(await getCurrentUser(deps, token)).toEqual(user);
    expect(await getCurrentUser(deps, "not-a-token")).toBeNull();
  });

  it("logout revokes every session of that user", async () => {
    const first = await registerAlice();
    const second = await login(deps, { email: EMAIL, password: PASSWORD });

    await logout(deps, first.token);

    expect(await getCurrentUser(deps, first.token)).toBeNull();
    expect(await getCurrentUser(deps, second!.token)).toBeNull();
    expect((await storedUser()).tokenVersion).toBe(1);
  });

  it("logout only increments when the token's version still matches", async () => {
    const { token } = await registerAlice();
    await logout(deps, token);
    await logout(deps, token); // stale token: version is already 1
    expect((await storedUser()).tokenVersion).toBe(1);
  });

  it("logout with no token or a garbage token does nothing", async () => {
    await registerAlice();
    await logout(deps, undefined);
    await logout(deps, "not-a-token");
    expect((await storedUser()).tokenVersion).toBe(0);
  });
});
