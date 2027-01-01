import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { referrerOrigin, toClickEvent } from "./click-event.js";

// A stand-in request: toClickEvent only reads headers through req.get().
function fakeRequest(headers: Record<string, string>): Request {
  return { get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

// Average heap bytes each click keeps alive after garbage collection, once its request is gone.
function heapPerClick(count: number, headersFor: (index: number) => Record<string, string>): number {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  gc();
  const before = process.memoryUsage().heapUsed;
  const clicks = Array.from({ length: count }, (_, i) => toClickEvent("link-1", fakeRequest(headersFor(i))));
  gc();
  const used = process.memoryUsage().heapUsed - before;
  expect(clicks).toHaveLength(count); // still referenced, so the clicks were not collected
  return used / count;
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

  it.each([
    ["HTTPS://News.Example:443/a", "https://news.example"],
    ["https://user:secret@news.example/a", "https://news.example"],
    ["https://bücher.example/a", "https://xn--bcher-kva.example"],
  ])("normalizes %s to %s", (header, origin) => {
    expect(referrerOrigin(header)).toBe(origin);
  });

  it("keeps only the origin of a very long URL", () => {
    expect(referrerOrigin(`https://www.long-news-host.example/${"p".repeat(15_000)}`)).toBe(
      "https://www.long-news-host.example",
    );
  });

  // URL.origin slices the host out of the full URL, and V8 can keep that URL in memory
  // for a host of 13 or more characters (shorter slices are copied).
  it("does not keep a very long referrer URL in memory", () => {
    const perClick = heapPerClick(1_000, (i) => ({
      referer: Buffer.from(`https://www.long-news-host.example/${i}/`.padEnd(15_000, "p")).toString("latin1"),
    }));

    expect(perClick).toBeLessThan(3_000);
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

  it.each([1, 511, 512])("keeps a user agent of %d characters unchanged", (length) => {
    const userAgent = "é".repeat(length); // Node decodes header bytes as Latin-1, so non-ASCII can occur

    expect(toClickEvent("link-1", fakeRequest({ "user-agent": userAgent })).userAgent).toBe(userAgent);
  });

  it("keeps exactly the first 512 characters of an oversized user agent", () => {
    const event = toClickEvent("link-1", fakeRequest({ "user-agent": "é".repeat(512) + "x".repeat(14_488) }));

    expect(event.userAgent).toBe("é".repeat(512));
  });

  // A plain slice() of a long string can keep the whole original in memory (V8 sliced strings),
  // so each buffered click would hold its full header.
  it("does not keep an oversized user agent header in memory", () => {
    const perClick = heapPerClick(1_000, (i) => ({
      "user-agent": Buffer.from(`${i} `.padEnd(15_000, "x")).toString("latin1"),
    }));

    expect(perClick).toBeLessThan(3_000);
  });

  it("stores null for a missing user agent and referrer", () => {
    const event = toClickEvent("link-1", fakeRequest({}));

    expect(event.userAgent).toBeNull();
    expect(event.referrer).toBeNull();
  });
});
