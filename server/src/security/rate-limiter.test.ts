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

    // The settings of public profile views (public-profile.ts).
    it("tracks 10,000 keys, refuses the next one without storing it, and recovers", () => {
      const clock = fakeClock();
      const limiter = createRateLimiter({ limit: 60, windowMs: 60_000, maxKeys: 10_000, now: clock.now });
      for (let i = 0; i < 59; i++) limiter.consume("key-0");
      for (let i = 1; i < 9_999; i++) limiter.consume(`key-${i}`);
      clock.advance(1_000);

      expect(limiter.consume("the 10,000th")).toEqual({ allowed: true });
      for (let i = 0; i < 100; i++) expect(limiter.consume(`new-${i}`)).toEqual({ allowed: false, retryAfterSeconds: 59 });
      expect(limiter.consume("key-0")).toEqual({ allowed: true }); // its 60th request
      expect(limiter.consume("key-0")).toEqual({ allowed: false, retryAfterSeconds: 59 });
      expect(limiter.consume("key-1")).toEqual({ allowed: true });

      clock.advance(59_000);
      expect(limiter.consume("new-0")).toEqual({ allowed: true });
    });
  });
});
