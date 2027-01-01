import { MIMEType } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";
import { requestAnalysis } from "./analysis-service.js";
import { createShutdown } from "../lifecycle/shutdown.js";
import { createAnalysisWorker } from "./analysis-worker.js";
import { createGeminiClient, type GeminiResult, type PageDetails } from "./gemini-client.js";
import { failure, type PageResult } from "./page-request.js";

// The worker against the real test database. The page fetch and Gemini are fakes that each test
// releases by hand, and each test decides when a poll happens, so nothing depends on timing.
// No test uses a real key, the Internet or Gemini.

const POLL_MS = 2_000;
const WAIT = { timeout: 4_000, interval: 5 };
const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const ANALYSIS = { summary: "A page about examples.", category: "article" as const, topics: ["examples"] };
const USAGE = { inputTokens: 900, outputTokens: 75 };
const GOOD_ANSWER: GeminiResult = { ok: true, analysis: ANALYSIS, usage: USAGE };
const FAKE_KEY = "FAKE-key-for-tests-only";
const PAGE_TEXT = "Readable words about examples. ".repeat(20).trim();
const HTML = `<title>Example title</title><meta name="description" content="Short description"><p>${PAGE_TEXT}</p>`;

// Text that identifies each SQL statement, for the database wrapper below.
const CLAIM = "SKIP LOCKED";
const CHECK_LEASE = "SELECT 1 FROM link_analyses";
const RESERVE = "INSERT INTO ai_usage_counters";
const GIVE_BACK = "attempts = attempts - 1";
const RETRY = "random()";
const SAVE = "status = 'succeeded'";
const UPKEEP = "error_code = 'interrupted'";

let prisma: PrismaClient;
let userId: string;
let created: number;
let timers: Map<object, () => void>;
let workers: { stop(): Promise<void> }[];
let gates: { open(): void }[];

beforeAll(async () => {
  prisma = await getTestPrisma();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  created = 0;
  timers = new Map();
  workers = [];
  gates = [];
  const user = await prisma.user.create({
    data: { email: "owner@example.com", passwordHash: "not-a-real-hash" },
  });
  userId = user.id;
  fakePollTimer();
});

afterEach(async () => {
  for (const gate of gates) gate.open();
  await Promise.all(workers.map((worker) => worker.stop()));
  vi.restoreAllMocks();
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** Captures the worker's own timer only; every other timer stays real. */
function fakePollTimer() {
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, delay?: number) => {
    if (delay !== POLL_MS) return realSet(run, delay);
    const timer = { unref: () => timer };
    timers.set(timer, run);
    return timer;
  }) as unknown as typeof setInterval);
  vi.spyOn(globalThis, "clearInterval").mockImplementation(((timer: object) => {
    if (!timers.delete(timer)) realClear(timer as NodeJS.Timeout);
  }) as unknown as typeof clearInterval);
}

type HeldCall<Input, Output> = {
  input: Input;
  answer: (output: Output) => void;
  fail: (error: unknown) => void;
};

/** A fake network step. Like the real ones, it throws the abort reason when it is cancelled. */
function heldStep<Input, Output>() {
  const calls: HeldCall<Input, Output>[] = [];
  const run = async (input: Input, signal: AbortSignal): Promise<Output> => {
    signal.throwIfAborted();
    return new Promise<Output>((resolve, reject) => {
      calls.push({ input, answer: resolve, fail: reject });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  return { calls, run };
}

type WorkerOptions = Parameters<typeof createAnalysisWorker>[0];

function startWorker(overrides: Partial<WorkerOptions> = {}) {
  const pages = heldStep<string, PageResult>();
  const gemini = heldStep<PageDetails, GeminiResult>();
  const logLines: string[] = [];
  const worker = createAnalysisWorker({
    prisma,
    fetchPage: pages.run,
    analysePage: gemini.run,
    model: "test-model",
    dailyLimit: 100,
    log: (line) => logLines.push(line),
    ...overrides,
  });
  workers.push(worker);
  worker.start();
  const timer = [...timers.keys()].at(-1)!;
  return { worker, pages, gemini, logLines, tick: () => timers.get(timer)?.() };
}

type StartedWorker = ReturnType<typeof startWorker>;

const nth = <T>(items: T[], n = 1): Promise<T> =>
  vi.waitFor(() => {
    if (items.length < n) throw new Error(`Only ${items.length} of ${n} happened`);
    return items[n - 1]!;
  }, WAIT);

const lineWith = (worker: StartedWorker, text: string, n = 1) =>
  vi.waitFor(() => {
    const found = worker.logLines.filter((line) => line.includes(text));
    if (found.length < n) throw new Error(`"${text}" not logged: ${worker.logLines.join(" | ")}`);
    return found[n - 1]!;
  }, WAIT);

/** Waits until the worker has reported the end of n jobs. */
const finished = (worker: StartedWorker, n = 1) => lineWith(worker, "attempt ", n);

const htmlPage = (html = HTML): PageResult => ({
  ok: true,
  contentType: new MIMEType("text/html"),
  body: Buffer.from(html),
});

/** The real Gemini client with a fake fetch, so that `sends` counts real send attempts. */
function realGemini() {
  const sends: { signal: AbortSignal; answer: (response: Response) => void }[] = [];
  const fakeFetch = (_url: unknown, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init!.signal!;
      sends.push({ signal, answer: resolve });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  const analysePage = createGeminiClient({
    apiKey: FAKE_KEY,
    model: "test-model",
    fetch: fakeFetch as typeof fetch,
  });
  return { sends, analysePage };
}

const geminiReply = (text = JSON.stringify(ANALYSIS)) =>
  Response.json({
    id: "fake-id",
    object: "interaction",
    status: "completed",
    steps: [{ type: "model_output", content: [{ type: "text", text }] }],
    usage: { total_input_tokens: 900, total_output_tokens: 60, total_thought_tokens: 15, total_tokens: 975 },
  });

/** Holds everything that passes through it until it is opened. */
function createGate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const arrivals: true[] = [];
  const gate = {
    arrivals,
    open,
    pass: () => {
      arrivals.push(true);
      return opened;
    },
  };
  gates.push(gate);
  return gate;
}

type Hook = {
  match: string;
  before?: () => unknown; // before the statement is sent
  after?: () => unknown; // after it has committed, before the worker sees the answer
};

/** The real test database, where chosen statements can be held or made to fail. */
function databaseWith(...hooks: Hook[]): PrismaClient {
  return new Proxy(prisma, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown;
      if (name !== "$queryRaw" && name !== "$executeRaw") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (query: TemplateStringsArray, ...values: unknown[]) => {
        const matching = hooks.filter((hook) => query.join("?").includes(hook.match));
        for (const hook of matching) await hook.before?.();
        const result = await (value as (...args: unknown[]) => Promise<unknown>).call(target, query, ...values);
        for (const hook of matching) await hook.after?.();
        return result;
      };
    },
  });
}

type JobFields = Omit<Prisma.LinkAnalysisUncheckedCreateInput, "linkId" | "requestedUrl">;

async function addLink(): Promise<string> {
  created += 1;
  const link = await prisma.link.create({
    data: {
      userId,
      shortCode: `job-${created}`,
      originalUrl: `https://page${created}.example/private?token=secret-${created}`,
    },
  });
  return link.id;
}

async function addJob(fields: Partial<JobFields> = {}): Promise<string> {
  const linkId = await addLink();
  const { originalUrl } = await prisma.link.findUniqueOrThrow({ where: { id: linkId } });
  await prisma.linkAnalysis.create({
    data: { linkId, requestedUrl: originalUrl, runAfter: LONG_AGO, ...fields },
  });
  return linkId;
}

async function addJobs(count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 0; n < count; n += 1) ids.push(await addJob());
  return ids;
}

