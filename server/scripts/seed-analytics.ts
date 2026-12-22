// Seeds varied sample analytics for Milestone 4 A7: one demo account, 8 links of
// uneven popularity (one never clicked) and clicks spread over 400 days.
//   npm run seed:analytics        → snapurl_dev, about 5,000 clicks (reads .env)
//   npm run bench:analytics:seed  → snapurl_bench, 1,000,000 clicks (reads .env.bench)
//
// Safety: the npm script names the target database, and the script refuses unless
// the URL names it, the host is this machine, and the live connection reports the
// same current_database(). It only inserts: if the demo account or any demo alias
// already exists it stops, and it never updates or deletes anything. The password
// comes from DEMO_PASSWORD (no fallback) and is never printed or stored unhashed.
import { parseDatabaseEnv } from "../src/config/env.js";
import { createPrismaClient } from "../src/db/create-prisma.js";
import { describeError } from "../src/errors/describe-error.js";
import { countCodePoints, hashPassword, normalizePassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../src/auth/password.js";
import { aliasSchema } from "../src/links/short-code.js";
import { USER_AGENT_SAMPLES } from "../test/user-agents.js";

const TARGETS: Record<string, { clicks: number; timeoutMs: number }> = {
  snapurl_dev: { clicks: 5_000, timeoutMs: 60_000 },
  snapurl_bench: { clicks: 1_000_000, timeoutMs: 30 * 60_000 },
};
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEMO_EMAIL = "analytics-demo@example.com";
// Share of the clicks each link gets; demo-idle gets none.
const LINKS = [
  ["demo-launch", 40], ["demo-docs", 20], ["demo-pricing", 12], ["demo-blog", 10],
  ["demo-careers", 8], ["demo-webinar", 6], ["demo-survey", 4], ["demo-idle", 0],
] as const;
const REFERRER_SITES = ["news", "social", "search", "forum", "mail", "blog", "video", "chat",
  "jobs", "wiki", "podcast", "shop", "events", "docs", "partner"].map((name) => `https://${name}.example/`);
const BROWSER_WEIGHTS: Record<string, number> = { Chrome: 6, Safari: 4, Edge: 2, Firefox: 1.5, "Samsung Internet": 1, Opera: 0.5, Other: 0.5 };
// Chance of keeping a click at each local hour (0–23): busiest in the daytime.
const HOUR_WEIGHTS = [0.1, 0.05, 0.05, 0.05, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1, 1,
  1, 1, 1, 0.9, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];
const WEEKEND_WEIGHT = 0.6;
// Hours are counted in Asia/Kolkata, which has no clock changes, so a fixed offset is exact.
const KOLKATA_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;
const SPAN_MS = 400 * DAY_MS;
const SEED = 20261222;
const CHUNK_SIZE = 5_000;

// mulberry32: a small seeded generator, so every run has the same shape.
function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(items: readonly T[], weight: (item: T) => number, random: () => number): T {
  let r = random() * items.reduce((total, item) => total + weight(item), 0);
  for (const item of items) if ((r -= weight(item)) < 0) return item;
  return items[items.length - 1]!;
}

// A moment in the last 400 days, kept with the chance its local hour and weekday allow.
function clickTime(now: number, random: () => number): Date {
  for (;;) {
    const at = now - random() * SPAN_MS;
    const local = new Date(at + KOLKATA_OFFSET_MS); // UTC getters now read Kolkata wall time
    const weekend = local.getUTCDay() % 6 === 0;
    if (random() < HOUR_WEIGHTS[local.getUTCHours()]! * (weekend ? WEEKEND_WEIGHT : 1)) return new Date(at);
  }
}

// About 40% without a referrer; the rest favour the first sites in the list.
const referrer = (random: () => number) =>
  random() < 0.4 ? null : `${REFERRER_SITES[Math.floor(random() ** 2 * REFERRER_SITES.length)]}page`;

// Messages name databases only, never the URL (it contains the password).
function refuse(message: string): void {
  console.error(`Refusing to seed: ${message}`);
  process.exitCode = 1;
}

// Every check that needs no connection. Returns a reason to refuse, or null.
function precheck(target: string, url: URL, password: string | undefined): string | null {
  if (!(target in TARGETS)) return `unknown target "${target}"; expected ${Object.keys(TARGETS).join(" or ")}.`;
  const named = decodeURIComponent(url.pathname.slice(1));
  if (named !== target) return `DATABASE_URL names "${named}", not "${target}".`;
  if (!LOCAL_HOSTS.has(url.hostname) || url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
    return "DATABASE_URL must point at this machine (localhost, 127.0.0.1 or ::1).";
  }
  const normalized = password === undefined ? null : normalizePassword(password);
  const length = normalized === null ? 0 : countCodePoints(normalized);
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    return `DEMO_PASSWORD must be set to ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters of valid text.`;
  }
  const badAlias = LINKS.find(([code]) => aliasSchema.safeParse(code).data !== code);
  return badAlias === undefined ? null : `"${badAlias[0]}" is not a valid alias.`;
}

