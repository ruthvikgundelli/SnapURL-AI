import type { RequestHandler } from "express";
import type { AppDeps } from "../app.js";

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

// A short, safe label for logs. The error message is never used, because
// driver messages can contain the connection URL (and so the password).
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code: unknown = (error as { code?: unknown }).code;
  const isPlainCode = typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code);
  return isPlainCode ? `${error.name}: ${code}` : error.name;
}
