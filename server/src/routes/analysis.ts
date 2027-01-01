import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  AnalysisUnavailableError,
  DailyLimitReachedError,
  getAnalysis,
  requestAnalysis,
} from "../ai/analysis-service.js";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { linkIdParam } from "../links/link-schemas.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";
import { sendLinkNotFound } from "./links.js";
import { sendInvalidBody } from "./validation-error.js";

// The link in the path says everything, so the body is left out or empty.
const requestBody = z.strictObject({}, { error: "This request takes no fields" }).optional();

// One answer for AI being off, the global daily limit and a full queue.
const sendUnavailable = (res: Response) => res.status(503).json({ error: "Analysis is not available right now" });
const sendDailyLimitReached = (res: Response, retryAfterSeconds: number) =>
  res
    .set("Retry-After", String(retryAfterSeconds))
    .status(429)
    .json({ error: "You have used all of today's page analyses" });

// An analysis is private and changes while its job runs.
const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

// /api/links/:id/analysis routes: HTTP only. The work, including the ownership check, happens in
// analysis-service.ts. The checks are attached to each route, not to a path prefix, and this router
// is mounted before the links router, so the session is looked up once for every request.
export function createAnalysisRouter(deps: AppDeps): Router {
  const router = Router();
  const { prisma, analysis } = deps;
  const enabled = analysis !== undefined;
  const requireAuth = createRequireAuth(deps);
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the other limits; use a shared store if we run more than one instance (Milestone 7)
  const requestsByUser = createRateLimiter({ limit: 5, windowMs: 60_000 });

  router.get("/:id/analysis", noStore, requireAuth, async (req, res) => {
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    const view = await getAnalysis(prisma, req.user!.id, req.params.id);
    if (view === null) return sendLinkNotFound(res);
    res.json({ enabled, ...view });
  });

  // Counted before validation, like link creation, so invalid requests count too.
  router.post("/:id/analysis", noStore, requireAuth, async (req, res) => {
    const allowance = requestsByUser.consume(req.user!.id);
    if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    const body = requestBody.safeParse(req.body);
    if (!body.success) return sendInvalidBody(res, body.error);
    if (!analysis) {
      // Ownership comes first: a link that is missing or not theirs is 404 with AI off too.
      const view = await getAnalysis(prisma, req.user!.id, req.params.id);
      return view === null ? sendLinkNotFound(res) : sendUnavailable(res);
    }
    try {
      const view = await requestAnalysis(prisma, req.user!.id, req.params.id, analysis);
      if (view === null) return sendLinkNotFound(res);
      res.status(202).json({ enabled, ...view });
    } catch (error) {
      if (error instanceof DailyLimitReachedError) return sendDailyLimitReached(res, error.retryAfterSeconds);
      if (!(error instanceof AnalysisUnavailableError)) throw error;
      sendUnavailable(res);
    }
  });

  return router;
}
