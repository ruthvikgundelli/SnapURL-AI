import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { claimNextJob, completeJob, failJob } from "./analysis-jobs.js";
import {
  AnalysisUnavailableError,
  DailyLimitReachedError,
  getAnalysis,
  requestAnalysis,
} from "./analysis-service.js";

const MISSING_ID = "00000000-0000-7000-8000-000000000000";
const TOKEN = "0190d6f6-0000-4000-8000-000000000000";
const FAR_AHEAD = new Date("2099-01-01T00:00:00Z");
const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const LIMITS = { perUser: 10, total: 200 };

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

type JobFields = Omit<Prisma.LinkAnalysisUncheckedCreateInput, "linkId" | "requestedUrl">;

const QUEUED: JobFields = { status: "queued" };
const RUNNING: JobFields = { status: "running", attempts: 1, leaseToken: TOKEN, leaseUntil: FAR_AHEAD };
const SUCCEEDED: JobFields = { status: "succeeded", attempts: 1, ...OLD_RESULT };
const FAILED: JobFields = { status: "failed", attempts: 3, errorCode: "ai_unavailable" };

describe("analysis service (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let userId: string;
  let linkId: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    userId = (await createUser("owner@example.com")).id;
    linkId = (await createLink("spring")).id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const createUser = (email: string) => prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });

  const createLink = (shortCode: string, owner = userId) =>
    prisma.link.create({ data: { userId: owner, shortCode, originalUrl: `https://${shortCode}.example/` } });

  const addJob = (fields: JobFields, link = linkId) =>
    prisma.linkAnalysis.create({
      data: { linkId: link, requestedUrl: "https://spring.example/", runAfter: LONG_AGO, requestedAt: LONG_AGO, ...fields },
    });

  const changeDestination = (originalUrl: string) => prisma.link.update({ where: { id: linkId }, data: { originalUrl } });

  const jobRow = (link = linkId) => prisma.linkAnalysis.findUnique({ where: { linkId: link } });

  async function setCountToday(scope: string, count: number): Promise<void> {
    await prisma.$executeRaw`
      INSERT INTO ai_usage_counters (day, scope, count) VALUES ((now() AT TIME ZONE 'UTC')::date, ${scope}, ${count}::int)`;
  }

  async function countToday(scope: string): Promise<number> {
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count FROM ai_usage_counters WHERE scope = ${scope} AND day = (now() AT TIME ZONE 'UTC')::date`;
    return row?.count ?? 0;
  }

  async function addActiveJobs(howMany: number): Promise<void> {
    const links = await prisma.link.createManyAndReturn({
      data: Array.from({ length: howMany }, (_, i) => ({
        userId,
        shortCode: `busy-${i}`,
        originalUrl: "https://busy.example/",
      })),
    });
    await prisma.linkAnalysis.createMany({
      data: links.map((link, i) => ({
        linkId: link.id,
        requestedUrl: link.originalUrl,
        ...(i % 2 === 0 ? { status: "queued" } : { status: "running", leaseToken: TOKEN, leaseUntil: FAR_AHEAD }),
      })),
    });
  }

  // Resolves once this many connections are really waiting for a lock, so no test has to guess with a sleep.
  const untilWaiting = (expected: number) =>
    vi.waitFor(
      async () => {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(row!.waiting).toBe(expected);
      },
      { timeout: 4_000, interval: 10 },
    );

  // Starts the requests while the user's counter row is locked, so that all of them are inside
  // their transactions at the same time. The lock is released once every one is waiting.
  async function requestTogether(links: string[], limits = LIMITS) {
    if ((await countToday(userId)) === 0) await setCountToday(userId, 0);
    let requests: Promise<PromiseSettledResult<Awaited<ReturnType<typeof requestAnalysis>>>[]> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT count FROM ai_usage_counters WHERE scope = ${userId} FOR UPDATE`;
      requests = Promise.allSettled(links.map((link) => requestAnalysis(prisma, userId, link, limits)));
      await untilWaiting(links.length);
    });
    return requests!;
  }

  describe("requestAnalysis", () => {
    it("queues a first job with a copy of the destination and uses one of the user's places", async () => {
      const view = await requestAnalysis(prisma, userId, linkId, LIMITS);

      expect(view).toEqual({
        analysis: {
          job: {
            status: "queued",
            errorCode: null,
            requestedAt: expect.any(Date),
            url: "https://spring.example/",
            isCurrent: true,
          },
          result: null,
        },
      });
      expect(await jobRow()).toMatchObject({ requestedUrl: "https://spring.example/", status: "queued", attempts: 0 });
      expect(await countToday(userId)).toBe(1);
      expect(await countToday("global")).toBe(0);
    });

    it.each([
      { name: "succeeded", earlier: SUCCEEDED },
      { name: "failed", earlier: { ...FAILED, ...OLD_RESULT } },
    ])("starts afresh after a $name job, with the new destination, and keeps the old result", async ({ earlier }) => {
      await addJob(earlier);
      await changeDestination("https://autumn.example/");

      const view = await requestAnalysis(prisma, userId, linkId, LIMITS);

      expect(view?.analysis?.job).toMatchObject({
        status: "queued",
        errorCode: null,
        url: "https://autumn.example/",
        isCurrent: true,
      });
      const row = await jobRow();
      expect(row).toMatchObject({ status: "queued", attempts: 0, errorCode: null, ...OLD_RESULT });
      expect(row!.runAfter.getTime()).toBeGreaterThan(LONG_AGO.getTime());
      expect(row!.requestedAt.getTime()).toBeGreaterThan(LONG_AGO.getTime());
      expect(await claimNextJob(prisma)).toMatchObject({ linkId, attempts: 1, requestedUrl: "https://autumn.example/" });
      expect(await countToday(userId)).toBe(1);
    });

    it.each([
      { name: "queued", active: QUEUED },
      { name: "running", active: RUNNING },
    ])("returns a $name job free and unchanged, even at every limit and after the URL changed", async ({ name, active }) => {
      await addJob(active);
      const before = await jobRow();
      await changeDestination("https://autumn.example/");
      await setCountToday(userId, 10);
      await setCountToday("global", 200);

      const view = await requestAnalysis(prisma, userId, linkId, LIMITS);

      expect(view?.analysis?.job).toMatchObject({ status: name, url: "https://spring.example/", isCurrent: false });
      expect(await jobRow()).toEqual(before);
      expect(await countToday(userId)).toBe(10);
    });

    it("returns null for a missing link and for another user's link, and writes nothing", async () => {
      const stranger = await createUser("stranger@example.com");

      expect(await requestAnalysis(prisma, userId, MISSING_ID, LIMITS)).toBeNull();
      expect(await requestAnalysis(prisma, stranger.id, linkId, LIMITS)).toBeNull();

      expect(await prisma.linkAnalysis.count()).toBe(0);
      expect(await prisma.aiUsageCounter.count()).toBe(0);
    });

    it("does not show another user's active job", async () => {
      await addJob(RUNNING);
      const stranger = await createUser("stranger@example.com");

      expect(await requestAnalysis(prisma, stranger.id, linkId, LIMITS)).toBeNull();
    });
  });

  describe("limits", () => {
    it("accepts the user's last place and refuses the next request, leaving no job", async () => {
      await setCountToday(userId, 9);
      const next = await createLink("summer");

      expect(await requestAnalysis(prisma, userId, linkId, LIMITS)).not.toBeNull();
      await expect(requestAnalysis(prisma, userId, next.id, LIMITS)).rejects.toBeInstanceOf(DailyLimitReachedError);

      expect(await jobRow(next.id)).toBeNull();
      expect(await countToday(userId)).toBe(10);
    });

    it("says how many seconds remain until midnight UTC", async () => {
      await setCountToday(userId, 10);
      const error = await requestAnalysis(prisma, userId, linkId, LIMITS).catch((caught: unknown) => caught);

      const [row] = await prisma.$queryRaw<{ seconds: number }[]>`
        SELECT (86400 - extract(epoch FROM (now() AT TIME ZONE 'UTC')::time))::float8 AS seconds`;
      expect(error).toBeInstanceOf(DailyLimitReachedError);
      const { retryAfterSeconds } = error as DailyLimitReachedError;
      expect(Number.isInteger(retryAfterSeconds)).toBe(true);
      expect(retryAfterSeconds).toBeGreaterThanOrEqual(Math.max(1, Math.floor(row!.seconds)));
      expect(retryAfterSeconds).toBeLessThanOrEqual(row!.seconds + 5);
    });

    it("counts each user separately and ignores yesterday", async () => {
      const other = await createUser("other@example.com");
      await setCountToday(other.id, 10);
      await prisma.$executeRaw`
        INSERT INTO ai_usage_counters (day, scope, count)
        VALUES ((now() AT TIME ZONE 'UTC')::date - 1, ${userId}, 10), ((now() AT TIME ZONE 'UTC')::date - 1, 'global', 200)`;

      expect(await requestAnalysis(prisma, userId, linkId, LIMITS)).not.toBeNull();
      expect(await countToday(userId)).toBe(1);
    });

    it("still applies after the link is deleted and created again", async () => {
      await requestAnalysis(prisma, userId, linkId, { perUser: 1, total: 200 });
      await prisma.link.delete({ where: { id: linkId } });
      const again = await createLink("spring");

      await expect(requestAnalysis(prisma, userId, again.id, { perUser: 1, total: 200 })).rejects.toBeInstanceOf(
        DailyLimitReachedError,
      );
    });

    it("refuses at no cost when the global limit is reached, and accepts one below it", async () => {
      await setCountToday("global", 200);

      await expect(requestAnalysis(prisma, userId, linkId, LIMITS)).rejects.toBeInstanceOf(AnalysisUnavailableError);
      expect(await jobRow()).toBeNull();
      expect(await countToday(userId)).toBe(0);

      expect(await requestAnalysis(prisma, userId, linkId, { perUser: 10, total: 201 })).not.toBeNull();
    });

    it("accepts the 50th active job and refuses the 51st at no cost", async () => {
      await addActiveJobs(49);
      const next = await createLink("summer");
      const finished = await createLink("winter");
      await addJob(FAILED, finished.id);

      expect(await requestAnalysis(prisma, userId, linkId, LIMITS)).not.toBeNull();
      await expect(requestAnalysis(prisma, userId, next.id, LIMITS)).rejects.toBeInstanceOf(AnalysisUnavailableError);

      expect(await jobRow(next.id)).toBeNull();
      expect(await countToday(userId)).toBe(1);
    });

    it.each([
      { name: "user", scope: () => userId, count: 10 },
      { name: "global", scope: () => "global", count: 200 },
    ])("restores the earlier job and result when the $name limit refuses a new request", async ({ scope, count }) => {
      await addJob({ ...FAILED, ...OLD_RESULT });
      const before = await jobRow();
      await setCountToday(scope(), count);

      await expect(requestAnalysis(prisma, userId, linkId, LIMITS)).rejects.toThrow();

      expect(await jobRow()).toEqual(before);
    });
  });

  describe("simultaneous requests", () => {
    it.each([
      { name: "no earlier job", earlier: null, result: null },
      { name: "an earlier succeeded job", earlier: SUCCEEDED, result: OLD_RESULT },
      { name: "an earlier failed job that still holds a result", earlier: { ...FAILED, ...OLD_RESULT }, result: OLD_RESULT },
    ])("two for one link with $name: one job, one charge, the result kept", async ({ earlier, result }) => {
      if (earlier) await addJob(earlier);

      // With one place left, a second charge would also show up as a refused request.
      const answers = await requestTogether([linkId, linkId], { perUser: 1, total: 200 });

      expect(answers.map((answer) => answer.status)).toEqual(["fulfilled", "fulfilled"]);
      const [first, second] = answers.map((answer) => (answer as PromiseFulfilledResult<unknown>).value);
      expect(first).toEqual(second);
      expect(first).toMatchObject({ analysis: { job: { status: "queued", errorCode: null } } });
      expect(await countToday(userId)).toBe(1);
      expect(await jobRow()).toMatchObject({ status: "queued", attempts: 0, ...(result ?? { summary: null }) });
    });

    it("charges once for 8 unsynchronised requests for one link", async () => {
      await Promise.all(Array.from({ length: 8 }, () => requestAnalysis(prisma, userId, linkId, LIMITS)));

      expect(await countToday(userId)).toBe(1);
      expect(await prisma.linkAnalysis.count()).toBe(1);
    });

    it("lets only one of two links have the user's last place", async () => {
      await setCountToday(userId, 9);
      const other = await createLink("summer");

      const answers = await requestTogether([linkId, other.id]);

      const refused = answers.filter((answer) => answer.status === "rejected");
      expect(refused).toHaveLength(1);
      expect(refused[0]!.reason).toBeInstanceOf(DailyLimitReachedError);
      expect(await countToday(userId)).toBe(10);
      expect(await prisma.linkAnalysis.count()).toBe(1);
    });

    it.each([
      { name: "no earlier job", earlier: null },
      { name: "an earlier job", earlier: SUCCEEDED },
    ])("waits for a deletion of the link in progress, then reports it missing ($name)", async ({ earlier }) => {
      if (earlier) await addJob(earlier);
      let request: ReturnType<typeof requestAnalysis> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.link.delete({ where: { id: linkId } });
        request = requestAnalysis(prisma, userId, linkId, LIMITS);
        await untilWaiting(1);
      });

      expect(await request).toBeNull();
      expect(await countToday(userId)).toBe(0);
    });

    it("does not wait for an edit of the link in progress, and analyses the URL it could see", async () => {
      await prisma.$transaction(async (tx) => {
        await tx.link.update({ where: { id: linkId }, data: { originalUrl: "https://autumn.example/" } });
        const view = await requestAnalysis(prisma, userId, linkId, LIMITS);
        expect(view?.analysis?.job).toMatchObject({ url: "https://spring.example/", isCurrent: true });
      });

      const later = await getAnalysis(prisma, userId, linkId);
      expect(later?.analysis?.job).toMatchObject({ url: "https://spring.example/", isCurrent: false });
    });
  });

  describe("getAnalysis", () => {
    it("tells a link that was never analysed from one that is missing or not theirs", async () => {
      const stranger = await createUser("stranger@example.com");
      await addJob(SUCCEEDED);
      const fresh = await createLink("summer");

      expect(await getAnalysis(prisma, userId, fresh.id)).toEqual({ analysis: null });
      expect(await getAnalysis(prisma, userId, MISSING_ID)).toBeNull();
      expect(await getAnalysis(prisma, stranger.id, linkId)).toBeNull();
    });

    it("returns exactly the documented fields, with no lease, attempts, model or token counts", async () => {
      await addJob({ ...RUNNING, ...OLD_RESULT });

      expect(await getAnalysis(prisma, userId, linkId)).toEqual({
        analysis: {
          job: {
            status: "running",
            errorCode: null,
            requestedAt: LONG_AGO,
            url: "https://spring.example/",
            isCurrent: true,
          },
          result: {
            summary: "An earlier summary.",
            category: "product",
            topics: ["shoes"],
            analysedAt: OLD_RESULT.analysedAt,
            url: "https://old.example/",
            isCurrent: false,
          },
        },
      });
    });

    it("reports a result without topics, but no result for a job that never succeeded", async () => {
      await addJob({ ...SUCCEEDED, topics: [] });
      const never = await createLink("summer");
      await addJob(FAILED, never.id);

      expect((await getAnalysis(prisma, userId, linkId))?.analysis?.result).toMatchObject({ topics: [] });
      expect((await getAnalysis(prisma, userId, never.id))?.analysis).toMatchObject({
        job: { status: "failed", errorCode: "ai_unavailable" },
        result: null,
      });
    });

    it("judges job and result separately, and a destination changed back is current again", async () => {
      await addJob({ ...FAILED, ...OLD_RESULT });
      const current = async () => {
        const view = await getAnalysis(prisma, userId, linkId);
        return { job: view?.analysis?.job.isCurrent, result: view?.analysis?.result?.isCurrent };
      };

      expect(await current()).toEqual({ job: true, result: false });
      await changeDestination("https://old.example/");
      expect(await current()).toEqual({ job: false, result: true });
      await changeDestination("https://spring.example/");
      expect(await current()).toEqual({ job: true, result: false });
    });
  });

  it("follows a link from first request to a second one that fails, keeping the first result", async () => {
    await requestAnalysis(prisma, userId, linkId, LIMITS);
    const first = await claimNextJob(prisma);
    const analysis = { summary: "Spring shoes.", category: "product" as const, topics: ["shoes"] };
    await completeJob(prisma, first!, { analysis, usage: null, model: "test-model-1" });
    await changeDestination("https://autumn.example/");

    await requestAnalysis(prisma, userId, linkId, LIMITS);
    const second = await claimNextJob(prisma);
    await failJob(prisma, second!, { code: "page_unreachable", retryable: false });

    expect((await getAnalysis(prisma, userId, linkId))?.analysis).toMatchObject({
      job: { status: "failed", errorCode: "page_unreachable", url: "https://autumn.example/", isCurrent: true },
      result: { ...analysis, url: "https://spring.example/", isCurrent: false },
    });
    expect(await countToday(userId)).toBe(2);
  });
});
