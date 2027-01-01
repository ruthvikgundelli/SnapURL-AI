import { Resolver } from "node:dns/promises";
import net from "node:net";
import { describe, expect, it, vi } from "vitest";
import { LOCAL, PRIVATE, PUBLIC_BASE_URL, fails, html, never, servePage } from "../../test/page-fetcher-helpers.js";
import { createPageFetcher } from "./page-fetcher.js";

describe("URL rules", () => {
  // The port rule stays at its default here, and no test may reach the resolver.
  const resolve = vi.fn(async () => [LOCAL]);
  const strict = createPageFetcher(PUBLIC_BASE_URL, {
    resolve,
    isAllowedAddress: () => false,
    isAllowedPort: (port) => port === "",
    timeoutMs: 1_000,
  });

  it.each([
    ["not a URL", "nonsense"],
    ["another scheme", "ftp://site.test/"],
    ["a file", "file:///etc/passwd"],
    ["a username", "http://user@site.test/"],
    ["a password", "http://:secret@site.test/"],
    ["our own hostname", "https://snap.example/abc"],
    ["our own hostname in capitals", "http://SNAP.example/abc"],
    ["our own hostname with a trailing dot", "https://snap.example./abc"],
  ])("refuses %s before any DNS lookup", async (_name, url) => {
    resolve.mockClear();
    expect(await strict(url, never)).toEqual(fails("page_refused", "URL not allowed"));
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("the default rules for the real internet", () => {
  // These addresses are all private or local, so nothing here can leave the computer.
  const fetchPage = createPageFetcher(PUBLIC_BASE_URL);
  const spyOnDns = (v4: () => Promise<string[]>, v6: () => Promise<string[]>) => [
    vi.spyOn(Resolver.prototype, "resolve4").mockImplementation(v4 as never),
    vi.spyOn(Resolver.prototype, "resolve6").mockImplementation(v6 as never),
  ];
  const noRecords = async () => Promise.reject(Object.assign(new Error("x"), { code: "ENODATA" }));

  it.each([
    "http://127.0.0.1/",
    "http://127.0.0.1./",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://0177.0.0.1/",
    "http://10.0.0.5/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[fe80::1]/",
    "https://[fd00::1]/",
  ])("blocks the literal address in %s without a DNS lookup", async (url) => {
    const spies = spyOnDns(noRecords, noRecords);
    expect(await fetchPage(url, never)).toEqual(fails("page_unreachable", "address blocked"));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it.each(["http://site.test:8080/", "http://site.test:443/", "https://site.test:80/", "http://127.0.0.1:5432/"])(
    "refuses the port in %s",
    async (url) => {
      const spies = spyOnDns(noRecords, noRecords);
      expect(await fetchPage(url, never)).toEqual(fails("page_refused", "URL not allowed"));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    },
  );

  it("looks up A and AAAA records once each and blocks a private answer from either", async () => {
    const [v4, v6] = spyOnDns(async () => [PRIVATE], noRecords);
    expect(await fetchPage("http://site.test/", never)).toEqual(fails("page_unreachable", "address blocked"));
    expect(v4).toHaveBeenCalledExactlyOnceWith("site.test");
    expect(v6).toHaveBeenCalledExactlyOnceWith("site.test");

    vi.restoreAllMocks();
    spyOnDns(noRecords, async () => ["fd00::1"]);
    expect(await fetchPage("http://site.test/", never)).toEqual(fails("page_unreachable", "address blocked"));
  });

  it("reports a name with no address as unreachable", async () => {
    spyOnDns(noRecords, noRecords);
    expect(await fetchPage("http://site.test/", never)).toEqual(fails("page_unreachable", "no DNS answer"));
  });

  // The fetcher believes it reached the public address; the connection really goes to this computer.
  function connectLocally(port: number) {
    const connect = net.connect;
    const toLocal = (options: net.TcpNetConnectOpts) =>
      Object.defineProperty(connect({ ...options, host: LOCAL, port }), "remoteAddress", { value: options.host });
    return vi.spyOn(net, "connect").mockImplementation(toLocal as never);
  }
  const PUBLIC_V4 = "8.8.8.8";
  const PUBLIC_V6 = "2001:4860:4860::8888";
  const answer = (...addresses: string[]) => async () => addresses;
  const lookupFailed = async () => Promise.reject(Object.assign(new Error("x"), { code: "ESERVFAIL" }));

  it.each([
    ["there is no AAAA record", answer(PUBLIC_V4), noRecords, PUBLIC_V4],
    ["the AAAA lookup fails", answer(PUBLIC_V4), lookupFailed, PUBLIC_V4],
    ["there is no A record", noRecords, answer(PUBLIC_V6), PUBLIC_V6],
    ["the A lookup fails", lookupFailed, answer(PUBLIC_V6), PUBLIC_V6],
  ])("uses the public address it did get when %s", async (_name, v4, v6, address) => {
    const connect = connectLocally(await servePage(html("ok")));
    spyOnDns(v4, v6);
    expect(await fetchPage("http://site.test/", never)).toMatchObject({ ok: true });
    expect(connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: address, port: 80 }));
  });

  it.each([
    ["a public A and a private AAAA", answer(PUBLIC_V4), answer("fd00::1")],
    ["a private A and a public AAAA", answer(PRIVATE), answer(PUBLIC_V6)],
    ["public and private A records", answer(PUBLIC_V4, PRIVATE), noRecords],
    ["public and private A records when the AAAA lookup fails", answer(PUBLIC_V4, PRIVATE), lookupFailed],
  ])("blocks %s without connecting", async (_name, v4, v6) => {
    const connect = connectLocally(await servePage(html("ok")));
    spyOnDns(v4, v6);
    expect(await fetchPage("http://site.test/", never)).toEqual(fails("page_unreachable", "address blocked"));
    expect(connect).not.toHaveBeenCalled();
  });

  it("cancels a DNS lookup that is still running", async () => {
    let stop = (_error: Error) => {};
    const pending = () => new Promise<string[]>((_resolve, reject) => (stop = reject));
    spyOnDns(pending, noRecords);
    const cancel = vi.spyOn(Resolver.prototype, "cancel").mockImplementation(() => stop(new Error("cancelled")));
    const caller = new AbortController();
    const page = fetchPage("http://site.test/", caller.signal);
    caller.abort(new Error("shutting down"));
    await expect(page).rejects.toThrow("shutting down");
    expect(cancel).toHaveBeenCalledOnce();
  });
});
