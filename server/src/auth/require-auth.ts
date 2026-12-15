import type { RequestHandler } from "express";
import type { AppDeps } from "../app.js";
import { getCurrentUser } from "./auth-service.js";
import { clearSessionCookie, readCookie, SESSION_COOKIE_NAME } from "./cookies.js";

// Lets the request through only with a valid, unrevoked session, and sets
// req.user. Otherwise 401, and the stale cookie is cleared from the browser.
// A database error is thrown to Express 5, which passes it to errorHandler.
export function createRequireAuth(deps: AppDeps): RequestHandler {
  const service = { prisma: deps.prisma, tokens: deps.auth };
  return async (req, res, next) => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    const user = token === undefined ? null : await getCurrentUser(service, token);
    if (user === null) {
      clearSessionCookie(res, deps.auth);
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.user = user;
    next();
  };
}
