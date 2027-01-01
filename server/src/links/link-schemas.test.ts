import { describe, expect, it } from "vitest";
import { createLinkBody, linkIdParam, listQuery, updateLinkBody } from "./link-schemas.js";

const PUBLIC_BASE_URL = "https://snap.example";
const body = createLinkBody(PUBLIC_BASE_URL);

// The field paths and messages of a failed parse.
const issuesOf = (input: unknown) =>
  body.safeParse(input).error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];
const failedPaths = (input: unknown) => issuesOf(input).map((issue) => issue.path);

// Expiry times relative to now (S1): must be in the future when validated.
const inOneHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const oneSecondAgo = () => new Date(Date.now() - 1000).toISOString();

describe("createLinkBody", () => {
  // The URL is validated with the URL parser but stored exactly as submitted:
  // no lowercasing, no added "/", no re-encoding.
  it("accepts http and https URLs and keeps them exactly as submitted", () => {
    expect(body.parse({ url: "https://Example.com/Path?q=1" })).toEqual({ url: "https://Example.com/Path?q=1" });
    expect(body.parse({ url: "http://example.com" })).toEqual({ url: "http://example.com" });
    expect(body.parse({ url: "https://example.com:443/a/../b?x=%2F#frag" }).url).toBe(
      "https://example.com:443/a/../b?x=%2F#frag",
    );
  });

  it("trims surrounding whitespace, and nothing else", () => {
    expect(body.parse({ url: "  https://example.com/a  " }).url).toBe("https://example.com/a");
  });

  // The URL parser would silently drop or encode these, so the stored string
  // would differ from what was validated.
  it.each(["https://example.com/a b", "https://exa\nmple.com/", "https://example.com/\tx", "https://example.com/\u0000"])(
    "rejects whitespace or control characters inside the URL: %j",
    (url) => {
      expect(issuesOf({ url })).toEqual([
        { path: "url", message: "URL must not contain spaces or control characters" },
      ]);
    },
  );

  it.each(["javascript:alert(1)", "ftp://example.com/file", "data:text/html,hi", "mailto:a@example.com"])(
    "rejects the non-http(s) URL %s",
    (url) => {
      expect(issuesOf({ url })).toEqual([{ path: "url", message: "URL must start with http:// or https://" }]);
    },
  );

  it.each(["/relative/path", "example.com", "https://", "http//missing-colon"])("rejects %s as not an absolute URL", (url) => {
    expect(issuesOf({ url })).toEqual([{ path: "url", message: "URL must be a valid absolute URL" }]);
  });

  it("accepts exactly 2048 characters and rejects 2049", () => {
    const prefix = "https://example.com/";
    const atLimit = prefix + "a".repeat(2048 - prefix.length);
    expect(body.parse({ url: atLimit }).url).toHaveLength(2048);
    expect(issuesOf({ url: `${atLimit}a` })).toEqual([
      { path: "url", message: "URL must be at most 2048 characters" },
    ]);
  });

  // A short link to SnapURL itself would redirect to another short link, or loop.
  // The hostname decides, whatever the scheme, port, letter case or trailing dot.
  it.each([
    "https://snap.example/abc1234",
    "https://SNAP.EXAMPLE/abc1234",
    "https://snap.example:443/x",
    "http://snap.example/",
    "https://snap.example:8443/x",
    "http://snap.example:5050/x",
    "https://snap.example./x",
  ])("rejects %s, which points to SnapURL's own host", (url) => {
    expect(issuesOf({ url })).toEqual([{ path: "url", message: "URL cannot point to SnapURL itself" }]);
  });

  it("accepts other hostnames, including subdomains of SnapURL's host", () => {
    expect(body.parse({ url: "https://www.snap.example/x" }).url).toBe("https://www.snap.example/x");
    expect(body.parse({ url: "https://snap.example.org/x" }).url).toBe("https://snap.example.org/x");
  });

  it("compares against the configured base URL, e.g. localhost in development", () => {
    const local = createLinkBody("http://localhost:5050");
    expect(local.safeParse({ url: "http://LOCALHOST:5050/abc" }).success).toBe(false);
    expect(local.safeParse({ url: "http://localhost:5173/" }).success).toBe(false);
    expect(local.safeParse({ url: "http://example.com/" }).success).toBe(true);
  });

  it("requires url to be a string", () => {
    expect(issuesOf({})).toEqual([{ path: "url", message: "URL is required" }]);
    expect(issuesOf({ url: 42 })).toEqual([{ path: "url", message: "URL is required" }]);
  });

  it("delegates alias rules to aliasSchema: normalised, reserved words refused, optional", () => {
    expect(body.parse({ url: "https://example.com/", alias: " Spring-Sale " })).toEqual({
      url: "https://example.com/",
      alias: "spring-sale",
    });
    expect(issuesOf({ url: "https://example.com/", alias: "api" })).toEqual([
      { path: "alias", message: "This alias is reserved" },
    ]);
    expect(new Set(failedPaths({ url: "https://example.com/", alias: "a" }))).toEqual(new Set(["alias"]));
    expect(body.parse({ url: "https://example.com/" })).not.toHaveProperty("alias");
  });

  it("rejects unknown keys", () => {
    expect(failedPaths({ url: "https://example.com/", code: "abc1234" })).toEqual([""]);
  });

  it("accepts a future expiresAt with an explicit offset, as a Date", () => {
    const expiresAt = inOneHour();
    expect(body.parse({ url: "https://example.com/", expiresAt }).expiresAt).toEqual(new Date(expiresAt));
    const withOffset = body.parse({ url: "https://example.com/", expiresAt: "2999-01-01T10:00:00+05:30" });
    expect(withOffset.expiresAt?.toISOString()).toBe("2999-01-01T04:30:00.000Z");
  });

  // D12: a time without Z or an offset is ambiguous, so it is refused.
  it.each([["a past time", oneSecondAgo()], ["no offset", "2999-01-01T10:00:00"], ["not a date", "tomorrow"]])(
    "rejects an expiresAt with %s",
    (_label, expiresAt) => {
      expect(failedPaths({ url: "https://example.com/", expiresAt })).toEqual(["expiresAt"]);
    },
  );

  it("reports every invalid field at once without echoing submitted values", () => {
    const result = issuesOf({ url: "javascript:steal()", alias: "Bad.Alias!" });
    expect(result.map((issue) => issue.path).sort()).toEqual(["alias", "url"]);
    expect(JSON.stringify(result)).not.toContain("steal");
    expect(JSON.stringify(result)).not.toContain("Bad.Alias!");
  });
});

