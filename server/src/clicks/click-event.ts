import type { Request } from "express";
import type { ClickEvent } from "./click-buffer.js";

// Matches the clicks.user_agent column, VarChar(512).
const MAX_USER_AGENT_LENGTH = 512;

// The origin (scheme://host[:port]) of an http(s) Referer, else null. The path,
// query and fragment can carry personal data, so they are never stored.
export function referrerOrigin(header: string | undefined): string | null {
  if (!header) return null;
  try {
    const url = new URL(header);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null; // not a valid absolute URL
  }
}

// The click to record for a redirect to linkId. Reads only the User-Agent and
// Referer headers: the visitor's IP address is never read or stored.
export function toClickEvent(linkId: string, req: Request): ClickEvent {
  return {
    linkId,
    clickedAt: new Date(),
    referrer: referrerOrigin(req.get("referer")),
    userAgent: req.get("user-agent")?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
    country: null, // deferred: needs the IP, which is not read
  };
}
