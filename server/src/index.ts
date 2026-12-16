import { createApp } from "./app.js";
import { EnvValidationError, parseEnv, type Env } from "./config/env.js";
import { createPrismaClient } from "./db/create-prisma.js";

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

  // No callback: success and failure are handled through the server's own
  // events, using plain Node.js behaviour rather than Express's listen wrapper.
  const auth = {
    key: new TextEncoder().encode(env.JWT_SECRET),
    appOrigin: env.APP_ORIGIN,
    secureCookie: env.NODE_ENV === "production",
  };
  const links = { publicBaseUrl: env.PUBLIC_BASE_URL, createLimitPerMinute: env.LINK_CREATE_LIMIT_PER_MINUTE };
  const server = createApp({ prisma, auth, links }).listen(env.PORT);

  server.once("listening", () => {
    console.log(`SnapURL-AI server listening on http://localhost:${env.PORT}`);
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
      // The server keeps running; what a post-start error should trigger is
      // decided by the Milestone 3 step 10 lifecycle work.
      console.error(`HTTP server error: ${reason}`);
    }
  });

  // Graceful shutdown: stop accepting new connections, let in-flight requests
  // finish, then disconnect Prisma. The process exits once nothing is left running.
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      console.log(`Received ${signal} again; shutdown is already in progress.`);
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}: no longer accepting connections, waiting for requests to finish...`);

    // shortcut: no forced-exit deadline, so a request that never finishes delays shutdown indefinitely; Milestone 3 step 10 (src/lifecycle/shutdown.ts) replaces this with a bounded drain.
    // server.close() stops accepting connections, closes idle keep-alive
    // connections, and calls back only after every active request has ended.
    server.close((closeError) => {
      if (closeError) {
        console.error(`HTTP server close reported: ${closeError.message}`);
      } else {
        console.log("HTTP server closed; all requests finished.");
      }
      void disconnectPrisma();
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
