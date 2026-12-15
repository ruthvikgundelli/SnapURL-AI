import type { Response } from "express";

// A fixed-window rate limiter: each key (a client address or an email) may make
// `limit` requests per window; the count resets when its window ends. Keys
// stay in process memory only; they are never logged or stored.
//
// shortcut: counts live in one process's memory (reset on restart, not shared
// between instances); use a shared store if we run more than one instance (Milestone 7)

export interface RateLimiterOptions {
  limit: number;
  windowMs: number;
  maxKeys?: number; // memory cap: at most this many keys are tracked at once
  now?: () => number; // milliseconds; tests pass a fake clock
}

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface Entry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const { limit, windowMs, maxKeys = 10_000, now = Date.now } = options;
  const entries = new Map<string, Entry>();

  function blocked(resetAt: number, time: number): RateLimitResult {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((resetAt - time) / 1000)) };
  }

  // Map full: drop expired entries. If it is still full, reject the new key
  // (fail closed) until the earliest window ends. Active entries are never
  // evicted, so flooding new keys can never reset someone else's count.
  function makeRoom(time: number): RateLimitResult | null {
    let earliestReset = Infinity;
    for (const [key, entry] of entries) {
      if (entry.resetAt <= time) entries.delete(key);
      else earliestReset = Math.min(earliestReset, entry.resetAt);
    }
    return entries.size >= maxKeys ? blocked(earliestReset, time) : null;
  }

  function consume(key: string): RateLimitResult {
    const time = now();
    const entry = entries.get(key);
    if (entry !== undefined && entry.resetAt > time) {
      if (entry.count >= limit) return blocked(entry.resetAt, time);
      entry.count += 1;
      return { allowed: true };
    }
    if (entry === undefined && entries.size >= maxKeys) {
      const full = makeRoom(time);
      if (full !== null) return full;
    }
    entries.set(key, { count: 1, resetAt: time + windowMs }); // new key, or its old window ended
    return { allowed: true };
  }

  return { consume };
}

// 429 with Retry-After. The same body for every limit, so a client cannot tell
// which one it hit.
export function sendTooManyRequests(res: Response, retryAfterSeconds: number): void {
  res.set("Retry-After", String(retryAfterSeconds)).status(429).json({ error: "Too many requests, please try again later" });
}
