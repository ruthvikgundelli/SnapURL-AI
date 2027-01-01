// Seeds the benchmark database for Milestone 3 T16 (docs/benchmarks.md):
// one user and 10,000 links with the aliases bench-00001 … bench-10000.
// Run with `npm run bench:seed`, which reads server/.env.bench.
//
// Safety (D7): it refuses to run unless the URL names snapurl_bench AND the live
// connection reports current_database() = snapurl_bench, so it can never write
// to snapurl_dev or snapurl_test. It never resets or deletes anything: if the
// benchmark user already exists it stops.
import { parseDatabaseEnv } from "../src/config/env.js";
import { createPrismaClient } from "../src/db/create-prisma.js";
import { describeError } from "../src/errors/describe-error.js";
import { isLookupableCode } from "../src/links/short-code.js";

const BENCH_DATABASE = "snapurl_bench";
const BENCH_EMAIL = "bench@example.invalid";
const LINK_COUNT = 10_000;
const CHUNK_SIZE = 1_000;

// Same aliases as scripts/bench-redirect.ts.
const benchCode = (n: number) => `bench-${String(n).padStart(5, "0")}`;

// Messages name databases only, never the URL (it contains the password).
function refuse(message: string): void {
  console.error(`Refusing to seed: ${message}`);
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const { DATABASE_URL } = parseDatabaseEnv(process.env);
  const namedDatabase = decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1));
  if (namedDatabase !== BENCH_DATABASE) {
    return refuse(`DATABASE_URL names "${namedDatabase}", not "${BENCH_DATABASE}".`);
  }

  const codes = Array.from({ length: LINK_COUNT }, (_, i) => benchCode(i + 1));
  const invalid = codes.find((code) => !isLookupableCode(code));
  if (invalid !== undefined) return refuse(`"${invalid}" is not a valid short code.`);

  const prisma = createPrismaClient(DATABASE_URL);
  try {
    const rows = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
    const liveDatabase = rows[0]?.current_database;
    if (liveDatabase !== BENCH_DATABASE) {
      return refuse(`the live connection is to "${liveDatabase ?? "unknown"}", not "${BENCH_DATABASE}".`);
    }
    const existing = await prisma.user.findUnique({ where: { email: BENCH_EMAIL }, select: { id: true } });
    if (existing !== null) {
      return refuse(`${BENCH_EMAIL} already exists; this script never resets or deletes data.`);
    }

    // One transaction: either the user and all links exist, or nothing does.
    await prisma.$transaction(
      async (tx) => {
        // "!" is not a valid scrypt hash, so this account can never log in.
        const user = await tx.user.create({ data: { email: BENCH_EMAIL, passwordHash: "!" } });
        for (let start = 0; start < codes.length; start += CHUNK_SIZE) {
          const data = codes.slice(start, start + CHUNK_SIZE).map((shortCode, i) => ({
            userId: user.id,
            shortCode,
            originalUrl: `https://example.com/p/${start + i + 1}`,
          }));
          await tx.link.createMany({ data });
        }
      },
      { timeout: 60_000 },
    );
    console.log(`Seeded ${BENCH_DATABASE}: 1 user (${BENCH_EMAIL}), ${LINK_COUNT} links (${codes[0]} … ${codes.at(-1)}).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Env validation messages list variable names only; other errors are labelled
  // by name, since driver messages can contain the connection URL.
  console.error(`Seed failed: ${error instanceof Error && error.name === "EnvValidationError" ? error.message : describeError(error)}`);
  process.exitCode = 1;
});
