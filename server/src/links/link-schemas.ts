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
