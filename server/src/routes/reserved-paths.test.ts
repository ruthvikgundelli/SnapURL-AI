import { describe, expect, it } from "vitest";
import { API_PREFIX, RESERVED_SEGMENTS } from "./reserved-paths.js";

// Short links live at the site root (/abc1234, /my-alias). Every first path
// segment the application uses itself must be in RESERVED_SEGMENTS, so that
// Milestone 3's code generator and alias validator can refuse it.
describe("RESERVED_SEGMENTS", () => {
  it("contains the API prefix", () => {
    expect(API_PREFIX).toBe("api");
    expect(RESERVED_SEGMENTS.has(API_PREFIX)).toBe(true);
  });

  it("contains every page name of the planned client (frontend/ mockups)", () => {
    const pages = ["index", "login", "register", "dashboard", "analytics", "ai-insights", "profile", "settings"];
    for (const page of pages) expect(RESERVED_SEGMENTS.has(page), page).toBe(true);
  });

  it("contains seven-letter words a random 7-character code could produce", () => {
    for (const word of ["profile", "privacy", "support", "account", "healthz"]) {
      expect(RESERVED_SEGMENTS.has(word), word).toBe(true);
    }
  });

  // Short codes are stored lowercase (database CHECK constraint) and are a
  // single segment. An entry with an uppercase letter, slash or dot could never
  // equal a code, so it would protect nothing.
  it("holds only lowercase single-segment entries that a short code could equal", () => {
    for (const segment of RESERVED_SEGMENTS) {
      expect(segment, segment).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    }
  });
});
