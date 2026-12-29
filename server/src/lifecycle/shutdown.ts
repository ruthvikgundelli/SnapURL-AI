import type { Server } from "node:http";
import type { ClickBuffer } from "../clicks/click-buffer.js";

// Bounded graceful shutdown (Milestone 3, M6). One deadline, set when the first
// signal arrives, is shared by every phase: finishing requests, draining the
// click buffer, stopping the AI worker (if there is one) and disconnecting the
// database. A second signal is ignored.
// The exit status goes through process.exitCode; process.exit() is never called.

export interface ShutdownDeps {
  server: Pick<Server, "close" | "closeAllConnections">;
  clickBuffer: Pick<ClickBuffer, "drain" | "stats">;
  worker?: { stop(): Promise<void> }; // stop() never rejects
  disconnect: () => Promise<void>; // never rejects; index.ts memoises it
  timeoutMs: number;
  log: (line: string) => void;
  now?: () => number;
}

// True if `promise` settles within `ms`; false at once when no time is left.
// Losing the race only stops the wait: the work behind the promise goes on.
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  if (ms <= 0) return false;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true, () => true), expired]);
  } finally {
    clearTimeout(timer);
  }
}

export function createShutdown(deps: ShutdownDeps): (signal: NodeJS.Signals) => Promise<void> {
  const { server, clickBuffer, worker, disconnect, timeoutMs, log, now = Date.now } = deps;
  let started = false;

  return async (signal) => {
    if (started) {
      log(`Received ${signal} again; shutdown is already in progress.`);
      return;
    }
    started = true;
    const deadline = now() + timeoutMs;
    log(`Received ${signal}: no longer accepting connections; shutting down within ${timeoutMs} ms...`);

    // close() stops accepting connections and closes idle keep-alive ones;
    // its callback runs once every active request has ended.
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // Started now so that AI jobs are cancelled at once; waited for after the clicks are safe.
    const workerStopped = worker?.stop();
    if (await settlesWithin(closed, deadline - now())) {
      log("HTTP server closed; all requests finished.");
    } else {
      log("Shutdown deadline reached with requests still running; closing their connections.");
      server.closeAllConnections();
    }

    await clickBuffer.drain(deadline);
    const s = clickBuffer.stats();
    log(
      `Click buffer drained: written ${s.written}; dropped: full ${s.droppedFull}, after retries ` +
        `${s.droppedAfterRetries}, deleted links ${s.droppedMissingLink}, on shutdown ${s.droppedOnShutdown}.`,
    );

    if (workerStopped && !(await settlesWithin(workerStopped, deadline - now()))) {
      log("AI analysis worker did not finish before the shutdown deadline; its jobs resume when their leases end.");
    }

    // The single disconnect attempt. Timing out the wait does not cancel it: pg's
    // Pool.end() keeps waiting for any query still running, and the process exits
    // once that query ends.
    if (!(await settlesWithin(disconnect(), deadline - now()))) {
      log("Database disconnect did not finish before the shutdown deadline; exit code 1.");
      process.exitCode = 1;
    }
  };
}
