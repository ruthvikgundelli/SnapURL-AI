import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import {
  claimNextJob,
  completeJob,
  deleteOldCounters,
  failInterruptedJobs,
  failJob,
  giveBackJob,
  holdsLease,
  reserveGlobalCall,
  takeDailyUse,
  type ClaimedJob,
} from "./analysis-jobs.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OTHER_TOKEN = "0190d6f6-0000-4000-8000-000000000000";
const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const FAR_AHEAD = new Date("2099-01-01T00:00:00Z");

const NEW_RESULT = {
  analysis: { summary: "A new summary.", category: "article" as const, topics: ["news", "science"] },
  usage: { inputTokens: 1200, outputTokens: 80 },
  model: "test-model-2",
};

// An earlier success, stored next to whatever the job is doing now.
const OLD_RESULT = {
  summary: "An earlier summary.",
  category: "product",
  topics: ["shoes"],
  resultUrl: "https://old.example/",
  analysedAt: new Date("2026-02-01T00:00:00Z"),
  model: "test-model-1",
  inputTokens: 900,
  outputTokens: 60,
};

describe("analysis jobs (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let userId: string;
  let created: number;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    created = 0;
    const user = await prisma.user.create({ data: { email: "owner@example.com", passwordHash: "not-a-real-hash" } });
    userId = user.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  type JobFields = Omit<Prisma.LinkAnalysisUncheckedCreateInput, "linkId" | "requestedUrl">;

  // A link with one job, due since LONG_AGO unless the test says otherwise. Returns the link id.
  async function addJob(fields: JobFields = {}): Promise<string> {
    created += 1;
    const url = `https://page${created}.example/`;
    const link = await prisma.link.create({ data: { userId, shortCode: `job-${created}`, originalUrl: url } });
    await prisma.linkAnalysis.create({ data: { linkId: link.id, requestedUrl: url, runAfter: LONG_AGO, ...fields } });
    return link.id;
  }

  const running = (attempts: number, leaseUntil: Date): JobFields => ({
    status: "running",
    attempts,
    leaseToken: OTHER_TOKEN,
    leaseUntil,
  });

  const jobRow = (linkId: string) => prisma.linkAnalysis.findUniqueOrThrow({ where: { linkId } });

  async function storedResult(linkId: string) {
    const { summary, category, topics, resultUrl, analysedAt, model, inputTokens, outputTokens } = await jobRow(linkId);
    return { summary, category, topics, resultUrl, analysedAt, model, inputTokens, outputTokens };
  }

  async function claim(): Promise<ClaimedJob> {
    const job = await claimNextJob(prisma);
    if (!job) throw new Error("expected a job to be due, but none was claimed");
    return job;
  }

  const makeDue = (linkId: string) =>
    prisma.linkAnalysis.update({ where: { linkId }, data: { runAfter: LONG_AGO } });

  const expireLease = (linkId: string) =>
    prisma.linkAnalysis.update({ where: { linkId }, data: { leaseUntil: LONG_AGO } });

  async function databaseNow(): Promise<number> {
    const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return row!.now.getTime();
  }

  async function countToday(scope: string): Promise<number> {
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count FROM ai_usage_counters WHERE scope = ${scope} AND day = (now() AT TIME ZONE 'UTC')::date`;
    return row?.count ?? 0;
  }

  // Resolves once another connection is really waiting for a lock, so no test has to guess with a sleep.
  const untilSomeoneWaits = () =>
    vi.waitFor(
      async () => {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(row!.waiting).toBe(1);
      },
      { timeout: 4_000, interval: 10 },
    );

  describe("claimNextJob", () => {
    it("returns null when there is no job", async () => {
      expect(await claimNextJob(prisma)).toBeNull();
    });

    it("marks the job running with a new token, one attempt and a 120-second lease", async () => {
      const linkId = await addJob();
      const before = await databaseNow();

      const job = await claimNextJob(prisma);

      const after = await databaseNow();
      expect(job).toEqual({
        linkId,
        requestedUrl: "https://page1.example/",
        attempts: 1,
        leaseToken: expect.stringMatching(UUID),
      });
      const row = await jobRow(linkId);
      expect(row).toMatchObject({ status: "running", attempts: 1, leaseToken: job!.leaseToken, errorCode: null });
      expect(row.leaseUntil!.getTime()).toBeGreaterThanOrEqual(before + 120_000);
      expect(row.leaseUntil!.getTime()).toBeLessThanOrEqual(after + 120_000);
    });

    it("takes the job that has been due longest", async () => {
      await addJob({ runAfter: new Date("2026-01-03T00:00:00Z") });
      const oldest = await addJob({ runAfter: new Date("2026-01-01T00:00:00Z") });
      await addJob({ runAfter: new Date("2026-01-02T00:00:00Z") });

      expect((await claimNextJob(prisma))?.linkId).toBe(oldest);
    });

    it("skips jobs that are not due, are finished, or are held by a live lease", async () => {
      await addJob({ runAfter: FAR_AHEAD });
      await addJob({ status: "succeeded", ...OLD_RESULT });
      await addJob({ status: "failed", errorCode: "page_unreachable" });
      await addJob(running(1, FAR_AHEAD));
      const due = await addJob({ runAfter: new Date("2026-03-01T00:00:00Z") });

      expect((await claimNextJob(prisma))?.linkId).toBe(due);
      expect(await claimNextJob(prisma)).toBeNull();
    });

    it("reclaims a job whose lease expired, with a new token and one more attempt", async () => {
      const linkId = await addJob(running(1, LONG_AGO));

      const job = await claimNextJob(prisma);

      expect(job).toMatchObject({ linkId, attempts: 2 });
      expect(job!.leaseToken).not.toBe(OTHER_TOKEN);
    });

    it("never starts a fourth attempt", async () => {
      await addJob({ attempts: 3 });
      await addJob(running(3, LONG_AGO));
      const third = await addJob({ attempts: 2, runAfter: new Date("2026-03-01T00:00:00Z") });

      expect(await claimNextJob(prisma)).toMatchObject({ linkId: third, attempts: 3 });
      expect(await claimNextJob(prisma)).toBeNull();
    });

    it("skips a job that another worker is claiming at that moment, without waiting", async () => {
      const first = await addJob({ runAfter: new Date("2026-01-01T00:00:00Z") });
      const second = await addJob({ runAfter: new Date("2026-01-02T00:00:00Z") });

      await prisma.$transaction(async (otherWorker) => {
        expect((await claimNextJob(otherWorker))?.linkId).toBe(first);
        // The other worker has not committed, so its row is still locked.
        expect((await claimNextJob(prisma))?.linkId).toBe(second);
        expect(await claimNextJob(prisma)).toBeNull();
      });
    });

    it("gives 5 jobs to 10 simultaneous claims exactly once each", async () => {
      const links: string[] = [];
      for (let i = 0; i < 5; i += 1) links.push(await addJob());

      const claims = await Promise.all(Array.from({ length: 10 }, () => claimNextJob(prisma)));

      const taken = claims.filter((job) => job !== null).map((job) => job.linkId);
      expect(taken.toSorted()).toEqual(links.toSorted());
    });

    it("keeps the captured URL when the link's destination changes while queued and between retries", async () => {
      const linkId = await addJob();
      const changeDestination = (originalUrl: string) =>
        prisma.link.update({ where: { id: linkId }, data: { originalUrl } });

      await changeDestination("https://changed-once.example/");
      const first = await claim();
      expect(first.requestedUrl).toBe("https://page1.example/");

      await failJob(prisma, first, { code: "ai_unavailable", retryable: true });
      await changeDestination("https://changed-twice.example/");
      await makeDue(linkId);

      expect(await claimNextJob(prisma)).toMatchObject({ attempts: 2, requestedUrl: "https://page1.example/" });
    });
  });

  describe("completeJob", () => {
    it("saves the result with the URL that was analysed, and frees the lease", async () => {
      const linkId = await addJob();
      const job = await claim();
      await prisma.link.update({ where: { id: linkId }, data: { originalUrl: "https://moved.example/" } });
      const before = await databaseNow();

      expect(await completeJob(prisma, job, NEW_RESULT)).toBe(true);

      const row = await jobRow(linkId);
      expect(row).toMatchObject({
        status: "succeeded",
        leaseToken: null,
        leaseUntil: null,
        errorCode: null,
        summary: "A new summary.",
        category: "article",
        topics: ["news", "science"],
        resultUrl: "https://page1.example/",
        model: "test-model-2",
        inputTokens: 1200,
        outputTokens: 80,
      });
      expect(row.analysedAt!.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("replaces every part of an earlier result, including token counts Google did not report", async () => {
      const linkId = await addJob(OLD_RESULT);

      await completeJob(prisma, await claim(), {
        ...NEW_RESULT,
        analysis: { ...NEW_RESULT.analysis, topics: [] },
        usage: null,
      });

      const { analysedAt, ...stored } = await storedResult(linkId);
      expect(stored).toEqual({
        summary: "A new summary.",
        category: "article",
        topics: [],
        resultUrl: "https://page1.example/",
        model: "test-model-2",
        inputTokens: null,
        outputTokens: null,
      });
      expect(analysedAt).not.toEqual(OLD_RESULT.analysedAt);
    });

    it("still accepts the current holder after its lease ran out, if nobody reclaimed the job", async () => {
      const linkId = await addJob();
      const job = await claim();
      await expireLease(linkId);

      expect(await completeJob(prisma, job, NEW_RESULT)).toBe(true);
    });
  });

  describe("failJob", () => {
    it.each([
      { attempt: 1, shortest: 12_000, longest: 18_000 },
      { attempt: 2, shortest: 48_000, longest: 72_000 },
    ])("queues a retry after attempt $attempt, $shortest to $longest ms later", async ({ attempt, shortest, longest }) => {
      const linkId = await addJob({ attempts: attempt - 1 });
      const job = await claim();
      const before = await databaseNow();

      expect(await failJob(prisma, job, { code: "ai_unavailable", retryable: true })).toBe(true);

      const after = await databaseNow();
      const row = await jobRow(linkId);
      expect(row).toMatchObject({
        status: "queued",
        attempts: attempt,
        errorCode: null,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(row.runAfter.getTime()).toBeGreaterThanOrEqual(before + shortest);
      expect(row.runAfter.getTime()).toBeLessThanOrEqual(after + longest);
      expect(await claimNextJob(prisma)).toBeNull();
    });

    it("fails for good on the third attempt, with the code of that attempt", async () => {
      const linkId = await addJob({ attempts: 2 });

      expect(await failJob(prisma, await claim(), { code: "interrupted", retryable: true })).toBe(true);

      expect(await jobRow(linkId)).toMatchObject({
        status: "failed",
        attempts: 3,
        errorCode: "interrupted",
        leaseToken: null,
        leaseUntil: null,
      });
    });

    it("fails at once when the problem is permanent", async () => {
      const linkId = await addJob();

      expect(await failJob(prisma, await claim(), { code: "content_blocked", retryable: false })).toBe(true);

      expect(await jobRow(linkId)).toMatchObject({ status: "failed", attempts: 1, errorCode: "content_blocked" });
    });
  });

  describe("giveBackJob", () => {
    it("queues the job again, due now, without using the attempt", async () => {
      const linkId = await addJob({ attempts: 1 });
      const job = await claim();
      expect(job.attempts).toBe(2);

      expect(await giveBackJob(prisma, job)).toBe(true);

      expect(await jobRow(linkId)).toMatchObject({
        status: "queued",
        attempts: 1,
        errorCode: null,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(await claimNextJob(prisma)).toMatchObject({ linkId, attempts: 2 });
    });
  });

  describe("holdsLease", () => {
    it("is true for the current holder, and changes nothing", async () => {
      const linkId = await addJob();
      const job = await claim();
      const before = await jobRow(linkId);

      expect(await holdsLease(prisma, job)).toBe(true);
      expect(await jobRow(linkId)).toEqual(before);
    });

    it("is false for another worker's token", async () => {
      await addJob();
      const job = await claim();

      expect(await holdsLease(prisma, { ...job, leaseToken: OTHER_TOKEN })).toBe(false);
    });

    it("is false once the lease has run out, even if nobody reclaimed the job", async () => {
      const linkId = await addJob();
      const job = await claim();
      await prisma.linkAnalysis.update({ where: { linkId }, data: { leaseUntil: LONG_AGO } });

      expect(await holdsLease(prisma, job)).toBe(false);
    });

    it("is false for a finished job and for a deleted link", async () => {
      const linkId = await addJob();
      const job = await claim();
      await completeJob(prisma, job, NEW_RESULT);
      expect(await holdsLease(prisma, job)).toBe(false);

      await prisma.link.delete({ where: { id: linkId } });
      expect(await holdsLease(prisma, job)).toBe(false);
    });
  });

  describe("a worker that no longer owns the job", () => {
    const finishers = [
      { name: "completeJob", finish: (job: ClaimedJob) => completeJob(prisma, job, NEW_RESULT) },
      {
        name: "failJob with a retry",
        finish: (job: ClaimedJob) => failJob(prisma, job, { code: "ai_unavailable", retryable: true }),
      },
      {
        name: "failJob for good",
        finish: (job: ClaimedJob) => failJob(prisma, job, { code: "page_refused", retryable: false }),
      },
      { name: "giveBackJob", finish: (job: ClaimedJob) => giveBackJob(prisma, job) },
    ];

    it.each(finishers)("$name changes nothing after another worker reclaimed it", async ({ finish }) => {
      const linkId = await addJob(OLD_RESULT);
      const late = await claim();
      await expireLease(linkId);
      const current = await claim();
      const before = await jobRow(linkId);

      expect(await finish(late)).toBe(false);

      expect(await jobRow(linkId)).toEqual(before);
      expect(await finish(current)).toBe(true);
    });

    it.each(finishers)("$name changes nothing once the job is finished", async ({ finish }) => {
      const linkId = await addJob();
      const job = await claim();
      await completeJob(prisma, job, { ...NEW_RESULT, model: "first-save" });
      const before = await jobRow(linkId);
      expect(before.status).toBe("succeeded");

      expect(await finish(job)).toBe(false);

      expect(await jobRow(linkId)).toEqual(before);
    });

    it.each(finishers)("$name returns false when the link was deleted", async ({ finish }) => {
      const linkId = await addJob();
      const job = await claim();
      await prisma.link.delete({ where: { id: linkId } });

      expect(await finish(job)).toBe(false);

      expect(await prisma.linkAnalysis.count()).toBe(0);
    });

    it("changes only its own job", async () => {
      await addJob();
      const other = await addJob(running(1, FAR_AHEAD));
      const before = await jobRow(other);

      expect(await completeJob(prisma, await claim(), NEW_RESULT)).toBe(true);

      expect(await jobRow(other)).toEqual(before);
    });
  });

  describe("failInterruptedJobs", () => {
    it("fails only third attempts whose lease expired, and counts them", async () => {
      const crashed = await addJob({ ...running(3, LONG_AGO), ...OLD_RESULT });
      const reclaimable = await addJob(running(2, LONG_AGO));
      const working = await addJob(running(3, FAR_AHEAD));

      expect(await failInterruptedJobs(prisma)).toBe(1);

      expect(await jobRow(crashed)).toMatchObject({
        status: "failed",
        attempts: 3,
        errorCode: "interrupted",
        leaseToken: null,
        leaseUntil: null,
      });
      expect(await storedResult(crashed)).toEqual(OLD_RESULT);
      expect((await jobRow(reclaimable)).status).toBe("running");
      expect((await jobRow(working)).status).toBe("running");
      expect(await failInterruptedJobs(prisma)).toBe(0);
    });
  });

  it("keeps the previous result while claimed, retried, given back and failed", async () => {
    const linkId = await addJob(OLD_RESULT);

    const first = await claim();
    expect(await storedResult(linkId)).toEqual(OLD_RESULT);

    expect(await giveBackJob(prisma, first)).toBe(true);
    expect(await storedResult(linkId)).toEqual(OLD_RESULT);

    expect(await failJob(prisma, await claim(), { code: "ai_unavailable", retryable: true })).toBe(true);
    expect(await storedResult(linkId)).toEqual(OLD_RESULT);

    await makeDue(linkId);
    expect(await failJob(prisma, await claim(), { code: "ai_unavailable", retryable: false })).toBe(true);
    expect((await jobRow(linkId)).status).toBe("failed");
    expect(await storedResult(linkId)).toEqual(OLD_RESULT);
  });

  describe("daily limits", () => {
    it("allows uses up to the limit, then refuses without counting", async () => {
      expect(await takeDailyUse(prisma, "someone", 2)).toBe(true);
      expect(await takeDailyUse(prisma, "someone", 2)).toBe(true);
      expect(await takeDailyUse(prisma, "someone", 2)).toBe(false);
      expect(await countToday("someone")).toBe(2);
    });

    it("counts each scope separately, and the global limit under 'global'", async () => {
      expect(await takeDailyUse(prisma, "someone", 1)).toBe(true);
      expect(await reserveGlobalCall(prisma, 1)).toBe(true);
      expect(await reserveGlobalCall(prisma, 1)).toBe(false);
      expect(await takeDailyUse(prisma, "someone-else", 1)).toBe(true);
      expect(await countToday("global")).toBe(1);
    });

    it("ignores yesterday's count", async () => {
      await prisma.$executeRaw`
        INSERT INTO ai_usage_counters (day, scope, count) VALUES ((now() AT TIME ZONE 'UTC')::date - 1, 'global', 5)`;

      expect(await reserveGlobalCall(prisma, 5)).toBe(true);
      expect(await countToday("global")).toBe(1);
    });

    it("gives exactly 5 of 20 simultaneous reservations a place when the limit is 5", async () => {
      const taken = await Promise.all(Array.from({ length: 20 }, () => reserveGlobalCall(prisma, 5)));

      expect(taken.filter(Boolean)).toHaveLength(5);
      expect(await countToday("global")).toBe(5);
    });

    it.each([
      { outcome: "commits", undo: false, second: false },
      { outcome: "rolls back", undo: true, second: true },
    ])("makes a second reservation wait for the last place; if the first $outcome it gets $second", async (scenario) => {
      let waiting: Promise<boolean> | undefined;
      const first = prisma.$transaction(async (tx) => {
        expect(await reserveGlobalCall(tx, 1)).toBe(true);
        waiting = reserveGlobalCall(prisma, 1);
        await untilSomeoneWaits();
        if (scenario.undo) throw new Error("undo the first reservation");
      });

      if (scenario.undo) await expect(first).rejects.toThrow("undo the first reservation");
      else await first;
      expect(await waiting).toBe(scenario.second);
      expect(await countToday("global")).toBe(1);
    });
  });

  describe("deleteOldCounters", () => {
    it("removes counters more than 7 days old and keeps the rest", async () => {
      await prisma.$executeRaw`
        INSERT INTO ai_usage_counters (day, scope, count)
        SELECT (now() AT TIME ZONE 'UTC')::date - age, 'age-' || age, 1 FROM unnest(ARRAY[0, 7, 8, 30]) AS age`;

      expect(await deleteOldCounters(prisma)).toBe(2);
      const kept = await prisma.aiUsageCounter.findMany({ orderBy: { day: "asc" } });
      expect(kept.map((row) => row.scope)).toEqual(["age-7", "age-0"]);
    });
  });
});
