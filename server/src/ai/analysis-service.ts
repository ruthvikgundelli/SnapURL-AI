// Business logic for asking for an analysis of a link and reading it back. Routes handle HTTP.
// Asking only queues a job: nothing here contacts the page or Gemini.
import type { LinkAnalysis, Prisma, PrismaClient } from "../generated/prisma/client.js";
import { takeDailyUse } from "./analysis-jobs.js";

const MAX_ACTIVE_JOBS = 50;

export class DailyLimitReachedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Daily analysis limit reached");
    this.name = "DailyLimitReachedError";
  }
}

export class AnalysisUnavailableError extends Error {
  constructor() {
    super("Analysis is not available right now");
    this.name = "AnalysisUnavailableError";
  }
}

// Only what the owner may see. The lease, attempts, model and token counts stay on the server.
export type AnalysisView = {
  analysis: {
    job: { status: string; errorCode: string | null; requestedAt: Date; url: string; isCurrent: boolean };
    result: {
      summary: string;
      category: string;
      topics: string[];
      analysedAt: Date;
      url: string;
      isCurrent: boolean;
    } | null;
  } | null;
};

// Returns null if the link is missing or not theirs. A job that is already active is returned at no cost.
// Everything is one transaction, so a refused request also undoes the queued job. Keep it to short
// SQL statements: it holds one of the pooled connections that redirects share.
export async function requestAnalysis(
  prisma: PrismaClient,
  userId: string,
  linkId: string,
  limits: { perUser: number; total: number },
): Promise<AnalysisView | null> {
  return prisma.$transaction(async (tx) => {
    if (await queueJob(tx, userId, linkId)) {
      await requireCapacity(tx, limits.total);
      // Last, because this locks the user's counter until the transaction ends.
      if (!(await takeDailyUse(tx, userId, limits.perUser))) {
        throw new DailyLimitReachedError(await secondsUntilMidnightUtc(tx));
      }
    }
    return getAnalysis(tx, userId, linkId);
  });
}

// Returns null if the link is missing or not theirs, and { analysis: null } if it was never requested.
export async function getAnalysis(
  db: Prisma.TransactionClient,
  userId: string,
  linkId: string,
): Promise<AnalysisView | null> {
  const link = await db.link.findFirst({
    where: { id: linkId, userId },
    select: { originalUrl: true, analysis: true },
  });
  if (!link) return null;
  return { analysis: link.analysis && toView(link.analysis, link.originalUrl) };
}

// False means nothing was queued: the link is not theirs, or a job is already active.
// FOR KEY SHARE waits for a deletion of the link in progress, but not for an edit. The update leaves
// the result columns out, so an earlier result stays until a new one replaces it.
async function queueJob(tx: Prisma.TransactionClient, userId: string, linkId: string): Promise<boolean> {
  const queued = await tx.$executeRaw`
    INSERT INTO link_analyses (link_id, requested_url)
    SELECT id, original_url FROM links WHERE id = ${linkId}::uuid AND user_id = ${userId}::uuid
    FOR KEY SHARE
    ON CONFLICT (link_id) DO UPDATE
    SET requested_url = excluded.requested_url, status = 'queued', attempts = 0, run_after = now(),
        requested_at = now(), lease_token = NULL, lease_until = NULL, error_code = NULL
    WHERE link_analyses.status IN ('succeeded', 'failed')`;
  return queued === 1;
}

// The global count is only looked at here, to refuse early. reserveGlobalCall is what enforces it.
// shortcut: simultaneous requests cannot see each other's new jobs, so they can pass the queue cap
// slightly; lock a counter row instead if the cap ever has to be exact.
async function requireCapacity(tx: Prisma.TransactionClient, globalLimit: number): Promise<void> {
  const [now] = await tx.$queryRaw<{ active: number; globalCalls: number }[]>`
    SELECT
      (SELECT count(*)::int FROM link_analyses WHERE status IN ('queued', 'running')) AS active,
      COALESCE((SELECT count FROM ai_usage_counters
                WHERE scope = 'global' AND day = (now() AT TIME ZONE 'UTC')::date), 0) AS "globalCalls"`;
  // active already includes the job this request has just queued.
  if (now!.active > MAX_ACTIVE_JOBS || now!.globalCalls >= globalLimit) throw new AnalysisUnavailableError();
}

async function secondsUntilMidnightUtc(tx: Prisma.TransactionClient): Promise<number> {
  const [row] = await tx.$queryRaw<{ seconds: number }[]>`
    SELECT ceil(86400 - extract(epoch FROM (now() AT TIME ZONE 'UTC')::time))::int AS seconds`;
  return Math.max(1, row!.seconds);
}

function toView(row: LinkAnalysis, currentUrl: string): NonNullable<AnalysisView["analysis"]> {
  return {
    job: {
      status: row.status,
      errorCode: row.errorCode,
      requestedAt: row.requestedAt,
      url: row.requestedUrl,
      isCurrent: row.requestedUrl === currentUrl,
    },
    // summary decides whether a result exists: Prisma reads missing topics as [], the same as a result
    // without topics. A CHECK constraint guarantees that the other result fields are set with it.
    result:
      row.summary === null
        ? null
        : {
            summary: row.summary,
            category: row.category!,
            topics: row.topics,
            analysedAt: row.analysedAt!,
            url: row.resultUrl!,
            isCurrent: row.resultUrl === currentUrl,
          },
  };
}
