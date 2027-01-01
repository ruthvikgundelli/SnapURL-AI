import { execFileSync } from "node:child_process";
import https from "node:https";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL, fails, fetcher, html, listen, never, redirectTo, servePage, watchSockets } from "../../test/page-fetcher-helpers.js";

describe("HTTPS", () => {
  // Made in memory for each run, so no private key is kept in the repository.
  function certificate(altName: string) {
    const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test"];
    const pem = execFileSync("openssl", [...args, "-addext", `subjectAltName=${altName}`, "-keyout", "/dev/stdout"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const part = (label: RegExp) => label.exec(pem)?.[0] ?? "";
    return {
      key: part(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/),
      cert: part(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/),
    };
  }

  const trusted = certificate(`DNS:site.test,IP:${LOCAL}`);
  const untrusted = certificate("DNS:site.test");
  const original = tls.getCACertificates("default");
  beforeAll(() => tls.setDefaultCACertificates([...original, trusted.cert]));
  afterAll(() => tls.setDefaultCACertificates(original));

  async function serveTls(credentials: { key: string; cert: string }, handler = html("secure")) {
    const seen: { serverNames: unknown[]; requests: number } = { serverNames: [], requests: 0 };
    const server = https.createServer(credentials, (req, res) => {
      seen.requests += 1;
      handler(req, res);
    });
    server.on("secureConnection", (socket) => seen.serverNames.push(socket.servername));
    server.on("tlsClientError", () => {});
    return { port: await listen(server), seen };
  }

  it.each(["site.test", "site.test."])("connects to the IP but asks for %s and checks its certificate", async (host) => {
    const { port, seen } = await serveTls(trusted);
    const page = await fetcher()(`https://${host}:${port}/`, never);
    expect(page.ok && page.body.toString()).toBe("secure");
    expect(seen.serverNames).toEqual(["site.test"]);
  });

  it("refuses a trusted certificate for another hostname, although the IP is allowed", async () => {
    const { port, seen } = await serveTls(trusted);
    const page = await fetcher()(`https://other.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "Error: ERR_TLS_CERT_ALTNAME_INVALID"));
    expect(seen.requests).toBe(0);
  });

  it("checks the certificate of a literal address against that address", async () => {
    const { port, seen } = await serveTls(trusted);
    expect(await fetcher()(`https://${LOCAL}:${port}/`, never)).toMatchObject({ ok: true });
    expect(seen.serverNames).toEqual([false]);
  });

  it("refuses an untrusted certificate, even if the environment turns checking off", async () => {
    const { port, seen } = await serveTls(untrusted);
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const page = await fetcher()(`https://site.test:${port}/`, never);
    expect(page).toEqual(fails("page_unreachable", "Error: DEPTH_ZERO_SELF_SIGNED_CERT"));
    expect(seen.requests).toBe(0);
  });

  it.each([
    ["for another hostname", trusted, "other.test"],
    ["that is not trusted", untrusted, "site.test"],
  ])("closes the connection after a certificate %s", async (_name, credentials, host) => {
    const closed = watchSockets();
    const { port } = await serveTls(credentials);
    expect(await fetcher()(`https://${host}:${port}/`, never)).toMatchObject(fails("page_unreachable"));
    expect(closed()).toEqual([true]);
  });

  it("follows a redirect from http to https", async () => {
    const { port: securePort, seen } = await serveTls(trusted);
    const port = await servePage(redirectTo(`https://site.test:${securePort}/`));
    const page = await fetcher()(`http://site.test:${port}/`, never);
    expect(page.ok && page.body.toString()).toBe("secure");
    expect(seen).toEqual({ serverNames: ["site.test"], requests: 1 });
  });

  // Allowed on purpose: the page is public either way, and we send nothing secret.
  it("follows a redirect from https to http", async () => {
    const port = await servePage(html("plain"));
    const { port: securePort, seen } = await serveTls(trusted, redirectTo(`http://site.test:${port}/`));
    const page = await fetcher()(`https://site.test:${securePort}/`, never);
    expect(page.ok && page.body.toString()).toBe("plain");
    expect(seen.requests).toBe(1);
  });

  it("checks the certificate again after a redirect from http", async () => {
    const { port: securePort } = await serveTls(untrusted);
    const port = await servePage(redirectTo(`https://site.test:${securePort}/`));
    expect(await fetcher()(`http://site.test:${port}/`, never)).toMatchObject(fails("page_unreachable"));
  });
});
