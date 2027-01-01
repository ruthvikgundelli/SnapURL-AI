import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../config/env.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { createClickBuffer, type ClickBufferOptions, type ClickEvent } from "./click-buffer.js";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Recognisable event contents, so tests can check they never reach a log line.
const SECRET_UA = "UA-SECRET-TEST";
const SECRET_REFERRER = "https://secret-referrer.example";

type BufferedClick = ClickEvent & { id: string };
interface CreateManyArgs {
  data: BufferedClick[];
  skipDuplicates?: boolean;
}

function click(linkId = "link-1"): ClickEvent {
  return { linkId, clickedAt: new Date(0), referrer: SECRET_REFERRER, userAgent: SECRET_UA, country: null };
}

// What PostgreSQL's foreign key raises through a raw Prisma query (observed: P2010 with
// this cause). insertClicks reports it as P2003; redirect.int.test.ts checks the real one.
const FK_MESSAGE = "Foreign key constraint violated";
const fkViolation = () =>
  new Prisma.PrismaClientKnownRequestError(FK_MESSAGE, {
    code: "P2010",
    clientVersion: "test",
    meta: { driverAdapterError: { cause: { kind: "ForeignKeyConstraintViolation" } } },
  });
const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Lets pending promise callbacks run, without moving the fake clock.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// Turns the raw insert's six column arrays back into rows, in createMany's argument shape.
function toCreateManyArgs(sql: TemplateStringsArray, columns: unknown[][]): CreateManyArgs {
  const [ids, linkIds, clickedAts, referrers, userAgents, countries] = columns as [
    string[], string[], Date[], (string | null)[], (string | null)[], (string | null)[],
  ];
  const data = ids.map((id, i) => ({
    id,
    linkId: linkIds[i]!,
    clickedAt: clickedAts[i]!,
    referrer: referrers[i]!,
    userAgent: userAgents[i]!,
    country: countries[i]!,
  }));
  return { data, skipDuplicates: sql.join("?").includes("ON CONFLICT DO NOTHING") };
}

// A buffer over a fake insert, recorded as createMany calls. "manual": every call waits until the test
// settles it through `pending`. "auto": every call succeeds at once.
function setup(options: Partial<Omit<ClickBufferOptions, "prisma" | "log">> = {}, respond: "manual" | "auto" = "manual") {
  const pending: Array<Deferred<{ count: number }>> = [];
  let active = 0;
  let maxActive = 0;
  const createMany = vi.fn((args: CreateManyArgs) => {
    active++;
    maxActive = Math.max(maxActive, active);
    const call = deferred<{ count: number }>();
    pending.push(call);
    if (respond === "auto") call.resolve({ count: args.data.length });
    return call.promise.finally(() => {
      active--;
    });
  });
  const executeRaw = async (sql: TemplateStringsArray, ...columns: unknown[][]) =>
    (await createMany(toCreateManyArgs(sql, columns))).count;
  // The links that still exist; the link lookup answers from this set.
  const links = new Set(["link-1"]);
  const findMany = vi.fn(async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.filter((id) => links.has(id)).map((id) => ({ id })),
  );
  let next = 0;
  const log = vi.fn();
  const buffer = createClickBuffer({
    prisma: { $executeRaw: executeRaw, link: { findMany } } as unknown as PrismaClient,
    maxHeld: 100,
    flushIntervalMs: 1000,
    maxBatch: 100,
    maxAttempts: 3,
    log,
    newId: () => `id-${++next}`,
    ...options,
  });
  const callArgs = (index: number): CreateManyArgs => createMany.mock.calls[index]![0];
  const idsOf = (index: number): string[] => callArgs(index).data.map((event) => event.id);
  const allIds = (): string[] => createMany.mock.calls.flatMap(([args]) => args.data.map((event) => event.id));
  const logLines = (): string[] => log.mock.calls.map(([line]) => String(line));
  return { buffer, createMany, findMany, links, pending, log, callArgs, idsOf, allIds, logLines, maxActive: () => maxActive };
}

