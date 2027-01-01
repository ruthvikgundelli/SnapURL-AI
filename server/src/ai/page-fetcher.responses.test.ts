import { describe, expect, it, vi } from "vitest";
import { PRIVATE, fails, fetcher, never, servePage, serveRaw, watchSockets } from "../../test/page-fetcher-helpers.js";

describe("responses", () => {
  it.each([204, 304, 401, 403, 404, 500, 503])("does not accept status %i as a page", async (status) => {
    const port = await servePage((_req, res) => res.writeHead(status).end());
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject({ ok: false });
  });

  it("reports an error status as refused", async () => {
    const port = await servePage((_req, res) => res.writeHead(403, { "Content-Type": "text/html" }).end("no"));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "HTTP status 403"));
  });

  it.each(["application/pdf", "image/png", "application/json", "text/htmlx", "garbage", undefined])(
    "does not support content type %s",
    async (type) => {
      const port = await servePage((_req, res) => {
        if (type !== undefined) res.setHeader("Content-Type", type);
        res.end("x");
      });
      expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_unsupported", "content type"));
    },
  );

  it.each(["gzip", "br", "GZIP", "identity, gzip"])("does not support a %s body", async (encoding) => {
    const port = await servePage((_req, res) =>
      res.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": encoding }).end("x"),
    );
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_unsupported", "compressed body"));
  });

  it("accepts a body that says it is not compressed", async () => {
    const port = await servePage((_req, res) =>
      res.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "identity" }).end("x"),
    );
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject({ ok: true });
  });

  it("reads 512 KB of an endless body, keeps it and hangs up", async () => {
    let closed = false;
    const port = await servePage((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.on("close", () => (closed = true));
      const send = () => {
        while (!res.destroyed && res.write("a".repeat(10_000)));
      };
      res.on("drain", send);
      send();
    });
    const page = await fetcher()(`http://site.test:${port}/`, never);
    expect(page.ok && page.body.length).toBe(512 * 1024);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it.each([
    ["an error status", "HTTP/1.1 404 Not Found\r\n\r\n"],
    ["an unsupported type", "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n"],
    ["a redirect to a blocked address", `HTTP/1.1 302 Found\r\nLocation: http://${PRIVATE}/\r\n\r\n`],
  ])("hangs up on %s without waiting for the server to finish", async (_name, head) => {
    let closed = false;
    const port = await serveRaw((socket) => {
      socket.on("close", () => (closed = true));
      socket.write(`${head}more to come`);
    });
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject({ ok: false });
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  // The server leaves the connection open, so only the declared length or our limit can end the body.
  const LIMIT = 512 * 1024;
  it.each([
    ["one byte below the limit", LIMIT - 1, LIMIT - 1, LIMIT - 1],
    ["exactly at the limit", LIMIT, LIMIT, LIMIT],
    ["one byte above the limit", LIMIT + 1, LIMIT + 1, LIMIT],
    ["far more than is sent, once the limit is reached", 1e12, LIMIT + 9, LIMIT],
    ["less than is sent", 3, 1_000, 3],
    ["nothing, although bytes are sent", 0, 1_000, 0],
  ])("reads the right amount when Content-Length is %s", async (_name, declared, sent, kept) => {
    const port = await serveRaw((socket) => {
      socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${declared}\r\n\r\n${"a".repeat(sent)}`);
    });
    const page = await fetcher()(`http://site.test:${port}/`, never);
    expect(page.ok && page.body.length).toBe(kept);
  });

  it.each([
    ["negative", "Content-Length: -5"],
    ["not a number", "Content-Length: many"],
    ["given twice with different values", "Content-Length: 2\r\nContent-Length: 4"],
  ])("treats a Content-Length that is %s as unreachable", async (_name, header) => {
    const port = await serveRaw((socket) => {
      socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n${header}\r\n\r\nbody`);
    });
    const page = await fetcher()(`http://site.test:${port}/`, never);
    expect(page).toMatchObject({ ...fails("page_unreachable"), reason: expect.stringContaining("HPE_") });
  });

  it("does not accept a body that ends cleanly before its Content-Length", async () => {
    const port = await serveRaw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 100\r\n\r\nhalf"),
    );
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_unreachable", "Error: ECONNRESET"));
  });

  it.each([
    ["with upgrade headers", "Connection: Upgrade\r\nUpgrade: websocket\r\n"],
    ["without upgrade headers", ""],
  ])("does not wait for the time limit after 101 Switching Protocols %s", async (_name, headers) => {
    const closed = watchSockets();
    const port = await serveRaw((socket) => socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers}\r\n`));
    const page = await fetcher({ timeoutMs: 1_000 })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_refused", "HTTP status 101"));
    expect(closed()).toEqual([true]);
  });

  it("treats a connection dropped in the middle as unreachable", async () => {
    const port = await serveRaw((socket) => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 100\r\n\r\nhalf", () => socket.destroy());
    });
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject(fails("page_unreachable"));
  });

  it("treats a reply that is not HTTP as unreachable", async () => {
    const port = await serveRaw((socket) => socket.end("SSH-2.0-OpenSSH\r\n"));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject(fails("page_unreachable"));
  });

  it("treats headers over Node's limit as unreachable", async () => {
    const port = await serveRaw((socket) => socket.write(`HTTP/1.1 200 OK\r\nX: ${"a".repeat(100_000)}\r\n\r\n`));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject(fails("page_unreachable"));
  });
});
