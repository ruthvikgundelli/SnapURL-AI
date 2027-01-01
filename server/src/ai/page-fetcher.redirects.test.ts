import { describe, expect, it, vi } from "vitest";
import { LOCAL, PRIVATE, fails, fetcher, html, never, redirectTo, servePage } from "../../test/page-fetcher-helpers.js";

describe("redirects", () => {
  it.each([301, 302, 303, 307, 308])("follows a %i, including a relative one", async (status) => {
    const port = await servePage((req, res) => {
      if (req.url === "/end") return html("arrived")(req, res);
      res.writeHead(status, { Location: "../end" }).end();
    });
    const page = await fetcher()(`http://site.test:${port}/start/here`, never);
    expect(page.ok && page.body.toString()).toBe("arrived");
  });

  it("blocks a redirect to a private address", async () => {
    const port = await servePage(redirectTo(`http://${PRIVATE}/admin`));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_unreachable", "address blocked"));
  });

  it("blocks a redirect to a name with a private address", async () => {
    const port = await servePage(redirectTo("http://internal.test/"));
    const resolve = async (hostname: string) => (hostname === "internal.test" ? [PRIVATE] : [LOCAL]);
    const page = await fetcher({ resolve })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "address blocked"));
  });

  it("resolves again for each redirect and blocks a name that became private", async () => {
    let requests = 0;
    const port = await servePage((req, res) => {
      requests += 1;
      redirectTo("/next")(req, res);
    });
    const resolve = vi.fn(async () => [PRIVATE]).mockResolvedValueOnce([LOCAL]);
    const page = await fetcher({ resolve })(`http://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "address blocked"));
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(requests).toBe(1);
  });

  it.each(["file:///etc/passwd", "http://user:pw@site.test/", "https://snap.example/abc", "http://site.test:81/", "http://["])(
    "refuses a redirect to %s",
    async (location) => {
      const port = await servePage(redirectTo(location));
      const isAllowedPort = (value: string) => value === String(port);
      const page = await fetcher({ isAllowedPort })(`http://site.test:${port}/`, never);
      expect(page).toEqual(fails("page_refused", "URL not allowed"));
    },
  );

  it.each([
    "//",
    "http://",
    "http:///",
    "http://[::1",
    "http://bad host.test/",
    "http://site.test:99999/",
    "http://site.test:port/",
    "http://1.2.3.256/",
    "javascript:alert(1)",
    "data:text/html,hi",
  ])("stops at the malformed or unusable Location %s", async (location) => {
    let requests = 0;
    const port = await servePage((req, res) => {
      requests += 1;
      redirectTo(location)(req, res);
    });
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "URL not allowed"));
    expect(requests).toBe(1);
  });

  it("treats an empty Location as the same page, so the redirect limit stops it", async () => {
    let requests = 0;
    const port = await servePage((req, res) => {
      requests += 1;
      redirectTo("")(req, res);
    });
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "too many redirects"));
    expect(requests).toBe(6);
  });

  it("refuses a redirect without a Location", async () => {
    const port = await servePage((_req, res) => res.writeHead(302).end());
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "HTTP status 302"));
  });

  it("follows 5 redirects but not 6", async () => {
    let requests = 0;
    const port = await servePage((req, res) => {
      requests += 1;
      const left = Number(req.url?.slice(1));
      (left === 0 ? html("arrived") : redirectTo(`/${left - 1}`))(req, res);
    });
    expect(await fetcher()(`http://site.test:${port}/5`, never)).toMatchObject({ ok: true });
    requests = 0;
    expect(await fetcher()(`http://site.test:${port}/6`, never)).toEqual(fails("page_refused", "too many redirects"));
    expect(requests).toBe(6);
  });

  it("stops a redirect loop", async () => {
    const port = await servePage(redirectTo("/"));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toEqual(fails("page_refused", "too many redirects"));
  });

  it("does not send cookies set along the way", async () => {
    let cookie: string | undefined;
    const port = await servePage((req, res) => {
      if (req.url === "/end") {
        cookie = req.headers.cookie;
        return html("ok")(req, res);
      }
      res.writeHead(302, { Location: "/end", "Set-Cookie": "a=1" }).end();
    });
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject({ ok: true });
    expect(cookie).toBeUndefined();
  });
});
