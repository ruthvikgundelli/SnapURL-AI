import { Prisma, type Link, type PrismaClient } from "../generated/prisma/client.js";
import { getLink } from "../links/link-service.js";
import type { AnalyticsQuery } from "./analytics-query.js";
import { browserOf, deviceOf, type Browser, type Device } from "./user-agent.js";

// Reports are computed from the click rows. PostgreSQL does every time-zone and
// bucket calculation; every value is a bound parameter (Prisma.sql / $queryRaw).
// shortcut: counts live rows on every request, add precomputed totals if account reports regularly exceed 500 ms on the deployed database

export class UnsupportedTimeZoneError extends Error {
  constructor() {
    super("PostgreSQL does not recognise this time zone");
    this.name = "UnsupportedTimeZoneError";
  }
}

export interface AnalyticsReport {
  range: { timeZone: string; from: string; to: string; interval: AnalyticsQuery["interval"] };
  totals: { inRange: number; allTime: number };
  series: { date: string; clicks: number }[];
  referrers: { referrer: string | null; clicks: number }[];
  otherReferrerClicks: number;
  devices: { name: Device; clicks: number }[];
  browsers: { name: Browser; clicks: number }[];
}

export interface LinkAnalytics extends AnalyticsReport {
  link: Link;
}

export interface AccountAnalytics extends AnalyticsReport {
  topLinks: { id: string; code: string; originalUrl: string; clicks: number }[];
}

type TopLink = AccountAnalytics["topLinks"][number];
type Range = AnalyticsReport["range"];

const TOP_REFERRERS = 10;
const TOP_LINKS = 10;
const USER_AGENT_GROUPS = 1000;

// Returns null if the link is missing or belongs to someone else (M3 rule).
export async function getLinkAnalytics(
  prisma: PrismaClient,
  userId: string,
  linkId: string,
  query: AnalyticsQuery,
  now = new Date(),
): Promise<LinkAnalytics | null> {
  const link = await getLink(prisma, userId, linkId);
  if (!link) return null;
  const range = await periodOf(prisma, query, now);
  const [report] = await runReport(prisma, Prisma.sql`c.link_id = ${link.id}::uuid`, range);
  return { link, ...report };
}

export async function getAccountAnalytics(
  prisma: PrismaClient,
  userId: string,
  query: AnalyticsQuery,
  now = new Date(),
): Promise<AccountAnalytics> {
  const range = await periodOf(prisma, query, now);
  const scope = Prisma.sql`c.link_id IN (SELECT id FROM links WHERE user_id = ${userId}::uuid)`;
  const [report, topLinks] = await runReport(prisma, scope, range, topLinksQuery(prisma, userId, range));
  return { ...report, topLinks: topLinks ?? [] };
}

// Today's date in the viewer's zone is the last day; `days` days in all.
// This is the first query that uses the zone, so an unknown zone fails here.
async function periodOf(prisma: PrismaClient, query: AnalyticsQuery, now: Date): Promise<Range> {
  const { timeZone, days, interval } = query;
  try {
    const [period] = await prisma.$queryRaw<{ from: string; to: string }[]>`
      SELECT to_char(today - (${days}::int - 1), 'YYYY-MM-DD') AS "from", to_char(today, 'YYYY-MM-DD') AS "to"
      FROM (SELECT (${now}::timestamptz AT TIME ZONE ${timeZone}::text)::date AS today) AS t`;
    return { timeZone, from: period!.from, to: period!.to, interval };
  } catch (error) {
    if (isUnknownTimeZone(error)) throw new UnsupportedTimeZoneError();
    throw error;
  }
}

// PostgreSQL reports an unknown zone as SQLSTATE 22023, which the driver
// adapter passes through inside Prisma's P2010 (raw query failed).
function isUnknownTimeZone(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") return false;
  const meta = error.meta as { driverAdapterError?: { cause?: { originalCode?: string; code?: string } } } | undefined;
  const cause = meta?.driverAdapterError?.cause;
  return cause?.originalCode === "22023" || cause?.code === "22023";
}

