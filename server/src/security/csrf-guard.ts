import type { RequestHandler } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Blocks cross-site requests that change state (CSRF). Browsers send an Origin
// header on every POST/PUT/PATCH/DELETE, so it must exactly match our frontend.
// Non-browser clients (curl, tests) send Origin themselves. Sec-Fetch-Site,
// when a browser sends it, is a second signal for the same check.
export function createCsrfGuard(allowedOrigin: string): RequestHandler {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();

    const fetchSite = req.get("sec-fetch-site");
    const crossSite = fetchSite === "cross-site" || fetchSite === "none";
    if (crossSite || req.get("origin") !== allowedOrigin) {
      res.status(403).json({ error: "Request origin not allowed" });
      return;
    }
    next();
  };
}
