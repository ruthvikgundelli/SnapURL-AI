import { once } from "node:events";
import http, { type IncomingMessage } from "node:http";
import net, { type Socket } from "node:net";
import tls from "node:tls";
import { MIMEType } from "node:util";

const MAX_BODY_BYTES = 512 * 1024;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const PAGE_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml", "text/plain"]);

// What a page may connect to. Only tests pass their own rules, as a code
// argument: no environment setting can loosen them.
export type FetchRules = {
  resolve: (hostname: string, signal: AbortSignal) => Promise<string[]>;
  isAllowedAddress: (address: string) => boolean;
  isAllowedPort: (port: string) => boolean;
  timeoutMs: number;
};

// `code` is safe to show to the user. `reason` is for our logs only: it would
// tell an attacker which private addresses exist.
type PageFailure = { ok: false; code: "page_unreachable" | "page_refused" | "page_unsupported"; reason: string };
export type PageResult = { ok: true; contentType: MIMEType; body: Buffer } | PageFailure;

export const failure = (code: PageFailure["code"], reason: string): PageFailure => ({ ok: false, code, reason });

// "snap.example." and "snap.example" are the same host.
export const hostnameOf = (url: URL) => url.hostname.replace(/\.$/, "");

// Destroying a socket can make it emit a late "error", which would stop the
// process if nobody listened. The errors that matter reach us through once().
// (Node's `signal` option happens to add a listener too, but not for TLS.)
const ignoreLateErrors = () => {};

// One request, with no redirect followed. Every hop comes through here, so every
// hop is resolved and checked again.
//
// Connecting to the checked IP, not the name, leaves no second DNS lookup to
// answer differently (DNS rebinding).
export async function fetchOnce(url: URL, rules: FetchRules, signal: AbortSignal): Promise<PageResult | { location: string }> {
  const hostname = hostnameOf(url).replace(/^\[|\]$/g, ""); // IPv6 literals: "[::1]" -> "::1"
  const addresses = net.isIP(hostname) ? [hostname] : await rules.resolve(hostname, signal);
  signal.throwIfAborted();
  // shortcut: only one address is tried, add a fallback if live checks show sites failing because of it
  const address = addresses.find(net.isIPv4) ?? addresses[0];
  if (address === undefined) return failure("page_unreachable", "no DNS answer");
  if (!addresses.every((each) => rules.isAllowedAddress(each))) return failure("page_unreachable", "address blocked");

  const isHttps = url.protocol === "https:";
  const socket = net.connect({ host: address, port: Number(url.port) || (isHttps ? 443 : 80), signal });
  socket.on("error", ignoreLateErrors);
  try {
    await once(socket, "connect", { signal });
    if (socket.remoteAddress !== address || !rules.isAllowedAddress(address)) {
      return failure("page_unreachable", "socket address not confirmed");
    }
    const connection = isHttps ? await startTls(socket, hostname, signal) : socket;
    return await readPage(await sendRequest(url, connection, signal), signal);
  } finally {
    socket.destroy();
  }
}

// The socket goes to an IP, but the server is asked for, and must prove it is, the
// original hostname. An IP cannot be sent as a server name (SNI).
async function startTls(socket: Socket, hostname: string, signal: AbortSignal): Promise<Socket> {
  const servername = net.isIP(hostname) ? "" : hostname;
  // Set explicitly, because NODE_TLS_REJECT_UNAUTHORIZED=0 changes the default.
  const secure = tls.connect({ socket, host: hostname, servername, rejectUnauthorized: true });
  secure.on("error", ignoreLateErrors);
  await once(secure, "secureConnect", { signal });
  return secure;
}

async function sendRequest(url: URL, connection: Socket, signal: AbortSignal): Promise<IncomingMessage> {
  const request = http.request({
    createConnection: () => connection,
    path: url.pathname + url.search,
    headers: {
      Host: url.host,
      "User-Agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)",
      Accept: "text/html, application/xhtml+xml, text/plain",
      "Accept-Encoding": "identity",
      Connection: "close",
    },
    signal,
  });
  request.on("error", ignoreLateErrors);
  request.end();
  // Node reports a 101 reply with upgrade headers as "upgrade", not "response".
  const replies = [once(request, "response", { signal }), once(request, "upgrade", { signal })];
  const [response] = (await Promise.race(replies)) as [IncomingMessage];
  return response;
}

async function readPage(response: IncomingMessage, signal: AbortSignal): Promise<PageResult | { location: string }> {
  const { statusCode: status = 0, headers } = response;
  if (REDIRECT_STATUSES.has(status) && headers.location !== undefined) return { location: headers.location };
  if (status < 200 || status > 299) return failure("page_refused", `HTTP status ${status}`);

  const contentType = parseContentType(headers["content-type"]);
  if (contentType === null || !PAGE_TYPES.has(contentType.essence)) return failure("page_unsupported", "content type");
  // A small compressed body can expand to gigabytes, so we never decompress.
  const encoding = headers["content-encoding"] ?? "identity";
  if (encoding.toLowerCase() !== "identity") return failure("page_unsupported", "compressed body");

  const body = await readBody(response);
  // A body that ends when the connection closes looks complete if we closed it.
  signal.throwIfAborted();
  return { ok: true, contentType, body };
}

function parseContentType(header: string | undefined): MIMEType | null {
  try {
    return new MIMEType(header ?? "");
  } catch {
    return null;
  }
}

// Keeps the first 512 KB; leaving the loop early closes the connection.
async function readBody(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_BODY_BYTES) break;
  }
  return Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES);
}
