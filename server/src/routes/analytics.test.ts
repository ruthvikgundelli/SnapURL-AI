import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TIME_ZONE_RULE } from "../analytics/analytics-query.js";
import { createApp } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { createConcurrencyLimit } from "../lib/concurrency-limit.js";

// A fixed, obviously fake signing key: never a real secret.
const TEST_AUTH = {
  key: new TextEncoder().encode("test-only-analytics-unit-key-0123456789abcdef"),
  appOrigin: "http://localhost:5173",
  secureCookie: false,
};
const TEST_LINKS = { publicBaseUrl: "https://snap.example", createLimitPerMinute: 30 };
const USER_ID = "00000000-0000-7000-8000-0000000000aa";
const LINK_ID = "00000000-0000-7000-8000-0000000000bb";

// What the pg driver adapter raises for a failed raw query: Prisma's P2010 with
// the PostgreSQL SQLSTATE inside.
function rawQueryError(sqlState: string) {
  return new Prisma.PrismaClientKnownRequestError("Raw query failed", {
    code: "P2010",
    clientVersion: "test",
    meta: { driverAdapterError: { cause: { originalCode: sqlState } } },
  });
}

// A stand-in for Prisma: the session lookup, the ownership lookup, and every
// raw query (the first one, the period, is where the zone is checked).
function fakePrisma(queryRaw: ReturnType<typeof vi.fn>): PrismaClient {
  return {
    user: { findUnique: vi.fn().mockResolvedValue({ id: USER_ID, email: "a@example.com", name: null, createdAt: new Date(), tokenVersion: 0 }) },
    link: { findFirst: vi.fn().mockResolvedValue({ id: LINK_ID, userId: USER_ID, shortCode: "spring", originalUrl: "https://spring.example/", expiresAt: null, createdAt: new Date() }) },
    $queryRaw: queryRaw,
  } as unknown as PrismaClient;
}

