import type { RequestHandler } from "express";
import type { AppDeps } from "../app.js";
import { describeError } from "../errors/describe-error.js";

// Liveness: confirms the API process is up. Never touches the database, so the
// frontend's "API online" badge does not depend on PostgreSQL.
export const healthHandler: RequestHandler = (_req, res) => {
  res.json({ status: "ok" });
};

// Readiness of the database: runs `SELECT 1` and reports 200 or 503.
// The response body is always one of two fixed shapes, never error details.
export function createDatabaseHealthHandler(deps: Pick<AppDeps, "prisma">): RequestHandler {
  return async (_req, res) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ok", database: "ok" });
    } catch (error) {
      console.error(`Database health check failed (${describeError(error)})`);
      res.status(503).json({ status: "error", database: "unreachable" });
    }
  };
}
