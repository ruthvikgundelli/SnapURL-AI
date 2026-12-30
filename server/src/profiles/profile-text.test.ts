import { describe, expect, it } from "vitest";
import { multiLineText, singleLineText, strictSingleLineText } from "./profile-text.js";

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

describe("strictSingleLineText", () => {
  const name = strictSingleLineText("Name", 50);
  const nameMessages = (value: unknown) => name.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];

  it("trims spaces, and applies the other rules of singleLineText", () => {
    expect(name.parse("  <b>Alice</b> A. \u00a0")).toBe("<b>Alice</b> A.");
    expect(name.parse(` ${"n".repeat(50)} `)).toHaveLength(50);
    expect(nameMessages("n".repeat(51))).toEqual(["Name must be at most 50 characters"]);
    expect(nameMessages("\u200b")).toEqual(["Name must have at least one visible character"]);
    expect(nameMessages(42)).toEqual(["Name must be text"]);
  });

  // singleLineText would trim most of these away without checking them.
  it.each(["\t", "\n", "\r\n", "\u000b", "\f", "\u0000", "\u2028", "\u2029", "\u202e"])(
    "refuses %j at the start, at the end, in the middle and alone",
    (character) => {
      for (const value of [`${character}Alice`, `Alice${character}`, ` ${character} Alice`, `Al${character}ice`, character]) {
        expect(nameMessages(value), JSON.stringify(value)).toEqual([
          "Name must not contain line breaks, control characters or text-direction characters",
        ]);
      }
    },
  );
});

describe("multiLineText", () => {
  const bio = multiLineText("Bio", 300);
  const bioMessages = (value: unknown) => bio.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];
  const UNSAFE_BIO = ["Bio must not contain tabs, control characters or text-direction characters"];

  it("trims the text and keeps line breaks and HTML as plain text", () => {
    expect(bio.parse("\n I run. \n\n <b>Often</b> & far \n")).toBe("I run. \n\n <b>Often</b> & far");
  });

  it("stores every kind of line break as LF", () => {
    expect(bio.parse("a\r\nb\rc\nd\r\n\r\ne\n\rf")).toBe("a\nb\nc\nd\n\ne\n\nf");
  });

  it("accepts 300 characters and refuses 301, counting CRLF as one", () => {
    expect(bio.parse("b".repeat(300))).toHaveLength(300);
    expect(bio.parse(`${"b".repeat(149)}\r\n${"b".repeat(150)}`)).toHaveLength(300);
    expect(bioMessages("b".repeat(301))).toEqual(["Bio must be at most 300 characters"]);
  });

  it.each([
    ["NUL", "a\u0000b"],
    ["a tab", "a\tb"],
    ["a vertical tab", "a\u000bb"],
    ["DEL", "a\u007fb"],
    ["a C1 control character", "a\u0085b"],
    ["a line separator", "a\u2028b"],
    ["a paragraph separator", "a\u2029b"],
    ["half of a surrogate pair", "a\ud800b"],
    ["right-to-left override after a line break", "a\n\u202eb"],
    ["a direction isolate", "a\u2066b"],
    ["a tab at the start", "\tab"],
    ["a tab at the end", "ab\t"],
    ["a tab between surrounding line breaks", "ab\n\t\n"],
    ["only a tab", "\t"],
    ["a vertical tab at the start", "\u000bab"],
    ["a form feed at the end", "ab\f"],
    ["a line separator at the end", "ab\u2028"],
    ["a paragraph separator at the start", "\u2029ab"],
    ["a tab in text that is also too long", `\t${"b".repeat(301)}`],
  ])("refuses %s", (_label, value) => {
    expect(bioMessages(value)).toEqual(UNSAFE_BIO);
  });

  it("does not count surrounding spaces and line breaks", () => {
    expect(bio.parse(` \r\n${"b".repeat(300)}\r\n `)).toHaveLength(300);
  });

  it.each([
    ["nothing", ""],
    ["LF only", "\n\n"],
    ["CR only", "\r"],
    ["CRLF and spaces only", " \r\n "],
    ["a byte order mark", "\ufeff"],
    ["zero-width spaces on two lines", "\u200b\n\u200b"],
    ["a Hangul filler", "\u3164"],
  ])("refuses %s as having nothing to see", (_label, value) => {
    expect(bioMessages(value)).toEqual(["Bio must have at least one visible character"]);
  });

  it("refuses values that are not text", () => {
    expect(bioMessages(42)).toEqual(["Bio must be text"]);
  });
});
