import type { Request } from "express";
import type { ClickEvent } from "./click-buffer.js";

// A longer value would make PostgreSQL reject the whole batch insert. The user
// agent matches its VarChar(512) column. The referrer is below its VarChar(2048)
// column because both are copied into the (link_id, clicked_at) index, whose entries
// must fit in 2,704 bytes: 1,024 ASCII + 1,024 bytes of user agent leaves room.
const MAX_USER_AGENT_LENGTH = 512;
const MAX_REFERRER_LENGTH = 1024;

// The first MAX_USER_AGENT_LENGTH characters, copied through a Buffer: a plain slice()
// can keep the whole header in memory for as long as the click is buffered.
function boundedUserAgent(header: string | undefined): string | null {
  if (header === undefined) return null;
  return Buffer.from(header.slice(0, MAX_USER_AGENT_LENGTH)).toString();
}

// The origin (scheme://host[:port]) of an http(s) Referer, else null. The path,
// query and fragment can carry personal data, so they are never stored. An origin
// too long for the column is also null. Copied through a Buffer, as url.origin can
// keep the full URL in memory.
export function referrerOrigin(header: string | undefined): string | null {
  if (!header) return null;
  try {
    const url = new URL(header);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin.length <= MAX_REFERRER_LENGTH ? Buffer.from(url.origin).toString() : null;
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
    userAgent: boundedUserAgent(req.get("user-agent")),
    country: null, // deferred: needs the IP, which is not read
  };
}
