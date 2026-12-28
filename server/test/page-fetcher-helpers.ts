import { once } from "node:events";
import http, { type RequestListener } from "node:http";
import net, { type AddressInfo, type Server, type Socket } from "node:net";
import { afterEach, vi } from "vitest";
import { createPageFetcher } from "../src/ai/page-fetcher.js";
import type { FetchRules } from "../src/ai/page-request.js";

// Every server here listens on this computer and every name is made up. The
// ".test" names cannot be resolved by the system, so a page that loads proves
// the fetcher connected to the address our resolver gave it.
export const PUBLIC_BASE_URL = "https://snap.example";
export const LOCAL = "127.0.0.1";
export const PRIVATE = "10.0.0.5";
export const never = new AbortController().signal;

const closers: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) close();
});

export async function listen(server: Server, host = LOCAL): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  closers.push(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  server.listen(0, host);
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

export const servePage = (handler: RequestListener) => listen(http.createServer(handler));

// A server that speaks raw bytes, for responses Node's own server would not send.
export const serveRaw = (onRequest: (socket: Socket) => void) =>
  listen(net.createServer((socket) => socket.once("data", () => onRequest(socket))));

export const html =
  (body: string): RequestListener =>
  (_req, res) =>
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(body);

export const redirectTo =
  (location: string): RequestListener =>
  (_req, res) =>
    res.writeHead(302, { Location: location }).end();

// Test rules: any port, only this computer counts as "public", every name points to it.
export function fetcher(overrides: Partial<FetchRules> = {}) {
  return createPageFetcher(PUBLIC_BASE_URL, {
    resolve: async () => [LOCAL],
    isAllowedAddress: (address) => address === LOCAL,
    isAllowedPort: () => true,
    timeoutMs: 5_000,
    ...overrides,
  });
}

// Watches the fetcher's real sockets, so a test can check that each one was closed.
export function watchSockets() {
  const connect = vi.spyOn(net, "connect");
  return () => connect.mock.results.map((result) => (result.value as Socket).destroyed);
}

export const fails = (code: string, reason?: string) =>
  reason === undefined ? { ok: false, code } : { ok: false, code, reason };
