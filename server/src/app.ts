import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import { STATUS_CODES } from "node:http";
import type { CookieConfig } from "./auth/cookies.js";
import type { SessionTokenConfig } from "./auth/tokens.js";
import { describeError } from "./errors/describe-error.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import { createAuthRouter } from "./routes/auth.js";
import { createDatabaseHealthHandler, healthHandler } from "./routes/health.js";
import { createCsrfGuard } from "./security/csrf-guard.js";

// Session settings, built by index.ts from the validated environment:
// key (JWT_SECRET bytes) and optional now() for tokens, secureCookie for the
// cookie, and appOrigin (APP_ORIGIN) for the CSRF guard.
export interface AuthConfig extends SessionTokenConfig, CookieConfig {
  appOrigin: string;
}

// Everything the app needs from outside. index.ts passes the real objects;
// tests pass fakes. (Milestone 3 adds more fields here.)
export interface AppDeps {
  prisma: PrismaClient;
  auth: AuthConfig;
}

// Builds the Express application without starting a server.
// Keeping this separate from `listen()` lets tests import the app directly.
// Building the app never queries the database.
export function createApp(deps: AppDeps): Express {
  const app = express();

  // Parse JSON request bodies (limit protects against oversized payloads).
  app.use(express.json({ limit: "100kb" }));

  // CSRF: every POST/PUT/PATCH/DELETE under /api must come from APP_ORIGIN.
  app.use("/api", createCsrfGuard(deps.auth.appOrigin));

  // Liveness check: lets us (and later the hosting platform) confirm the API is up.
  app.get("/api/health", healthHandler);
  // Database check: 200 when PostgreSQL answers, 503 when it does not.
  app.get("/api/health/db", createDatabaseHealthHandler(deps));

  app.use("/api/auth", createAuthRouter(deps));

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
