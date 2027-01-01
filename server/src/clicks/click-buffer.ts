import { describeError } from "../errors/describe-error.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { uuidv7 } from "../lib/uuidv7.js";

// A bounded in-memory click buffer (Milestone 3, M5). The redirect records a
// click synchronously; batches are inserted in the background with one raw
// INSERT that skips duplicate ids (insertClicks).
//
// - Capacity: an event counts from acceptance until it is written or dropped
//   (queued, waiting to retry, or in the write in flight). Over maxHeld, the
//   new event is dropped and counted.
// - One write at a time. A batch leaves the queue (or the retry slot)
//   synchronously, before the insert is awaited, so no two writes share an id.
// - A failed batch is retried as the same batch with the same ids, on the next
//   timer tick (or at once while draining), up to maxAttempts, then dropped.
// - A link deleted while its clicks wait fails the whole insert (P2003). Its
//   clicks are dropped and counted; the rest are retried without spending an
//   attempt.
// - drain(deadline): writes what it can before the deadline; everything still
//   held then counts once as droppedOnShutdown and is logged as potentially
//   lost. A write that settles later only logs; it never changes a counter.
// Log lines hold counts and error labels only, never click contents.

export interface ClickEvent {
  linkId: string;
  clickedAt: Date;
  referrer: string | null;
  userAgent: string | null;
  country: string | null;
}

export type BufferedClick = ClickEvent & { id: string };

export interface ClickBufferStats {
  written: number;
  droppedFull: number;
  droppedAfterRetries: number;
  droppedOnShutdown: number;
  droppedMissingLink: number;
  held: number;
}

export interface ClickBufferOptions {
  prisma: PrismaClient;
  maxHeld: number;
  flushIntervalMs: number;
  maxBatch: number;
  maxAttempts: number; // failed tries per batch, including the first; dropping deleted links' clicks is not one
  log: (line: string) => void;
  newId?: () => string;
}

export interface ClickBuffer {
  start(): void;
  record(event: ClickEvent): void;
  flush(): Promise<void>;
  drain(deadline: number): Promise<void>;
  stats(): ClickBufferStats;
}

type Outcome = "idle" | "written" | "retrying" | "dropped" | "abandoned";
interface Batch {
  batch: BufferedClick[];
  attempts: number; // failed tries so far
}
interface InFlight extends Batch {
  abandoned: boolean;
}

// A foreign-key violation: a click's link was deleted before the insert.
const isMissingLinkError = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003";

// Same result as click.createMany({ data: batch, skipDuplicates: true }), returning the
// number of rows inserted. Raw SQL because createMany blocks the event loop for about
// 20 ms per 500 clicks. Every value is a bound parameter: one array per column.
export async function insertClicks(prisma: PrismaClient, batch: BufferedClick[]): Promise<number> {
  try {
    return await prisma.$executeRaw`
      INSERT INTO clicks (id, link_id, clicked_at, referrer, user_agent, country)
      SELECT * FROM unnest(
        ${batch.map((click) => click.id)}::uuid[],
        ${batch.map((click) => click.linkId)}::uuid[],
        ${batch.map((click) => click.clickedAt)}::timestamptz[],
        ${batch.map((click) => click.referrer)}::text[],
        ${batch.map((click) => click.userAgent)}::text[],
        ${batch.map((click) => click.country)}::text[]
      )
      ON CONFLICT DO NOTHING`;
  } catch (error) {
    throw asMissingLinkError(error);
  }
}

// Raw queries report every database error as P2010. A foreign-key violation is turned
// back into the P2003 that createMany raised; any other error is returned unchanged.
function asMissingLinkError(error: unknown): unknown {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return error;
  const adapterError = error.meta?.driverAdapterError as { cause?: { kind?: string } } | undefined;
  if (adapterError?.cause?.kind !== "ForeignKeyConstraintViolation") return error;
  const { message, clientVersion, meta } = error;
  return new Prisma.PrismaClientKnownRequestError(message, { code: "P2003", clientVersion, meta });
}

