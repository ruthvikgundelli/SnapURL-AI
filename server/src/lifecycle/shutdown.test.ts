import { createServer, get, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShutdown } from "./shutdown.js";

const NOW = 1_000;
const STATS = { written: 0, droppedFull: 0, droppedAfterRetries: 0, droppedOnShutdown: 0, droppedMissingLink: 0, held: 0 };

// A real HTTP server on an ephemeral port.
async function listen(handler: RequestListener): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

// One request on its own connection (no keep-alive agent).
function request(port: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    }).on("error", reject);
  });
}

// The shutdown under test, with a fake buffer and disconnect that record their order.
function setup(server: Server, options: { timeoutMs?: number; now?: () => number; disconnect?: () => Promise<void> } = {}) {
  const events: string[] = [];
  const log = vi.fn();
  const clickBuffer = {
    drain: vi.fn(async (deadline: number) => {
      events.push(`drain ${deadline}`);
    }),
    stats: vi.fn(() => STATS),
  };
  const disconnect = vi.fn(
    options.disconnect ??
      (async () => {
        events.push("disconnect");
      }),
  );
  const shutdown = createShutdown({
    server,
    clickBuffer,
    disconnect,
    timeoutMs: options.timeoutMs ?? 5_000,
    log,
    now: options.now ?? (() => NOW),
  });
  const logLines = (): string[] => log.mock.calls.map(([line]) => String(line));
  return { shutdown, clickBuffer, disconnect, events, logLines };
}

describe("createShutdown", () => {
  let savedExitCode: typeof process.exitCode;
  let server: Server | undefined;

  beforeEach(() => {
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(async () => {
    process.exitCode = savedExitCode;
    server?.closeAllConnections();
    if (server?.listening) await new Promise((resolve) => server!.close(resolve));
    server = undefined;
  });

  it("lets a running request finish, refuses new connections, then drains and disconnects", async () => {
    let release!: () => void;
    let arrived!: () => void;
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    const started = await listen((_req, res) => {
      arrived();
      release = () => res.end("done");
    });
    server = started.server;
    const { shutdown, clickBuffer, disconnect, events, logLines } = setup(server);
    const slow = request(started.port);
    await reached;

    const done = shutdown("SIGTERM");
    await expect(request(started.port)).rejects.toThrow(); // no longer accepting
    expect(clickBuffer.drain).not.toHaveBeenCalled(); // still waiting for the slow request

    release();
    expect(await slow).toEqual({ status: 200, body: "done" });
    await done;

    expect(events).toEqual([`drain ${NOW + 5_000}`, "disconnect"]);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(logLines().some((line) => line.includes("HTTP server closed"))).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it("force-closes a request still running at the deadline, then drains with the same deadline", async () => {
    let arrived!: () => void;
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    const started = await listen(() => arrived()); // never responds
    server = started.server;
    const { shutdown, disconnect, events, logLines } = setup(server, { timeoutMs: 50 });
    const hanging = request(started.port);
    await reached;

    await shutdown("SIGINT");

    await expect(hanging).rejects.toThrow(); // its connection was closed
    expect(logLines().some((line) => line.includes("closing their connections"))).toBe(true);
    expect(events).toEqual([`drain ${NOW + 50}`, "disconnect"]);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("ignores a second signal while shutdown is in progress", async () => {
    server = (await listen((_req, res) => res.end())).server;
    const { shutdown, clickBuffer, disconnect, logLines } = setup(server);

    const first = shutdown("SIGINT");
    await shutdown("SIGINT");
    await first;

    expect(clickBuffer.drain).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(logLines().some((line) => line.includes("already in progress"))).toBe(true);
  });

  it("stops waiting for a disconnect that has not finished by the deadline and sets exit code 1", async () => {
    server = (await listen((_req, res) => res.end())).server;
    const { shutdown, disconnect, logLines } = setup(server, {
      timeoutMs: 50,
      disconnect: () => new Promise<void>(() => {}), // never settles
    });

    await shutdown("SIGTERM");

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(logLines().some((line) => line.includes("did not finish before the shutdown deadline"))).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("does not wait for the disconnect, and sets exit code 1, when no time is left", async () => {
    server = (await listen((_req, res) => res.end())).server;
    // The deadline is computed from the first reading; every later reading is at the deadline.
    const now = vi.fn().mockReturnValueOnce(NOW).mockReturnValue(NOW + 5_000);
    const { shutdown, disconnect, logLines } = setup(server, { now }); // a healthy disconnect

    await shutdown("SIGTERM");

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(logLines().some((line) => line.includes("did not finish before the shutdown deadline"))).toBe(true);
    expect(process.exitCode).toBe(1);
  });
});
