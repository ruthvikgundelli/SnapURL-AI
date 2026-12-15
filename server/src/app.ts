import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import type { PrismaClient } from "./generated/prisma/client.js";
import { createDatabaseHealthHandler, healthHandler } from "./routes/health.js";

// Everything the app needs from outside. index.ts passes the real objects;
// tests pass fakes. (Milestone 3 adds more fields here.)
export interface AppDeps {
  prisma: PrismaClient;
}

// Builds the Express application without starting a server.
// Keeping this separate from `listen()` lets tests import the app directly.
// Building the app never queries the database.
export function createApp(deps: AppDeps): Express {
  const app = express();

  // Parse JSON request bodies (limit protects against oversized payloads).
  app.use(express.json({ limit: "100kb" }));

  // Liveness check: lets us (and later the hosting platform) confirm the API is up.
  app.get("/api/health", healthHandler);
  // Database check: 200 when PostgreSQL answers, 503 when it does not.
  app.get("/api/health/db", createDatabaseHealthHandler(deps));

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
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // Errors from body parsing (e.g. malformed JSON) carry a 4xx status.
  const status =
    typeof err?.status === "number" && err.status >= 400 && err.status < 500
      ? err.status
      : 500;

  if (status === 500) {
    console.error(err);
  }

  // Never leak internal error details to the client for server errors.
  const message = status === 500 ? "Internal server error" : err.message;
  res.status(status).json({ error: message });
};
