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
type Breakdown = { kind: "referrer" | "userAgent"; value: string | null; clicks: number };
type AccountRow =
  | { kind: "inRange" | "referrer" | "userAgent"; value: string | null; clicks: number }
  | { kind: "series"; value: string; clicks: number }
  | { kind: "link"; value: string; clicks: number; code: string; originalUrl: string };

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
  return { link, ...(await runLinkReport(prisma, link.id, range)) };
}

export async function getAccountAnalytics(
  prisma: PrismaClient,
  userId: string,
  query: AnalyticsQuery,
  now = new Date(),
): Promise<AccountAnalytics> {
  return runAccountReport(prisma, userId, await periodOf(prisma, query, now));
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

// All of a report's queries share one RepeatableRead transaction: one snapshot, so
// the totals agree, and one connection. Its first statement caps the run time.
async function runLinkReport(prisma: PrismaClient, linkId: string, range: Range): Promise<AnalyticsReport> {
  const scope = Prisma.sql`c.link_id = ${linkId}::uuid`;
  const inRange = rangeFilter(range);
  const [, totals, series, breakdowns] = await prisma.$transaction(
    [
      prisma.$executeRaw`SET LOCAL statement_timeout = 5000`,
      prisma.$queryRaw<AnalyticsReport["totals"][]>`
        SELECT count(*) FILTER (WHERE ${inRange})::int AS "inRange", count(*)::int AS "allTime"
        FROM clicks c WHERE ${scope}`,
      seriesQuery(prisma, scope, range),
      breakdownsQuery(prisma, scope, inRange),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  return buildReport(range, totals[0]!, series, breakdowns);
}

// Reads each of the account's clicks once. A query per section reads the whole
// period again each time, which at 1 million clicks made reports pile up and slow
// redirects down (A8 part 2). Single links keep the separate queries, because one
// merged query measured up to 17% slower for a small link.
// The one read counts four ways at once. In PostgreSQL's default 4 MB that spills
// to disk for accounts with many links or referrers, so it gets 16 MB. At most two
// reports run at once, which bounds the total.
async function runAccountReport(prisma: PrismaClient, userId: string, range: Range): Promise<AccountAnalytics> {
  const [, outside, rows] = await prisma.$transaction(
    [
      prisma.$executeRaw`SELECT set_config('statement_timeout', '5000', true), set_config('work_mem', '16MB', true)`,
      outsideQuery(prisma, userId, range),
      accountQuery(prisma, userId, range),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const series = rows.filter((r) => r.kind === "series").map(({ value, clicks }) => ({ date: value, clicks }));
  const breakdowns = rows.filter((r): r is Breakdown => r.kind === "referrer" || r.kind === "userAgent");
  const topLinks = rows
    .filter((r) => r.kind === "link")
    .map(({ value, code, originalUrl, clicks }) => ({ id: value, code, originalUrl, clicks }));
  const inRange = rows.find((r) => r.kind === "inRange")!.clicks;
  const totals = { inRange, allTime: outside[0]!.clicks + inRange };
  return { ...buildReport(range, totals, series, breakdowns), topLinks };
}

// `breakdowns` must be in rank order within each kind.
function buildReport(
  range: Range,
  totals: AnalyticsReport["totals"],
  series: AnalyticsReport["series"],
  breakdowns: Breakdown[],
): AnalyticsReport {
  const referrers = breakdowns.filter((r) => r.kind === "referrer").map(({ value, clicks }) => ({ referrer: value, clicks }));
  const userAgents = breakdowns.filter((r) => r.kind === "userAgent").map(({ value, clicks }) => ({ userAgent: value, clicks }));
  const otherReferrerClicks = totals.inRange - sum(referrers);
  const ungrouped = totals.inRange - sum(userAgents); // User-Agents beyond the limit
  const devices = tally(userAgents, deviceOf, ungrouped);
  const browsers = tally(userAgents, browserOf, ungrouped);
  return { range, totals, series, referrers, otherReferrerClicks, devices, browsers };
}

// Clicks from the first local midnight of `from` up to the one after `to`.
// The bounds are instants, so the (link_id, clicked_at) index can be used.
function rangeFilter(range: Range): Prisma.Sql {
  return Prisma.sql`c.clicked_at >= ${startOf(range)}
    AND c.clicked_at < ${endOf(range)}`;
}

const startOf = ({ timeZone, from }: Range) => Prisma.sql`(${from}::date::timestamp AT TIME ZONE ${timeZone}::text)`;
const endOf = ({ timeZone, to }: Range) => Prisma.sql`((${to}::date + 1)::timestamp AT TIME ZONE ${timeZone}::text)`;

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
  return prisma.$queryRaw<Breakdown[]>`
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

const ownedBy = (userId: string) => Prisma.sql`c.link_id IN (SELECT id FROM links WHERE user_id = ${userId}::uuid)`;

// The account's clicks before and after the period, for allTime. Two counts, so
// each one reads only its own end of the (link_id, clicked_at) index.
function outsideQuery(prisma: PrismaClient, userId: string, range: Range) {
  return prisma.$queryRaw<{ clicks: number }[]>`
    SELECT ((SELECT count(*) FROM clicks c WHERE ${ownedBy(userId)} AND c.clicked_at < ${startOf(range)})
      + (SELECT count(*) FROM clicks c WHERE ${ownedBy(userId)} AND c.clicked_at >= ${endOf(range)}))::int AS clicks`;
}

// Every section of the account report from one read of the period's clicks. `g`
// counts them by bucket, referrer, User-Agent and link (GROUPING tells the four
// apart); the rest shapes those counts like seriesQuery and breakdownsQuery do.
// link_counts is MATERIALIZED so the join to links can't reread all of `g` per link.
function accountQuery(prisma: PrismaClient, userId: string, range: Range) {
  const { timeZone, from, to, interval } = range;
  return prisma.$queryRaw<AccountRow[]>`
    WITH g AS MATERIALIZED (
      SELECT CASE WHEN GROUPING(d.bucket) = 0 THEN 'series' WHEN GROUPING(d.referrer) = 0 THEN 'referrer'
          WHEN GROUPING(d.user_agent) = 0 THEN 'userAgent' ELSE 'link' END AS kind,
        d.bucket, d.referrer, d.user_agent, d.link_id, count(*)::int AS clicks
      FROM (
        SELECT date_trunc(${interval}::text, c.clicked_at AT TIME ZONE ${timeZone}::text) AS bucket,
          c.referrer, c.user_agent, c.link_id
        FROM clicks c WHERE ${ownedBy(userId)} AND ${rangeFilter(range)}
      ) d
      GROUP BY GROUPING SETS ((d.bucket), (d.referrer), (d.user_agent), (d.link_id))
    ), buckets AS (
      SELECT generate_series(date_trunc(${interval}::text, ${from}::date::timestamp), ${to}::date::timestamp,
        ${`1 ${interval}`}::interval) AS bucket
    ), ranked AS (
      SELECT kind, value, clicks,
        row_number() OVER (PARTITION BY kind ORDER BY clicks DESC, value ASC NULLS FIRST)::int AS rank
      FROM (SELECT kind, clicks, CASE WHEN kind = 'referrer' THEN referrer ELSE user_agent END AS value
            FROM g WHERE kind IN ('referrer', 'userAgent')) v
    ), link_counts AS MATERIALIZED (
      SELECT link_id, clicks FROM g WHERE kind = 'link'
    ), top_links AS (
      SELECT l.id, l.short_code, l.original_url, n.clicks,
        row_number() OVER (ORDER BY n.clicks DESC, l.short_code ASC)::int AS rank
      FROM link_counts n JOIN links l ON l.id = n.link_id
      WHERE l.user_id = ${userId}::uuid
    )
    SELECT 'inRange' AS kind, 1 AS rank, NULL::text AS value, COALESCE(sum(clicks), 0)::int AS clicks,
      NULL::text AS code, NULL::text AS "originalUrl"
    FROM g WHERE kind = 'series'
    UNION ALL
    SELECT 'series', row_number() OVER (ORDER BY b.bucket)::int, to_char(b.bucket, 'YYYY-MM-DD'),
      COALESCE(g.clicks, 0)::int, NULL, NULL
    FROM buckets b LEFT JOIN g ON g.kind = 'series' AND g.bucket = b.bucket
    UNION ALL
    SELECT kind, rank, value, clicks, NULL, NULL
    FROM ranked WHERE rank <= CASE WHEN kind = 'referrer' THEN ${TOP_REFERRERS}::int ELSE ${USER_AGENT_GROUPS}::int END
    UNION ALL
    SELECT 'link', rank, id::text, clicks, short_code, original_url
    FROM top_links WHERE rank <= ${TOP_LINKS}::int
    ORDER BY kind, rank`;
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