const jobRow = (linkId: string) => prisma.linkAnalysis.findUniqueOrThrow({ where: { linkId } });

const expireLease = (linkId: string) =>
  prisma.linkAnalysis.update({ where: { linkId }, data: { leaseUntil: LONG_AGO } });

const makeDue = (linkId: string) =>
  prisma.linkAnalysis.update({ where: { linkId }, data: { runAfter: LONG_AGO } });

async function globalCount(): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count FROM ai_usage_counters
    WHERE scope = 'global' AND day = (now() AT TIME ZONE 'UTC')::date`;
  return row?.count ?? 0;
}

const setGlobalCount = (count: number) => prisma.$executeRaw`
  INSERT INTO ai_usage_counters (day, scope, count)
  VALUES ((now() AT TIME ZONE 'UTC')::date, 'global', ${count})
  ON CONFLICT (day, scope) DO UPDATE SET count = EXCLUDED.count`;

/** "due now" or "later", by the database clock. */
async function dueState(linkId: string): Promise<string> {
  const [row] = await prisma.$queryRaw<{ due: boolean }[]>`
    SELECT run_after <= now() AS due FROM link_analyses WHERE link_id = ${linkId}::uuid`;
  return row!.due ? "due now" : "later";
}

/** Starts a worker and brings its only due job to the point where Gemini is being called. */
async function workerAtGemini(overrides: Partial<WorkerOptions> = {}) {
  const worker = startWorker(overrides);
  worker.tick();
  (await nth(worker.pages.calls)).answer(htmlPage());
  if (!overrides.analysePage) await nth(worker.gemini.calls);
  return worker;
}

describe("one job", () => {
  it("saves the result of an accepted request", async () => {
    const linkId = await addLink();
    await requestAnalysis(prisma, userId, linkId, { perUser: 10, total: 100 });
    const gemini = realGemini();
    const worker = startWorker({ analysePage: gemini.analysePage });

    worker.tick();
    const fetched = await nth(worker.pages.calls);
    expect(fetched.input).toBe("https://page1.example/private?token=secret-1");
    fetched.answer(htmlPage());
    (await nth(gemini.sends)).answer(geminiReply());
    await finished(worker);

    expect(await jobRow(linkId)).toMatchObject({
      status: "succeeded",
      attempts: 1,
      leaseToken: null,
      errorCode: null,
      ...ANALYSIS,
      resultUrl: "https://page1.example/private?token=secret-1",
      model: "test-model",
      inputTokens: 900,
      outputTokens: 75,
    });
    expect(await globalCount()).toBe(1);
  });

  it("gives Gemini the hostname and the page's text, never the full URL", async () => {
    await addJob();
    const worker = await workerAtGemini();

    const { input } = await nth(worker.gemini.calls);
    expect(input).toEqual({
      hostname: "page1.example",
      title: "Example title",
      description: "Short description",
      text: PAGE_TEXT,
    });
  });

  it.each(["page_unreachable", "page_refused", "page_unsupported"] as const)(
    "fails permanently with %s and reserves nothing",
    async (code) => {
      const linkId = await addJob();
      const worker = startWorker();
      worker.tick();
      (await nth(worker.pages.calls)).answer(failure(code, "test reason"));
      expect(await finished(worker)).toContain("test reason");

      expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: code, attempts: 1 });
      expect(await globalCount()).toBe(0);
      expect(worker.gemini.calls).toHaveLength(0);
    },
  );

  it("fails permanently when the page has too little text", async () => {
    const linkId = await addJob();
    const worker = startWorker();
    worker.tick();
    (await nth(worker.pages.calls)).answer(htmlPage("<p>Hi</p>"));
    await finished(worker);

    expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "page_unsupported" });
    expect(await globalCount()).toBe(0);
  });

  it.each([
    { code: "ai_unavailable", retryable: true, attempts: 1, status: "queued", errorCode: null },
    { code: "ai_unavailable", retryable: true, attempts: 3, status: "failed", errorCode: "ai_unavailable" },
    { code: "ai_unavailable", retryable: false, attempts: 1, status: "failed", errorCode: "ai_unavailable" },
    { code: "content_blocked", retryable: false, attempts: 1, status: "failed", errorCode: "content_blocked" },
    { code: "daily_limit", retryable: false, attempts: 1, status: "failed", errorCode: "daily_limit" },
  ] as const)(
    "after Gemini's $code (retryable: $retryable) on attempt $attempts the job is $status",
    async ({ code, retryable, attempts, status, errorCode }) => {
      const linkId = await addJob({ attempts: attempts - 1 });
      const worker = await workerAtGemini();
      worker.gemini.calls[0]!.answer({ ok: false, code, retryable, reason: "test reason", usage: null });
      expect(await finished(worker)).toContain("test reason");

      expect(await jobRow(linkId)).toMatchObject({ status, errorCode, attempts });
      expect(await globalCount()).toBe(1);
    },
  );

  it("retries invalid output, reserving one use for every send", async () => {
    const linkId = await addJob();
    const gemini = realGemini();
    const worker = startWorker({ analysePage: gemini.analysePage });

    for (let n = 1; n <= 3; n += 1) {
      worker.tick();
      (await nth(worker.pages.calls, n)).answer(htmlPage());
      const send = await nth(gemini.sends, n);
      expect(await globalCount()).toBe(n); // already committed when the request is sent
      send.answer(geminiReply("not JSON"));
      await finished(worker, n);
      expect((await jobRow(linkId)).attempts).toBe(n);
      if (n < 3) await makeDue(linkId);
    }

    expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "ai_unavailable" });
    expect(gemini.sends).toHaveLength(3);
  });

  it("fetches and labels the captured URL when the link is edited meanwhile", async () => {
    const linkId = await addJob();
    await prisma.link.update({ where: { id: linkId }, data: { originalUrl: "https://new.example/" } });
    const worker = await workerAtGemini();
    worker.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(worker);

    expect(worker.pages.calls[0]!.input).toContain("page1.example");
    expect((await jobRow(linkId)).resultUrl).toContain("page1.example");
  });

  it("writes nothing when the link is deleted meanwhile", async () => {
    const linkId = await addJob();
    const worker = await workerAtGemini();
    await prisma.link.delete({ where: { id: linkId } });
    worker.gemini.calls[0]!.answer(GOOD_ANSWER);

    expect(await finished(worker)).toContain("lease lost");
    expect(await prisma.linkAnalysis.count()).toBe(0);
  });

  it("logs the link, attempt and tokens, but no URL, page text, output or key", async () => {
    const [first, second] = await addJobs(2);
    const gemini = realGemini();
    const worker = startWorker({ analysePage: gemini.analysePage });
    worker.tick();
    (await nth(worker.pages.calls)).answer(htmlPage());
    (await nth(gemini.sends)).answer(geminiReply());
    const line = await lineWith(worker, first!);
    worker.tick();
    (await nth(worker.pages.calls, 2)).fail(new Error(`secret ${PAGE_TEXT} https://page2.example/`));
    await lineWith(worker, second!);

    expect(line).toMatch(/attempt 1, \d+ ms: succeeded/);
    expect(line).toContain("900");
    expect(line).toContain("75");
    const all = worker.logLines.join("\n");
    for (const secret of ["example/", "page1", "page2", "Readable", "Example title", ANALYSIS.summary, FAKE_KEY]) {
      expect(all).not.toContain(secret);
    }
  });
});

