import { Router, type Response } from "express";
import type { z } from "zod";
import type { AppDeps } from "../app.js";
import { loginBody, registerBody } from "../auth/auth-schemas.js";
import { EmailTakenError, login, logout, register } from "../auth/auth-service.js";
import { clearSessionCookie, readCookie, SESSION_COOKIE_NAME, setSessionCookie } from "../auth/cookies.js";
import { PasswordHasherBusyError } from "../auth/password.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";

const MINUTE_MS = 60 * 1000;

// /api/auth routes: HTTP only (validation, cookies, status codes). The work
// happens in auth-service.ts. The CSRF guard in api-router.ts already checked Origin
// for every POST.
export function createAuthRouter(deps: AppDeps): Router {
  const router = Router();
  const service = { prisma: deps.prisma, tokens: deps.auth };

  // Per address: req.ip is the TCP peer, because "trust proxy" is off.
  // Login is also limited per email, after normalisation.
  const registerByAddress = createRateLimiter({ limit: 5, windowMs: 60 * MINUTE_MS });
  const loginByAddress = createRateLimiter({ limit: 50, windowMs: 15 * MINUTE_MS });
  const loginByEmail = createRateLimiter({ limit: 10, windowMs: 15 * MINUTE_MS });

  router.post("/register", async (req, res) => {
    const byAddress = registerByAddress.consume(req.ip ?? "unknown");
    if (!byAddress.allowed) return sendTooManyRequests(res, byAddress.retryAfterSeconds);
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    try {
      const { user, token } = await register(service, parsed.data);
      setSessionCookie(res, token, deps.auth);
      res.status(201).json({ user });
    } catch (error) {
      if (error instanceof EmailTakenError) {
        res.status(409).json({ error: error.message });
        return;
      }
      if (!sendIfBusy(res, error)) throw error;
    }
  });

  router.post("/login", async (req, res) => {
    const byAddress = loginByAddress.consume(req.ip ?? "unknown");
    if (!byAddress.allowed) return sendTooManyRequests(res, byAddress.retryAfterSeconds);
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    const byEmail = loginByEmail.consume(parsed.data.email);
    if (!byEmail.allowed) return sendTooManyRequests(res, byEmail.retryAfterSeconds);
    try {
      const result = await login(service, parsed.data);
      if (result === null) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }
      setSessionCookie(res, result.token, deps.auth);
      res.json({ user: result.user });
    } catch (error) {
      if (!sendIfBusy(res, error)) throw error;
    }
  });

  // Clears the cookie first, so even a failed revocation (500) still logs this browser out.
  router.post("/logout", async (req, res) => {
    clearSessionCookie(res, deps.auth);
    await logout(service, readCookie(req.headers.cookie, SESSION_COOKIE_NAME));
    res.sendStatus(204);
  });

  router.get("/me", createRequireAuth(deps), (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}

// 400 with the field paths and our fixed messages; submitted values are never included.
function sendInvalidBody(res: Response, error: z.ZodError): void {
  const issues = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  res.status(400).json({ error: "Invalid request body", issues });
}

// The password hasher's queue is full: ask the client to retry shortly.
function sendIfBusy(res: Response, error: unknown): boolean {
  if (!(error instanceof PasswordHasherBusyError)) return false;
  res.set("Retry-After", "1").status(503).json({ error: "Server is busy, please try again" });
  return true;
}
