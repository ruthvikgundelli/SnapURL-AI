// Short links are served from the site root: /abc1234 or /my-alias. Any first
// path segment the application uses itself must be listed here, so that:
// - the route registry (route-registry.ts) refuses to mount any other top-level path, and
// - Milestone 3's code generator and alias validator refuse these words as short codes.
// Without this list, a link with alias "api" or "dashboard" could collide with a real route.
//
// Entries are lowercase single segments, because short codes are stored lowercase.
// Add new client pages here in the same change that creates them.

// The one prefix for every API route, mounted once in createApp.
export const API_PREFIX = "api";

export const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  // Application
  API_PREFIX, "auth", "login", "logout", "register", "signup", "signin", "dashboard", "analytics",
  "ai-insights", "insights", "links", "profile", "profiles", "settings", "account", "u", "p", "user",
  "users", "index",
  // Infrastructure
  "health", "healthz", "ready", "readyz", "metrics", "status", "admin", "internal", "debug",
  // Static and frontend
  "assets", "static", "public", "img", "images", "css", "js", "fonts", "well-known",
  // Brand and policy
  "www", "app", "docs", "help", "support", "about", "terms", "privacy", "contact", "blog", "snapurl",
]);
