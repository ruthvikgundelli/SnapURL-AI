import { z } from "zod";
import { aliasSchema } from "./short-code.js";

const URL_MAX_LENGTH = 2048;
// Spaces and ASCII control characters, which the URL parser would silently
// drop or encode, so the stored string would no longer be what was validated.
const WHITESPACE_OR_CONTROL = /[\u0000- \u007f]/;

// "snap.example." and "snap.example" are the same host.
const hostnameOf = (url: URL) => url.hostname.replace(/\.$/, "");

// The destination URL: trimmed, then validated with the URL parser, and stored
// exactly as submitted. It must be http(s), at most 2048 characters, and not on
// SnapURL's own hostname (any scheme or port), which would redirect to another
// short link or loop. Messages never include the submitted value.
function destinationUrl(publicBaseUrl: string) {
  const ownHostname = hostnameOf(new URL(publicBaseUrl));
  return z
    .string({ error: "URL is required" })
    .trim()
    .max(URL_MAX_LENGTH, { error: `URL must be at most ${URL_MAX_LENGTH} characters` })
    .superRefine((value, ctx) => {
      const fail = (message: string) => ctx.addIssue({ code: "custom", message });
      if (WHITESPACE_OR_CONTROL.test(value)) return fail("URL must not contain spaces or control characters");
      if (!URL.canParse(value)) return fail("URL must be a valid absolute URL");
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") return fail("URL must start with http:// or https://");
      if (hostnameOf(url) === ownHostname) return fail("URL cannot point to SnapURL itself");
    });
}

// Body of POST /api/links. .strict() rejects unknown keys (expiresAt arrives in T14).
export function createLinkBody(publicBaseUrl: string) {
  return z
    .object({
      url: destinationUrl(publicBaseUrl),
      alias: aliasSchema.optional(),
    })
    .strict();
}

export type CreateLinkInput = z.infer<ReturnType<typeof createLinkBody>>;

// Body of PATCH /api/links/:id: only the destination URL, with the creation
// rules. .strict() refuses anything else, so the code or alias never changes.
export function updateLinkBody(publicBaseUrl: string) {
  return z.object({ url: destinationUrl(publicBaseUrl) }).strict();
}

// The :id route parameter. Checked before any query, because PostgreSQL rejects
// a malformed uuid with an error; the route answers it with 404 (D4).
export const linkIdParam = z.uuid();

const LIMIT_RULE = "Limit must be a whole number from 1 to 100";

// Query of GET /api/links. Express gives strings, or arrays when a parameter is
// repeated (refused). An empty limit means the default. Unknown parameters are
// ignored, as is usual for GET.
export const listQuery = z.object({
  limit: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce
      .number({ error: LIMIT_RULE })
      .int({ error: LIMIT_RULE })
      .min(1, { error: LIMIT_RULE })
      .max(100, { error: LIMIT_RULE })
      .default(20),
  ),
  cursor: z.string({ error: "Cursor must be a single string" }).optional(),
});

export type ListQuery = z.infer<typeof listQuery>;