export function createClickBuffer(options: ClickBufferOptions): ClickBuffer {
  const { prisma, maxHeld, flushIntervalMs, maxBatch, maxAttempts, log, newId = uuidv7 } = options;
  let queue: BufferedClick[] = [];
  let retry: Batch | null = null;
  let inFlight: InFlight | null = null;
  let closed = false;
  let flushPromise: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const counts = { written: 0, droppedFull: 0, droppedAfterRetries: 0, droppedOnShutdown: 0, droppedMissingLink: 0 };

  const held = () => queue.length + (retry?.batch.length ?? 0) + (inFlight?.batch.length ?? 0);

  // Never throws for a full or closed buffer, nor for database errors (the
  // flush is asynchronous and never rejects). A newId() failure propagates:
  // the event is not accepted.
  function record(event: ClickEvent): void {
    if (closed) {
      counts.droppedOnShutdown++;
      return;
    }
    if (held() + 1 > maxHeld) {
      counts.droppedFull++;
      return;
    }
    const id = newId();
    queue.push({ ...event, id });
    // A batch waiting to retry keeps its back-off: only the timer or drain retries it.
    if (retry === null && queue.length >= maxBatch) void flush();
  }

  // One batch per flush; a flush requested while one runs joins it. After a
  // successful write, one follow-up flush starts if a full batch is waiting.
  function flush(): Promise<void> {
    if (closed) return Promise.resolve();
    if (flushPromise) return flushPromise;
    const running = writeOneBatch().then((outcome) => {
      flushPromise = null;
      if (outcome === "written" && !closed && queue.length >= maxBatch) void flush();
    });
    flushPromise = running;
    return running;
  }

  async function writeOneBatch(): Promise<Outcome> {
    if (closed) return "idle";
    const next = retry ?? (queue.length > 0 ? { batch: queue.splice(0, maxBatch), attempts: 0 } : null);
    if (next === null) return "idle";
    retry = null;
    const current: InFlight = { ...next, abandoned: false };
    inFlight = current;
    try {
      await insertClicks(prisma, current.batch);
      return onWritten(current);
    } catch (error) {
      // Awaited here so the batch stays in flight (and held) during a link lookup.
      return await onFailed(current, error);
    } finally {
      if (inFlight === current) inFlight = null;
    }
  }

  function onWritten(current: InFlight): Outcome {
    if (current.abandoned) {
      log("Click buffer: a write abandoned at the shutdown deadline later succeeded; counters unchanged");
      return "abandoned";
    }
    // The batch length, not the insert count: after a lost acknowledgement the
    // retry inserts 0 rows (duplicates are skipped), yet the events were written.
    counts.written += current.batch.length;
    return "written";
  }

  async function onFailed(current: InFlight, error: unknown): Promise<Outcome> {
    // Only a foreign-key error triggers the lookup; null means it was not done or failed.
    const existing = isMissingLinkError(error) && !current.abandoned ? await existingLinkIds(current.batch) : null;
    if (current.abandoned) {
      log(`Click buffer: a write abandoned at the shutdown deadline later failed (${describeError(error)}); counters unchanged`);
      return "abandoned";
    }
    if (existing !== null) {
      const kept = current.batch.filter((click) => existing.has(click.linkId));
      const missing = current.batch.length - kept.length;
      if (missing > 0) return dropMissingLinks(current, kept, missing, error);
    }
    const attempts = current.attempts + 1;
    if (attempts >= maxAttempts) {
      counts.droppedAfterRetries += current.batch.length;
      log(`Click buffer: dropped ${current.batch.length} clicks after ${maxAttempts} failed attempts (${describeError(error)})`);
      return "dropped";
    }
    retry = { batch: current.batch, attempts };
    return "retrying";
  }

  // The batch's links that still exist, or null if the lookup fails (then the
  // batch takes the normal retry path).
  async function existingLinkIds(batch: BufferedClick[]): Promise<Set<string> | null> {
    const ids = [...new Set(batch.map((click) => click.linkId))];
    try {
      const rows = await prisma.link.findMany({ where: { id: { in: ids } }, select: { id: true } });
      return new Set(rows.map((row) => row.id));
    } catch {
      return null;
    }
  }

  // Drops the clicks of deleted links. The rest keep their ids and their attempt
  // count (the failure came from the dropped clicks) and wait for the next retry.
  function dropMissingLinks(current: InFlight, kept: BufferedClick[], missing: number, error: unknown): Outcome {
    counts.droppedMissingLink += missing;
    log(`Click buffer: dropped ${missing} clicks for deleted links (${describeError(error)})`);
    if (kept.length === 0) return "dropped";
    retry = { batch: kept, attempts: current.attempts };
    return "retrying";
  }

  function start(): void {
    if (timer !== null || closed) return;
    timer = setInterval(() => void flush(), flushIntervalMs);
    timer.unref();
  }

  // `deadline` is an absolute time in epoch milliseconds.
  async function drain(deadline: number): Promise<void> {
    if (timer !== null) clearInterval(timer);
    timer = null;
    if (closed) return;
    while (held() > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || (await flushOrTimeout(remaining)) === "timeout") break;
    }
    closeAtDeadline();
  }

  async function flushOrTimeout(ms: number): Promise<"flushed" | "timeout"> {
    let timeout: NodeJS.Timeout | undefined;
    const expired = new Promise<"timeout">((resolve) => {
      timeout = setTimeout(() => resolve("timeout"), ms);
    });
    try {
      return await Promise.race([flush().then(() => "flushed" as const), expired]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function closeAtDeadline(): void {
    const lost = held();
    if (lost > 0) {
      counts.droppedOnShutdown += lost;
      log(
        `Click buffer: ${lost} clicks potentially lost at the shutdown deadline ` +
          `(queued ${queue.length}, retrying ${retry?.batch.length ?? 0}, in flight ${inFlight?.batch.length ?? 0})`,
      );
    }
    queue = [];
    retry = null;
    if (inFlight !== null) inFlight.abandoned = true;
    inFlight = null;
    closed = true;
  }

  return { start, record, flush, drain, stats: () => ({ ...counts, held: held() }) };
}
