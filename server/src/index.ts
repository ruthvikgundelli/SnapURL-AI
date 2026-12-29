import { createAnalysisWorker } from "./ai/analysis-worker.js";
import { createGeminiClient } from "./ai/gemini-client.js";
import { createPageFetcher } from "./ai/page-fetcher.js";
import { createApp } from "./app.js";
import { createClickBuffer } from "./clicks/click-buffer.js";
import { EnvValidationError, parseEnv, type Env } from "./config/env.js";
import { createPrismaClient } from "./db/create-prisma.js";
import { createShutdown } from "./lifecycle/shutdown.js";

// Validates the environment. On failure prints only variable names and
// problems (never values: DATABASE_URL contains the password).
function loadEnv(): Env | undefined {
  try {
    return parseEnv(process.env);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      process.exitCode = 1;
      return undefined;
    }
    throw error;
  }
}

function main(): void {
  const env = loadEnv();
  if (env === undefined) return; // No database client is created.

  // The single Prisma client for this process. It connects lazily, on the first query.
  const prisma = createPrismaClient(env.DATABASE_URL);

  // Prisma is disconnected exactly once, whichever path ends the process:
  // repeated calls return the same promise.
  let disconnecting: Promise<void> | undefined;
  const disconnectPrisma = (): Promise<void> =>
    (disconnecting ??= prisma
      .$disconnect()
      .then(() => console.log("Database client disconnected."))
      .catch((error: unknown) => {
        // Log only the error's name: driver messages can contain the connection URL.
        console.error(
          `Failed to disconnect the database client (${error instanceof Error ? error.name : "unknown error"})`,
        );
        process.exitCode = 1;
      }));

  // The click buffer writes in the background; its timer does not keep the
  // process alive. The redirect records clicks into it (GET only).
  const clickBuffer = createClickBuffer({
    prisma,
    maxHeld: env.CLICK_BUFFER_MAX,
    flushIntervalMs: env.CLICK_FLUSH_INTERVAL_MS,
    maxBatch: env.CLICK_FLUSH_MAX_BATCH,
    maxAttempts: env.CLICK_FLUSH_MAX_ATTEMPTS,
    log: console.warn,
  });
  clickBuffer.start();

  // Without a Gemini key there is no AI worker at all: no timer and no queries.
  const worker =
    env.GEMINI_API_KEY === undefined
      ? undefined
      : createAnalysisWorker({
          prisma,
          fetchPage: createPageFetcher(env.PUBLIC_BASE_URL),
          analysePage: createGeminiClient({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, fetch }),
          model: env.GEMINI_MODEL,
          dailyLimit: env.AI_DAILY_LIMIT_TOTAL,
          log: console.log,
        });

  // No callback: success and failure are handled through the server's own
  // events, using plain Node.js behaviour rather than Express's listen wrapper.
  const auth = {
    key: new TextEncoder().encode(env.JWT_SECRET),
    appOrigin: env.APP_ORIGIN,
    secureCookie: env.NODE_ENV === "production",
  };
  const links = { publicBaseUrl: env.PUBLIC_BASE_URL, createLimitPerMinute: env.LINK_CREATE_LIMIT_PER_MINUTE };
  // Built from the worker itself, so the API accepts analysis requests only if there is a worker
  // to carry them out. If creating the worker throws, the app is never created either.
  const analysis = worker && { perUser: env.AI_DAILY_LIMIT_PER_USER, total: env.AI_DAILY_LIMIT_TOTAL };
  const server = createApp({ prisma, auth, links, clickBuffer, analysis }).listen(env.PORT);

  server.once("listening", () => {
    console.log(`SnapURL-AI server listening on http://localhost:${env.PORT}`);
    worker?.start(); // only once the port is ours
    console.log(`AI link analysis is ${worker ? "on" : "off (GEMINI_API_KEY is not set)"}.`);
  });

  // Node reports bind failures (e.g. EADDRINUSE) and later server-level errors
  // through the "error" event; without a listener the process would crash.
  server.on("error", (error: NodeJS.ErrnoException) => {
    const reason =
      error.code === "EADDRINUSE"
        ? `port ${env.PORT} is already in use. Stop the other process or set PORT to a free port.`
        : error.message;
    process.exitCode = 1;
    if (!server.listening) {
      console.error(`Failed to start SnapURL-AI server: ${reason}`);
      void disconnectPrisma(); // Still exactly once: disconnectPrisma is memoised.
    } else {
      // A post-start error is logged and sets exit code 1; the server keeps
      // running. Stopping is left to SIGINT/SIGTERM (graceful shutdown below).
      console.error(`HTTP server error: ${reason}`);
    }
  });

  // Bounded graceful shutdown: requests, the click drain, the AI worker and the
  // database disconnect share one SHUTDOWN_TIMEOUT_MS deadline (src/lifecycle/shutdown.ts).
  const shutdown = createShutdown({
    server,
    clickBuffer,
    worker,
    disconnect: disconnectPrisma,
    timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    log: console.log,
  });
  process.on("SIGINT", (signal) => void shutdown(signal));
  process.on("SIGTERM", (signal) => void shutdown(signal));
}

main();
