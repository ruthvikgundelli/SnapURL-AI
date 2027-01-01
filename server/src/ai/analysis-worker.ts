import { describeError } from "../errors/describe-error.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import {
  claimNextJob,
  completeJob,
  deleteOldCounters,
  failInterruptedJobs,
  failJob,
  giveBackJob,
  holdsLease,
  reserveGlobalCall,
  type AnalysisErrorCode,
  type ClaimedJob,
} from "./analysis-jobs.js";
import type { createGeminiClient, TokenUsage } from "./gemini-client.js";
import type { createPageFetcher } from "./page-fetcher.js";
import { hostnameOf } from "./page-request.js";
import { extractPageText } from "./page-text.js";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const MAX_JOBS = 2; // per process: extraction and database steps are shared with redirects
const POLLS_PER_UPKEEP = 30; // about once a minute
const LEASE_LOST = "lease lost, nothing saved";

export interface AnalysisWorkerOptions {
  prisma: PrismaClient;
  fetchPage: ReturnType<typeof createPageFetcher>;
  analysePage: ReturnType<typeof createGeminiClient>;
  /** Stored with each result. */
  model: string;
  /** Gemini requests per UTC day, retries included. */
  dailyLimit: number;
  /** Never receives a URL, page text, AI output or key. */
  log: (line: string) => void;
  pollIntervalMs?: number;
}

export interface AnalysisWorker {
  /** Does nothing after stop(). */
  start(): void;
  /** Cancels network calls and resolves once every job has been dealt with. Never rejects. */
  stop(): Promise<void>;
}

/** What the error handling needs to know about a job that stopped halfway. */
type Progress = { step: string; mayHaveSent: boolean };

