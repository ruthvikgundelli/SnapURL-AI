import { Resolver } from "node:dns/promises";
import { describeError } from "../errors/describe-error.js";
import { failure, fetchOnce, hostnameOf, type FetchRules, type PageResult } from "./page-request.js";
import { isPublicAddress } from "./public-address.js";

export type { FetchRules, PageResult };

const MAX_REDIRECTS = 5;

const INTERNET_RULES: FetchRules = {
  resolve: resolveAddresses,
  isAllowedAddress: isPublicAddress,
  isAllowedPort: (port) => port === "", // URL leaves the scheme's default port empty.
  timeoutMs: 10_000,
};

// Fetches a page chosen by a user without letting it reach our own network (SSRF).
// Expected problems are returned; it throws only when the caller's signal aborts.
export function createPageFetcher(publicBaseUrl: string, rules = INTERNET_RULES) {
  const ownHostname = hostnameOf(new URL(publicBaseUrl));

  return async function fetchPage(url: string, signal: AbortSignal): Promise<PageResult> {
    signal.throwIfAborted();
    // One deadline for everything: DNS, connecting, every redirect and the body.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), rules.timeoutMs);
    try {
      return await followRedirects(url, ownHostname, rules, AbortSignal.any([signal, deadline.signal]));
    } catch (error) {
      signal.throwIfAborted();
      return failure("page_unreachable", deadline.signal.aborted ? "timeout" : describeError(error));
    } finally {
      clearTimeout(timer);
      // Releases listeners still waiting on the signal, which would keep every request in memory.
      deadline.abort();
    }
  };
}

const isAllowedUrl = (url: URL, ownHostname: string, rules: FetchRules) =>
  (url.protocol === "http:" || url.protocol === "https:") &&
  url.username === "" &&
  url.password === "" &&
  hostnameOf(url) !== ownHostname &&
  rules.isAllowedPort(url.port);

async function followRedirects(
  start: string,
  ownHostname: string,
  rules: FetchRules,
  signal: AbortSignal,
): Promise<PageResult> {
  let url = URL.parse(start);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (url === null || !isAllowedUrl(url, ownHostname, rules)) return failure("page_refused", "URL not allowed");
    const result = await fetchOnce(url, rules, signal);
    if ("ok" in result) return result;
    url = URL.parse(result.location, url);
  }
  return failure("page_refused", "too many redirects");
}

// A and AAAA records. If one lookup fails the other's answers are still used:
// only an address that was returned and checked is ever connected to.
async function resolveAddresses(hostname: string, signal: AbortSignal): Promise<string[]> {
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const answers = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
    return answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
