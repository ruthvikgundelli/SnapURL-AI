import { getEventListeners, once } from "node:events";
import http from "node:http";
import net from "node:net";
import { describe, expect, it, vi } from "vitest";
import { LOCAL, PRIVATE, fails, fetcher, html, listen, never, servePage, serveRaw } from "../../test/page-fetcher-helpers.js";

describe("a normal page", () => {
  it("returns the body and content type", async () => {
    const port = await servePage(html("<p>Hello</p>"));
    const page = await fetcher()(`http://site.test:${port}/`, never);
    if (!page.ok) throw new Error(page.reason);
    expect(page.body.toString()).toBe("<p>Hello</p>");
    expect(page.contentType.essence).toBe("text/html");
    expect(page.contentType.params.get("charset")).toBe("utf-8");
  });

  it("sends the original host, path and query, and nothing that identifies the user", async () => {
    let request: http.IncomingMessage | undefined;
    const port = await servePage((req, res) => {
      request = req;
      html("ok")(req, res);
    });
    await fetcher()(`http://site.test:${port}/a%20b?q=1#private-fragment`, never);
    expect(request?.url).toBe("/a%20b?q=1");
    expect(request?.headers.host).toBe(`site.test:${port}`);
    expect(request?.headers["accept-encoding"]).toBe("identity");
    expect(Object.keys(request?.headers ?? {}).sort()).toEqual([
      "accept",
      "accept-encoding",
      "connection",
      "host",
      "user-agent",
    ]);
    expect(request?.headers["user-agent"]).not.toMatch(/snap/i);
  });

  it.each(["text/html", "TEXT/HTML; charset=x", "application/xhtml+xml", "text/plain"])("accepts %s", async (type) => {
    const port = await servePage((_req, res) => res.writeHead(200, { "Content-Type": type }).end("ok"));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject({ ok: true });
  });
});

describe("DNS answers and the connection", () => {
  // Counts connections, so a test can prove that nothing was contacted.
  async function countingServer(host?: string) {
    const seen = { connections: 0, bytes: 0 };
    const server = net.createServer((socket) => {
      seen.connections += 1;
      socket.on("data", (data) => (seen.bytes += data.length));
    });
    return { port: await listen(server, host), seen };
  }

  it.each([
    ["private last", [LOCAL, PRIVATE]],
    ["private first", [PRIVATE, LOCAL]],
    ["private IPv6", [LOCAL, "fd00::1"]],
  ])("rejects mixed public and private answers (%s) without connecting", async (_name, answers) => {
    const { port, seen } = await countingServer();
    const page = await fetcher({ resolve: async () => answers })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "address blocked"));
    expect(seen.connections).toBe(0);
  });

  it("resolves a name exactly once, so a second, private answer is never used", async () => {
    const port = await servePage(html("first answer"));
    const resolve = vi.fn(async () => [PRIVATE]).mockResolvedValueOnce([LOCAL]);
    const page = await fetcher({ resolve })(`http://site.test:${port}/`, never);
    expect(page).toMatchObject({ ok: true });
    expect(resolve).toHaveBeenCalledExactlyOnceWith("site.test", expect.any(AbortSignal));
  });

  it("prefers IPv4", async () => {
    const port = await servePage(html("ok"));
    const rules = { resolve: async () => ["::1", LOCAL], isAllowedAddress: () => true };
    expect(await fetcher(rules)(`http://site.test:${port}/`, never)).toMatchObject({ ok: true });
  });

  it("connects over IPv6 when that is the only address", async () => {
    const port = await listen(http.createServer(html("ok")), "::1");
    const rules = { resolve: async () => ["::1"], isAllowedAddress: (address: string) => address === "::1" };
    expect(await fetcher(rules)(`http://site.test:${port}/`, never)).toMatchObject({ ok: true });
    expect(await fetcher(rules)(`http://[::1]:${port}/`, never)).toMatchObject({ ok: true });
  });

  it.each(["http", "https"])("sends no %s bytes if the socket reached a different address", async (scheme) => {
    // The system turns a connection to 0.0.0.0 into one to 127.0.0.1: a real mismatch.
    const { port, seen } = await countingServer("0.0.0.0");
    const rules = { resolve: async () => ["0.0.0.0"], isAllowedAddress: () => true };
    const page = await fetcher(rules)(`${scheme}://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "socket address not confirmed"));
    await vi.waitFor(() => expect(seen.connections).toBe(1));
    expect(seen.bytes).toBe(0);
  });

  it("checks the address policy again on the open socket", async () => {
    const { port, seen } = await countingServer();
    const isAllowedAddress = vi.fn(() => false).mockReturnValueOnce(true);
    const page = await fetcher({ isAllowedAddress })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "socket address not confirmed"));
    expect(seen.bytes).toBe(0);
  });

  it("gives blocked, unresolvable and refused destinations the same public code", async () => {
    const closed = net.createServer();
    const port = await listen(closed);
    closed.close();
    await once(closed, "close");
    const results = await Promise.all([
      fetcher({ resolve: async () => [PRIVATE] })(`http://site.test:${port}/`, never),
      fetcher({ resolve: async () => [] })(`http://site.test:${port}/`, never),
      fetcher({ resolve: async () => Promise.reject(new Error("dns")) })(`http://site.test:${port}/`, never),
      fetcher()(`http://site.test:${port}/`, never),
    ]);
    expect(results.map((page) => !page.ok && page.code)).toEqual(Array(4).fill("page_unreachable"));
    expect(results[3]).toEqual(fails("page_unreachable", "Error: ECONNREFUSED"));
  });
});

describe("releasing the cancel signal", () => {
  it.each([
    ["a normal page", "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nok"],
    ["a refused page", "HTTP/1.1 500 X\r\n\r\n"],
    ["a 101 reply", "HTTP/1.1 101 X\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"],
    ["too many redirects", "HTTP/1.1 302 Found\r\nLocation: /again\r\n\r\n"],
    ["a reply that is not HTTP", "nonsense\r\n\r\n"],
  ])("leaves no listener on it after %s", async (_name, reply) => {
    const any = vi.spyOn(AbortSignal, "any");
    const port = await serveRaw((socket) => socket.write(reply));
    await fetcher()(`http://site.test:${port}/`, never);
    const signal = any.mock.results[0]!.value as AbortSignal;
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });
});
