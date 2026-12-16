import { Router } from "express";
import type { AppDeps } from "../app.js";
import { createRequireAuth } from "../auth/require-auth.js";
import { createLinkBody } from "../links/link-schemas.js";
import { AliasTakenError, createLink, toLinkResponse } from "../links/link-service.js";
import { sendInvalidBody } from "./validation-error.js";

// /api/links routes: HTTP only (validation, status codes). The work happens in
// link-service.ts. The CSRF guard in api-router.ts has already checked Origin,
// and every route here requires a session, checked before the body.
export function createLinksRouter(deps: AppDeps): Router {
  const router = Router();
  const { publicBaseUrl } = deps.links;
  const body = createLinkBody(publicBaseUrl);

  router.use(createRequireAuth(deps));

  router.post("/", async (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return sendInvalidBody(res, parsed.error);
    try {
      // requireAuth has set req.user.
      const link = await createLink(deps.prisma, req.user!.id, parsed.data);
      res.status(201).json(toLinkResponse(link, publicBaseUrl));
    } catch (error) {
      if (!(error instanceof AliasTakenError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });

  return router;
}
