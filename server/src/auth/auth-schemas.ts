import { z } from "zod";
import { countCodePoints, normalizePassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./password.js";

// Request bodies for the auth routes. .strict() rejects unknown keys, and
// messages never include the submitted values.

// Trimmed and lowercased first (the users table only stores lowercase emails),
// then checked as an email address of at most 254 characters.
const email = z
  .string({ error: "Email is required" })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: "Invalid email address" }).max(254, { error: "Email is too long" }));

// Normalised to NFC (the same form hashPassword uses), then length-checked in
// code points. normalizePassword returns null for malformed Unicode.
function password(minLength: number, message: string) {
  return z.string({ error: "Password is required" }).transform((raw, ctx) => {
    const normalized = normalizePassword(raw);
    const length = normalized === null ? -1 : countCodePoints(normalized);
    if (normalized === null || length < minLength || length > PASSWORD_MAX_LENGTH) {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return normalized;
  });
}

export const registerBody = z
  .object({
    email,
    password: password(PASSWORD_MIN_LENGTH, `Password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`),
    name: z.string().trim().min(1, { error: "Name cannot be empty" }).max(100, { error: "Name is too long" }).optional(),
  })
  .strict();

// Login only rejects impossible passwords; the policy message is not repeated.
export const loginBody = z
  .object({
    email,
    password: password(1, "Invalid password"),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerBody>;
export type LoginInput = z.infer<typeof loginBody>;
