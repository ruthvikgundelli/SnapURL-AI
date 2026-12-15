import { createApp } from "./app.js";

const DEFAULT_PORT = 5050;

function readPort(): number {
  const raw = process.env.PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT environment variable: "${raw}"`);
  }
  return port;
}

const port = readPort();

// Express 5 calls this callback on success AND on failure (e.g. EADDRINUSE),
// passing the error as the first argument, so it must be checked.
createApp().listen(port, (error) => {
  if (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason =
      code === "EADDRINUSE"
        ? `port ${port} is already in use. Stop the other process or set PORT to a free port.`
        : error.message;
    console.error(`Failed to start SnapURL-AI server: ${reason}`);
    // Nothing else keeps the process alive, so it exits with this failure code.
    process.exitCode = 1;
    return;
  }

  console.log(`SnapURL-AI server listening on http://localhost:${port}`);
});
