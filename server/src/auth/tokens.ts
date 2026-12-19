import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

// Session tokens: HS256 JWTs carrying the user id (sub) and the user's
// token_version (ver), which logout increments to revoke every session (D3–D7).

const ISSUER = "snapurl-api";
const AUDIENCE = "snapurl-web";
const LIFETIME_SECONDS = 7 * 24 * 60 * 60; // D6
const CLOCK_TOLERANCE_SECONDS = 5; // D7
const MAX_TOKEN_LENGTH = 4096; // larger inputs are rejected before parsing
const MAX_TOKEN_VERSION = 2_147_483_647; // PostgreSQL INTEGER maximum
const REQUIRED_CLAIMS = ["sub", "ver", "iat", "exp", "iss", "aud"];

export interface SessionTokenConfig {
  key: Uint8Array; // the JWT_SECRET bytes
  now?: () => Date; // injected clock for tests
}

export interface SessionClaims {
  userId: string;
  tokenVersion: number;
}

export async function signSessionToken(config: SessionTokenConfig, claims: SessionClaims): Promise<string> {
  const iat = toSeconds(config.now?.() ?? new Date());
  return new SignJWT({ ver: claims.tokenVersion })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.userId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + LIFETIME_SECONDS)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .sign(config.key);
}

// Returns the claims of a valid token, or null. Never throws and never logs the
// token or its payload. Two independent layers: jose checks the signature and
// registered claims, then our own Zod schema re-checks every claim we rely on.
export async function verifySessionToken(
  config: SessionTokenConfig,
  token: string,
): Promise<SessionClaims | null> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  try {
    const currentDate = config.now?.() ?? new Date();
    const { payload } = await jwtVerify(token, config.key, {
      algorithms: ["HS256"],
      typ: "JWT",
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: REQUIRED_CLAIMS,
      maxTokenAge: LIFETIME_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate,
    });
    const parsed = claimsSchema(toSeconds(currentDate)).safeParse(payload);
    return parsed.success ? { userId: parsed.data.sub, tokenVersion: parsed.data.ver } : null;
  } catch {
    return null;
  }
}

// Every listed claim is required except nbf. Not .strict(): unknown claims are
// allowed but dropped from the result, so they can never influence auth.
function claimsSchema(now: number) {
  const latest = now + CLOCK_TOLERANCE_SECONDS;
  const seconds = z.number().int(); // Zod 4: safe integers only
  return z
    .object({
      sub: z.uuid(),
      ver: z.number().int().min(0).max(MAX_TOKEN_VERSION),
      iat: seconds.max(latest),
      exp: seconds.gt(now - CLOCK_TOLERANCE_SECONDS),
      iss: z.literal(ISSUER),
      aud: z.literal(AUDIENCE),
      nbf: seconds.max(latest).optional(),
    })
    .refine((claims) => claims.exp - claims.iat <= LIFETIME_SECONDS + CLOCK_TOLERANCE_SECONDS);
}

function toSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}
