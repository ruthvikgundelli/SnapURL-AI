import { describe, expect, it } from "vitest";
import { RESERVED_SEGMENTS } from "../routes/reserved-paths.js";
import { aliasSchema, generateShortCode, isLookupableCode, SHORT_CODE_PATTERN } from "./short-code.js";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

// A fake randomInt that returns the alphabet positions spelling `words`, in order.
const spelling = (...words: string[]) => {
  const indexes = words.join("").split("").map((char) => ALPHABET.indexOf(char));
  return (max: number) => {
    expect(max).toBe(36);
    const next = indexes.shift();
    if (next === undefined) throw new Error("fake randomInt ran out of values");
    return next;
  };
};

// The issue messages of a failed alias parse.
const aliasErrors = (input: unknown) => aliasSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

describe("generateShortCode", () => {
  it("returns 7 lowercase base36 characters that match the short code pattern", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateShortCode();
      expect(code).toMatch(/^[0-9a-z]{7}$/);
      expect(code).toMatch(SHORT_CODE_PATTERN);
    }
  });

  it("uses the given random source", () => {
    expect(generateShortCode(spelling("abc1234"))).toBe("abc1234");
  });

  // "profile" is a 7-letter reserved word, so the generator could produce it.
  it("generates again when the result is a reserved word", () => {
    expect(RESERVED_SEGMENTS.has("profile")).toBe(true);
    expect(generateShortCode(spelling("profile", "abc1234"))).toBe("abc1234");
  });
});

describe("aliasSchema", () => {
  it("accepts 3 to 32 characters", () => {
    expect(aliasSchema.parse("abc")).toBe("abc");
    expect(aliasSchema.parse("a".repeat(32))).toBe("a".repeat(32));
  });

  it("rejects 1, 2 and 33 characters", () => {
    for (const alias of ["a", "ab", "a".repeat(33)]) expect(aliasErrors(alias), alias).not.toEqual([]);
  });

  it("allows hyphens only between other characters", () => {
    expect(aliasSchema.parse("spring-sale")).toBe("spring-sale");
    expect(aliasSchema.parse("a--b")).toBe("a--b");
    for (const alias of ["-sale", "sale-", "-ab-"]) expect(aliasErrors(alias), alias).not.toEqual([]);
  });

  it("trims whitespace and lowercases", () => {
    expect(aliasSchema.parse("  Spring-SALE ")).toBe("spring-sale");
  });

  it("rejects dots, slashes, underscores, spaces and other characters", () => {
    for (const alias of ["favicon.ico", "a/b", "a_b", "a b", "sale%20", "café", "a?b", "a#b"]) {
      expect(aliasErrors(alias), alias).not.toEqual([]);
    }
  });

  it("rejects every reserved word, whatever its case", () => {
    for (const word of RESERVED_SEGMENTS) {
      expect(aliasErrors(word), word).not.toEqual([]);
      expect(aliasErrors(word.toUpperCase()), word).not.toEqual([]);
    }
    expect(aliasErrors("dashboard")).toEqual(["This alias is reserved"]);
  });

  it("rejects a value that is not a string", () => {
    expect(aliasErrors(1234)).toEqual(["Alias must be a string"]);
  });

  it("never repeats the submitted value in its messages", () => {
    const messages = JSON.stringify([aliasErrors("Bad.Alias!"), aliasErrors("dashboard"), aliasErrors("x")]);
    expect(messages).not.toContain("Bad.Alias!");
    expect(messages).not.toContain("dashboard");
  });
});

describe("isLookupableCode", () => {
  it("accepts generated codes and valid aliases", () => {
    expect(isLookupableCode("abc1234")).toBe(true);
    expect(isLookupableCode("spring-sale")).toBe(true);
  });

  // The redirect can answer 404 for these without a database lookup.
  it("rejects reserved words and anything outside the pattern", () => {
    for (const code of ["api", "profile", "favicon.ico", "ab", "-abc", "a".repeat(33), ""]) {
      expect(isLookupableCode(code), code).toBe(false);
    }
  });

  // The redirect lowercases the path segment before calling this.
  it("expects input that is already lowercase", () => {
    expect(isLookupableCode("ABC1234")).toBe(false);
  });
});
