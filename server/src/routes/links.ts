import { Router } from "express";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { createLinkBody } from "../links/link-schemas.js";
import { AliasTakenError, createLink, toLinkResponse } from "../links/link-service.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";
import { sendInvalidBody } from "./validation-error.js";

// /api/links routes: HTTP only (validation, status codes). The work happens in
// link-service.ts. The CSRF guard in api-router.ts has already checked Origin,
// and every route here requires a session. Creation is then rate-limited per
// user, before the body is validated.
export function createLinksRouter(deps: AppDeps): Router {
  const router = Router();
  const { publicBaseUrl } = deps.links;
  const body = createLinkBody(publicBaseUrl);
  // Per user id, so one account cannot fill the table (M7).
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the auth limits; use a shared store if we run more than one instance (Milestone 7)
  const createsByUser = createRateLimiter({ limit: deps.links.createLimitPerMinute, windowMs: 60_000 });

  router.use(createRequireAuth(deps));

  router.post("/", async (req, res) => {
    // requireAuth has set req.user.
    const allowance = createsByUser.consume(req.user!.id);
    if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    try {
      const link = await createLink(deps.prisma, req.user!.id, parsed.data);
      res.status(201).json(toLinkResponse(link, publicBaseUrl));
    } catch (error) {
      if (!(error instanceof AliasTakenError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });

  return router;
}