// All report queries share one RepeatableRead transaction: one snapshot, so the
// totals agree, and one connection. Its first statement caps the run time.
async function runReport(
  prisma: PrismaClient,
  scope: Prisma.Sql,
  range: Range,
  extra?: Prisma.PrismaPromise<TopLink[]>,
): Promise<[AnalyticsReport, TopLink[] | undefined]> {
  const inRange = rangeFilter(range);
  const [, totals, series, breakdowns, topLinks] = await prisma.$transaction(
    [
      prisma.$executeRaw`SET LOCAL statement_timeout = 5000`,
      prisma.$queryRaw<AnalyticsReport["totals"][]>`
        SELECT count(*) FILTER (WHERE ${inRange})::int AS "inRange", count(*)::int AS "allTime"
        FROM clicks c WHERE ${scope}`,
      seriesQuery(prisma, scope, range),
      breakdownsQuery(prisma, scope, inRange),
      ...(extra ? [extra] : []),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const total = totals[0]!;
  // Rows arrive in rank order within each kind.
  const referrers = breakdowns.filter((r) => r.kind === "referrer").map(({ value, clicks }) => ({ referrer: value, clicks }));
  const userAgents = breakdowns.filter((r) => r.kind === "userAgent").map(({ value, clicks }) => ({ userAgent: value, clicks }));
  const otherReferrerClicks = total.inRange - sum(referrers);
  const ungrouped = total.inRange - sum(userAgents); // User-Agents beyond the limit
  const devices = tally(userAgents, deviceOf, ungrouped);
  const browsers = tally(userAgents, browserOf, ungrouped);
  return [{ range, totals: total, series, referrers, otherReferrerClicks, devices, browsers }, topLinks as TopLink[] | undefined];
}

// Clicks from the first local midnight of `from` up to the one after `to`.
// The bounds are instants, so the (link_id, clicked_at) index can be used.
function rangeFilter({ timeZone, from, to }: Range): Prisma.Sql {
  return Prisma.sql`c.clicked_at >= (${from}::date::timestamp AT TIME ZONE ${timeZone}::text)
    AND c.clicked_at < ((${to}::date + 1)::timestamp AT TIME ZONE ${timeZone}::text)`;
}

// Every bucket in the period, zero-filled. Buckets are local wall-clock dates,
// so 23- and 25-hour days need no special case; ISO weeks start on Monday.
function seriesQuery(prisma: PrismaClient, scope: Prisma.Sql, range: Range) {
  const { timeZone, from, to, interval } = range;
  return prisma.$queryRaw<AnalyticsReport["series"]>`
    WITH buckets AS (
      SELECT generate_series(date_trunc(${interval}::text, ${from}::date::timestamp), ${to}::date::timestamp,
        ${`1 ${interval}`}::interval) AS bucket
    ), counts AS (
      SELECT date_trunc(${interval}::text, c.clicked_at AT TIME ZONE ${timeZone}::text) AS bucket, count(*)::int AS clicks
      FROM clicks c WHERE ${scope} AND ${rangeFilter(range)} GROUP BY 1
    )
    SELECT to_char(b.bucket, 'YYYY-MM-DD') AS date, COALESCE(n.clicks, 0)::int AS clicks
    FROM buckets b LEFT JOIN counts n ON n.bucket = b.bucket ORDER BY b.bucket`;
}

// The top referrers and User-Agent groups in one pass over the clicks: GROUPING
// SETS groups by each column separately. GROUPING(c.referrer) tells the two sets
// apart, so a real NULL referrer or User-Agent keeps its own row. Each set is
// ranked as clicks DESC, value ASC NULLS FIRST and cut to its own limit.
function breakdownsQuery(prisma: PrismaClient, scope: Prisma.Sql, inRange: Prisma.Sql) {
  return prisma.$queryRaw<{ kind: "referrer" | "userAgent"; value: string | null; clicks: number }[]>`
    SELECT kind, value, clicks FROM (
      SELECT CASE WHEN GROUPING(c.referrer) = 0 THEN 'referrer' ELSE 'userAgent' END AS kind,
        CASE WHEN GROUPING(c.referrer) = 0 THEN c.referrer ELSE c.user_agent END AS value,
        count(*)::int AS clicks,
        row_number() OVER (PARTITION BY GROUPING(c.referrer) ORDER BY count(*) DESC,
          CASE WHEN GROUPING(c.referrer) = 0 THEN c.referrer ELSE c.user_agent END ASC NULLS FIRST) AS rank
      FROM clicks c WHERE ${scope} AND ${inRange}
      GROUP BY GROUPING SETS ((c.referrer), (c.user_agent))
    ) g
    WHERE rank <= CASE WHEN kind = 'referrer' THEN ${TOP_REFERRERS}::int ELSE ${USER_AGENT_GROUPS}::int END
    ORDER BY kind, rank`;
}

function topLinksQuery(prisma: PrismaClient, userId: string, range: Range) {
  return prisma.$queryRaw<TopLink[]>`
    SELECT l.id, l.short_code AS code, l.original_url AS "originalUrl", count(*)::int AS clicks
    FROM clicks c JOIN links l ON l.id = c.link_id
    WHERE l.user_id = ${userId}::uuid AND ${rangeFilter(range)}
    GROUP BY l.id ORDER BY clicks DESC, l.short_code ASC LIMIT ${TOP_LINKS}`;
}

const sum = (rows: { clicks: number }[]) => rows.reduce((total, row) => total + row.clicks, 0);

// Classifies each User-Agent group; raw strings never leave this function.
function tally<T extends string>(
  groups: { userAgent: string | null; clicks: number }[],
  classify: (userAgent: string | null) => T,
  ungrouped: number,
): { name: T; clicks: number }[] {
  const counts = new Map<T, number>();
  const add = (name: T, clicks: number) => clicks > 0 && counts.set(name, (counts.get(name) ?? 0) + clicks);
  for (const { userAgent, clicks } of groups) add(classify(userAgent), clicks);
  add("Other" as T, ungrouped);
  return [...counts]
    .map(([name, clicks]) => ({ name, clicks }))
    .sort((a, b) => b.clicks - a.clicks || (a.name < b.name ? -1 : 1));
}
