import type { CookieOptions, Response } from "express";

// The session cookie holds the signed JWT. HttpOnly keeps it away from page
// JavaScript; SameSite=Lax stops browsers sending it on cross-site requests.
export const SESSION_COOKIE_NAME = "snapurl_session";
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // matches the token lifetime (D6)

export interface CookieConfig {
  secureCookie: boolean; // true in production (HTTPS only)
}

// Options shared by set and clear: a browser only removes a cookie when the
// clearing header uses the same name, Path and flags as the one it holds.
function baseCookieOptions(config: CookieConfig): CookieOptions {
  return { httpOnly: true, sameSite: "lax", path: "/", secure: config.secureCookie };
}

export function setSessionCookie(res: Response, token: string, config: CookieConfig): void {
  res.cookie(SESSION_COOKIE_NAME, token, { ...baseCookieOptions(config), maxAge: SESSION_MAX_AGE_MS });
}

// No maxAge here: Express sets an Expires date in the past, so the browser
// deletes the cookie immediately.
export function clearSessionCookie(res: Response, config: CookieConfig): void {
  res.clearCookie(SESSION_COOKIE_NAME, baseCookieOptions(config));
}

// Express 5 has no built-in cookie parser, and we only need one cookie.
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}
