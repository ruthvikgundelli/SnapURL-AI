import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { referrerOrigin, toClickEvent } from "./click-event.js";

// A stand-in request: toClickEvent only reads headers through req.get().
function fakeRequest(headers: Record<string, string>): Request {
  return { get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

describe("referrerOrigin", () => {
  it("keeps only the origin of an http(s) URL", () => {
    expect(referrerOrigin("https://news.example/path/to?x=1#top")).toBe("https://news.example");
    expect(referrerOrigin("http://blog.example/")).toBe("http://blog.example");
  });

  it("keeps a non-default port", () => {
    expect(referrerOrigin("http://localhost:5173/page")).toBe("http://localhost:5173");
  });

  // The clicks index entry size limits the referrer: a longer one would fail the whole batch insert.
  it("keeps an origin of exactly 1024 characters and drops one of 1025", () => {
    const host = (length: number) => `${"a".repeat(length - "https://".length - ".example".length)}.example`;
    expect(referrerOrigin(`https://${host(1024)}/path`)).toBe(`https://${host(1024)}`);
    expect(referrerOrigin(`https://${host(1025)}/path`)).toBeNull();
  });

  it.each([["ftp://files.example/a"], ["not a url"], [""], [undefined]])("returns null for %j", (header) => {
    expect(referrerOrigin(header)).toBeNull();
  });
});

describe("toClickEvent", () => {
  it("builds an event with the link id, origin-only referrer, user agent and no country", () => {
    const before = Date.now();
    const event = toClickEvent(
      "link-1",
      fakeRequest({ "user-agent": "Mozilla/5.0", referer: "https://news.example/path?x=1" }),
    );

    // Exactly these fields: no IP address or other request data.
    expect(Object.keys(event).sort()).toEqual(["clickedAt", "country", "linkId", "referrer", "userAgent"]);
    expect(event).toMatchObject({
      linkId: "link-1",
      referrer: "https://news.example",
      userAgent: "Mozilla/5.0",
      country: null,
    });
    expect(event.clickedAt).toBeInstanceOf(Date);
    expect(event.clickedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("truncates the user agent to 512 characters", () => {
    const event = toClickEvent("link-1", fakeRequest({ "user-agent": "a".repeat(600) }));

    expect(event.userAgent).toBe("a".repeat(512));
  });

  it("stores null for a missing user agent and referrer", () => {
    const event = toClickEvent("link-1", fakeRequest({}));

    expect(event.userAgent).toBeNull();
    expect(event.referrer).toBeNull();
  });
});
