import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import type { LoginInput, RegisterInput } from "./auth-schemas.js";
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from "./password.js";
import { signSessionToken, verifySessionToken, type SessionTokenConfig } from "./tokens.js";

// Business logic for accounts and sessions. Routes handle HTTP (cookies, status
// codes); this module handles the database, passwords and tokens.

export interface AuthServiceDeps {
  prisma: PrismaClient;
  tokens: SessionTokenConfig;
}

// The only user fields that ever leave this module: never passwordHash or tokenVersion.
const publicUserFields = { id: true, email: true, name: true, createdAt: true } as const;
export type PublicUser = Prisma.UserGetPayload<{ select: typeof publicUserFields }>;

export interface AuthResult {
  user: PublicUser;
  token: string;
}

export class EmailTakenError extends Error {
  constructor() {
    super("An account with this email already exists");
    this.name = "EmailTakenError";
  }
}

// Inputs are already validated and normalised by auth-schemas.ts.
export async function register(deps: AuthServiceDeps, input: RegisterInput): Promise<AuthResult> {
  const passwordHash = await hashPassword(input.password);
  let user: PublicUser;
  try {
    user = await deps.prisma.user.create({
      data: { email: input.email, passwordHash, name: input.name ?? null },
      select: publicUserFields,
    });
  } catch (error) {
    // The unique index on email decides duplicates, even for simultaneous requests.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new EmailTakenError();
    }
    throw error;
  }
  const token = await signSessionToken(deps.tokens, { userId: user.id, tokenVersion: 0 });
  return { user, token };
}

// Returns null for a wrong password or an unknown email, so callers can't tell
// them apart. An unknown email still runs one full scrypt check against
// DUMMY_PASSWORD_HASH, which removes the obvious timing difference.
export async function login(deps: AuthServiceDeps, input: LoginInput): Promise<AuthResult | null> {
  const found = await deps.prisma.user.findUnique({
    where: { email: input.email },
    select: { ...publicUserFields, passwordHash: true, tokenVersion: true },
  });
  const passwordMatches = await verifyPassword(input.password, found?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (found === null || !passwordMatches) return null;

  const { passwordHash: _hash, tokenVersion, ...user } = found;
  const token = await signSessionToken(deps.tokens, { userId: user.id, tokenVersion });
  return { user, token };
}

// Returns the user only if the token is valid and its version matches the
// database, so a logout elsewhere takes effect on the very next request.
export async function getCurrentUser(deps: AuthServiceDeps, token: string): Promise<PublicUser | null> {
  const claims = await verifySessionToken(deps.tokens, token);
  if (claims === null) return null;

  const found = await deps.prisma.user.findUnique({
    where: { id: claims.userId },
    select: { ...publicUserFields, tokenVersion: true },
  });
  if (found === null || found.tokenVersion !== claims.tokenVersion) return null;

  const { tokenVersion: _version, ...user } = found;
  return user;
}

// Revokes every session of the token's user by incrementing token_version.
// The version must still match, so a stale or replayed token changes nothing.
// A missing or invalid token is not an error: there is nothing to revoke.
export async function logout(deps: AuthServiceDeps, token: string | undefined): Promise<void> {
  const claims = token === undefined ? null : await verifySessionToken(deps.tokens, token);
  if (claims === null) return;

  await deps.prisma.user.updateMany({
    where: { id: claims.userId, tokenVersion: claims.tokenVersion },
    data: { tokenVersion: { increment: 1 } },
  });
}