// Query of GET /api/links. Values arrive as strings (or arrays, when repeated).
describe("listQuery", () => {
  const pathsOf = (input: unknown) => listQuery.safeParse(input).error?.issues.map((issue) => issue.path.join(".")) ?? [];

  it("defaults limit to 20, including when empty, and has no cursor by default", () => {
    expect(listQuery.parse({})).toEqual({ limit: 20 });
    expect(listQuery.parse({ limit: "" })).toEqual({ limit: 20 });
  });

  it("accepts limits from 1 to 100 and a cursor string", () => {
    expect(listQuery.parse({ limit: "1" }).limit).toBe(1);
    expect(listQuery.parse({ limit: "100", cursor: "abc" })).toEqual({ limit: 100, cursor: "abc" });
  });

  it.each([
    ["0", "0"],
    ["101", "101"],
    ["abc", "abc"],
    ["1.5", "1.5"],
    ["-1", "-1"],
    ["a repeated limit", ["5", "6"]],
  ])("rejects limit %s", (_label, limit) => {
    expect(pathsOf({ limit })).toEqual(["limit"]);
  });

  it("rejects a repeated cursor", () => {
    expect(pathsOf({ cursor: ["a", "b"] })).toEqual(["cursor"]);
  });

  // GET is safe to call with extra parameters, e.g. a cache buster.
  it("ignores unknown parameters", () => {
    expect(listQuery.parse({ limit: "5", _: "123" })).toEqual({ limit: 5 });
  });
});

