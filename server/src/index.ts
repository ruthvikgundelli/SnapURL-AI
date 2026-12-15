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

createApp().listen(port, () => {
  console.log(`SnapURL-AI server listening on http://localhost:${port}`);
});