// The link report and the account report (A6) share the zone handling.
describe.each([
  ["/api/analytics/links/:id", `/api/analytics/links/${LINK_ID}`],
  ["/api/analytics", "/api/analytics"],
])("GET %s (fake Prisma)", (_route, path) => {
  let cookie: string;

  beforeEach(async () => {
    cookie = `${SESSION_COOKIE_NAME}=${await signSessionToken(TEST_AUTH, { userId: USER_ID, tokenVersion: 0 })}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const get = (queryRaw: ReturnType<typeof vi.fn>) =>
    request(createApp({ prisma: fakePrisma(queryRaw), auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: { record: () => {} } }))
      .get(`${path}?timeZone=Europe/Paris`)
      .set("Cookie", cookie);

  // Node and PostgreSQL ship their own zone lists, so a name can pass the
  // format check and still be refused by the database, whatever versions run.
  it("answers 400 when PostgreSQL refuses a zone Node accepted (22023)", async () => {
    const res = await get(vi.fn().mockRejectedValue(rawQueryError("22023")));

    expect(res.status).toBe(400);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ error: "Invalid query parameters", issues: [{ path: "timeZone", message: TIME_ZONE_RULE }] });
    expect(JSON.stringify(res.body)).not.toContain("Paris");
  });

  it("answers 500 for any other database error, such as the 5-second limit (57014)", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await get(vi.fn().mockRejectedValue(rawQueryError("57014")));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal server error" });
    expect(consoleError).toHaveBeenCalledTimes(1);
  });
});

// At most 2 reports run at once and 20 wait, counted across both endpoints and
// every user. A report "runs" from its first query, the period, which these
// tests hold open until they settle it.
describe("concurrent report limit (fake Prisma)", () => {
  const BUSY = { error: "Server is busy, please try again" };
  const OTHER_USER_ID = "00000000-0000-7000-8000-0000000000cc";
  const PERIOD = [{ from: "2026-01-01", to: "2026-01-30" }];
  const ACCOUNT_PATH = "/api/analytics";
  const LINK_PATH = `/api/analytics/links/${LINK_ID}`;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function heldReports() {
    const running: Array<{ resolve: (rows: unknown) => void; reject: (error: unknown) => void }> = [];
    let started = 0;
    const findUser = vi.fn(async ({ where }: { where: { id: string } }) => ({
      id: where.id, email: "a@example.com", name: null, createdAt: new Date(), tokenVersion: 0,
    }));
    // A link report sends four statements, an account report three.
    const transaction = vi.fn(async (statements: unknown[]): Promise<unknown[]> =>
      statements.length === 4
        ? [0, [{ inRange: 0, allTime: 0 }], [], []]
        : [0, [{ clicks: 0 }], [{ kind: "inRange", value: null, clicks: 0 }]],
    );
    const prisma = Object.assign(
      fakePrisma(
        vi.fn((sql: TemplateStringsArray) => {
          if (!sql.join("").includes("AS today")) return Promise.resolve([]);
          started += 1;
          return new Promise((resolve, reject) => running.push({ resolve, reject }));
        }),
      ),
      { user: { findUnique: findUser }, $executeRaw: vi.fn(), $transaction: transaction },
    );
    const app = createApp({ prisma: prisma as unknown as PrismaClient, auth: TEST_AUTH, links: TEST_LINKS, clickBuffer: { record: () => {} } });

    // Sends the request now and returns once it has passed the session check.
    async function send(path: string, userId = USER_ID) {
      const token = await signSessionToken(TEST_AUTH, { userId, tokenVersion: 0 });
      const before = findUser.mock.calls.length;
      const response = request(app).get(`${path}?timeZone=UTC`).set("Cookie", `${SESSION_COOKIE_NAME}=${token}`).then((res) => res);
      await vi.waitFor(() => expect(findUser.mock.calls.length).toBe(before + 1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { response };
    }

    return {
      send,
      transaction,
      findLink: prisma.link.findFirst,
      started: () => started,
      // Settles the oldest running report, once there is one.
      async settle(outcome: { rows: unknown } | { error: unknown } = { rows: PERIOD }) {
        await vi.waitFor(() => expect(running.length).toBeGreaterThan(0));
        const report = running.shift()!;
        if ("error" in outcome) report.reject(outcome.error);
        else report.resolve(outcome.rows);
      },
    };
  }

  it("runs 2 at once across both endpoints and all users; a third waits without querying", async () => {
    const reports = heldReports();
    const first = await reports.send(ACCOUNT_PATH);
    const second = await reports.send(LINK_PATH, OTHER_USER_ID);
    const third = await reports.send(LINK_PATH);

    expect(reports.started()).toBe(2);
    expect(reports.findLink).toHaveBeenCalledTimes(1); // the second report's; the third hasn't looked its link up
    expect(reports.transaction).not.toHaveBeenCalled();

    await reports.settle();
    expect((await first.response).status).toBe(200);
    await vi.waitFor(() => expect(reports.started()).toBe(3));

    await reports.settle();
    await reports.settle();
    expect((await second.response).status).toBe(200);
    expect((await third.response).status).toBe(200);
  });

  it("answers 503 with Retry-After once 20 are waiting, then serves everyone already accepted", async () => {
    const reports = heldReports();
    const accepted = [];
    for (let i = 0; i < 22; i += 1) accepted.push(await reports.send(i % 2 ? LINK_PATH : ACCOUNT_PATH));

    for (const path of [ACCOUNT_PATH, LINK_PATH]) {
      const refused = await (await reports.send(path, OTHER_USER_ID)).response;
      expect(refused.status).toBe(503);
      expect(refused.headers["retry-after"]).toBe("5");
      expect(refused.headers["cache-control"]).toBe("no-store");
      expect(refused.body).toEqual(BUSY);
    }
    expect(reports.started()).toBe(2);

    for (let i = 0; i < 22; i += 1) await reports.settle();
    const statuses = (await Promise.all(accepted.map((a) => a.response))).map((res) => res.status);
    expect(statuses).toEqual(Array(22).fill(200));
    expect(reports.started()).toBe(22);
  });

  // Each outcome runs 3 times, one more than there are slots: a leaked slot
  // would leave the third one waiting forever. Then the limit must still be 2.
  it.each([
    ["success", { rows: PERIOD }, 200],
    ["a refused time zone", { error: rawQueryError("22023") }, 400],
    ["a database error", { error: rawQueryError("57014") }, 500],
    ["an unexpected exception", { error: new TypeError("unexpected") }, 500],
    ["an exception thrown by our own code", { rows: [] }, 500], // no period row: a TypeError in periodOf
  ])("frees the slot after %s", async (_name, outcome, status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reports = heldReports();
    for (const path of [ACCOUNT_PATH, LINK_PATH, ACCOUNT_PATH]) {
      const { response } = await reports.send(path);
      await reports.settle(outcome);
      expect((await response).status).toBe(status);
    }

    const after = [await reports.send(ACCOUNT_PATH), await reports.send(ACCOUNT_PATH), await reports.send(ACCOUNT_PATH)];
    expect(reports.started()).toBe(5);
    for (const { response } of after) {
      await reports.settle();
      expect((await response).status).toBe(200);
    }
  });

  it("frees the slot after a missing link and a failed report transaction", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reports = heldReports();
    vi.mocked(reports.findLink).mockResolvedValue(null);
    for (let i = 0; i < 3; i += 1) expect((await (await reports.send(LINK_PATH)).response).status).toBe(404);

    reports.transaction.mockRejectedValue(new Error("transaction failed"));
    for (let i = 0; i < 3; i += 1) {
      const { response } = await reports.send(ACCOUNT_PATH);
      await reports.settle();
      expect((await response).status).toBe(500);
    }
  });
});

// The shared limiter itself, for failures a route can't produce.
describe("createConcurrencyLimit", () => {
  it("frees the slot when a task throws before returning a promise, and hands it to the waiter", async () => {
    const limit = createConcurrencyLimit(1, 1, () => new Error("busy"));
    const failing = limit(() => {
      throw new TypeError("synchronous");
    });
    const waiting = limit(async () => "ran");

    await expect(failing).rejects.toThrow("synchronous");
    await expect(waiting).resolves.toBe("ran");
    await expect(limit(async () => "again")).resolves.toBe("again");
  });

  it("gives no slot back for a rejected task, and starts waiting tasks in order", async () => {
    const limit = createConcurrencyLimit(1, 2, () => new Error("busy"));
    const started: number[] = [];
    let finishFirst = () => {};
    const first = limit(() => new Promise<void>((resolve) => (finishFirst = resolve)));
    const waiting = [1, 2].map((n) => limit(async () => void started.push(n)));

    await expect(limit(async () => void started.push(3))).rejects.toThrow("busy");
    expect(started).toEqual([]);

    finishFirst();
    await Promise.all([first, ...waiting]);
    expect(started).toEqual([1, 2]);
  });
});