export function createAnalysisWorker(options: AnalysisWorkerOptions): AnalysisWorker {
  const { prisma, fetchPage, analysePage, model, dailyLimit, log } = options;
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const activeJobs = new Set<Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let polling: Promise<void> | undefined;
  let polls = 0;
  let slotsInUse = 0;
  let limitWarned = false;
  let stopped: Promise<void> | undefined;

  const doUpkeep = reportFailures("upkeep", async () => {
    await failInterruptedJobs(prisma);
    await deleteOldCounters(prisma);
  });
  const claimJobs = reportFailures("polling", async () => {
    while (!signal.aborted && slotsInUse < MAX_JOBS) {
      const job = await claimInSlot();
      if (!job) return;
      const running = runJob(job).finally(() => {
        slotsInUse -= 1;
        activeJobs.delete(running);
      });
      activeJobs.add(running);
    }
  });

  // Only one poll runs at a time, so only one claim waits for the database.
  function tick(): void {
    polling ??= poll().finally(() => {
      polling = undefined;
    });
  }

  async function poll(): Promise<void> {
    if (polls % POLLS_PER_UPKEEP === 0) await doUpkeep();
    polls += 1;
    await claimJobs();
  }

  // The slot is taken before the claim is awaited, so waiting claims count towards the limit.
  async function claimInSlot(): Promise<ClaimedJob | null> {
    slotsInUse += 1;
    let job: ClaimedJob | null = null;
    try {
      job = await claimNextJob(prisma);
    } finally {
      if (!job) slotsInUse -= 1;
    }
    return job;
  }

  // Runs a task without ever rejecting. A database outage gives two lines, not one per poll.
  function reportFailures(name: string, task: () => Promise<void>): () => Promise<void> {
    let failing = false;
    return async () => {
      try {
        await task();
        if (failing) log(`AI analysis: ${name} works again`);
        failing = false;
      } catch (error) {
        if (!failing) log(`AI analysis: ${name} failed (${describeError(error)})`);
        failing = true;
      }
    };
  }

  async function runJob(job: ClaimedJob): Promise<void> {
    const startedAt = performance.now();
    const progress: Progress = { step: "fetching the page", mayHaveSent: false };
    const outcome = await analyseJob(job, progress).catch((error: unknown) =>
      handleInterruption(job, progress, error),
    );
    const elapsed = Math.round(performance.now() - startedAt);
    log(`AI analysis: link ${job.linkId}, attempt ${job.attempts}, ${elapsed} ms: ${outcome}`);
  }

  // Returns the outcome for the log. No transaction or connection is held while the page is fetched
  // or Gemini works. The fetch (10 s), Gemini (30 s) and three waits for a database connection
  // (5 s each) take about 55 s at worst. The lease is not renewed, so if any of these limits is
  // raised, review LEASE_SECONDS (120) in analysis-jobs.ts.
  async function analyseJob(job: ClaimedJob, progress: Progress): Promise<string> {
    const fetched = await fetchPage(job.requestedUrl, signal);
    const content = fetched.ok ? extractPageText(fetched.contentType, fetched.body) : fetched;
    if (!content.ok) return fail(job, content.code, false, content.reason);
    const { title, description, text } = content;
    const page = { hostname: hostnameOf(new URL(job.requestedUrl)), title, description, text };

    // This makes a duplicate Gemini call less likely. The lease can still be lost after it.
    progress.step = "checking the lease";
    if (!(await holdsLease(prisma, job))) return LEASE_LOST;

    // The point of no return: from here the attempt stays used, because a request may be sent.
    // There is no await between the first check and the start of the reservation, or between the
    // second check and the start of the Gemini call, so a shutdown cannot slip in between.
    signal.throwIfAborted();
    progress.mayHaveSent = true;
    progress.step = "reserving a Gemini call, which may have been counted";
    const reserved = await reserveGlobalCall(prisma, dailyLimit);
    noteReservation(reserved);
    if (!reserved) return fail(job, "daily_limit", false, "no Gemini calls left today");
    signal.throwIfAborted();
    progress.step = "calling Gemini";
    const result = await analysePage(page, signal);

    progress.step = "saving the outcome";
    if (!result.ok) return fail(job, result.code, result.retryable, result.reason, result.usage);
    const saved = await completeJob(prisma, job, { ...result, model });
    return saved ? `succeeded${describeUsage(result.usage)}` : LEASE_LOST;
  }

  async function fail(
    job: ClaimedJob,
    code: AnalysisErrorCode,
    retryable: boolean,
    reason: string,
    usage: TokenUsage | null = null,
  ): Promise<string> {
    const updated = await failJob(prisma, job, { code, retryable });
    return updated ? `${code} (${reason})${describeUsage(usage)}` : LEASE_LOST;
  }

  // Warns about the first refusal, then again only after a reservation has succeeded in between.
  function noteReservation(reserved: boolean): void {
    if (!reserved && !limitWarned) {
      log(`AI analysis: daily limit of ${dailyLimit} Gemini calls reached`);
    }
    limitWarned = !reserved;
  }

  // The attempt is given back only when shutdown came before anything can have been sent. Any other
  // error uses it, because repeating a faulty job for free could go on forever. Never rejects.
  async function handleInterruption(
    job: ClaimedJob,
    progress: Progress,
    error: unknown,
  ): Promise<string> {
    try {
      if (signal.aborted && !progress.mayHaveSent) {
        return (await giveBackJob(prisma, job)) ? "given back at shutdown" : LEASE_LOST;
      }
      const cause = error === signal.reason ? "shutdown" : describeError(error);
      return await fail(job, "interrupted", true, `${cause} while ${progress.step}`);
    } catch (updateError) {
      return `not updated (${describeError(updateError)}), its lease will recover it`;
    }
  }

  async function finishWork(): Promise<void> {
    clearInterval(timer);
    shutdown.abort();
    await polling; // may still add one job, which then gives itself back
    await Promise.all(activeJobs);
  }

  return {
    start() {
      if (timer || signal.aborted) return;
      timer = setInterval(tick, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
      timer.unref(); // polling must not keep the process alive
    },
    stop() {
      return (stopped ??= finishWork());
    },
  };
}

function describeUsage(usage: TokenUsage | null): string {
  return usage ? `, ${usage.inputTokens} tokens in, ${usage.outputTokens} out` : "";
}