// One transaction: either the account, its links and all clicks exist, or nothing does.
// Inserts only; clicks are generated a chunk at a time, so they never all sit in memory.
async function insertDemoData(
  prisma: ReturnType<typeof createPrismaClient>, passwordHash: string, clickCount: number, timeoutMs: number,
): Promise<void> {
  const now = Date.now();
  const random = seededRandom(SEED);
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email: DEMO_EMAIL, passwordHash }, select: { id: true } });
    const links: { id: string; share: number }[] = [];
    for (const [shortCode, share] of LINKS) {
      // Backdated to just before the first click; the idle link is 3 days old.
      const createdAt = new Date(share === 0 ? now - 3 * DAY_MS : now - SPAN_MS - DAY_MS);
      const data = { userId: user.id, shortCode, originalUrl: `https://example.com/${shortCode}`, createdAt };
      links.push({ ...(await tx.link.create({ data, select: { id: true } })), share });
    }
    for (let start = 0; start < clickCount; start += CHUNK_SIZE) {
      const data = Array.from({ length: Math.min(CHUNK_SIZE, clickCount - start) }, () => ({
        linkId: pick(links, (l) => l.share, random).id,
        clickedAt: clickTime(now, random),
        referrer: referrer(random),
        userAgent: pick(USER_AGENT_SAMPLES, (s) => BROWSER_WEIGHTS[s.browser] ?? 0, random).userAgent,
      }));
      await tx.click.createMany({ data });
    }
  }, { timeout: timeoutMs });
}

async function main(): Promise<void> {
  const target = process.argv[2] ?? "";
  const { DATABASE_URL } = parseDatabaseEnv(process.env);
  const password = process.env.DEMO_PASSWORD;
  const problem = precheck(target, new URL(DATABASE_URL), password);
  if (problem !== null) return refuse(problem);
  const { clicks: clickCount, timeoutMs } = TARGETS[target]!;

  const prisma = createPrismaClient(DATABASE_URL);
  try {
    const rows = await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
    const live = rows[0]?.current_database;
    if (live !== target) return refuse(`the live connection is to "${live ?? "unknown"}", not "${target}".`);
    if ((await prisma.user.findUnique({ where: { email: DEMO_EMAIL }, select: { id: true } })) !== null) {
      return refuse(`${DEMO_EMAIL} already exists; this script never resets or deletes data.`);
    }
    const codes = LINKS.map(([code]) => code);
    const taken = await prisma.link.findMany({ where: { shortCode: { in: codes } }, select: { shortCode: true } });
    if (taken.length > 0) return refuse(`aliases already in use: ${taken.map((l) => l.shortCode).join(", ")}.`);

    await insertDemoData(prisma, await hashPassword(password!), clickCount, timeoutMs);
    console.log(`Seeded ${target}: 1 user (${DEMO_EMAIL}), ${LINKS.length} links, ${clickCount} clicks.`);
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
