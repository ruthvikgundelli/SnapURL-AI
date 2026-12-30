import { describe, expect, it } from "vitest";
import { RESERVED_SEGMENTS } from "../routes/reserved-paths.js";
import { saveProfileBody } from "./profile-schemas.js";

const VALID = { username: "alice", displayName: "Alice", bio: "I run.", isPublic: true };
const issuesOf = (input: unknown) =>
  saveProfileBody.safeParse(input).error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ??
  [];
const usernameIssues = (username: unknown) => issuesOf({ ...VALID, username });

describe("saveProfileBody", () => {
  it("accepts a complete body", () => {
    expect(saveProfileBody.parse(VALID)).toEqual(VALID);
  });

  describe("username", () => {
    const CHARACTERS =
      "Username may only use the letters a to z, digits and hyphens, and cannot start or end with a hyphen";
    const LENGTH = "Username must be 3 to 32 characters";

    it.each([
      ["  Alice ", "alice"],
      ["ALICE-1", "alice-1"],
      ["abc", "abc"],
      ["a".repeat(32), "a".repeat(32)],
      ["007", "007"],
      ["a--b", "a--b"],
    ])("accepts %j as %s", (username, stored) => {
      expect(saveProfileBody.parse({ ...VALID, username }).username).toBe(stored);
    });

    it.each(["ab", "a".repeat(33), "", "   "])("refuses the length of %j", (username) => {
      expect(usernameIssues(username)[0]).toEqual({ path: "username", message: LENGTH });
    });

    it.each(["-alice", "alice-", "al ice", "al_ice", "al.ice", "alice/x", "al\u0000ice"])("refuses %j", (username) => {
      expect(usernameIssues(username)).toEqual([{ path: "username", message: CHARACTERS }]);
    });

    // Some of these become plain letters or disappear when lowercased or trimmed.
    it.each([
      ["the Kelvin sign, which lowercases to k", "\u212Aelvin"],
      ["a dotted capital I", "\u0130stanbul"],
      ["an accented letter", "Álice"],
      ["a Cyrillic letter", "аlice"],
      ["a full-width letter", "ａlice"],
      ["a no-break space at the end", "alice\u00a0"],
      ["a zero-width space", "ali\u200bce"],
    ])("refuses %s", (_label, username) => {
      expect(usernameIssues(username)).toEqual([{ path: "username", message: CHARACTERS }]);
    });

    it.each([...RESERVED_SEGMENTS, "official", "security", "staff", "moderator", "system", "team", "root"].filter((word) => word.length >= 3))(
      "refuses the reserved word %s in any letter case",
      (word) => {
        expect(usernameIssues(word.toUpperCase())).toEqual([{ path: "username", message: "This username is reserved" }]);
      },
    );

    it("refuses values that are not text", () => {
      expect(usernameIssues(null)).toEqual([{ path: "username", message: "Username must be text" }]);
    });
  });

  it.each(["", " ", "   ", null])("turns %j into null, for the display name and the bio", (value) => {
    expect(saveProfileBody.parse({ ...VALID, displayName: value, bio: value })).toEqual({ ...VALID, displayName: null, bio: null });
  });

  const NAME_UNSAFE = "Display name must not contain line breaks, control characters or text-direction characters";
  const BIO_UNSAFE = "Bio must not contain tabs, control characters or text-direction characters";
  const BIO_INVISIBLE = "Bio must have at least one visible character";

  // None of these may be trimmed away or become null.
  it.each([
    ["displayName", "\tAlice", NAME_UNSAFE],
    ["displayName", "Alice\t", NAME_UNSAFE],
    ["displayName", "\t", NAME_UNSAFE],
    ["displayName", " \t ", NAME_UNSAFE],
    ["displayName", "Alice\n", NAME_UNSAFE],
    ["displayName", "\r\n", NAME_UNSAFE],
    ["displayName", "\u2028", NAME_UNSAFE],
    ["displayName", "\ufeff", "Display name must have at least one visible character"],
    ["bio", "\tI run.", BIO_UNSAFE],
    ["bio", "I run.\t", BIO_UNSAFE],
    ["bio", "\t", BIO_UNSAFE],
    ["bio", "\n\t\n", BIO_UNSAFE],
    ["bio", "\u2029", BIO_UNSAFE],
    ["bio", "\n", BIO_INVISIBLE],
    ["bio", "\r", BIO_INVISIBLE],
    ["bio", " \r\n\r\n ", BIO_INVISIBLE],
    ["bio", "\u200b\n", BIO_INVISIBLE],
    ["bio", "\ufeff", BIO_INVISIBLE],
  ])("refuses the %s %j", (path, value, message) => {
    expect(issuesOf({ ...VALID, [path]: value })).toEqual([{ path, message }]);
  });

  it("applies the text rules: one line for the display name, several for the bio", () => {
    expect(saveProfileBody.parse({ ...VALID, bio: "One\r\nTwo" }).bio).toBe("One\nTwo");
    expect(issuesOf({ ...VALID, displayName: "One\nTwo", bio: "a\tb" }).map((issue) => issue.path)).toEqual(["displayName", "bio"]);
    expect(issuesOf({ ...VALID, displayName: "\u200b", bio: "\u200b" }).map((issue) => issue.path)).toEqual(["displayName", "bio"]);
    expect(issuesOf({ ...VALID, displayName: "d".repeat(51), bio: "b".repeat(301) })).toEqual([
      { path: "displayName", message: "Display name must be at most 50 characters" },
      { path: "bio", message: "Bio must be at most 300 characters" },
    ]);
  });

  it.each(["username", "displayName", "bio", "isPublic"] as const)("requires %s", (key) => {
    const { [key]: _left, ...rest } = VALID;
    expect(issuesOf(rest).map((issue) => issue.path)).toEqual([key]);
  });

  it.each(["true", 1, null])("refuses isPublic %j", (isPublic) => {
    expect(issuesOf({ ...VALID, isPublic })).toEqual([{ path: "isPublic", message: "isPublic must be true or false" }]);
  });

  it.each(["userId", "previousUsernames", "links"])("refuses the unknown field %s", (key) => {
    expect(issuesOf({ ...VALID, [key]: [] }).map((issue) => issue.path)).toEqual([""]);
  });
});
