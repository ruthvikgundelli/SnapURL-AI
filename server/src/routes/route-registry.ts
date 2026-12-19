import type { Express, RequestHandler } from "express";
import { RESERVED_SEGMENTS } from "./reserved-paths.js";

// The only way createApp mounts anything at a top-level path. It refuses a
// segment that is not reserved, which a short code or alias could otherwise
// claim, and it refuses the same segment twice. Both mistakes throw while the
// app is being built, so the server fails at startup and tests fail at once.
export function createRouteRegistry(reserved: ReadonlySet<string> = RESERVED_SEGMENTS) {
  const mounted: string[] = [];
  return {
    mount(app: Express, segment: string, ...handlers: RequestHandler[]): void {
      if (!reserved.has(segment)) throw new Error(`Top-level path "/${segment}" is not reserved`);
      if (mounted.includes(segment)) throw new Error(`"/${segment}" mounted twice`);
      mounted.push(segment);
      app.use(`/${segment}`, ...handlers);
    },
    // A copy, for tests to check what was mounted.
    mountedSegments: (): readonly string[] => [...mounted],
  };
}

export type RouteRegistry = ReturnType<typeof createRouteRegistry>;
