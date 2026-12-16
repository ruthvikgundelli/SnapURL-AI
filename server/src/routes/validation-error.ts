import type { Response } from "express";
import type { z } from "zod";

// Field paths and our fixed messages only; submitted values are never included.
const issuesOf = (error: z.ZodError) =>
  error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));

// 400 for an invalid JSON body.
export function sendInvalidBody(res: Response, error: z.ZodError): void {
  res.status(400).json({ error: "Invalid request body", issues: issuesOf(error) });
}

// 400 for invalid query parameters, in the same shape.
export function sendInvalidQuery(res: Response, issues: { path: string; message: string }[] | z.ZodError): void {
  res.status(400).json({ error: "Invalid query parameters", issues: Array.isArray(issues) ? issues : issuesOf(issues) });
}
