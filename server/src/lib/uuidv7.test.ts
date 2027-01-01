import { describe, expect, it } from "vitest";
import { z } from "zod";
import { uuidv7 } from "./uuidv7.js";

// RFC 9562 §5.7: version nibble 7, variant bits 10, lowercase 8-4-4-4-12 hex.
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A fixed clock (December 2025, arbitrary) and fixed random sources.
const FIXED = 1_766_000_000_000;
const fixedClock = (ms: number) => () => ms;
const allOnes = (size: number) => Buffer.alloc(size, 0xff);
const allZeros = (size: number) => Buffer.alloc(size, 0x00);

// The 16 raw bytes behind an id.
function rawBytes(id: string): Buffer {
  return Buffer.from(id.replaceAll("-", ""), "hex");
}

// The 48-bit millisecond timestamp in the first 12 hex digits.
function timestampOf(id: string): number {
  return parseInt(id.replaceAll("-", "").slice(0, 12), 16);
}

describe("uuidv7", () => {
  it.each([
    ["the real random source", undefined],
    ["all-ones random bytes", allOnes],
    ["all-zero random bytes", allZeros],
  ])("has the UUIDv7 text format with %s", (_label, random) => {
    expect(uuidv7(fixedClock(FIXED), random)).toMatch(UUIDV7);
  });

  it.each([
    ["all-ones", allOnes, 0x7f, 0xbf],
    ["all-zero", allZeros, 0x70, 0x80],
  ])("forces version 7 and variant 10 on the raw bytes, keeping the other random bits (%s)", (_label, random, byte6, byte8) => {
    const bytes = rawBytes(uuidv7(fixedClock(FIXED), random));

    expect(bytes).toHaveLength(16);
    expect(bytes[6]! >> 4).toBe(7);
    expect(bytes[8]! >> 6).toBe(0b10);
    expect(bytes[6]).toBe(byte6);
    expect(bytes[8]).toBe(byte8);
  });

  it.each([0, FIXED, 2 ** 47, 2 ** 48 - 1])("stores the injected timestamp %d in the first 48 bits", (ms) => {
    expect(timestampOf(uuidv7(fixedClock(ms), allOnes))).toBe(ms);
  });

  it("sorts ids from different milliseconds by time, whatever the random bytes", () => {
    const earlier = uuidv7(fixedClock(FIXED), allOnes);
    const later = uuidv7(fixedClock(FIXED + 1), allZeros);

    expect(earlier < later).toBe(true);
    expect([later, earlier].sort()).toEqual([earlier, later]);
  });

  // Uniqueness only: no ordering within one millisecond (no monotonic counter).
  it("gives 10,000 unique ids in the same millisecond", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10_000; i++) ids.add(uuidv7(fixedClock(FIXED)));

    expect(ids.size).toBe(10_000);
  });

  it("passes Zod's z.uuid(), the format Postgres accepts", () => {
    expect(z.uuid().safeParse(uuidv7(fixedClock(FIXED))).success).toBe(true);
  });

  it("uses the real clock and random source by default", () => {
    const before = Date.now();
    const id = uuidv7();
    const after = Date.now();

    expect(id).toMatch(UUIDV7);
    expect(timestampOf(id)).toBeGreaterThanOrEqual(before);
    expect(timestampOf(id)).toBeLessThanOrEqual(after);
  });

  it.each([-1, 2 ** 48, 1.5, NaN])("rejects the out-of-range timestamp %d", (ms) => {
    expect(() => uuidv7(fixedClock(ms), allOnes)).toThrow(RangeError);
  });

  it.each([9, 11])("rejects a random source that returns %d bytes", (length) => {
    const wrongLength = () => Buffer.alloc(length, 0xff);

    expect(() => uuidv7(fixedClock(FIXED), wrongLength)).toThrow(RangeError);
  });
});