function recordMany(buffer: { record(event: ClickEvent): void }, count: number): void {
  for (let i = 0; i < count; i++) buffer.record(click());
}

// Approximates the analytics benchmark run (A8 part 2, R3) that dropped 1,556 clicks.
// Rates and write cycles are averages inferred from its stored rows, plus the dropped
// clicks. It drops somewhat more than the real run did, so it is not an exact replay.
const R3_HELD_AT_START = 1_264;
const R3_PHASES = [
  { name: "slowdown", ms: 1_900, clicksPer10Ms: 99, writeMs: 98 },
  { name: "buffer full", ms: 1_700, clicksPer10Ms: 91, writeMs: 59 },
  { name: "recovery", ms: 2_300, clicksPer10Ms: 74, writeMs: 44 },
];

// Replays R3 on the fake clock against a given capacity; everything else uses the server's defaults.
async function replayR3(capacity?: number) {
  const env = parseEnv({ DATABASE_URL: "postgresql://u:p@localhost:5432/x", JWT_SECRET: "test-only-".repeat(5) });
  const { buffer, createMany, allIds } = setup({
    maxHeld: capacity ?? env.CLICK_BUFFER_MAX,
    maxBatch: env.CLICK_FLUSH_MAX_BATCH,
    flushIntervalMs: env.CLICK_FLUSH_INTERVAL_MS,
    maxAttempts: env.CLICK_FLUSH_MAX_ATTEMPTS,
  });
  let writeMs = R3_PHASES[0]!.writeMs;
  createMany.mockImplementation(
    ({ data }) => new Promise((resolve) => setTimeout(() => resolve({ count: data.length }), writeMs)),
  );
  buffer.start();
  recordMany(buffer, R3_HELD_AT_START);
  let sent = R3_HELD_AT_START;
  for (const phase of R3_PHASES) {
    writeMs = phase.writeMs;
    for (let elapsed = 0; elapsed < phase.ms; elapsed += 10) {
      recordMany(buffer, phase.clicksPer10Ms);
      sent += phase.clicksPer10Ms;
      await vi.advanceTimersByTimeAsync(10);
    }
  }
  await vi.advanceTimersByTimeAsync(5_000); // arrivals stop; the backlog is written
  await buffer.drain(Date.now()); // stops the timer
  return { stats: buffer.stats(), sent, ids: allIds() };
}

const ZERO_STATS = {
  written: 0,
  droppedFull: 0,
  droppedAfterRetries: 0,
  droppedOnShutdown: 0,
  droppedMissingLink: 0,
  held: 0,
};

