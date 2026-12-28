import net, { type Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { LOCAL, fails, fetcher, never, redirectTo, servePage, serveRaw, watchSockets } from "../../test/page-fetcher-helpers.js";

describe("time limit and cancelling", () => {
  const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n";

  // Sends a little data for ever, so an idle timeout would never notice.
  const drip = (socket: Socket, text: string) => {
    const timer = setInterval(() => socket.write(text), 20);
    socket.on("close", () => clearInterval(timer));
  };

  const slow: [string, (socket: Socket) => void][] = [
    ["no reply at all", () => {}],
    ["slow headers", (socket) => (socket.write(HEAD), drip(socket, "X: y\r\n"))],
    ["a slow chunked body", (socket) => (socket.write(`${HEAD}Transfer-Encoding: chunked\r\n\r\n`), drip(socket, "1\r\na\r\n"))],
    ["a slow body that ends when the connection closes", (socket) => (socket.write(`${HEAD}\r\n`), drip(socket, "a"))],
  ];

  it.each(slow)("gives up on %s", async (_name, onRequest) => {
    const port = await serveRaw(onRequest);
    const page = await fetcher({ timeoutMs: 200 })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "timeout"));
  });

  it("gives up on a TLS handshake that never finishes", async () => {
    const port = await serveRaw(() => {});
    const page = await fetcher({ timeoutMs: 200 })(`https://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "timeout"));
  });

  it("shares one time limit across all redirects", async () => {
    // Each reply is well inside the limit; together they are not.
    const port = await servePage((req, res) => void setTimeout(() => redirectTo("/")(req, res), 120));
    const page = await fetcher({ timeoutMs: 300 })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "timeout"));
  });

  it("counts DNS time towards the limit", async () => {
    const resolve = (_hostname: string, signal: AbortSignal) =>
      new Promise<string[]>((done) => signal.addEventListener("abort", () => done([])));
    const page = await fetcher({ resolve, timeoutMs: 100 })("http://site.test/", never);
    expect(page).toEqual(fails("page_unreachable", "timeout"));
  });

  it.each(slow)("throws the caller's reason when cancelled during %s", async (_name, onRequest) => {
    const caller = new AbortController();
    let closed = false;
    const port = await serveRaw((socket) => {
      socket.on("close", () => (closed = true));
      onRequest(socket);
      setTimeout(() => caller.abort(new Error("shutting down")), 50);
    });
    await expect(fetcher()(`http://site.test:${port}/`, caller.signal)).rejects.toThrow("shutting down");
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  // A real socket that stays "connecting" for ever: its own name lookup never answers.
  function neverConnect() {
    const connect = net.connect;
    const sockets: Socket[] = [];
    vi.spyOn(net, "connect").mockImplementation(((options: net.TcpNetConnectOpts) => {
      const socket = connect({ ...options, host: "pending.test", lookup: () => {} });
      sockets.push(socket);
      return socket;
    }) as never);
    return sockets;
  }

  it("cancels a TCP connection that is still being opened", async () => {
    const sockets = neverConnect();
    const caller = new AbortController();
    const page = fetcher()("http://site.test/", caller.signal);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(sockets[0]?.connecting).toBe(true);
    caller.abort(new Error("shutting down"));
    await expect(page).rejects.toThrow("shutting down");
    expect(sockets[0]?.destroyed).toBe(true);
  });

  it("gives up on a TCP connection that never opens", async () => {
    const sockets = neverConnect();
    const page = await fetcher({ timeoutMs: 100 })("http://site.test/", never);
    expect(page).toEqual(fails("page_unreachable", "timeout"));
    expect(sockets.map((socket) => socket.destroyed)).toEqual([true]);
  });

  it("cancels a TLS handshake that is still running", async () => {
    const closed = watchSockets();
    const caller = new AbortController();
    const port = await serveRaw(() => caller.abort(new Error("shutting down")));
    await expect(fetcher()(`https://site.test:${port}/`, caller.signal)).rejects.toThrow("shutting down");
    expect(closed()).toEqual([true]);
  });

  it("does nothing if it is already cancelled", async () => {
    const resolve = vi.fn(async () => [LOCAL]);
    await expect(fetcher({ resolve })("http://site.test/", AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("closing the connection after a failure", () => {
  const OK = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n";

  // Unless a case says otherwise the server never hangs up, so the fetcher has to.
  it.each<[string, string, (socket: Socket) => void]>([
    ["no reply before the time limit", "http", () => {}],
    ["a body that never ends", "http", (socket) => socket.write(`${OK}\r\nhalf`)],
    ["a TLS handshake that never finishes", "https", () => {}],
    ["a reply to the TLS handshake that is not TLS", "https", (socket) => socket.write("HTTP/1.1 400 Bad Request\r\n\r\n")],
    ["a compressed body", "http", (socket) => socket.write(`${OK}Content-Encoding: gzip\r\n\r\nx`)],
    ["a redirect without a Location", "http", (socket) => socket.write("HTTP/1.1 302 Found\r\n\r\n")],
    ["an invalid header", "http", (socket) => socket.write(`${OK}Content-Length: -5\r\n\r\n`)],
    ["oversized headers", "http", (socket) => socket.write(`${OK}X: ${"a".repeat(100_000)}\r\n\r\n`)],
    ["a reply that is not HTTP", "http", (socket) => socket.write("SSH-2.0-OpenSSH\r\n")],
    ["a body the server cuts short", "http", (socket) => socket.end(`${OK}Content-Length: 100\r\n\r\nhalf`)],
  ])("closes it after %s", async (_name, scheme, onRequest) => {
    const closed = watchSockets();
    const port = await serveRaw(onRequest);
    const page = await fetcher({ timeoutMs: 300 })(`${scheme}://site.test:${port}/`, never);
    expect(page.ok).toBe(false);
    expect(closed()).toEqual([true]);
  });

  it("closes it when the socket address is not confirmed", async () => {
    const closed = watchSockets();
    const port = await serveRaw(() => {});
    const isAllowedAddress = vi.fn(() => false).mockReturnValueOnce(true);
    expect(await fetcher({ isAllowedAddress })(`http://site.test:${port}/`, never)).toMatchObject({ ok: false });
    expect(closed()).toEqual([true]);
  });

  it("closes all 6 connections after too many redirects", async () => {
    const closed = watchSockets();
    const port = await serveRaw((socket) => socket.write("HTTP/1.1 302 Found\r\nLocation: /\r\n\r\n"));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "too many redirects"));
    expect(closed()).toEqual(Array(6).fill(true));
  });
});
