// Moves analysis jobs between states and counts daily use. PostgreSQL is the queue.
// Each change is one short statement that uses the database clock, so workers never
// compare their own clocks. No function here contacts a page or Gemini.
//
// Only completeJob writes the result columns. Everything else leaves an earlier result alone.
import type { Prisma } from "../generated/prisma/client.js";
import type { Analysis } from "./analysis-schemas.js";
import type { GeminiResult, TokenUsage } from "./gemini-client.js";
import type { PageResult } from "./page-request.js";

const MAX_ATTEMPTS = 3;
const LEASE_SECONDS = 120;
const GLOBAL_SCOPE = "global";

// The Prisma client itself also fits this type, so callers may pass either one.
type Db = Prisma.TransactionClient;

export type AnalysisErrorCode =
  | Extract<PageResult, { ok: false }>["code"]
  | Extract<GeminiResult, { ok: false }>["code"]
  | "interrupted";

// leaseToken proves that this worker is the current holder of the job.
export type ClaimedJob = { linkId: string; requestedUrl: string; attempts: number; leaseToken: string };

// Takes the job that has been due longest, or one whose worker disappeared.
// SKIP LOCKED passes over a row another worker is claiming, so two workers never share a job.
export async function claimNextJob(db: Db): Promise<ClaimedJob | null> {
  const [job] = await db.$queryRaw<ClaimedJob[]>`
    UPDATE link_analyses
    SET status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
        lease_until = now() + ${LEASE_SECONDS}::int * interval '1 second'
    WHERE link_id = (
      SELECT link_id FROM link_analyses
      WHERE attempts < ${MAX_ATTEMPTS}
        AND ((status = 'queued' AND run_after <= now()) OR (status = 'running' AND lease_until < now()))
      ORDER BY run_after
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING link_id AS "linkId", requested_url AS "requestedUrl", attempts, lease_token AS "leaseToken"`;
  return job ?? null;
}

// A crash on the last attempt leaves a job nobody may claim again. The worker calls this to close such jobs.
export async function failInterruptedJobs(db: Db): Promise<number> {
  return db.$executeRaw`
    UPDATE link_analyses
    SET status = 'failed', error_code = 'interrupted', lease_token = NULL, lease_until = NULL
    WHERE status = 'running' AND lease_until < now() AND attempts >= ${MAX_ATTEMPTS}`;
}

// The functions below return false, and change nothing, if this worker no longer holds the job:
// another one reclaimed it, it is already finished, or the link was deleted.

export async function completeJob(
  db: Db,
  job: ClaimedJob,
  { analysis, usage, model }: { analysis: Analysis; usage: TokenUsage | null; model: string },
): Promise<boolean> {
  // result_url is copied from the job, not from the link, whose destination may have changed since.
  const saved = await db.$executeRaw`
    UPDATE link_analyses
    SET status = 'succeeded', error_code = NULL, lease_token = NULL, lease_until = NULL,
        summary = ${analysis.summary}, category = ${analysis.category}, topics = ${analysis.topics}::text[],
        result_url = requested_url, analysed_at = now(), model = ${model},
        input_tokens = ${usage?.inputTokens ?? null}::int, output_tokens = ${usage?.outputTokens ?? null}::int
    WHERE link_id = ${job.linkId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'`;
  return saved === 1;
}

export async function failJob(
  db: Db,
  job: ClaimedJob,
  { code, retryable }: { code: AnalysisErrorCode; retryable: boolean },
): Promise<boolean> {
  if (retryable && job.attempts < MAX_ATTEMPTS) return retryLater(db, job);
  const failed = await db.$executeRaw`
    UPDATE link_analyses
    SET status = 'failed', error_code = ${code}, lease_token = NULL, lease_until = NULL
    WHERE link_id = ${job.linkId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'`;
  return failed === 1;
}

// Waits about 15 s, then 60 s. The 20% variation keeps jobs that failed together from retrying together.
async function retryLater(db: Db, job: ClaimedJob): Promise<boolean> {
  const delaySeconds = job.attempts === 1 ? 15 : 60;
  const queued = await db.$executeRaw`
    UPDATE link_analyses
    SET status = 'queued', lease_token = NULL, lease_until = NULL,
        run_after = now() + ${delaySeconds}::int * (0.8 + 0.4 * random()) * interval '1 second'
    WHERE link_id = ${job.linkId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'`;
  return queued === 1;
}

// For a shutdown before anything can have been sent to Gemini: the attempt is not used.
export async function giveBackJob(db: Db, job: ClaimedJob): Promise<boolean> {
  const givenBack = await db.$executeRaw`
    UPDATE link_analyses
    SET status = 'queued', attempts = attempts - 1, run_after = now(), lease_token = NULL, lease_until = NULL
    WHERE link_id = ${job.linkId}::uuid AND lease_token = ${job.leaseToken}::uuid AND status = 'running'`;
  return givenBack === 1;
}

// True while this worker still holds the job. It changes nothing.
export async function holdsLease(db: Db, job: ClaimedJob): Promise<boolean> {
  const held = await db.$queryRaw<unknown[]>`
    SELECT 1 FROM link_analyses
    WHERE link_id = ${job.linkId}::uuid AND lease_token = ${job.leaseToken}::uuid
      AND status = 'running' AND lease_until > now()`;
  return held.length === 1;
}

// Counts one use today (UTC), or returns false if the limit is reached. The counter row is locked
// while it changes, so simultaneous calls cannot share the last place. The limit must be at least 1.
export async function takeDailyUse(db: Db, scope: string, limit: number): Promise<boolean> {
  const counted = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO ai_usage_counters (day, scope, count) VALUES ((now() AT TIME ZONE 'UTC')::date, ${scope}, 1)
    ON CONFLICT (day, scope) DO UPDATE SET count = ai_usage_counters.count + 1
    WHERE ai_usage_counters.count < ${limit}
    RETURNING count`;
  return counted.length === 1;
}

// Call this right before each Gemini request. It is never refunded, even if the process then crashes:
// a request that may have been sent has to count.
export async function reserveGlobalCall(db: Db, limit: number): Promise<boolean> {
  return takeDailyUse(db, GLOBAL_SCOPE, limit);
}

// Only today's counters are used. A week is kept for looking back.
export async function deleteOldCounters(db: Db): Promise<number> {
  return db.$executeRaw`DELETE FROM ai_usage_counters WHERE day < (now() AT TIME ZONE 'UTC')::date - 7`;
}
