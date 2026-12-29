import { MIMEType } from "node:util";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createAnalysisWorker } from "../ai/analysis-worker.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

// The HTTP side of asking for an analysis and reading it. The rules behind it (quotas, simultaneous
// requests, URL copies) are tested in src/ai/analysis-service.int.test.ts. Nothing here contacts a
// page or Gemini.

const APP_ORIGIN = "http://localhost:5173";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-analysis-routes-key-0123456789abcd"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const LINKS = { publicBaseUrl: "https://snap.example", createLimitPerMinute: 1000 };
const LIMITS = { perUser: 3, total: 7 }; // different, so that swapping them would be noticed
const MISSING_ID = "0190d6f6-0000-7000-8000-000000000000";
const TOKEN = "0190d6f6-0000-4000-8000-000000000000";
const REQUESTED_AT = new Date("2026-03-01T00:00:00Z");
const NOT_FOUND = { error: "Link not found" };
const UNAVAILABLE = { error: "Analysis is not available right now" };
const TOO_MANY = { error: "Too many requests, please try again later" };
const NO_FIELDS = { error: "Invalid request body", issues: [{ path: "", message: "This request takes no fields" }] };

const OLD_RESULT = {
  summary: "An earlier summary.",
  category: "product",
  topics: ["shoes"],
  resultUrl: "https://spring.example/",
  analysedAt: new Date("2026-02-01T00:00:00Z"),
  model: "test-model",
  inputTokens: 900,
  outputTokens: 60,
};
const OLD_RESULT_VIEW = {
  summary: "An earlier summary.",
  category: "product",
  topics: ["shoes"],
  analysedAt: "2026-02-01T00:00:00.000Z",
  url: "https://spring.example/",
  isCurrent: true,
};

type JobFields = Omit<Prisma.LinkAnalysisUncheckedCreateInput, "linkId" | "requestedUrl">;
const QUEUED: JobFields = { status: "queued" };
const RUNNING: JobFields = {
  status: "running",
  attempts: 1,
  leaseToken: TOKEN,
  leaseUntil: new Date("2099-01-01T00:00:00Z"),
};
const SUCCEEDED: JobFields = { status: "succeeded", attempts: 1, ...OLD_RESULT };
const FAILED: JobFields = { status: "failed", attempts: 3, errorCode: "page_unreachable" };

type App = ReturnType<typeof createApp>;
type Method = "get" | "post" | "put" | "delete";

