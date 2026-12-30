import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";
import type { AppDeps } from "../app.js";
import { getPublicProfile } from "../profiles/profile-service.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";

// GET /api/profiles/:username, for anyone: HTTP only. It ignores cookies, so the
// owner gets the same answer as everybody else.

// Never stale, so that making a profile private applies to the next request, and not
// for search engines. api-router.ts applies this before the CSRF guard, so that
// every answer below /api/profiles has both headers.
export const publicProfileHeaders: RequestHandler = (_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  next();
};

// One fixed answer, so that an unknown, private or malformed name looks the same.
// Never call next() instead: the general 404 repeats the address.
function sendNotFound(res: Response): void {
  res.status(404).json({ error: "Profile not found" });
}

// The error Express's router creates when it cannot decode a name, e.g. "%zz". The
// router decodes the name before it sets req.route and calls the handler. An error
// thrown inside the handler therefore always has a route, even if it looks the same.
function isUndecodableName(err: unknown, req: Request): boolean {
  if (req.route !== undefined || !(err instanceof URIError)) return false;
  const { status, statusCode } = err as { status?: unknown; statusCode?: unknown };
  return status === 400 && statusCode === 400 && err.message.startsWith("Failed to decode param '");
}

// Everything else goes to the central error handler.
const handleError: ErrorRequestHandler = (err, req, res, next) => {
  if (isUndecodableName(err, req)) return sendNotFound(res);
  next(err);
};

export function createPublicProfileRouter({ prisma, links }: AppDeps): Router {
  const router = Router();
  // Per address: req.ip is the TCP peer, because "trust proxy" is off.
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the other limits; use a shared store if we run more than one instance (Milestone 7)
  const viewsByAddress = createRateLimiter({ limit: 60, windowMs: 60_000, maxKeys: 10_000 });

  // For every request, so that names Express cannot decode are counted too.
  router.use((req, res, next) => {
    const allowance = viewsByAddress.consume(req.ip ?? "unknown");
    if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    next();
  });

  router.get("/:username", async (req, res) => {
    const profile = await getPublicProfile(prisma, req.params.username, links.publicBaseUrl);
    if (profile === null) return sendNotFound(res);
    res.json(profile);
  });

  // Any other path or method below /api/profiles.
  router.use((_req, res) => sendNotFound(res));
  router.use(handleError);

  return router;
}
