import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import { STATUS_CODES } from "node:http";
import type { CookieConfig } from "./auth/cookies.js";
import type { SessionTokenConfig } from "./auth/tokens.js";
import type { ClickBuffer } from "./clicks/click-buffer.js";
import { describeError } from "./errors/describe-error.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { createApiRouter } from "./routes/api-router.js";
import { createRedirectRouter } from "./routes/redirect.js";
import { API_PREFIX } from "./routes/reserved-paths.js";
import { createRouteRegistry, type RouteRegistry } from "./routes/route-registry.js";

// Session settings, built by index.ts from the validated environment:
// key (JWT_SECRET bytes) and optional now() for tokens, secureCookie for the
// cookie, and appOrigin (APP_ORIGIN) for the CSRF guard.
export interface AuthConfig extends SessionTokenConfig, CookieConfig {
  appOrigin: string;
}

// Link settings, built by index.ts from the validated environment.
export interface LinkConfig {
  // The public origin short links are served from, e.g. "https://snap.example".
  publicBaseUrl: string;
  // Link creations allowed per user per minute.
  createLimitPerMinute: number;
}

// Everything the app needs from outside. index.ts passes the real objects;
// tests pass fakes.
export interface AppDeps {
  prisma: PrismaClient;
  auth: AuthConfig;
  links: LinkConfig;
  // The redirect only hands clicks to the buffer; index.ts owns its lifecycle.
  clickBuffer: Pick<ClickBuffer, "record">;
  // Daily limits for AI analysis. Left out when AI is off: requests are then refused.
  analysis?: { perUser: number; total: number };
  // Tests may inject a registry to inspect what was mounted.
  routeRegistry?: RouteRegistry;
}

// Builds the Express application without starting a server.
// Keeping this separate from `listen()` lets tests import the app directly.
// Building the app never queries the database.
export function createApp(deps: AppDeps): Express {
  const app = express();
  const registry = deps.routeRegistry ?? createRouteRegistry();

  // Parse JSON request bodies (limit protects against oversized payloads).
  app.use(express.json({ limit: "100kb" }));

  // Mounting order is fixed:
  // 1. express.json (above)
  // 2. the single parent API router, the only mount at /api
  // 3. the redirect route GET /:code, mounted without a path, after /api
  // 4. notFoundHandler, then errorHandler
  // Every mount with a top-level path goes through registry.mount.
  // The redirect router is mounted without a path and claims no top-level segment.
  registry.mount(app, API_PREFIX, createApiRouter(deps));
  app.use(createRedirectRouter(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

// Runs when no route matched the request.
const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
};

// Central error handler. Express recognises it by its four parameters.
// Express 5 also forwards errors thrown in async route handlers here.
//
// An error's own message is never logged or sent: Node's JSON parse errors
// quote the request body (which may hold a password), and Prisma errors embed
// the failing row (which may hold a password hash). Routes that want a specific
// client message send their own response instead of throwing.
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // Errors from body parsing (e.g. malformed JSON, too large) carry a 4xx status.
  const status =
    typeof err?.status === "number" && err.status >= 400 && err.status < 500
      ? err.status
      : 500;

  if (status === 500) {
    // Name and plain code only, e.g. "Unhandled error (PrismaClientKnownRequestError: P2002)".
    console.error(`Unhandled error (${describeError(err)})`);
    res.status(500).json({ error: "Internal server error" });
    return;
  }

  const message =
    err?.type === "entity.parse.failed"
      ? "Malformed JSON request body"
      : (STATUS_CODES[status] ?? "Bad Request");
  res.status(status).json({ error: message });
};