describe("the lease check before Gemini", () => {
  it("stops when another worker has reclaimed the job", async () => {
    const linkId = await addJob();
    const slow = startWorker();
    slow.tick();
    const slowFetch = await nth(slow.pages.calls);
    await expireLease(linkId);
    const next = startWorker();
    next.tick();
    await nth(next.pages.calls);
    const owned = await jobRow(linkId);

    slowFetch.answer(htmlPage());
    expect(await finished(slow)).toContain("lease lost");

    expect(slow.gemini.calls).toHaveLength(0);
    expect(await globalCount()).toBe(0);
    expect(await jobRow(linkId)).toEqual(owned);
  });

  it("stops when the lease has expired and nobody has reclaimed the job", async () => {
    const linkId = await addJob();
    const worker = startWorker();
    worker.tick();
    const fetched = await nth(worker.pages.calls);
    const expired = await expireLease(linkId);
    fetched.answer(htmlPage());
    expect(await finished(worker)).toContain("lease lost");

    expect(worker.gemini.calls).toHaveLength(0);
    expect(await globalCount()).toBe(0);
    expect(await jobRow(linkId)).toEqual(expired);
  });

  it("cannot prevent a duplicate when the lease is lost later, but saves only the owner's result", async () => {
    const linkId = await addJob();
    const slow = await workerAtGemini();
    await expireLease(linkId);
    const next = await workerAtGemini();
    expect(await globalCount()).toBe(2);

    slow.gemini.calls[0]!.answer({ ...GOOD_ANSWER, analysis: { ...ANALYSIS, summary: "Late answer" } });
    expect(await finished(slow)).toContain("lease lost");
    expect((await jobRow(linkId)).status).toBe("running");
    next.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(next);

    expect(await jobRow(linkId)).toMatchObject({ status: "succeeded", summary: ANALYSIS.summary, attempts: 2 });
  });
});

