import { Router } from "express";
import type { AppDeps } from "../app.js";
import { toClickEvent } from "../clicks/click-event.js";
import { describeError } from "../errors/describe-error.js";
import { isLookupableCode } from "../links/short-code.js";

// The public redirect GET /:code (M4). createApp mounts it without a path, after
// /api and before the 404 handler. Every visit reads PostgreSQL by the unique
// short_code (no cache), so an edit or delete applies on the next visit. 302,
// not 301, so browsers don't cache the redirect. Express also routes HEAD here.
// A GET hands one click to the buffer synchronously; the 302 never waits for
// the database (the buffer writes in the background).
export function createRedirectRouter(deps: AppDeps): Router {
  const router = Router();

  router.get("/:code", async (req, res, next) => {
    // Codes are stored lowercase. A reserved word or malformed code is not a
    // short link: leave it to the app's 404 handler, without a lookup.
    const shortCode = req.params.code.toLowerCase();
    if (!isLookupableCode(shortCode)) return next();

    const link = await deps.prisma.link.findUnique({ where: { shortCode }, select: { id: true, originalUrl: true } });
    if (link === null) return res.status(404).json({ error: "Short link not found" });

    // HEAD is redirected but never counted (D8). A failure to record a click
    // never breaks the redirect.
    if (req.method === "GET") {
      try {
        deps.clickBuffer.record(toClickEvent(link.id, req));
      } catch (error) {
        console.error(`Click not recorded (${describeError(error)})`);
      }
    }
    res.redirect(302, link.originalUrl);
  });

  return router;
}
