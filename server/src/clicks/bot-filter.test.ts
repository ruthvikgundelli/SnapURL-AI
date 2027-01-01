import { readFileSync } from "node:fs";
import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { BOT_PATTERN, shouldRecordClick } from "./bot-filter.js";

// The pattern approved in S2, copied here so a change to the code shows up as a test failure.
const APPROVED_PATTERN =
  "(?<!cu)bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|embedly|preview|headless|curl|wget|python-requests|go-http-client";

const BROWSER_UA = "Mozilla/5.0";

// A stand-in request: shouldRecordClick only reads the method and headers through req.get().
function fakeRequest(method: string, headers: Record<string, string>): Request {
  return { method, get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

describe("shouldRecordClick", () => {
  it("counts a GET from a browser user agent", () => {
    expect(shouldRecordClick(fakeRequest("GET", { "user-agent": BROWSER_UA }))).toBe(true);
  });

  // D8, carried over from T12: HEAD is redirected but never counted.
  it("does not count HEAD", () => {
    expect(shouldRecordClick(fakeRequest("HEAD", { "user-agent": BROWSER_UA }))).toBe(false);
  });

  // Chrome sends "prefetch;prerender" for prerendering; header values are matched case-insensitively.
  it.each([
    ["purpose", "prefetch"],
    ["sec-purpose", "prefetch"],
    ["sec-purpose", "prefetch;prerender"],
    ["purpose", "Prefetch"],
  ])("does not count a prefetch (%s: %s)", (header, value) => {
    expect(shouldRecordClick(fakeRequest("GET", { "user-agent": BROWSER_UA, [header]: value }))).toBe(false);
  });

  // Only a prefetch purpose is filtered: ordinary browser headers do not stop a click.
  it("still counts a browser GET that carries unrelated headers", () => {
    const headers = { "user-agent": BROWSER_UA, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    expect(shouldRecordClick(fakeRequest("GET", headers))).toBe(true);
  });

  it("does not count a request without a User-Agent", () => {
    expect(shouldRecordClick(fakeRequest("GET", {}))).toBe(false);
  });

  it("does not count an empty User-Agent", () => {
    expect(shouldRecordClick(fakeRequest("GET", { "user-agent": "" }))).toBe(false);
  });

  // Plain curl sends a non-empty User-Agent, so the bot pattern is what filters it.
  it("does not count curl, because its User-Agent matches the bot pattern", () => {
    expect(BOT_PATTERN.test("curl/8.7.1")).toBe(true);
    expect(shouldRecordClick(fakeRequest("GET", { "user-agent": "curl/8.7.1" }))).toBe(false);
  });

  it.each(["Googlebot/2.1", "facebookexternalhit/1.1", "Mozilla/5.0 HeadlessChrome/120"])(
    "does not count the bot user agent %s (case-insensitive)",
    (userAgent) => {
      expect(shouldRecordClick(fakeRequest("GET", { "user-agent": userAgent }))).toBe(false);
    },
  );

  // Cubot is a phone brand, so its name must not count as "bot".
  it.each(["Mozilla/5.0 (Linux; Android 10; CUBOT_X19) Chrome/120.0 Mobile Safari/537.36", "cubot"])(
    "counts a visit from a Cubot phone (%s)",
    (userAgent) => {
      expect(shouldRecordClick(fakeRequest("GET", { "user-agent": userAgent }))).toBe(true);
    },
  );

  it.each(["bingbot/2.0", "TelegramBot", "Slackbot 1.0", "bot", "Mozilla/5.0 (Linux; CUBOT_X19) Googlebot/2.1"])(
    "still does not count %s despite the Cubot exception",
    (userAgent) => {
      expect(shouldRecordClick(fakeRequest("GET", { "user-agent": userAgent }))).toBe(false);
    },
  );
});

describe("BOT_PATTERN", () => {
  it("is exactly the approved pattern, case-insensitive", () => {
    expect(BOT_PATTERN.source).toBe(APPROVED_PATTERN);
    expect(BOT_PATTERN.flags).toContain("i");
  });

  // S2: the policy document lists exactly the pattern the code uses.
  it("appears verbatim in docs/analytics-policy.md", () => {
    const policy = readFileSync(new URL("../../../docs/analytics-policy.md", import.meta.url), "utf8");
    expect(policy).toContain(BOT_PATTERN.source);
  });
});