describe("the outcome of a reservation", () => {
  it.each([1, 3])("a refusal on attempt %i fails the job as daily_limit and sends nothing", async (attempts) => {
    const linkId = await addJob({ attempts: attempts - 1 });
    await setGlobalCount(5);
    const worker = startWorker({ dailyLimit: 5 });
    worker.tick();
    (await nth(worker.pages.calls)).answer(htmlPage());
    await finished(worker);

    expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "daily_limit", attempts });
    expect(await globalCount()).toBe(5);
    expect(worker.gemini.calls).toHaveLength(0);
  });

  it.each([
    { when: "before", attempts: 1, counted: 0, status: "queued", errorCode: null },
    { when: "before", attempts: 3, counted: 0, status: "failed", errorCode: "interrupted" },
    { when: "after", attempts: 1, counted: 1, status: "queued", errorCode: null },
    { when: "after", attempts: 3, counted: 1, status: "failed", errorCode: "interrupted" },
  ] as const)(
    "an error $when the commit on attempt $attempts leaves the job $status and sends nothing",
    async ({ when, attempts, counted, status, errorCode }) => {
      const linkId = await addJob({ attempts: attempts - 1 });
      const broken = () => Promise.reject(new Error("connection lost"));
      const worker = startWorker({ prisma: databaseWith({ match: RESERVE, [when]: broken }) });
      worker.tick();
      (await nth(worker.pages.calls)).answer(htmlPage());
      expect(await finished(worker)).toContain("may have been counted");

      expect(await jobRow(linkId)).toMatchObject({ status, errorCode, attempts });
      expect(await globalCount()).toBe(counted);
      expect(worker.gemini.calls).toHaveLength(0);
    },
  );
});

/** Lets everything that is already settled run to its end. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Counts one kind of statement, and lets a test fail it on demand. */
function watched(match: string, when: "before" | "after" = "after") {
  const seen: true[] = [];
  const state = { seen, broken: false };
  const run = () => {
    seen.push(true);
    if (state.broken) throw new Error("connection lost");
  };
  return Object.assign(state, { hook: { match, [when]: run } as Hook });
}

const activeJobs = (worker: StartedWorker, done = 0) => worker.pages.calls.length - done;

describe("polling and the limit of two jobs", () => {
  it("never works on more than two jobs, and uses a slot again when it is free", async () => {
    await addJobs(5);
    const worker = startWorker();
    for (let n = 0; n < 5; n += 1) worker.tick(); // even polls that all begin at once
    await nth(worker.pages.calls, 2);
    for (let done = 1; done <= 3; done += 1) {
      worker.tick();
      await settle();
      expect(activeJobs(worker, done - 1)).toBe(2);
      worker.pages.calls[done - 1]!.answer(failure("page_refused", "test"));
      await finished(worker, done);
      worker.tick();
      await nth(worker.pages.calls, done + 2);
      expect(await prisma.linkAnalysis.count({ where: { status: "running" } })).toBe(2);
    }
  });

  it("waits for one claim at a time, and counts it towards the limit", async () => {
    await addJobs(5);
    const held: ReturnType<typeof createGate>[] = [];
    const holdClaim = () => {
      held.push(createGate());
      return held.at(-1)!.pass();
    };
    const worker = startWorker({ prisma: databaseWith({ match: CLAIM, before: holdClaim }) });
    const tickOften = async () => {
      for (let n = 0; n < 5; n += 1) {
        worker.tick();
        await settle();
      }
    };

    worker.tick();
    await nth(held);
    await tickOften();
    expect(held).toHaveLength(1);

    held[0]!.open();
    await nth(held, 2); // one job and one waiting claim
    await tickOften();
    expect(held).toHaveLength(2);
    (await nth(worker.pages.calls)).answer(failure("page_refused", "test"));
    await finished(worker); // the job ends while the claim waits
    await tickOften();
    expect(held).toHaveLength(2);

    held[1]!.open();
    await nth(held, 3);
    held[2]!.open();
    await nth(worker.pages.calls, 3);
    await tickOften();
    expect(held).toHaveLength(3); // two jobs, so no further claim
    expect(activeJobs(worker, 1)).toBe(2);
  });

  it.each(["empty", "failed"])("gives the slot back after %s claims", async (kind) => {
    const claims = watched(CLAIM);
    claims.broken = kind === "failed";
    const worker = startWorker({ prisma: databaseWith(claims.hook) });
    for (let n = 1; n <= 3; n += 1) {
      worker.tick();
      await nth(claims.seen, n);
      await settle();
    }
    claims.broken = false;
    await addJobs(3);
    worker.tick();
    await nth(worker.pages.calls, 2);
    expect(activeJobs(worker)).toBe(2);
  });

  it("never gives one job to two workers", async () => {
    await addJobs(4);
    const [one, two] = [startWorker(), startWorker()];
    one.tick();
    two.tick();
    await nth(one.pages.calls, 2);
    await nth(two.pages.calls, 2);

    const urls = [...one.pages.calls, ...two.pages.calls].map((call) => call.input);
    expect(new Set(urls).size).toBe(4);
  });

  it("holds no database connection while the page is fetched or Gemini works", async () => {
    await addJob();
    const adapter = new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      max: 1,
      options: "-c TimeZone=UTC",
    });
    const single = new PrismaClient({ adapter });
    try {
      const worker = startWorker({ prisma: single });
      worker.tick();
      const fetched = await nth(worker.pages.calls);
      expect(await single.link.count()).toBe(1);
      fetched.answer(htmlPage());
      const asked = await nth(worker.gemini.calls);
      expect(await single.link.count()).toBe(1);
      asked.answer(GOOD_ANSWER);
      await finished(worker);
    } finally {
      await single.$disconnect();
    }
  });
});