describe("link analysis routes (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: App;
  let offApp: App; // the same server without AI
  let userId: string;
  let cookie: string;
  let linkId: string;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = appWith({ analysis: LIMITS });
    offApp = appWith({});
    ({ userId, cookie } = await addUser("owner@example.com"));
    linkId = await addLink("spring");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // A new app also starts a new per-minute count.
  const appWith = (deps: Partial<Parameters<typeof createApp>[0]>) =>
    createApp({ prisma, auth: AUTH, links: LINKS, clickBuffer: { record: () => {} }, ...deps });

  async function addUser(email: string): Promise<{ userId: string; cookie: string }> {
    const user = await prisma.user.create({ data: { email, passwordHash: "not-a-real-hash" } });
    const token = await signSessionToken(AUTH, { userId: user.id, tokenVersion: 0 });
    return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  async function addLink(shortCode: string, owner = userId): Promise<string> {
    const link = await prisma.link.create({
      data: { userId: owner, shortCode, originalUrl: `https://${shortCode}.example/` },
    });
    return link.id;
  }

  /** Another user's link, with a job and a result. */
  async function addForeignLink(): Promise<string> {
    const other = await addUser("other@example.com");
    const id = await addLink("winter", other.userId);
    await addJob(SUCCEEDED, id);
    return id;
  }

  const addJob = (fields: JobFields, link = linkId) =>
    prisma.linkAnalysis.create({
      data: { linkId: link, requestedUrl: "https://spring.example/", requestedAt: REQUESTED_AT, ...fields },
    });

  const jobRow = (link = linkId) => prisma.linkAnalysis.findUnique({ where: { linkId: link } });

  // Everything these routes could write, to show that nothing changed.
  const allRows = async () => ({
    jobs: await prisma.linkAnalysis.findMany({ orderBy: { linkId: "asc" } }),
    counters: await prisma.aiUsageCounter.findMany(),
  });

  type Options = {
    app?: App;
    cookie?: string | null;
    origin?: string | null;
    body?: string; // raw JSON
    path?: string;
  };

  // A logged-in request from our frontend, unless a test changes that.
  function send(method: Method, id = linkId, options: Options = {}) {
    let req = request(options.app ?? app)[method](`/api/links/${id}/analysis${options.path ?? ""}`);
    if (options.origin !== null) req = req.set("Origin", options.origin ?? APP_ORIGIN);
    if (options.cookie !== null) req = req.set("Cookie", options.cookie ?? cookie);
    return options.body === undefined ? req : req.set("Content-Type", "application/json").send(options.body);
  }

  const setCountToday = (scope: string, count: number) => prisma.$executeRaw`
    INSERT INTO ai_usage_counters (day, scope, count) VALUES ((now() AT TIME ZONE 'UTC')::date, ${scope}, ${count}::int)`;

  async function usedToday(user = userId): Promise<number> {
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count FROM ai_usage_counters WHERE scope = ${user} AND day = (now() AT TIME ZONE 'UTC')::date`;
    return row?.count ?? 0;
  }

  /** Uses up the five POSTs a user may send in a minute, without touching any link. */
  async function reachMinuteLimit(options: Options = {}) {
    for (let n = 1; n <= 5; n += 1) expect((await send("post", "not-a-uuid", options)).status).toBe(404);
  }

  /** The real database, counting session lookups; `failing` breaks what the analysis service uses. */
  function watchedPrisma(failing = false) {
    const seen = { sessions: 0 };
    const user = new Proxy(prisma.user, {
      get(target, name) {
        if (name === "findUnique") seen.sessions += 1;
        return Reflect.get(target, name);
      },
    });
    const link = new Proxy(prisma.link, {
      get(target, name) {
        if (failing && name === "findFirst") return () => Promise.reject(new Error("secret detail"));
        return Reflect.get(target, name);
      },
    });
    const watched = new Proxy(prisma, {
      get(target, name) {
        if (name === "user") return user;
        if (name === "link") return link;
        if (failing && name === "$transaction") return () => Promise.reject(new Error("secret detail"));
        const value = Reflect.get(target, name) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { seen, prisma: watched };
  }

  describe("GET /api/links/:id/analysis", () => {
    it("answers 200 with analysis null for a link that was never analysed", async () => {
      const res = await send("get");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: true, analysis: null });
    });

    it.each([
      { name: "queued", fields: QUEUED, errorCode: null, result: null },
      { name: "running with an earlier result", fields: { ...RUNNING, ...OLD_RESULT }, errorCode: null, result: OLD_RESULT_VIEW },
      { name: "succeeded", fields: SUCCEEDED, errorCode: null, result: OLD_RESULT_VIEW },
      { name: "failed", fields: FAILED, errorCode: "page_unreachable", result: null },
      { name: "failed with an earlier result", fields: { ...FAILED, ...OLD_RESULT }, errorCode: "page_unreachable", result: OLD_RESULT_VIEW },
    ])("shows a job that is $name, and no internal field", async ({ fields, errorCode, result }) => {
      await addJob(fields);
      const res = await send("get");
      expect(res.status).toBe(200);
      // toEqual on the whole body: a leaked lease, attempt, model or token count would fail it.
      expect(res.body).toEqual({
        enabled: true,
        analysis: {
          job: {
            status: fields.status,
            errorCode,
            requestedAt: REQUESTED_AT.toISOString(),
            url: "https://spring.example/",
            isCurrent: true,
          },
          result,
        },
      });
    });

    it("says that job and result are not current once the destination has changed", async () => {
      await addJob(SUCCEEDED);
      await prisma.link.update({ where: { id: linkId }, data: { originalUrl: "https://new.example/" } });
      const res = await send("get");
      expect(res.body.analysis.job).toMatchObject({ url: "https://spring.example/", isCurrent: false });
      expect(res.body.analysis.result).toMatchObject({ url: "https://spring.example/", isCurrent: false });
    });

    it("shows stored data with enabled false when AI is off", async () => {
      await addJob(SUCCEEDED);
      const res = await send("get", linkId, { app: offApp });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ enabled: false, analysis: { result: OLD_RESULT_VIEW } });
    });

    it("answers 400 for malformed JSON, before the session check", async () => {
      const res = await send("get", linkId, { body: "{", cookie: null });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "Malformed JSON request body" });
    });

    it("needs no Origin", async () => {
      expect((await send("get", linkId, { origin: null })).status).toBe(200);
    });
  });

  describe("POST /api/links/:id/analysis", () => {
    it.each([undefined, "{}"])("answers 202 with the queued job and uses one of the user's places (body: %s)", async (body) => {
      const res = await send("post", linkId, { body });
      expect(res.status).toBe(202);
      expect(res.headers["cache-control"]).toBe("no-store");
      const stored = await jobRow();
      expect(res.body).toEqual({
        enabled: true,
        analysis: {
          job: {
            status: "queued",
            errorCode: null,
            requestedAt: stored!.requestedAt.toISOString(),
            url: "https://spring.example/",
            isCurrent: true,
          },
          result: null,
        },
      });
      expect(stored).toMatchObject({ status: "queued", attempts: 0 });
      expect(await usedToday()).toBe(1);
    });

    it.each([
      { name: "succeeded", fields: SUCCEEDED },
      { name: "failed", fields: { ...FAILED, ...OLD_RESULT } },
    ])("queues a job that $name again and keeps showing the earlier result", async ({ fields }) => {
      await addJob(fields);
      const res = await send("post");
      expect(res.status).toBe(202);
      expect(res.body.analysis.job).toMatchObject({ status: "queued", errorCode: null });
      expect(res.body.analysis.job.requestedAt).not.toBe(REQUESTED_AT.toISOString());
      expect(res.body.analysis.result).toEqual(OLD_RESULT_VIEW);
      expect(await jobRow()).toMatchObject({ status: "queued", attempts: 0, errorCode: null });
      expect(await usedToday()).toBe(1);
    });

    it.each([
      { name: "queued", fields: QUEUED },
      { name: "running", fields: RUNNING },
    ])("returns a job that is $name unchanged and free, even with the daily limits used up", async ({ name, fields }) => {
      await addJob(fields);
      await setCountToday(userId, LIMITS.perUser);
      await setCountToday("global", LIMITS.total);
      const before = await allRows();
      const res = await send("post");
      expect(res.status).toBe(202);
      expect(res.body.analysis.job).toMatchObject({ status: name, requestedAt: REQUESTED_AT.toISOString() });
      expect(await allRows()).toEqual(before);
    });

    it.each([
      { name: "an extra field", body: '{"url":"https://secret.example/"}' },
      { name: "an array", body: "[]" },
    ])("answers 400 for $name, without echoing it, and writes nothing", async ({ body }) => {
      const res = await send("post", linkId, { body });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(NO_FIELDS);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await jobRow()).toBeNull();
      expect(await usedToday()).toBe(0);
    });

    // Sent by app-wide middleware before the route is reached, so without no-store.
    it.each([
      { name: "malformed JSON", options: { body: '{"secret' }, status: 400, error: "Malformed JSON request body" },
      { name: "a body over 100 KB", options: { body: JSON.stringify({ a: "x".repeat(110_000) }) }, status: 413, error: "Payload Too Large" },
      { name: "a foreign origin", options: { origin: "https://evil.example" }, status: 403, error: "Request origin not allowed" },
      { name: "no origin", options: { origin: null }, status: 403, error: "Request origin not allowed" },
    ])("answers $status for $name and writes nothing", async ({ options, status, error }) => {
      const res = await send("post", linkId, options);
      expect(res.status).toBe(status);
      expect(res.body).toEqual({ error });
      expect(res.headers["cache-control"]).toBeUndefined();
      expect(await jobRow()).toBeNull();
    });

    it("answers 429 with the seconds until midnight UTC when the user's daily limit is used up", async () => {
      await addJob(SUCCEEDED);
      await setCountToday(userId, LIMITS.perUser - 1);
      const other = await addLink("summer");
      expect((await send("post", other)).status).toBe(202); // the last place
      const before = await allRows();

      const res = await send("post");
      expect(res.status).toBe(429);
      expect(res.body).toEqual({ error: "You have used all of today's page analyses" });
      const wait = Number(res.headers["retry-after"]);
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(86_400);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await allRows()).toEqual(before);
    });

    it("accepts the request below the global daily limit and answers 503 at it", async () => {
      await setCountToday("global", LIMITS.total - 1);
      expect((await send("post")).status).toBe(202);
      const other = await addLink("summer");
      await addJob(SUCCEEDED, other);
      await prisma.aiUsageCounter.updateMany({ where: { scope: "global" }, data: { count: LIMITS.total } });
      const before = await allRows();

      const res = await send("post", other);
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      expect(res.headers["retry-after"]).toBeUndefined();
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await allRows()).toEqual(before);
    });

    it("answers 503 when 50 jobs are already active", async () => {
      const links = await prisma.link.createManyAndReturn({
        data: Array.from({ length: 50 }, (_, n) => ({ userId, shortCode: `busy-${n}`, originalUrl: "https://busy.example/" })),
      });
      await prisma.linkAnalysis.createMany({
        data: links.map((link) => ({ linkId: link.id, requestedUrl: link.originalUrl })),
      });
      const res = await send("post");
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      expect(await jobRow()).toBeNull();
      expect(await usedToday()).toBe(0);
    });

    it.each([
      { name: "never analysed", fields: null },
      { name: "analysed before", fields: SUCCEEDED },
      { name: "already queued", fields: QUEUED },
    ])("answers 503 with AI off for the caller's link that was $name, and writes nothing", async ({ fields }) => {
      if (fields) await addJob(fields);
      const before = await allRows();
      const res = await send("post", linkId, { app: offApp });
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await allRows()).toEqual(before);
    });
  });

  describe("the limit of five POSTs a minute", () => {
    it("answers the sixth with 429, whatever is wrong with it, but still answers GET", async () => {
      const foreign = await addForeignLink();
      await reachMinuteLimit();
      const before = await allRows();
      for (const [id, options] of [
        [linkId, {}],
        ["not-a-uuid", {}],
        [linkId, { body: '{"a":1}' }],
        [foreign, {}],
      ] as const) {
        const res = await send("post", id, options);
        expect(res.status).toBe(429);
        expect(res.body).toEqual(TOO_MANY);
        expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        expect(Number(res.headers["retry-after"])).toBeLessThanOrEqual(60);
        expect(res.headers["cache-control"]).toBe("no-store");
      }
      expect(await allRows()).toEqual(before);
      expect((await send("get")).status).toBe(200);
    });

    it("comes before AI being off", async () => {
      await reachMinuteLimit({ app: offApp });
      expect((await send("post", linkId, { app: offApp })).status).toBe(429);
    });

    it("counts each user separately", async () => {
      await reachMinuteLimit();
      const other = await addUser("other@example.com");
      const theirs = await addLink("winter", other.userId);
      expect((await send("post", theirs, { cookie: other.cookie })).status).toBe(202);
    });

    it("counts invalid bodies, other users' links and requests with AI off", async () => {
      const foreign = await addForeignLink();
      const statuses = [];
      for (const [id, options] of [
        [linkId, { body: "[]" }],
        [foreign, {}],
        [linkId, {}],
        [MISSING_ID, {}],
        [linkId, { body: "{}" }],
        [linkId, {}],
      ] as const) {
        statuses.push((await send("post", id, { ...options, app: offApp })).status);
      }
      expect(statuses).toEqual([400, 404, 503, 404, 503, 429]);
    });

    it("does not count requests stopped before the session is known", async () => {
      for (let n = 1; n <= 6; n += 1) {
        expect((await send("post", linkId, { cookie: null })).status).toBe(401);
        expect((await send("post", linkId, { origin: "https://evil.example" })).status).toBe(403);
        expect((await send("post", linkId, { body: "{" })).status).toBe(400);
      }
      expect((await send("post")).status).toBe(202);
    });
  });

  // Each request breaks several rules. The answer must come from the earliest check.
  describe("the order of the checks", () => {
    const BAD_ORIGIN = "https://evil.example";

    it("is JSON, origin, session, then link ID, body and ownership", async () => {
      const foreign = await addForeignLink();
      await setCountToday(userId, LIMITS.perUser);
      const cases: [string, Options, number, string][] = [
        [linkId, { body: "{", origin: BAD_ORIGIN, cookie: null }, 400, "Malformed JSON request body"],
        [linkId, { origin: BAD_ORIGIN, cookie: null }, 403, "Request origin not allowed"],
        ["not-a-uuid", { cookie: null }, 401, "Authentication required"],
        ["not-a-uuid", { body: "[]" }, 404, NOT_FOUND.error],
        [foreign, { body: "[]" }, 400, NO_FIELDS.error],
        [foreign, {}, 404, NOT_FOUND.error], // before the user's daily limit
        [linkId, {}, 429, "You have used all of today's page analyses"],
      ];
      for (const [id, options, status, error] of cases) {
        const res = await send("post", id, options);
        expect([res.status, res.body.error]).toEqual([status, error]);
      }
    });

    it("keeps JSON, origin and session before the limit per minute", async () => {
      await reachMinuteLimit();
      expect((await send("post", linkId, { body: "{" })).status).toBe(400);
      expect((await send("post", linkId, { origin: BAD_ORIGIN })).status).toBe(403);
      expect((await send("post", linkId, { cookie: null })).status).toBe(401);
      expect((await send("post")).status).toBe(429);
    });
  });

  // Each method the routes offer, with AI on and off.
  const METHODS = ["get", "post"] as const;

  describe.each(METHODS)("%s: who may use it", (method) => {
    it.each([true, false])("gives one 404 for a malformed, a missing and another user's link (AI on: %s)", async (on) => {
      const foreign = await addForeignLink();
      const before = await allRows();
      const answers = [];
      for (const id of ["not-a-uuid", MISSING_ID, foreign]) {
        const res = await send(method, id, { app: on ? app : offApp });
        answers.push({ status: res.status, text: res.text, cache: res.headers["cache-control"] });
      }
      const expected = { status: 404, text: JSON.stringify(NOT_FOUND), cache: "no-store" };
      expect(answers).toEqual([expected, expected, expected]);
      expect(await allRows()).toEqual(before);
    });

    it("answers 401 without a session and with a revoked one, and writes nothing", async () => {
      const missing = await send(method, linkId, { cookie: null });
      await prisma.user.update({ where: { id: userId }, data: { tokenVersion: 1 } });
      const revoked = await send(method);
      for (const res of [missing, revoked]) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: "Authentication required" });
        expect(res.headers["cache-control"]).toBe("no-store");
      }
      expect(await jobRow()).toBeNull();
    });

    it("answers 500 with no-store and no detail when the database fails", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await send(method, linkId, {
          app: appWith({ analysis: LIMITS, prisma: watchedPrisma(true).prisma }),
        });
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ error: "Internal server error" });
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(errors.mock.calls.flat().join()).not.toContain("secret detail");
      } finally {
        errors.mockRestore();
      }
    });

    it("looks the session up once", async () => {
      const watched = watchedPrisma();
      const res = await send(method, linkId, { app: appWith({ analysis: LIMITS, prisma: watched.prisma }) });
      expect(res.status).toBeLessThan(300);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(watched.seen.sessions).toBe(1);
    });
  });

  describe("other methods and longer paths", () => {
    it.each([
      { method: "delete", path: "" },
      { method: "put", path: "" },
      { method: "get", path: "/extra" },
      { method: "post", path: "/extra" },
    ] as const)("$method $path is not a route, and looks the session up once", async ({ method, path }) => {
      const watched = watchedPrisma();
      const watchedApp = appWith({ analysis: LIMITS, prisma: watched.prisma });
      const res = await send(method, linkId, { app: watchedApp, path });
      expect(res.status).toBe(404);
      expect(res.body.error).toContain("Route not found");
      expect(watched.seen.sessions).toBe(1);
      expect((await send(method, linkId, { path, cookie: null })).status).toBe(401);
      expect(await jobRow()).toBeNull();
    });

    it("leaves GET /api/links/:id as it was", async () => {
      const watched = watchedPrisma();
      const res = await request(appWith({ prisma: watched.prisma })).get(`/api/links/${linkId}`).set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: linkId, code: "spring" });
      expect(watched.seen.sessions).toBe(1);
    });
  });

  describe("with the rest of the app", () => {
    it("shows the result once the worker has done the job (fake page and fake Gemini)", async () => {
      const analysis = { summary: "A page about examples.", category: "article" as const, topics: ["examples"] };
      const worker = createAnalysisWorker({
        prisma,
        fetchPage: async () => ({
          ok: true,
          contentType: new MIMEType("text/plain"),
          body: Buffer.from("Readable words about examples. ".repeat(20)),
        }),
        analysePage: async () => ({ ok: true, analysis, usage: null }),
        model: "test-model",
        dailyLimit: LIMITS.total,
        log: () => {},
        pollIntervalMs: 10,
      });
      expect((await send("post")).body.analysis.job.status).toBe("queued");
      worker.start();
      try {
        await vi.waitFor(
          async () => {
            const res = await send("get");
            expect(res.body.analysis.job.status).toBe("succeeded");
            expect(res.body.analysis.result).toMatchObject({ ...analysis, url: "https://spring.example/" });
          },
          { timeout: 4_000, interval: 10 },
        );
      } finally {
        await worker.stop();
      }
    });

    it.each([true, false])("redirects as usual while a job is waiting (AI on: %s)", async (on) => {
      await addJob(QUEUED);
      const res = await request(on ? app : offApp).get("/spring");
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe("https://spring.example/");
    });
  });
});
