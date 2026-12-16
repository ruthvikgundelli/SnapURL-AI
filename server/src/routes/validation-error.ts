import type { Response } from "express";
import type { z } from "zod";

// 400 with the field paths and our fixed messages; submitted values are never included.
export function sendInvalidBody(res: Response, error: z.ZodError): void {
  const issues = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  res.status(400).json({ error: "Invalid request body", issues });
}