describe("upkeep", () => {
  it("ends expired third attempts and removes old counters", async () => {
    const linkId = await addJob({
      status: "running",
      attempts: 3,
      leaseToken: "0190d6f6-0000-4000-8000-000000000000",
      leaseUntil: LONG_AGO,
    });
    await prisma.$executeRaw`
      INSERT INTO ai_usage_counters (day, scope, count)
      SELECT (now() AT TIME ZONE 'UTC')::date - days, 'global', days FROM unnest(ARRAY[7, 8]) AS days`;
    const claims = watched(CLAIM);
    const worker = startWorker({ prisma: databaseWith(claims.hook) });
    worker.tick();
    await nth(claims.seen);

    expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "interrupted" });
    const counters = await prisma.aiUsageCounter.findMany();
    expect(counters.map((counter) => counter.count)).toEqual([7]);
    expect(worker.pages.calls).toHaveLength(0);
  });

  it("runs on the first poll and then on every thirtieth", async () => {
    const claims = watched(CLAIM);
    const upkeep = watched(UPKEEP);
    const worker = startWorker({ prisma: databaseWith(claims.hook, upkeep.hook) });
    for (let n = 1; n <= 31; n += 1) {
      worker.tick();
      await nth(claims.seen, n);
      await settle();
      expect(upkeep.seen).toHaveLength(n <= 30 ? 1 : 2);
    }
  });

  it("does not stop jobs from being claimed when it fails", async () => {
    await addJob();
    const upkeep = watched(UPKEEP);
    upkeep.broken = true;
    const worker = startWorker({ prisma: databaseWith(upkeep.hook) });
    worker.tick();
    await nth(worker.pages.calls);
    expect(worker.logLines.filter((line) => line.includes("upkeep failed"))).toHaveLength(1);
  });
});

describe("errors", () => {
  it("logs a failing poll once and its recovery once", async () => {
    const claims = watched(CLAIM);
    const worker = startWorker({ prisma: databaseWith(claims.hook) });
    for (let n = 1; n <= 6; n += 1) {
      claims.broken = n <= 3;
      worker.tick();
      await nth(claims.seen, n);
      await settle();
    }
    expect(worker.logLines).toHaveLength(2);
    expect(worker.logLines[0]).toContain("polling failed");
    expect(worker.logLines[1]).toContain("polling works again");
  });

  it.each(["pages", "gemini"] as const)("retries the job when %s throws unexpectedly", async (step) => {
    const linkId = await addJob();
    const worker = step === "pages" ? startWorker() : await workerAtGemini();
    worker.tick();
    (await nth<{ fail: (error: unknown) => void }>(worker[step].calls)).fail(new TypeError("a bug"));
    expect(await finished(worker)).toContain("interrupted (TypeError");

    expect(await jobRow(linkId)).toMatchObject({ status: "queued", attempts: 1 });
    expect(await dueState(linkId)).toBe("later");
  });

  it("retries the job when saving fails before the commit", async () => {
    const linkId = await addJob();
    const broken = () => Promise.reject(new Error("connection lost"));
    const worker = await workerAtGemini({ prisma: databaseWith({ match: SAVE, before: broken }) });
    worker.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(worker);
    expect(await jobRow(linkId)).toMatchObject({ status: "queued", attempts: 1, summary: null });
  });

  it("keeps the result when only the answer to saving is lost", async () => {
    const linkId = await addJob();
    const broken = () => Promise.reject(new Error("connection lost"));
    const worker = await workerAtGemini({ prisma: databaseWith({ match: SAVE, after: broken }) });
    worker.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(worker);
    expect(await jobRow(linkId)).toMatchObject({ status: "succeeded", summary: ANALYSIS.summary });
  });

  it("leaves the job to its lease when failing it also fails, and keeps working", async () => {
    const [first] = await addJobs(3);
    const retry = watched(RETRY, "before");
    retry.broken = true;
    const worker = startWorker({ prisma: databaseWith(retry.hook) });
    worker.tick();
    (await nth(worker.pages.calls)).fail(new Error("a bug"));
    expect(await finished(worker)).toContain("lease will recover it");
    expect(await jobRow(first!)).toMatchObject({ status: "running", attempts: 1 });

    worker.tick();
    await nth(worker.pages.calls, 3); // its slot is free again
  });
});

const untilSomeoneWaits = () =>
  vi.waitFor(async () => {
    const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    expect(row!.waiting).toBe(1);
  }, WAIT);

