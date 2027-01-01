// Analytics speed check for Milestone 4 A8 (docs/MILESTONE-4-PLAN.md).
// Run against a server started on snapurl_bench (never `npm start`), after
// `npm run bench:analytics:seed`:
//   npm run bench:analytics -- <time|load>
// - time: each target, for 30 and 365 days, 10 requests in a row; prints the
//   first, median, min and max. demo-survey (about 40,000 clicks) is the
//   small-link target; demo-idle (0 clicks) is only a fixed-cost baseline.
// - load: for 30 s, two whole-account 365-day reports start together every
//   1.2 s (50 requests); prints successes, failures, latency and the most
//   requests overlapping on the client. That count is client-side only: it does
//   not show that the server or PostgreSQL ran the reports at the same time.
//
// It only sends HTTP requests to BASE_URL; it never connects to PostgreSQL and
// never writes. Guards: login sends Origin = BASE_URL, which only the benchmark
// server's APP_ORIGIN accepts (dev expects http://localhost:5173), and the demo
// account must hold at least 1,000,000 clicks. The password comes from
// DEMO_PASSWORD in server/.env.bench; it and the session cookie are never printed.

const BASE_URL = "http://localhost:5050";
const DEMO_EMAIL = "analytics-demo@example.com";
const MIN_BENCH_CLICKS = 1_000_000;
const RUNS = 10;
const RANGES = [30, 365];
// Reports share one limit of 60 per user per fixed minute; starts 1.1 s apart stay under it.
const TIME_SPACING_MS = 1_100;
const LOAD_TICKS = 25; // 25 ticks × 1.2 s = 30 s
const LOAD_TICK_MS = 1_200;
const LOAD_PER_TICK = 2;
const ACCOUNT_365 = "/api/analytics?days=365&timeZone=UTC";

interface Sample { ms: number; status: number } // status 0 = network error
interface Target { label: string; path: string; note: string }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const median = (sorted: number[]) => (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2;

// Client-side round trip, including reading the whole body.
async function timed(path: string, cookie: string): Promise<Sample> {
  const start = performance.now();
  try {
    const res = await fetch(BASE_URL + path, { headers: { cookie } });
    await res.arrayBuffer();
    return { ms: performance.now() - start, status: res.status };
  } catch {
    return { ms: performance.now() - start, status: 0 };
  }
}

async function login(): Promise<string> {
  const password = process.env.DEMO_PASSWORD;
  if (!password) throw new Error("DEMO_PASSWORD is not set in server/.env.bench.");
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify({ email: DEMO_EMAIL, password }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (res.status !== 200 || !cookie.startsWith("snapurl_session=")) {
    throw new Error(`login returned ${res.status}, not 200 with a session. Is the server on snapurl_bench?`);
  }
  return cookie;
}

async function getJson<T>(path: string, cookie: string): Promise<T> {
  const res = await fetch(BASE_URL + path, { headers: { cookie } });
  if (res.status !== 200) throw new Error(`GET ${path.split("?")[0]} returned ${res.status}, not 200.`);
  return (await res.json()) as T;
}

// Only the benchmark data gives this account a million clicks. Uses one report.
async function checkBenchData(cookie: string): Promise<void> {
  const { totals } = await getJson<{ totals: { allTime: number } }>(ACCOUNT_365, cookie);
  if (totals.allTime < MIN_BENCH_CLICKS) {
    throw new Error(`the demo account has ${totals.allTime} clicks, fewer than ${MIN_BENCH_CLICKS}. Is the server on snapurl_bench?`);
  }
}

// GET /api/links is not rate-limited; the demo account has 8 links (default page 20).
async function timeTargets(cookie: string): Promise<Target[]> {
  const { links } = await getJson<{ links: { id: string; code: string }[] }>("/api/links", cookie);
  const link = (code: string, note: string): Target => {
    const id = links.find((l) => l.code === code)?.id;
    if (id === undefined) throw new Error(`link ${code} not found on the demo account.`);
    return { label: code, path: `/api/analytics/links/${id}`, note };
  };
  return [
    link("demo-survey", "small link (~40,000 clicks): target under 50 ms"),
    link("demo-idle", "idle baseline (0 clicks): no target, not used for the 50 ms target"),
    link("demo-launch", "busiest link: no target"),
    { label: "whole account", path: "/api/analytics", note: "1M-click account: target under 1.5 s" },
  ];
}

function summarise(target: Target, days: number, samples: Sample[]) {
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  return {
    target: target.label,
    days,
    firstMs: Math.round(samples[0]!.ms),
    medianMs: Math.round(median(sorted)),
    minMs: Math.round(sorted[0]!),
    maxMs: Math.round(sorted.at(-1)!),
    failures: samples.filter((s) => s.status !== 200).length,
    note: target.note,
  };
}

async function runTime(cookie: string): Promise<void> {
  const targets = await timeTargets(cookie);
  const rows = [];
  let lastStart = performance.now();
  for (const target of targets) {
    for (const days of RANGES) {
      const samples: Sample[] = [];
      for (let i = 0; i < RUNS; i++) {
        await sleep(lastStart + TIME_SPACING_MS - performance.now());
        lastStart = performance.now();
        samples.push(await timed(`${target.path}?days=${days}&timeZone=UTC`, cookie));
      }
      rows.push(summarise(target, days, samples));
    }
  }
  console.table(rows);
  console.log(JSON.stringify({ mode: "time", runsPerRow: RUNS, rows }));
  if (rows.some((row) => row.failures > 0)) process.exitCode = 1;
}

async function runLoad(cookie: string): Promise<void> {
  let inFlight = 0;
  // Most requests this client had started and not yet finished at once (client-side only).
  let maxClientInFlight = 0;
  const one = async () => {
    maxClientInFlight = Math.max(maxClientInFlight, ++inFlight);
    try { return await timed(ACCOUNT_365, cookie); } finally { inFlight--; }
  };
  const start = performance.now();
  const pending: Promise<Sample>[] = [];
  for (let tick = 0; tick < LOAD_TICKS; tick++) {
    await sleep(start + tick * LOAD_TICK_MS - performance.now());
    for (let i = 0; i < LOAD_PER_TICK; i++) pending.push(one());
  }
  const samples = await Promise.all(pending);
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  const successes = samples.filter((s) => s.status === 200).length;
  const failures = samples.length - successes;
  // "completed" only means every request succeeded and requests overlapped on the client.
  const result = failures === 0 && maxClientInFlight >= 2 ? "completed" : "inconclusive";
  console.log(JSON.stringify({
    mode: "load", seconds: Math.round((performance.now() - start) / 1000), requests: samples.length, successes, failures,
    p50Ms: Math.round(median(sorted)), maxMs: Math.round(sorted.at(-1)!), maxClientInFlight, result,
    limitation: "maxClientInFlight is client-side only; it does not show server or PostgreSQL concurrency",
  }));
  if (result !== "completed") process.exitCode = 1;
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "time" && mode !== "load") {
    console.error("Usage: npm run bench:analytics -- <time|load>");
    process.exitCode = 1;
    return;
  }
  try {
    const cookie = await login();
    await checkBenchData(cookie);
    await (mode === "time" ? runTime(cookie) : runLoad(cookie));
  } catch (error) {
    console.error(`Stopped: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

await main();
