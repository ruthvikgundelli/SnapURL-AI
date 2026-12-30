import { Router, type RequestHandler } from "express";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { saveProfileBody } from "../profiles/profile-schemas.js";
import {
  getOwnProfile,
  listProfileLinks,
  saveProfile,
  TooManyUsernamesError,
  UsernameTakenError,
  type OwnerProfile,
} from "../profiles/profile-service.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";
import { sendInvalidBody } from "./validation-error.js";

// Profile responses are private and must never be stale. api-router.ts applies this
// before the CSRF guard, so that a refused save has the header too.
export const profileNoStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

// /api/profile routes, for the owner only: HTTP only. The work happens in
// profile-service.ts. The CSRF guard in api-router.ts has already checked Origin.
export function createProfileRouter(deps: AppDeps): Router {
  const router = Router();
  const { prisma, links } = deps;
  // Per user, because saving takes locks and tells whether a username is taken.
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the other limits; use a shared store if we run more than one instance (Milestone 7)
  const savesByUser = createRateLimiter({ limit: 10, windowMs: 60_000 });

  // The links are the ones visitors would see, so the owner can preview them.
  const withLinks = async (userId: string, profile: OwnerProfile | null) => ({
    profile,
    links: await listProfileLinks(prisma, userId, links.publicBaseUrl),
  });

  router.use(createRequireAuth(deps));

  router.get("/", async (req, res) => {
    const userId = req.user!.id;
    res.json(await withLinks(userId, await getOwnProfile(prisma, userId)));
  });

  // Counted after validation, so typing mistakes do not use up the limit.
  router.put("/", async (req, res) => {
    const userId = req.user!.id;
    const parsed = saveProfileBody.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    const allowance = savesByUser.consume(userId);
    if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    try {
      res.json(await withLinks(userId, await saveProfile(prisma, userId, parsed.data)));
    } catch (error) {
      if (!(error instanceof UsernameTakenError || error instanceof TooManyUsernamesError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });

  return router;
}
