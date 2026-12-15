import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limiter.js";

// A clock the test moves by hand, in milliseconds.
function fakeClock(start = 0) {
  let time = start;
  return { now: () => time, advance: (ms: number) => (time += ms) };
}

describe("createRateLimiter", () => {
  it("allows `limit` requests in a window, then blocks with the seconds until reset", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: clock.now });

    for (let i = 0; i < 3; i++) expect(limiter.consume("a")).toEqual({ allowed: true });
    clock.advance(15_000);
    expect(limiter.consume("a")).toEqual({ allowed: false, retryAfterSeconds: 45 });
  });

  it("starts a new window once the old one has ended", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: clock.now });

    limiter.consume("a");
    expect(limiter.consume("a").allowed).toBe(false);
    clock.advance(60_000);
    expect(limiter.consume("a")).toEqual({ allowed: true });
  });

  it("counts each key separately", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: fakeClock().now });

    limiter.consume("a");
    expect(limiter.consume("a").allowed).toBe(false);
    expect(limiter.consume("b")).toEqual({ allowed: true });
  });

  describe("when maxKeys is reached", () => {
    // Two keys fill the map: "a" at t=0 (resets at 10 s), "b" at t=1 s (resets at 11 s).
    const fullLimiter = () => {
      const clock = fakeClock();
      const limiter = createRateLimiter({ limit: 2, windowMs: 10_000, maxKeys: 2, now: clock.now });
      limiter.consume("a");
      clock.advance(1_000);
      limiter.consume("b");
      return { clock, limiter };
    };

    it("rejects a new key, with Retry-After from the earliest reset", () => {
      const { clock, limiter } = fullLimiter();
      clock.advance(1_000); // t = 2 s; "a" resets at 10 s
      expect(limiter.consume("c")).toEqual({ allowed: false, retryAfterSeconds: 8 });
    });

    it("never evicts or resets existing keys", () => {
      const { limiter } = fullLimiter();
      limiter.consume("c");
      expect(limiter.consume("a")).toEqual({ allowed: true }); // a's 2nd request
      expect(limiter.consume("a").allowed).toBe(false); // a is still counted
    });

    it("accepts a new key once an entry has expired", () => {
      const { clock, limiter } = fullLimiter();
      clock.advance(9_000); // t = 10 s: "a" has expired, "b" has not
      expect(limiter.consume("c")).toEqual({ allowed: true });
      expect(limiter.consume("d").allowed).toBe(false); // "b" and "c" fill the map again
    });
  });
});
