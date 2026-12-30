import { describe, expect, it } from "vitest";
import { singleLineText } from "./profile-text.js";

const title = singleLineText("Title", 80);
const messages = (value: unknown) => title.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];

const UNSAFE = ["Title must not contain line breaks, control characters or text-direction characters"];
const EMPTY = ["Title must have at least one visible character"];

describe("singleLineText", () => {
  it("trims the text and keeps the rest exactly", () => {
    expect(title.parse("  My  <b>blog</b> & more \n")).toBe("My  <b>blog</b> & more");
  });

  it.each([
    ["Arabic and Hebrew", "مدونتي בלוג"],
    ["Hebrew with a left-to-right mark", "בלוג \u200e(2026)"],
    ["an emoji joined from several characters", "👩‍💻"],
    ["combining accents", "Cafe\u0301"],
    ["one symbol", "★"],
  ])("accepts %s", (_label, value) => {
    expect(title.parse(value)).toBe(value);
  });

  it("accepts 80 characters and refuses 81", () => {
    expect(title.parse("t".repeat(80))).toHaveLength(80);
    expect(messages("t".repeat(81))).toEqual(["Title must be at most 80 characters"]);
  });

  it.each([
    ["NUL, which PostgreSQL cannot store", "a\u0000b"],
    ["a line break", "a\nb"],
    ["a tab", "a\tb"],
    ["DEL", "a\u007fb"],
    ["a C1 control character", "a\u0085b"],
    ["a line separator", "a\u2028b"],
    ["a paragraph separator", "a\u2029b"],
    ["half of a surrogate pair", "a\ud800b"],
    ["right-to-left override", "a\u202eb"],
    ["left-to-right embedding", "a\u202ab"],
    ["left-to-right isolate", "a\u2066b"],
    ["pop directional isolate", "a\u2069b"],
  ])("refuses %s", (_label, value) => {
    expect(messages(value)).toEqual(UNSAFE);
  });

  it.each([
    ["nothing", ""],
    ["spaces", "   "],
    ["zero-width spaces", "\u200b\u200b"],
    ["zero-width joiners", "\u200d"],
    ["a Hangul filler", "\u3164"],
    ["a blank Braille pattern", "\u2800"],
    ["a soft hyphen", "\u00ad"],
  ])("refuses %s as having nothing to see", (_label, value) => {
    expect(messages(value)).toEqual(EMPTY);
  });

  it.each([[42], [true], [["a"]], [{}], [undefined]])("refuses %j", (value) => {
    expect(messages(value)).toEqual(["Title must be text"]);
  });
});
