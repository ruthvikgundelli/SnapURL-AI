import type { Request } from "express";

// User agents that are not people following a link (S2), matched as a
// case-insensitive substring. docs/analytics-policy.md lists exactly this
// pattern, and a unit test checks that they match. Plain curl sends
// "curl/<version>", so it is caught here, not by the empty User-Agent rule.
export const BOT_PATTERN =
  /(?<!cu)bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|embedly|preview|headless|curl|wget|python-requests|go-http-client/i;

// A browser prefetch or prerender: "prefetch", or "prefetch;prerender" from Chrome.
const isPrefetch = (value: string | undefined) => value?.toLowerCase().includes("prefetch") ?? false;

// The one decision point for whether a redirect counts as a click. Every
// request still gets its redirect; this only decides what is recorded.
export function shouldRecordClick(req: Request): boolean {
  // D8: HEAD is redirected but never counted. Express routes it to GET handlers.
  if (req.method !== "GET") return false;
  if (isPrefetch(req.get("purpose")) || isPrefetch(req.get("sec-purpose"))) return false;
  const userAgent = req.get("user-agent");
  if (!userAgent) return false; // missing or empty
  return !BOT_PATTERN.test(userAgent);
}
