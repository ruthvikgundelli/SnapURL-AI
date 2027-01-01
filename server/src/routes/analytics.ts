import { Router, type Response } from "express";
import { analyticsQuery, TIME_ZONE_RULE } from "../analytics/analytics-query.js";
import { getAccountAnalytics, getLinkAnalytics, UnsupportedTimeZoneError } from "../analytics/analytics-service.js";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { createConcurrencyLimit } from "../lib/concurrency-limit.js";
import { linkIdParam } from "../links/link-schemas.js";
import { toLinkResponse } from "../links/link-service.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";
import { sendInvalidQuery } from "./validation-error.js";

// The same answer as links.ts for a malformed id, a missing link and another
// user's link (D4). The id is never echoed.
const sendLinkNotFound = (res: Response) => res.status(404).json({ error: "Link not found" });
// A zone Node accepted but PostgreSQL refused: the same 400 as a bad format.
const sendUnsupportedTimeZone = (res: Response) => sendInvalidQuery(res, [{ path: "timeZone", message: TIME_ZONE_RULE }]);

// Each running report holds one of the pool's 10 connections, which redirects
// also need, so only a few run at once and the rest wait without a connection.
const MAX_RUNNING_REPORTS = 2;
const MAX_WAITING_REPORTS = 20;
class ReportsBusyError extends Error {}
// The same answer as auth.ts when busy, but reports take seconds, so clients wait longer.
const sendBusy = (res: Response) => res.set("Retry-After", "5").status(503).json({ error: "Server is busy, please try again" });

// /api/analytics routes. Order of checks: session, rate limit (one limit for both
// reports), id format, query format, a free report slot, then ownership and
// PostgreSQL's time-zone check in the service.
// Reports are private and change with every click, so nothing here is cached.
export function createAnalyticsRouter(deps: AppDeps): Router {
  const router = Router();
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the other limits; use a shared store if we run more than one instance (Milestone 7)
  const reportsByUser = createRateLimiter({ limit: 60, windowMs: 60_000 });
  // shortcut: per-process cap, tune to the pool size and instance count at deployment (Milestone 7)
  const limitReports = createConcurrencyLimit(MAX_RUNNING_REPORTS, MAX_WAITING_REPORTS, () => new ReportsBusyError());

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(createRequireAuth(deps));
  router.use((req, res, next) => {
    const allowance = reportsByUser.consume(req.user!.id);
    if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    next();
  });

  router.get("/links/:id", async (req, res) => {
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    const query = analyticsQuery.safeParse(req.query);
    if (!query.success) return sendInvalidQuery(res, query.error);
    try {
      const report = await limitReports(() => getLinkAnalytics(deps.prisma, req.user!.id, req.params.id, query.data));
      if (report === null) return sendLinkNotFound(res);
      const { link, ...rest } = report;
      res.json({ link: toLinkResponse(link, deps.links.publicBaseUrl), ...rest });
    } catch (error) {
      if (error instanceof ReportsBusyError) return sendBusy(res);
      if (!(error instanceof UnsupportedTimeZoneError)) throw error;
      sendUnsupportedTimeZone(res);
    }
  });

  // The whole account (A6). The service scopes every query to this user's links.
  router.get("/", async (req, res) => {
    const query = analyticsQuery.safeParse(req.query);
    if (!query.success) return sendInvalidQuery(res, query.error);
    try {
      res.json(await limitReports(() => getAccountAnalytics(deps.prisma, req.user!.id, query.data)));
    } catch (error) {
      if (error instanceof ReportsBusyError) return sendBusy(res);
      if (!(error instanceof UnsupportedTimeZoneError)) throw error;
      sendUnsupportedTimeZone(res);
    }
  });

  return router;
}
