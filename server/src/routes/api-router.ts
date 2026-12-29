import { Router } from "express";
import type { AppDeps } from "../app.js";
import { createCsrfGuard } from "../security/csrf-guard.js";
import { createAnalysisRouter } from "./analysis.js";
import { createAnalyticsRouter } from "./analytics.js";
import { createAuthRouter } from "./auth.js";
import { createDatabaseHealthHandler, healthHandler } from "./health.js";
import { createLinksRouter } from "./links.js";

// Every API route, with paths relative to /api. createApp mounts this router
// once, at API_PREFIX. Subrouters for later milestones (links, analytics, AI,
// profiles) are added here, never mounted at the top level themselves.
export function createApiRouter(deps: AppDeps): Router {
  const api = Router();

  // CSRF first: every POST/PUT/PATCH/DELETE under /api must come from APP_ORIGIN.
  api.use(createCsrfGuard(deps.auth.appOrigin));

  // Liveness check: lets us (and later the hosting platform) confirm the API is up.
  api.get("/health", healthHandler);
  // Database check: 200 when PostgreSQL answers, 503 when it does not.
  api.get("/health/db", createDatabaseHealthHandler(deps));

  api.use("/auth", createAuthRouter(deps));
  // Before the links router, which checks the session for everything below /links.
  api.use("/links", createAnalysisRouter(deps));
  api.use("/links", createLinksRouter(deps));
  api.use("/analytics", createAnalyticsRouter(deps));

  return api;
}
