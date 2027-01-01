import { randomBytes } from "node:crypto";

const MAX_TIMESTAMP = 2 ** 48; // unix_ts_ms is 48 bits
const RANDOM_BYTES = 10;

// A UUIDv7 (RFC 9562 §5.7) built in the app, so a click has its id before it
// is inserted and a retried insert reuses it. Prisma's uuid(7) default runs
// only at insert time.
//
// Layout: bytes 0–5 hold the 48-bit big-endian millisecond timestamp; the
// other 10 bytes are random except the version nibble (7) and variant bits
// (10), which leaves 74 random bits. No monotonic counter (RFC 9562 §6.2):
// ids from different milliseconds sort by time, but ids within one
// millisecond are only unique, not ordered.
//
// `now` and `random` are injectable for tests.
export function uuidv7(now: () => number = Date.now, random: (size: number) => Uint8Array = randomBytes): string {
  const ms = now();
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= MAX_TIMESTAMP) {
    throw new RangeError("uuidv7: timestamp out of range");
  }
  const rand = random(RANDOM_BYTES);
  if (rand.length !== RANDOM_BYTES) throw new RangeError("uuidv7: random source must return 10 bytes");

  const bytes = Buffer.alloc(16);
  bytes.writeUIntBE(ms, 0, 6);
  bytes.set(rand, 6);
  bytes[6] = 0x70 | (bytes[6]! & 0x0f); // version 7
  bytes[8] = 0x80 | (bytes[8]! & 0x3f); // variant 10

  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