/** Locks today's global counter, so that a reservation really waits in PostgreSQL. */
async function lockCounter() {
  const gate = createGate();
  const done = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT count FROM ai_usage_counters FOR UPDATE`;
    await gate.pass();
  });
  await nth(gate.arrivals);
  return async () => {
    gate.open();
    await done;
  };
}

/** An answer whose body never ends; like the real one, reading it fails when it is cancelled. */
function endlessBody(signal: AbortSignal) {
  const reading: true[] = [];
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{"));
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    },
    pull() {
      reading.push(true);
      return new Promise(() => {});
    },
  });
  return { reading, response: new Response(body) };
}

/** A worker with the real Gemini client whose first job has its page. */
async function workerWithPage(overrides: Partial<WorkerOptions> = {}) {
  const gemini = realGemini();
  const worker = startWorker({ analysePage: gemini.analysePage, ...overrides });
  worker.tick();
  (await nth(worker.pages.calls)).answer(htmlPage());
  return { worker, sends: gemini.sends };
}

/** The same worker, stopped at one statement. */
async function workerHeldAt(match: string, when: "before" | "after", error?: Error) {
  const gate = createGate();
  const hold = async () => {
    await gate.pass();
    if (error) throw error;
  };
  const held = await workerWithPage({ prisma: databaseWith({ match, [when]: hold }) });
  return { ...held, gate, arrived: () => nth(gate.arrivals) };
}

type Arranged = {
  worker: StartedWorker;
  sends: unknown[];
  release?: () => unknown; // runs once shutdown has begun
};

const GIVEN_BACK = { attemptsUsed: 0, first: ["queued", null], third: ["queued", null], due: "due now" };
const INTERRUPTED = { attemptsUsed: 1, first: ["queued", null], third: ["failed", "interrupted"], due: "later" };
const REFUSED = { attemptsUsed: 1, first: ["failed", "daily_limit"], third: ["failed", "daily_limit"] };
const SAVED = { attemptsUsed: 1, first: ["succeeded", null], third: ["succeeded", null] };

type ShutdownCase = {
  name: string;
  arrange: () => Promise<Arranged>;
  expected: { attemptsUsed: number; first: unknown[]; third: unknown[]; due?: string };
  counted: number;
  sent: number;
};

const SHUTDOWN_CASES: ShutdownCase[] = [
  {
    name: "during the page fetch",
    arrange: async () => {
      const gemini = realGemini();
      const worker = startWorker({ analysePage: gemini.analysePage });
      worker.tick();
      await nth(worker.pages.calls);
      return { worker, sends: gemini.sends };
    },
    expected: GIVEN_BACK,
    counted: 0,
    sent: 0,
  },
  {
    name: "immediately before the reservation",
    arrange: async () => {
      const held = await workerHeldAt(CHECK_LEASE, "after");
      await held.arrived();
      return { ...held, release: held.gate.open };
    },
    expected: GIVEN_BACK,
    counted: 0,
    sent: 0,
  },
  {
    name: "while a reservation is pending that returns true",
    arrange: async () => {
      const release = await lockCounter();
      const started = await workerWithPage();
      await untilSomeoneWaits();
      return { ...started, release };
    },
    expected: INTERRUPTED,
    counted: 1,
    sent: 0,
  },
  {
    name: "while a reservation is pending that returns false",
    arrange: async () => {
      const release = await lockCounter();
      const started = await workerWithPage({ dailyLimit: 5 });
      await untilSomeoneWaits();
      return { ...started, release };
    },
    expected: REFUSED,
    counted: 0,
    sent: 0,
  },
  ...(["before", "after"] as const).map((when) => ({
    name: `while a reservation is pending that throws ${when} its commit`,
    arrange: async () => {
      const held = await workerHeldAt(RESERVE, when, new Error("connection lost"));
      await held.arrived();
      return { ...held, release: held.gate.open };
    },
    expected: INTERRUPTED,
    counted: when === "after" ? 1 : 0,
    sent: 0,
  })),
  {
    name: "after the reservation, before Gemini is called",
    arrange: async () => {
      const held = await workerHeldAt(RESERVE, "after");
      await held.arrived();
      return { ...held, release: held.gate.open };
    },
    expected: INTERRUPTED,
    counted: 1,
    sent: 0,
  },
  {
    name: "while Gemini is working",
    arrange: async () => {
      const started = await workerWithPage();
      await nth(started.sends);
      return started;
    },
    expected: INTERRUPTED,
    counted: 1,
    sent: 1,
  },
  {
    name: "while Gemini's answer is still being read",
    arrange: async () => {
      const started = await workerWithPage();
      const send = await nth(started.sends);
      const { reading, response } = endlessBody(send.signal);
      send.answer(response);
      await nth(reading);
      return started;
    },
    expected: INTERRUPTED,
    counted: 1,
    sent: 1,
  },
  {
    name: "just after Gemini's whole answer was read",
    arrange: async () => {
      const held = await workerHeldAt(SAVE, "before");
      (await nth(held.sends)).answer(geminiReply());
      await held.arrived();
      return { ...held, release: held.gate.open };
    },
    expected: SAVED,
    counted: 1,
    sent: 1,
  },
];

describe.each(SHUTDOWN_CASES)("shutdown $name", ({ arrange, expected, counted, sent }) => {
  it.each([1, 3])("on attempt %i", async (attempt) => {
    const linkId = await addJob({ attempts: attempt - 1 });
    await setGlobalCount(5);
    const { worker, sends, release } = await arrange();

    const stopped = worker.worker.stop();
    await release?.();
    await stopped;

    const [status, errorCode] = attempt === 3 ? expected.third : expected.first;
    expect(await jobRow(linkId)).toMatchObject({
      status,
      errorCode,
      attempts: attempt - 1 + expected.attemptsUsed,
    });
    if (status === "queued") expect(await dueState(linkId)).toBe(expected.due);
    expect((await globalCount()) - 5).toBe(counted);
    expect(sends).toHaveLength(sent);
  });
});

describe("repeated shutdowns", () => {
  async function shutDownAtGemini() {
    const { worker, sends } = await workerWithPage();
    await nth(sends);
    await worker.worker.stop();
    return sends.length;
  }
  async function shutDownWhileFetching() {
    const worker = startWorker();
    worker.tick();
    await nth(worker.pages.calls);
    await worker.worker.stop();
    return 0;
  }

  it.each([
    { name: "during Gemini", early: 0 },
    { name: "during Gemini, mixed with early ones", early: 2 },
  ])("$name send at most three requests", async ({ early }) => {
    const linkId = await addJob();
    let sends = 0;
    for (let n = 1; n <= 3; n += 1) {
      for (let k = 0; k < early; k += 1) sends += await shutDownWhileFetching();
      sends += await shutDownAtGemini();
      expect((await jobRow(linkId)).attempts).toBe(n);
      if (n < 3) await makeDue(linkId);
    }
    expect(sends).toBe(3);
    expect(await globalCount()).toBe(3);
    expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "interrupted" });

    const claims = watched(CLAIM);
    const last = startWorker({ prisma: databaseWith(claims.hook) });
    last.tick();
    await nth(claims.seen);
    await last.worker.stop();
    expect(last.pages.calls).toHaveLength(0);
  });
});

describe("stop", () => {
  it("gives back a job whose claim was still in flight, and claims no other", async () => {
    const [first, second] = await addJobs(2);
    const claimed = createGate();
    const worker = startWorker({ prisma: databaseWith({ match: CLAIM, after: claimed.pass }) });
    worker.tick();
    await nth(claimed.arrivals);
    const stopped = worker.worker.stop();
    claimed.open();
    await stopped;

    expect(await jobRow(first!)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await jobRow(second!)).toMatchObject({ status: "queued", attempts: 0 });
    expect(claimed.arrivals).toHaveLength(1);
    expect(worker.pages.calls).toHaveLength(0);
  });

  it("claims nothing when it arrives during upkeep", async () => {
    await addJob();
    const upkeep = createGate();
    const claims = watched(CLAIM);
    const worker = startWorker({
      prisma: databaseWith({ match: UPKEEP, after: upkeep.pass }, claims.hook),
    });
    worker.tick();
    await nth(upkeep.arrivals);
    const stopped = worker.worker.stop();
    upkeep.open();
    await stopped;
    expect(claims.seen).toHaveLength(0);
  });

  it("removes the timer, returns one promise and cannot be started again", async () => {
    const worker = startWorker();
    expect(timers.size).toBe(1);
    const stopped = worker.worker.stop();
    expect(worker.worker.stop()).toBe(stopped);
    await stopped;
    worker.worker.start();
    expect(timers.size).toBe(0);
  });

  it("starts only one timer when started twice", () => {
    const worker = startWorker();
    worker.worker.start();
    expect(timers.size).toBe(1);
  });

  it("does not reject when giving the job back fails", async () => {
    const linkId = await addJob();
    const giveBack = watched(GIVE_BACK, "before");
    giveBack.broken = true;
    const worker = startWorker({ prisma: databaseWith(giveBack.hook) });
    worker.tick();
    await nth(worker.pages.calls);
    await worker.worker.stop();
    expect(worker.logLines.at(-1)).toContain("lease will recover it");
    expect(await jobRow(linkId)).toMatchObject({ status: "running", attempts: 1 });
  });
});

describe("the daily limit warning", () => {
  const LIMIT = 5;

  /** Every answer to a reservation waits for its own gate. */
  function limitedWorker() {
    const answers: ReturnType<typeof createGate>[] = [];
    const holdAnswer = () => {
      answers.push(createGate());
      return answers.at(-1)!.pass();
    };
    const worker = startWorker({
      dailyLimit: LIMIT,
      prisma: databaseWith({ match: RESERVE, after: holdAnswer }),
    });
    const warnings = () => worker.logLines.filter((line) => line.includes("daily limit of 5"));
    const reserve = async (n: number) => {
      worker.tick();
      (await nth(worker.pages.calls, n)).answer(htmlPage());
      return nth(answers, n);
    };
    return { ...worker, warnings, reserve };
  }

  async function expectRefused(linkIds: string[]) {
    for (const linkId of linkIds) {
      expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "daily_limit", attempts: 1 });
    }
    expect(await globalCount()).toBe(LIMIT);
  }

  it("W1: warns once when the first refusal arrives during shutdown", async () => {
    const jobs = await addJobs(1);
    await setGlobalCount(LIMIT);
    const worker = limitedWorker();
    const answer = await worker.reserve(1);
    const stopped = worker.worker.stop();
    answer.open();
    await stopped;
    expect(worker.warnings()).toHaveLength(1);
    await expectRefused(jobs);
    expect(worker.gemini.calls).toHaveLength(0);
  });

  it("W2: does not warn again when a later refusal arrives during shutdown", async () => {
    const first = await addJob();
    await setGlobalCount(LIMIT);
    const worker = limitedWorker();
    (await worker.reserve(1)).open();
    await finished(worker);
    expect(worker.warnings()).toHaveLength(1);

    const second = await addJob();
    const answer = await worker.reserve(2);
    const stopped = worker.worker.stop();
    answer.open();
    await stopped;
    expect(worker.warnings()).toHaveLength(1);
    await expectRefused([first, second]);
    expect(worker.gemini.calls).toHaveLength(0);
  });

  it("W3: warns once when two jobs are refused during shutdown", async () => {
    const jobs = await addJobs(2);
    await setGlobalCount(LIMIT);
    const worker = limitedWorker();
    const answers = [await worker.reserve(1), await worker.reserve(2)];
    const stopped = worker.worker.stop();
    for (const answer of answers) answer.open();
    await stopped;
    expect(worker.warnings()).toHaveLength(1);
    await expectRefused(jobs);
    expect(worker.gemini.calls).toHaveLength(0);
  });

  it("W4: warns again during shutdown after a reservation succeeded in between", async () => {
    const first = await addJob();
    await setGlobalCount(LIMIT);
    const worker = limitedWorker();
    (await worker.reserve(1)).open();
    await finished(worker);

    await setGlobalCount(LIMIT - 1);
    await addJob();
    (await worker.reserve(2)).open();
    (await nth(worker.gemini.calls)).answer(GOOD_ANSWER);
    await finished(worker, 2);

    const third = await addJob();
    const answer = await worker.reserve(3);
    const stopped = worker.worker.stop();
    answer.open();
    await stopped;
    expect(worker.warnings()).toHaveLength(2);
    await expectRefused([first, third]);
    expect(worker.gemini.calls).toHaveLength(1);
  });
});

describe("a worker that disappears", () => {
  // The first worker is left hanging, as after a crash. Its late continuation is let go at the end.
  it.each([
    { name: "during the page fetch", match: null, when: "after", reserved: 0 },
    { name: "after the lease check", match: CHECK_LEASE, when: "after", reserved: 0 },
    { name: "after reserving, before sending", match: RESERVE, when: "after", reserved: 1 },
    { name: "after the answer, before saving", match: SAVE, when: "before", reserved: 1 },
  ] as const)("$name is replaced after its lease", async ({ match, when, reserved }) => {
    const linkId = await addJob();
    const gate = createGate();
    const hooks: Hook[] = match ? [{ match, [when]: gate.pass }] : [];
    const lost = startWorker({ prisma: databaseWith(...hooks) });
    lost.tick();
    const fetched = await nth(lost.pages.calls);
    if (match) fetched.answer(htmlPage());
    if (match === SAVE) (await nth(lost.gemini.calls)).answer({ ...GOOD_ANSWER, usage: null });
    if (match) await nth(gate.arrivals);
    expect(await globalCount()).toBe(reserved);
    await expireLease(linkId);

    const next = await workerAtGemini();
    next.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(next);
    const saved = await jobRow(linkId);
    expect(saved).toMatchObject({ status: "succeeded", attempts: 2, inputTokens: 900 });
    expect(await globalCount()).toBe(reserved + 1); // the lost worker's use is not refunded

    const stopped = lost.worker.stop();
    gate.open();
    await stopped;
    expect(await jobRow(linkId)).toEqual(saved);
  });
});

describe("server shutdown when a database operation never settles", () => {
  const DEADLINE_MS = 500;
  let savedExitCode: typeof process.exitCode;
  beforeEach(() => {
    savedExitCode = process.exitCode;
  });
  afterEach(() => {
    process.exitCode = savedExitCode;
  });

  /** The real shutdown sequence, with nothing else to wait for. */
  async function shutDownServer(worker: StartedWorker) {
    const lines: string[] = [];
    let linesAtDisconnect: string[] = [];
    const disconnect = vi.fn(async () => {
      linesAtDisconnect = [...lines];
    });
    const server = { close: (done?: () => void) => done?.(), closeAllConnections: () => {} };
    const stats = { written: 0, droppedFull: 0, droppedAfterRetries: 0, droppedOnShutdown: 0, droppedMissingLink: 0, held: 0 };
    const shutdown = createShutdown({
      server: server as unknown as Parameters<typeof createShutdown>[0]["server"],
      clickBuffer: { drain: async () => {}, stats: () => stats },
      worker: worker.worker,
      disconnect,
      timeoutMs: DEADLINE_MS,
      log: (line) => lines.push(line),
    });
    const startedAt = performance.now();
    await shutdown("SIGTERM");
    expect(performance.now() - startedAt).toBeLessThan(DEADLINE_MS * 1.8); // no second full deadline
    expect(linesAtDisconnect.at(-1)).toContain("worker did not finish");
    expect(disconnect).toHaveBeenCalledTimes(1);
  }

  /** Another worker takes the job over once its lease has expired, and finishes it. */
  async function expectRecovery(linkId: string) {
    await expireLease(linkId);
    const next = await workerAtGemini();
    next.gemini.calls[0]!.answer(GOOD_ANSWER);
    await finished(next);
    const recovered = await jobRow(linkId);
    expect(recovered).toMatchObject({ status: "succeeded", attempts: 2 });
    return recovered;
  }

  it("S1: shutdown ends when giving a job back never settles", async () => {
    const linkId = await addJob();
    const gate = createGate();
    const worker = startWorker({ prisma: databaseWith({ match: GIVE_BACK, before: gate.pass }) });
    worker.tick();
    await nth(worker.pages.calls);
    const running = await jobRow(linkId);

    await shutDownServer(worker);
    expect(gate.arrivals).toHaveLength(1);
    expect(running).toMatchObject({ status: "running", attempts: 1 });
    expect(await jobRow(linkId)).toEqual(running);
    expect(await globalCount()).toBe(0);

    const recovered = await expectRecovery(linkId);
    gate.open();
    await worker.worker.stop();
    expect(await jobRow(linkId)).toEqual(recovered);
    expect(worker.gemini.calls).toHaveLength(0);
  });

  it.each([1, 3])("S2: shutdown ends when failing a job never settles (attempt %i)", async (attempt) => {
    const linkId = await addJob({ attempts: attempt - 1 });
    const statement = attempt === 3 ? "status = 'failed', error_code = ?" : RETRY;
    const { worker, sends, gate } = await workerHeldAt(statement, "before");
    await nth(sends);
    const running = await jobRow(linkId);

    await shutDownServer(worker);
    expect(gate.arrivals).toHaveLength(1);
    expect(running).toMatchObject({ status: "running", attempts: attempt });
    expect(await jobRow(linkId)).toEqual(running);
    expect(await globalCount()).toBe(1);
    expect(sends).toHaveLength(1);

    if (attempt === 1) {
      await expectRecovery(linkId);
    } else {
      await expireLease(linkId);
      startWorker().tick();
      await vi.waitFor(async () => {
        expect(await jobRow(linkId)).toMatchObject({ status: "failed", errorCode: "interrupted", attempts: 3 });
      }, WAIT);
    }
    const recovered = await jobRow(linkId);
    gate.open();
    await worker.worker.stop();
    expect(await jobRow(linkId)).toEqual(recovered);
  });

  it("S3: shutdown ends when a reservation never settles", async () => {
    const linkId = await addJob();
    const { worker, sends, gate, arrived } = await workerHeldAt(RESERVE, "before");
    await arrived();
    const running = await jobRow(linkId);

    await shutDownServer(worker);
    expect(running).toMatchObject({ status: "running", attempts: 1 });
    expect(await jobRow(linkId)).toEqual(running);
    expect(await globalCount()).toBe(0);

    const recovered = await expectRecovery(linkId);
    gate.open();
    await worker.worker.stop();
    expect(await jobRow(linkId)).toEqual(recovered);
    expect(await globalCount()).toBe(2); // the late reservation counts, but sends nothing
    expect(sends).toHaveLength(0);
  });
});