describe("createClickBuffer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("capacity", () => {
    it("drops new events once maxHeld is reached, without writing", () => {
      const { buffer, createMany } = setup({ maxHeld: 10, maxBatch: 100 });

      recordMany(buffer, 15);

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedFull: 5, held: 10 });
      expect(createMany).not.toHaveBeenCalled();
    });

    it("counts in-flight and retrying events toward capacity", async () => {
      const { buffer, createMany, pending } = setup({ maxHeld: 10, maxBatch: 4 });

      recordMany(buffer, 4); // batch A goes in flight
      recordMany(buffer, 6);
      expect(buffer.stats().held).toBe(10);
      buffer.record(click());
      expect(buffer.stats()).toMatchObject({ droppedFull: 1, held: 10 });

      pending[0]!.reject(new Error("db down")); // A moves to the retry slot
      await settle();
      expect(buffer.stats().held).toBe(10);
      buffer.record(click());
      expect(buffer.stats()).toMatchObject({ droppedFull: 2, held: 10 });
      expect(createMany).toHaveBeenCalledTimes(1);
    });

    it("drops clicks in the R3 write slowdown when only 10,000 fit", async () => {
      const { stats, sent } = await replayR3(10_000);

      expect(stats.droppedFull).toBeGreaterThan(0);
      expect(stats).toEqual({ ...ZERO_STATS, droppedFull: stats.droppedFull, written: sent - stats.droppedFull });
    });

    it("writes every click once through the R3 write slowdown at the default capacity", async () => {
      const { stats, sent, ids } = await replayR3();

      expect(stats).toEqual({ ...ZERO_STATS, written: sent });
      expect(ids).toHaveLength(sent);
      expect(new Set(ids).size).toBe(sent);
    });
  });

  describe("retries", () => {
    it("retries a failed batch with the same ids and contents", async () => {
      const { buffer, pending, callArgs, idsOf } = setup();
      recordMany(buffer, 3);

      for (let attempt = 0; attempt < 3; attempt++) {
        const flushing = buffer.flush();
        if (attempt < 2) pending[attempt]!.reject(new Error("db down"));
        else pending[attempt]!.resolve({ count: 3 });
        await flushing;
      }

      expect(idsOf(0)).toEqual(["id-1", "id-2", "id-3"]);
      expect(callArgs(1).data).toEqual(callArgs(0).data);
      expect(callArgs(2).data).toEqual(callArgs(0).data);
      expect([0, 1, 2].every((call) => callArgs(call).skipDuplicates === true)).toBe(true);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 3 });
    });

    it("drops a batch after maxAttempts failures and logs counts only", async () => {
      const { buffer, createMany, pending, logLines } = setup({ maxAttempts: 3 });
      recordMany(buffer, 3);

      for (let attempt = 0; attempt < 3; attempt++) {
        const flushing = buffer.flush();
        pending[attempt]!.reject(new Error("db down"));
        await flushing;
      }
      await buffer.flush();

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedAfterRetries: 3 });
      expect(createMany).toHaveBeenCalledTimes(3);
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).toContain("3");
      for (const secret of [SECRET_UA, SECRET_REFERRER, "link-1", "db down"]) {
        expect(logLines()[0]).not.toContain(secret);
      }
    });

    it("counts a batch once when the retry after a lost acknowledgement inserts nothing", async () => {
      const { buffer, pending, idsOf } = setup();
      recordMany(buffer, 2);

      const first = buffer.flush();
      pending[0]!.reject(new Error("connection lost")); // the rows were saved, the reply was lost
      await first;
      const retry = buffer.flush();
      pending[1]!.resolve({ count: 0 }); // skipDuplicates skipped both rows
      await retry;

      expect(idsOf(1)).toEqual(idsOf(0));
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 2 });
    });

    it("always writes every field and skips duplicates", async () => {
      const { buffer, createMany } = setup({}, "auto");
      buffer.record(click());

      await buffer.flush();

      expect(createMany).toHaveBeenCalledWith({ data: [{ ...click(), id: "id-1" }], skipDuplicates: true });
    });
  });

  describe("concurrency", () => {
    it("joins concurrent flushes and never sends an id twice", async () => {
      const { buffer, createMany, pending, allIds, callArgs, maxActive } = setup({ maxBatch: 4 });
      recordMany(buffer, 10); // the 4th record starts the first write

      const flushes = [buffer.flush(), buffer.flush(), buffer.flush()];
      expect(flushes[1]).toBe(flushes[0]);
      expect(flushes[2]).toBe(flushes[0]);
      expect(createMany).toHaveBeenCalledTimes(1);

      pending[0]!.resolve({ count: 4 });
      await settle(); // follow-up: 6 queued >= maxBatch
      pending[1]!.resolve({ count: 4 });
      await settle();
      const last = buffer.flush();
      pending[2]!.resolve({ count: 2 });
      await last;

      expect(createMany).toHaveBeenCalledTimes(3);
      expect(maxActive()).toBe(1);
      expect(allIds()).toHaveLength(10);
      expect(new Set(allIds()).size).toBe(10);
      expect([0, 1, 2].every((call) => callArgs(call).skipDuplicates === true)).toBe(true);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 10 });
    });
  });

  describe("triggers", () => {
    it("flushes on the timer", async () => {
      const { buffer, createMany, idsOf } = setup({ maxBatch: 100 }, "auto");
      buffer.start();
      recordMany(buffer, 3);

      await vi.advanceTimersByTimeAsync(999);
      expect(createMany).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(createMany).toHaveBeenCalledTimes(1);
      expect(idsOf(0)).toEqual(["id-1", "id-2", "id-3"]);
    });

    it("starts only one interval when start() is called twice", () => {
      const { buffer } = setup();

      buffer.start();
      buffer.start();

      expect(vi.getTimerCount()).toBe(1);
    });

    it("flushes as soon as the queue reaches maxBatch, without a timer", () => {
      const { buffer, createMany, idsOf } = setup({ maxBatch: 3 });

      recordMany(buffer, 3);

      expect(createMany).toHaveBeenCalledTimes(1);
      expect(idsOf(0)).toEqual(["id-1", "id-2", "id-3"]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("uses uuidv7 ids by default", () => {
      const { buffer, idsOf } = setup({ maxBatch: 1, newId: undefined }, "auto");

      buffer.record(click());

      expect(idsOf(0)[0]).toMatch(UUIDV7);
    });
  });

  describe("follow-up flushes", () => {
    it("writes the next full batch when the current write succeeds, without a timer", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 3 });
      recordMany(buffer, 3);
      recordMany(buffer, 3); // reaches maxBatch while the first write is in flight
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);

      pending[0]!.resolve({ count: 3 });
      await settle();

      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-4", "id-5", "id-6"]);
    });

    it("drains a backlog of full batches one write at a time", async () => {
      const { buffer, createMany, pending, allIds, maxActive } = setup({ maxBatch: 3 });
      recordMany(buffer, 9);

      for (let call = 0; call < 3; call++) {
        expect(createMany).toHaveBeenCalledTimes(call + 1);
        pending[call]!.resolve({ count: 3 });
        await settle();
      }

      expect(createMany).toHaveBeenCalledTimes(3);
      expect(maxActive()).toBe(1);
      expect(new Set(allIds()).size).toBe(9);
      expect(allIds()).toHaveLength(9);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 9 });
    });

    it("leaves a partial batch for the timer", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 3 });
      recordMany(buffer, 3);
      recordMany(buffer, 2);

      pending[0]!.resolve({ count: 3 });
      await settle();
      expect(createMany).toHaveBeenCalledTimes(1);

      buffer.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-4", "id-5"]);
    });

    it("waits for the next tick after a failure, then retries before new events", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 3 });
      buffer.start();
      recordMany(buffer, 6);

      pending[0]!.reject(new Error("db down"));
      await settle();
      expect(createMany).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-1", "id-2", "id-3"]);

      pending[1]!.resolve({ count: 3 });
      await settle();
      expect(createMany).toHaveBeenCalledTimes(3);
      expect(idsOf(2)).toEqual(["id-4", "id-5", "id-6"]);
    });

    it("waits for the next tick after a batch is dropped", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 3, maxAttempts: 1 });
      recordMany(buffer, 6);

      pending[0]!.reject(new Error("db down"));
      await settle();
      expect(buffer.stats().droppedAfterRetries).toBe(3);
      expect(createMany).toHaveBeenCalledTimes(1);

      buffer.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-4", "id-5", "id-6"]);
    });

    it("never lets record() retry a failed batch before the next tick", async () => {
      const { buffer, createMany, pending, idsOf, allIds, callArgs } = setup({ maxBatch: 3 });
      buffer.start();
      recordMany(buffer, 3); // batch A (ids 1–3) in flight
      recordMany(buffer, 3); // queue full; the flush only joins

      pending[0]!.reject(new Error("db down")); // A moves to the retry slot
      await settle();
      expect(createMany).toHaveBeenCalledTimes(1);

      buffer.record(click()); // queue 4 >= maxBatch, but A is waiting to retry
      await settle();
      expect(createMany).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-1", "id-2", "id-3"]);

      pending[1]!.resolve({ count: 3 });
      await settle();
      expect(createMany).toHaveBeenCalledTimes(3);
      expect(idsOf(2)).toEqual(["id-4", "id-5", "id-6"]);

      pending[2]!.resolve({ count: 3 });
      await settle();
      expect(createMany).toHaveBeenCalledTimes(3); // id-7 alone is below maxBatch

      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(4);
      expect(idsOf(3)).toEqual(["id-7"]);

      // A appears twice (its failed try and its retry); every other id once.
      expect(allIds().filter((id) => id === "id-1")).toHaveLength(2);
      expect(new Set(allIds()).size).toBe(7);
      expect([0, 1, 2, 3].every((call) => callArgs(call).skipDuplicates === true)).toBe(true);
    });
  });

  describe("drain", () => {
    it("writes everything before the deadline and stops the timer", async () => {
      const { buffer } = setup({ maxBatch: 3 }, "auto");
      buffer.start();
      recordMany(buffer, 7);

      await buffer.drain(Date.now() + 1000);

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 7 });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("retries a failed batch at once during drain, without waiting for the interval", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 3 });
      buffer.start();
      recordMany(buffer, 3);
      pending[0]!.reject(new Error("db down")); // the batch moves to the retry slot
      await settle();
      expect(createMany).toHaveBeenCalledTimes(1);

      const startedAt = Date.now();
      const draining = buffer.drain(startedAt + 5000);
      await settle(); // no fake-clock advance

      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-1", "id-2", "id-3"]);
      pending[1]!.resolve({ count: 3 });
      await draining;

      expect(Date.now()).toBe(startedAt);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 3 });
    });

    it("stops retrying at maxAttempts during drain, before the deadline", async () => {
      const { buffer, createMany, pending, logLines } = setup({ maxBatch: 3, maxAttempts: 3 });
      recordMany(buffer, 3);
      pending[0]!.reject(new Error("db down")); // failed try 1
      await settle();

      const startedAt = Date.now();
      const draining = buffer.drain(startedAt + 5000);
      await settle();
      expect(createMany).toHaveBeenCalledTimes(2);
      pending[1]!.reject(new Error("db down")); // failed try 2
      await settle();
      expect(createMany).toHaveBeenCalledTimes(3);
      pending[2]!.reject(new Error("db down")); // failed try 3: dropped
      await draining;

      expect(createMany).toHaveBeenCalledTimes(3);
      expect(Date.now()).toBe(startedAt); // finished without reaching the deadline
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedAfterRetries: 3 });
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).not.toContain("potentially lost");
    });

    it("counts a write still in flight at the deadline as potentially lost", async () => {
      const { buffer, createMany, logLines } = setup({ maxBatch: 3 });
      recordMany(buffer, 5); // 3 in flight (never settles), 2 queued

      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 5 });
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).toContain("5");
      expect(logLines()[0]).toContain("potentially lost");
      expect(logLines()[0]).not.toContain(SECRET_UA);
    });

    it("leaves the counters unchanged when an abandoned write later succeeds", async () => {
      const { buffer, createMany, pending, logLines } = setup({ maxBatch: 3 });
      recordMany(buffer, 5);
      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;

      pending[0]!.resolve({ count: 3 });
      await settle();

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 5 });
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(logLines()).toHaveLength(2);
    });

    it("leaves the counters unchanged when an abandoned write later fails", async () => {
      const { buffer, createMany, pending, logLines } = setup({ maxBatch: 3 });
      recordMany(buffer, 5);
      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;

      pending[0]!.reject(new Error("db down")); // Vitest fails the run if this goes unhandled
      await settle();

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 5 });
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(logLines()).toHaveLength(2);
      expect(logLines()[1]).not.toContain("db down");
    });

    it("counts a retrying batch and queued events when the deadline has already passed", async () => {
      const { buffer, createMany, pending } = setup({ maxBatch: 3 });
      recordMany(buffer, 3);
      pending[0]!.reject(new Error("db down"));
      await settle(); // 3 retrying
      recordMany(buffer, 2); // 2 queued

      await buffer.drain(Date.now());

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 5 });
      expect(createMany).toHaveBeenCalledTimes(1);
    });

    it("counts a write that settles just before the deadline as written", async () => {
      const { buffer, pending } = setup({ maxBatch: 3 });
      recordMany(buffer, 3);
      setTimeout(() => pending[0]!.resolve({ count: 3 }), 50);

      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 3 });
    });

    it("counts record() after close as dropped on shutdown and writes nothing more", async () => {
      const { buffer, createMany } = setup({}, "auto");
      buffer.record(click());
      await buffer.drain(Date.now() + 100);

      buffer.record(click());
      await buffer.flush();

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 1, droppedOnShutdown: 1 });
      expect(createMany).toHaveBeenCalledTimes(1);
    });

    it("resolves flush() after close at once, without joining the abandoned write", async () => {
      const { buffer, createMany } = setup({ maxBatch: 3 });
      recordMany(buffer, 3); // never settles
      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;

      let resolved = false;
      void buffer.flush().then(() => {
        resolved = true;
      });
      await Promise.resolve();

      expect(resolved).toBe(true);
      expect(createMany).toHaveBeenCalledTimes(1);
    });
  });

  // A link deleted while its click is buffered makes the whole insert fail with
  // P2003. Only that link's clicks are dropped; the rest keep their ids.
  describe("deleted links", () => {
    function expectCountsOnly(line: string): void {
      for (const secret of [SECRET_UA, SECRET_REFERRER, FK_MESSAGE, "link-1", "link-2", "link-gone"]) {
        expect(line).not.toContain(secret);
      }
    }

    it("drops only the clicks of deleted links and retries the rest with the same ids", async () => {
      const { buffer, createMany, findMany, links, pending, callArgs, idsOf, logLines } = setup({ maxBatch: 5 });
      links.add("link-2");
      buffer.start();
      for (const linkId of ["link-1", "link-gone", "link-2", "link-gone", "link-1"]) buffer.record(click(linkId));

      pending[0]!.reject(fkViolation());
      await settle();

      expect(findMany).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledWith({ where: { id: { in: ["link-1", "link-gone", "link-2"] } }, select: { id: true } });
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedMissingLink: 2, held: 3 });
      expect(createMany).toHaveBeenCalledTimes(1); // the rest waits for the next tick

      await vi.advanceTimersByTimeAsync(1000);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(idsOf(1)).toEqual(["id-1", "id-3", "id-5"]);
      const first = callArgs(0).data;
      expect(callArgs(1).data).toEqual([first[0], first[2], first[4]]);
      expect(callArgs(1).skipDuplicates).toBe(true);

      pending[1]!.resolve({ count: 3 });
      await settle();
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, written: 3, droppedMissingLink: 2 });
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).toContain("2");
      expect(logLines()[0]).toContain("PrismaClientKnownRequestError: P2003");
      expectCountsOnly(logLines()[0]!);
    });

    it("drops a batch whose links were all deleted, without a retry", async () => {
      const { buffer, createMany, findMany, pending, logLines } = setup({ maxBatch: 3 });
      buffer.start();
      for (let i = 0; i < 3; i++) buffer.record(click("link-gone"));

      pending[0]!.reject(fkViolation());
      await settle();
      await vi.advanceTimersByTimeAsync(1000);

      expect(findMany).toHaveBeenCalledTimes(1);
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedMissingLink: 3 });
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).toContain("3");
      expectCountsOnly(logLines()[0]!);
    });

    it("keeps the normal retry and attempt count when every link still exists", async () => {
      const { buffer, createMany, findMany, pending, idsOf } = setup({ maxBatch: 3, maxAttempts: 2 });
      buffer.start();
      recordMany(buffer, 3);

      pending[0]!.reject(fkViolation());
      await settle();
      expect(findMany).toHaveBeenCalledTimes(1);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, held: 3 });

      await vi.advanceTimersByTimeAsync(1000);
      expect(idsOf(1)).toEqual(["id-1", "id-2", "id-3"]);
      pending[1]!.reject(fkViolation()); // the 2nd failed try reaches maxAttempts
      await settle();

      expect(findMany).toHaveBeenCalledTimes(2);
      expect(createMany).toHaveBeenCalledTimes(2);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedAfterRetries: 3 });
    });

    it("does not look up links for other database errors", async () => {
      const { buffer, findMany, pending } = setup({ maxBatch: 3 });
      recordMany(buffer, 3);
      pending[0]!.reject(new Error("db down"));
      await settle();

      const retry = buffer.flush();
      pending[1]!.reject(uniqueViolation());
      await retry;

      expect(findMany).not.toHaveBeenCalled();
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, held: 3 });
    });

    it("does not spend an attempt on filtering; the rest still stops at maxAttempts", async () => {
      const { buffer, createMany, pending, idsOf } = setup({ maxBatch: 4, maxAttempts: 2 });
      for (const linkId of ["link-1", "link-gone", "link-1", "link-gone"]) buffer.record(click(linkId));

      pending[0]!.reject(new Error("db down")); // failed try 1 of 2
      await settle();
      let flushing = buffer.flush();
      pending[1]!.reject(fkViolation()); // filtered: 2 dropped, still 1 failed try
      await flushing;
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedMissingLink: 2, held: 2 });

      flushing = buffer.flush();
      expect(idsOf(2)).toEqual(["id-1", "id-3"]);
      pending[2]!.reject(new Error("db down")); // failed try 2 of 2: dropped
      await flushing;
      await buffer.flush();

      expect(createMany).toHaveBeenCalledTimes(3);
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedMissingLink: 2, droppedAfterRetries: 2 });
    });

    it("falls back to the normal retry when the link lookup fails", async () => {
      const { buffer, findMany, pending, idsOf, logLines } = setup({ maxBatch: 3, maxAttempts: 2 });
      findMany.mockRejectedValueOnce(new Error("lookup down"));
      for (const linkId of ["link-1", "link-gone", "link-1"]) buffer.record(click(linkId));

      pending[0]!.reject(fkViolation()); // failed try 1 of 2; the lookup fails too
      await settle();
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, held: 3 });

      const flushing = buffer.flush();
      expect(idsOf(1)).toEqual(["id-1", "id-2", "id-3"]);
      pending[1]!.reject(new Error("db down")); // failed try 2 of 2: dropped
      await flushing;

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedAfterRetries: 3 });
      expect(logLines()).toHaveLength(1);
      expect(logLines()[0]).not.toContain("lookup down");
    });

    it("counts the batch once on shutdown when the deadline passes during the link lookup", async () => {
      const { buffer, createMany, findMany, pending, logLines } = setup({ maxBatch: 3 });
      const lookup = deferred<Array<{ id: string }>>();
      findMany.mockReturnValueOnce(lookup.promise);
      for (const linkId of ["link-1", "link-gone", "link-1"]) buffer.record(click(linkId));
      pending[0]!.reject(fkViolation());
      await settle(); // the lookup is pending; the batch is still in flight

      const draining = buffer.drain(Date.now() + 100);
      await vi.advanceTimersByTimeAsync(100);
      await draining;
      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 3 });

      lookup.resolve([{ id: "link-1" }]);
      await settle();

      expect(buffer.stats()).toEqual({ ...ZERO_STATS, droppedOnShutdown: 3 });
      expect(createMany).toHaveBeenCalledTimes(1);
      expect(logLines()).toHaveLength(2);
      expectCountsOnly(logLines()[1]!);
    });
  });

  describe("id generation", () => {
    it("lets a newId() failure propagate and accepts nothing", () => {
      const { buffer, createMany } = setup({
        newId: () => {
          throw new Error("id failure");
        },
      });

      expect(() => buffer.record(click())).toThrow("id failure");
      expect(buffer.stats()).toEqual(ZERO_STATS);
      expect(createMany).not.toHaveBeenCalled();
    });
  });
});
