import { Router, type Response } from "express";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { decodeCursor, InvalidCursorError, type Cursor } from "../links/cursor.js";
import { createLinkBody, linkIdParam, listQuery, updateLinkBody } from "../links/link-schemas.js";
import {
  AliasTakenError,
  createLink,
  deleteLink,
  getLink,
  listLinks,
  ProfileFullError,
  toLinkResponse,
  updateLink,
} from "../links/link-service.js";
import { createRateLimiter, sendTooManyRequests } from "../security/rate-limiter.js";
import { sendInvalidBody, sendInvalidQuery } from "./validation-error.js";

// One answer for a malformed id, a missing link and another user's link, so
// they cannot be told apart (D4). The id is never echoed.
export const sendLinkNotFound = (res: Response) => res.status(404).json({ error: "Link not found" });

// /api/links routes: HTTP only (validation, status codes). The work happens in
// link-service.ts. The CSRF guard in api-router.ts has already checked Origin,
// and every route here requires a session. Creation is then rate-limited per
// user, before the body is validated. Valid title changes have their own limit.
export function createLinksRouter(deps: AppDeps): Router {
  const router = Router();
  const { publicBaseUrl } = deps.links;
  const body = createLinkBody(publicBaseUrl);
  const updateBody = updateLinkBody(publicBaseUrl);
  // Per user id, so one account cannot fill the table (M7).
  // shortcut: counts live in this process's memory (reset on restart, not shared
  // between instances), like the auth limits; use a shared store if we run more than one instance (Milestone 7)
  const createsByUser = createRateLimiter({ limit: deps.links.createLimitPerMinute, windowMs: 60_000 });
  // Showing, renaming and hiding on the profile, because showing takes a lock.
  const titleChangesByUser = createRateLimiter({ limit: 30, windowMs: 60_000 });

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

  // The caller's links, one page at a time (M2). GET is not rate-limited.
  router.get("/", async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) return sendInvalidQuery(res, parsed.error);
    let cursor: Cursor | null = null;
    if (parsed.data.cursor !== undefined) {
      try {
        cursor = decodeCursor(parsed.data.cursor);
      } catch (error) {
        if (!(error instanceof InvalidCursorError)) throw error;
        return sendInvalidQuery(res, [{ path: "cursor", message: error.message }]);
      }
    }
    const page = await listLinks(deps.prisma, req.user!.id, { limit: parsed.data.limit, cursor });
    res.json({ links: page.links.map((link) => toLinkResponse(link, publicBaseUrl)), nextCursor: page.nextCursor });
  });

  // One of the caller's links (M3). Each route checks the id's format before
  // any query.
  router.get("/:id", async (req, res) => {
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    const link = await getLink(deps.prisma, req.user!.id, req.params.id);
    if (link === null) return sendLinkNotFound(res);
    res.json(toLinkResponse(link, publicBaseUrl));
  });

  router.patch("/:id", async (req, res) => {
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    const parsed = updateBody.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    if (parsed.data.profileTitle !== undefined) {
      const allowance = titleChangesByUser.consume(req.user!.id);
      if (!allowance.allowed) return sendTooManyRequests(res, allowance.retryAfterSeconds);
    }
    try {
      const link = await updateLink(deps.prisma, req.user!.id, req.params.id, parsed.data);
      if (link === null) return sendLinkNotFound(res);
      res.json(toLinkResponse(link, publicBaseUrl));
    } catch (error) {
      if (!(error instanceof ProfileFullError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });

  router.delete("/:id", async (req, res) => {
    if (!linkIdParam.safeParse(req.params.id).success) return sendLinkNotFound(res);
    if (!(await deleteLink(deps.prisma, req.user!.id, req.params.id))) return sendLinkNotFound(res);
    res.status(204).end();
  });

  return router;
}
