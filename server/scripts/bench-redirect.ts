// Load test of the redirect for Milestone 3 T16 (docs/benchmarks.md).
// Run against a server started on snapurl_bench (never `npm start`):
//   npm run bench:redirect -- <hot|random> [connections=50] [seconds=30]
// - hot:    every request asks for /bench-00001
// - random: each request asks for a random alias among bench-00001 … bench-10000
//
// Every request sends a browser User-Agent, so the T15 filter counts it as a
// click. Redirects are not followed: the 302 itself is what is measured.
//
// Click accounting: one guard request runs first and creates one click; it is
// reported as guard302 so every 302 of a session can be reconciled with the
// click rows and the server's shutdown totals.

const BASE_URL = "http://localhost:5050";
const USER_AGENT = "Mozilla/5.0";
const LINK_COUNT = 10_000;
const HOT_PATH = "/bench-00001";

// Same aliases as scripts/bench-seed.ts.
const benchPath = (n: number) => `/bench-${String(n).padStart(5, "0")}`;

// autocannon ships no type definitions, and @types/autocannon is not installed.
// Importing through a string variable makes TypeScript treat the module as
// untyped; the fields used here are typed below.
interface Latency { average: number; p50: number; p97_5: number; p99: number; max: number }
interface Result {
  requests: { average: number; total: number };
  latency: Latency;
  errors: number;
  timeouts: number;
  // The README documents the count as a string (e.g. { "302": { "count": "500" } }).
  statusCodeStats: Record<string, { count: number | string }>;
}
interface Autocannon {
  (options: {
    url: string;
    connections: number;
    duration: number;
    headers: Record<string, string>;
    requests: { setupRequest: (request: { path: string }) => { path: string } }[];
  }): Promise<Result>;
  printResult(result: Result, options: { renderStatusCodes: boolean }): string;
}
const AUTOCANNON_MODULE: string = "autocannon";

async function main(): Promise<void> {
  const [scenario, connectionsArg = "50", secondsArg = "30"] = process.argv.slice(2);
  if (scenario !== "hot" && scenario !== "random") {
    console.error("Usage: npm run bench:redirect -- <hot|random> [connections] [seconds]");
    process.exitCode = 1;
    return;
  }
  const connections = Number(connectionsArg);
  const duration = Number(secondsArg);

  // Guard: the bench aliases exist only in snapurl_bench, so anything but a 302
  // means the server is not on the benchmark database (or not running).
  const guard = await fetch(BASE_URL + HOT_PATH, { redirect: "manual", headers: { "user-agent": USER_AGENT } });
  if (guard.status !== 302) {
    console.error(`Guard failed: GET ${HOT_PATH} returned ${guard.status}, not 302. Is the server on snapurl_bench?`);
    process.exitCode = 1;
    return;
  }

  const pickPath = scenario === "hot" ? () => HOT_PATH : () => benchPath(1 + Math.floor(Math.random() * LINK_COUNT));
  const { default: autocannon } = (await import(AUTOCANNON_MODULE)) as { default: Autocannon };
  const result = await autocannon({
    url: BASE_URL,
    connections,
    duration,
    headers: { "user-agent": USER_AGENT },
    requests: [{ setupRequest: (request) => ({ ...request, path: pickPath() }) }],
  });

  console.log(autocannon.printResult(result, { renderStatusCodes: true }));
  const { latency, requests } = result;
  console.log(JSON.stringify({
    scenario,
    connections,
    durationSeconds: duration,
    requestsPerSecond: requests.average,
    totalRequests: requests.total,
    latencyMs: { p50: latency.p50, p97_5: latency.p97_5, p99: latency.p99, max: latency.max, average: latency.average },
    errors: result.errors,
    timeouts: result.timeouts,
    statusCodes: Object.fromEntries(Object.entries(result.statusCodeStats).map(([code, s]) => [code, Number(s.count)])),
    guard302: 1,
    run302: Number(result.statusCodeStats["302"]?.count ?? 0),
  }, null, 2));
}

await main();