// Body of PATCH /api/links/:id: url, expiresAt (D9) and/or profileTitle, with the creation rules.
// Built inside each test, so the rest of the file still runs before T7 exists.
describe("updateLinkBody", () => {
  const update = () => updateLinkBody(PUBLIC_BASE_URL);
  const updateIssues = (input: unknown) =>
    update()
      .safeParse(input)
      .error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];

  it("accepts a URL, trimmed and otherwise kept exactly as submitted", () => {
    expect(update().parse({ url: "  https://Example.com/New?x=1  " })).toEqual({ url: "https://Example.com/New?x=1" });
  });

  it("requires url, expiresAt or profileTitle", () => {
    expect(updateIssues({})).toEqual([{ path: "", message: "Provide url, expiresAt or profileTitle" }]);
  });

  it("accepts profileTitle alone, trimmed, or null to hide the link", () => {
    expect(update().parse({ profileTitle: "  My blog " })).toEqual({ profileTitle: "My blog" });
    expect(update().parse({ profileTitle: null })).toEqual({ profileTitle: null });
  });

  it("applies the profile text rules to profileTitle, up to 80 characters", () => {
    expect(update().safeParse({ profileTitle: "t".repeat(80) }).success).toBe(true);
    expect(updateIssues({ profileTitle: "t".repeat(81) })).toEqual([
      { path: "profileTitle", message: "Title must be at most 80 characters" },
    ]);
    expect(updateIssues({ profileTitle: " " })).toEqual([
      { path: "profileTitle", message: "Title must have at least one visible character" },
    ]);
  });

  // D9: expiry alone can be changed; null removes it.
  it("accepts expiresAt alone, as a future time or null", () => {
    const expiresAt = inOneHour();
    expect(update().parse({ expiresAt })).toEqual({ expiresAt: new Date(expiresAt) });
    expect(update().parse({ expiresAt: null })).toEqual({ expiresAt: null });
  });

  it("rejects a past expiresAt", () => {
    expect(updateIssues({ expiresAt: oneSecondAgo() }).map((issue) => issue.path)).toEqual(["expiresAt"]);
  });

  // The short code never changes.
  it.each([
    ["alias", { url: "https://example.com/", alias: "new-alias" }],
    ["code", { url: "https://example.com/", code: "abc1234" }],
  ])("rejects the unknown key %s", (_label, input) => {
    expect(updateIssues(input).map((issue) => issue.path)).toEqual([""]);
  });

  it("applies the creation URL rules", () => {
    expect(updateIssues({ url: "javascript:alert(1)" })).toEqual([
      { path: "url", message: "URL must start with http:// or https://" },
    ]);
    expect(updateIssues({ url: "https://example.com/a b" })).toEqual([
      { path: "url", message: "URL must not contain spaces or control characters" },
    ]);
    expect(updateIssues({ url: "https://snap.example:8443/x" })).toEqual([
      { path: "url", message: "URL cannot point to SnapURL itself" },
    ]);
  });
});

// The :id route parameter. Anything that fails is answered with 404 (D4).
describe("linkIdParam", () => {
  it("accepts UUIDs in either letter case", () => {
    expect(linkIdParam.safeParse("0190d6f6-0000-7000-8000-0000000000aa").success).toBe(true);
    expect(linkIdParam.safeParse("0190D6F6-0000-7000-8000-0000000000AA").success).toBe(true);
  });

  it.each(["abc", "1", "", "0190d6f6-0000-7000-8000-0000000000a", "0190d6f6-0000-7000-8000-0000000000aa0"])(
    "rejects %j",
    (id) => {
      expect(linkIdParam.safeParse(id).success).toBe(false);
    },
  );
});
