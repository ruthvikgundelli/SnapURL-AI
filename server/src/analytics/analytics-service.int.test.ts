import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { USER_AGENT_SAMPLES } from "../../test/user-agents.js";
import type { Link, PrismaClient } from "../generated/prisma/client.js";
import type { AnalyticsQuery } from "./analytics-query.js";
import {
  getAccountAnalytics,
  getLinkAnalytics,
  UnsupportedTimeZoneError,
  type AnalyticsReport,
} from "./analytics-service.js";

// Every test uses a fixed "now" and explicit UTC click times, so the expected
// local dates never depend on when or where the tests run. The local times in
// the comments were checked with Node's Intl for each zone.
const NOW = new Date("2026-12-22T12:00:00Z");
const MISSING_ID = "00000000-0000-7000-8000-000000000000";

interface ClickSpec {
  at: string;
  referrer?: string | null;
  userAgent?: string | null;
}

const query = (timeZone: string, days = 30, interval: AnalyticsQuery["interval"] = "day"): AnalyticsQuery => ({
  timeZone,
  days,
  interval,
});
const sum = (rows: { clicks: number }[]) => rows.reduce((total, row) => total + row.clicks, 0);
const nonZero = (report: AnalyticsReport) => report.series.filter((bucket) => bucket.clicks > 0);
const byClicksThenName = (a: { name: string; clicks: number }, b: { name: string; clicks: number }) =>
  b.clicks - a.clicks || (a.name < b.name ? -1 : 1);

// The same rule the report must keep: every breakdown adds up to inRange.
function expectTotalsAgree(report: AnalyticsReport): void {
  const { inRange } = report.totals;
  expect(sum(report.series)).toBe(inRange);
  expect(sum(report.referrers) + report.otherReferrerClicks).toBe(inRange);
  expect(sum(report.devices)).toBe(inRange);
  expect(sum(report.browsers)).toBe(inRange);
  expect(report.totals.allTime).toBeGreaterThanOrEqual(inRange);
}

describe("analytics service (real snapurl_test database)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Test rows only. The hash is a placeholder: no login happens in these tests.
  const makeUser = (name: string) =>
    prisma.user.create({ data: { email: `${name}@example.com`, passwordHash: "scrypt$test-only-placeholder" } });
  const makeLink = (userId: string, shortCode: string, expiresAt: Date | null = null) =>
    prisma.link.create({ data: { userId, shortCode, originalUrl: `https://${shortCode}.example/`, expiresAt } });
  const addClicks = (linkId: string, clicks: ClickSpec[]) =>
    prisma.click.createMany({
      data: clicks.map(({ at, referrer = null, userAgent = null }) => ({
        linkId,
        clickedAt: new Date(at),
        referrer,
        userAgent,
      })),
    });
  const clicksAt = (...times: string[]) => times.map((at) => ({ at }));
  const repeat = (count: number, spec: ClickSpec) => Array.from({ length: count }, () => spec);

  async function aliceWithLink() {
    const alice = await makeUser("alice");
    const link = await makeLink(alice.id, "alice-link");
    return { alice, link };
  }

  describe("ownership", () => {
    it("returns null for another user's link and for a missing id, but the owner gets the report", async () => {
      const alice = await makeUser("alice");
      const bob = await makeUser("bob");
      const bobLink = await makeLink(bob.id, "bob-link");
      await addClicks(bobLink.id, clicksAt("2026-12-22T10:00:00Z"));

      expect(await getLinkAnalytics(prisma, alice.id, bobLink.id, query("UTC"), NOW)).toBeNull();
      expect(await getLinkAnalytics(prisma, alice.id, MISSING_ID, query("UTC"), NOW)).toBeNull();

      const own = await getLinkAnalytics(prisma, bob.id, bobLink.id, query("UTC"), NOW);
      expect(own?.link.id).toBe(bobLink.id);
      expect(own?.totals).toEqual({ inRange: 1, allTime: 1 });
    });

    it("a link report counts only that link's clicks", async () => {
      const { alice, link } = await aliceWithLink();
      const other = await makeLink(alice.id, "alice-other");
      await addClicks(link.id, clicksAt("2026-12-20T10:00:00Z", "2026-12-21T10:00:00Z", "2026-12-22T10:00:00Z"));
      await addClicks(other.id, clicksAt("2026-12-21T10:00:00Z", "2026-12-22T10:00:00Z"));

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC"), NOW);
      expect(report?.totals).toEqual({ inRange: 3, allTime: 3 });
    });

    it("an account report includes only the caller's links and clicks", async () => {
      const alice = await makeUser("alice");
      const bob = await makeUser("bob");
      const aliceOne = await makeLink(alice.id, "alice-one");
      const aliceTwo = await makeLink(alice.id, "alice-two");
      const bobLink = await makeLink(bob.id, "bob-link");
      await addClicks(aliceOne.id, repeat(3, { at: "2026-12-21T10:00:00Z", referrer: "https://alice.example/" }));
      await addClicks(aliceTwo.id, repeat(2, { at: "2026-12-22T10:00:00Z" }));
      await addClicks(bobLink.id, repeat(4, { at: "2026-12-22T10:00:00Z", referrer: "https://bob.example/" }));

      const aliceReport = await getAccountAnalytics(prisma, alice.id, query("UTC"), NOW);
      expect(aliceReport.totals).toEqual({ inRange: 5, allTime: 5 });
      expect(aliceReport.topLinks.map((link) => link.id).sort()).toEqual([aliceOne.id, aliceTwo.id].sort());
      expect(aliceReport.referrers.map((row) => row.referrer)).not.toContain("https://bob.example/");

      const bobReport = await getAccountAnalytics(prisma, bob.id, query("UTC"), NOW);
      expect(bobReport.totals).toEqual({ inRange: 4, allTime: 4 });
      expect(bobReport.topLinks).toEqual([
        { id: bobLink.id, code: "bob-link", originalUrl: "https://bob-link.example/", clicks: 4 },
      ]);
    });
  });

  describe("the period", () => {
    it("ends on today's date in the viewer's zone: Kolkata is a day ahead of Los Angeles at the same instant", async () => {
      const { alice, link } = await aliceWithLink();
      const instant = new Date("2026-12-22T20:00:00Z"); // Kolkata 23 Dec 01:30, Los Angeles 22 Dec 12:00

      const kolkata = await getLinkAnalytics(prisma, alice.id, link.id, query("Asia/Kolkata", 1), instant);
      const losAngeles = await getLinkAnalytics(prisma, alice.id, link.id, query("America/Los_Angeles", 1), instant);

      expect(kolkata?.range).toEqual({ timeZone: "Asia/Kolkata", from: "2026-12-23", to: "2026-12-23", interval: "day" });
      expect(losAngeles?.range).toEqual({
        timeZone: "America/Los_Angeles",
        from: "2026-12-22",
        to: "2026-12-22",
        interval: "day",
      });
    });

    it("counts back across a year end and across 29 February", async () => {
      const { alice, link } = await aliceWithLink();

      const newYear = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 3), new Date("2027-01-01T12:00:00Z"));
      expect(newYear?.range).toMatchObject({ from: "2026-12-30", to: "2027-01-01" });
      expect(newYear?.series.map((bucket) => bucket.date)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);

      const leap = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 2), new Date("2028-03-01T12:00:00Z"));
      expect(leap?.range).toMatchObject({ from: "2028-02-29", to: "2028-03-01" });
    });
  });

  describe("time-zone boundaries", () => {
    it("splits clicks either side of midnight in Kolkata onto different days", async () => {
      const { alice, link } = await aliceWithLink();
      // 21 Dec 23:59:59 and 22 Dec 00:00:00 in Kolkata; both are 21 Dec in UTC.
      await addClicks(link.id, clicksAt("2026-12-21T18:29:59Z", "2026-12-21T18:30:00Z"));

      const kolkata = await getLinkAnalytics(prisma, alice.id, link.id, query("Asia/Kolkata", 2), NOW);
      expect(kolkata?.series).toEqual([
        { date: "2026-12-21", clicks: 1 },
        { date: "2026-12-22", clicks: 1 },
      ]);

      const utc = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 2), NOW);
      expect(utc?.series).toEqual([
        { date: "2026-12-21", clicks: 2 },
        { date: "2026-12-22", clicks: 0 },
      ]);
    });

    it("the alias Asia/Calcutta gives the same report as Asia/Kolkata", async () => {
      const { alice, link } = await aliceWithLink();
      await addClicks(link.id, clicksAt("2026-12-21T18:29:59Z", "2026-12-21T18:30:00Z", "2026-12-15T05:00:00Z"));

      const kolkata = await getLinkAnalytics(prisma, alice.id, link.id, query("Asia/Kolkata", 14), NOW);
      const calcutta = await getLinkAnalytics(prisma, alice.id, link.id, query("Asia/Calcutta", 14), NOW);

      expect(calcutta?.range).toEqual({ ...kolkata?.range, timeZone: "Asia/Calcutta" });
      expect(calcutta?.series).toEqual(kolkata?.series);
      expect(calcutta?.totals).toEqual(kolkata?.totals);
    });

    it("New York's 23-hour day (clocks go forward on 8 March 2026) has the right edges", async () => {
      const { alice, link } = await aliceWithLink();
      // Local: 7 Mar 23:59:59 EST | 8 Mar 00:00 EST | 8 Mar 23:59:59 EDT | 9 Mar 00:00 EDT.
      // 8 March runs 05:00Z to 04:00Z: 23 hours, so adding 24 hours would misplace the third click.
      await addClicks(
        link.id,
        clicksAt("2026-03-08T04:59:59Z", "2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z", "2026-03-09T04:00:00Z"),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("America/New_York", 3), new Date("2026-03-09T12:00:00Z"));
      expect(report?.series).toEqual([
        { date: "2026-03-07", clicks: 1 },
        { date: "2026-03-08", clicks: 2 },
        { date: "2026-03-09", clicks: 1 },
      ]);
    });

    it("New York's 25-hour day (clocks go back on 1 November 2026) has the right edges", async () => {
      const { alice, link } = await aliceWithLink();
      // Local: 31 Oct 23:59:59 EDT | 1 Nov 00:00 EDT | 1 Nov 23:59:59 EST | 2 Nov 00:00 EST.
      // 1 November runs 04:00Z to 05:00Z the next day: 25 hours.
      await addClicks(
        link.id,
        clicksAt("2026-11-01T03:59:59Z", "2026-11-01T04:00:00Z", "2026-11-02T04:59:59Z", "2026-11-02T05:00:00Z"),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("America/New_York", 3), new Date("2026-11-02T12:00:00Z"));
      expect(report?.series).toEqual([
        { date: "2026-10-31", clicks: 1 },
        { date: "2026-11-01", clicks: 2 },
        { date: "2026-11-02", clicks: 1 },
      ]);
    });

    it("Santiago's day without a midnight (6 September 2026 starts at 01:00) still gets its bucket", async () => {
      const { alice, link } = await aliceWithLink();
      // Local: 5 Sep 23:59:59 -04, then the clock jumps to 6 Sep 01:00:00 -03.
      await addClicks(link.id, clicksAt("2026-09-06T03:59:59Z", "2026-09-06T04:00:00Z"));

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("America/Santiago", 3), new Date("2026-09-07T12:00:00Z"));
      expect(report?.series).toEqual([
        { date: "2026-09-05", clicks: 1 },
        { date: "2026-09-06", clicks: 1 },
        { date: "2026-09-07", clicks: 0 },
      ]);
    });
  });

  describe("buckets", () => {
    it("weeks start on Monday; the first week is partial and counts only clicks inside the period", async () => {
      const { alice, link } = await aliceWithLink();
      // Period: Thu 10 Dec to Wed 23 Dec 2026, in UTC.
      await addClicks(
        link.id,
        clicksAt(
          "2026-12-09T12:00:00Z", // Wed, same week as 10 Dec but before the period: all-time only
          "2026-12-10T00:00:00Z", // first second of the period: week of Mon 7 Dec
          "2026-12-13T23:59:59Z", // Sunday: still the week of Mon 7 Dec
          "2026-12-14T00:00:00Z", // Monday: a new week
          "2026-12-23T23:59:59Z", // last second of the period: week of Mon 21 Dec
        ),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 14, "week"), new Date("2026-12-23T12:00:00Z"));
      expect(report?.range).toMatchObject({ from: "2026-12-10", to: "2026-12-23", interval: "week" });
      expect(report?.series).toEqual([
        { date: "2026-12-07", clicks: 2 },
        { date: "2026-12-14", clicks: 1 },
        { date: "2026-12-21", clicks: 1 },
      ]);
      expect(report?.totals).toEqual({ inRange: 4, allTime: 5 });
    });

    it("month buckets start on the 1st; partial first and last months count only clicks inside the period", async () => {
      const { alice, link } = await aliceWithLink();
      // Period: 24 Oct to 22 Dec 2026 (60 days), in UTC.
      await addClicks(
        link.id,
        clicksAt(
          "2026-10-23T23:59:59Z", // one second before the period
          "2026-10-24T00:00:00Z",
          "2026-10-31T23:59:59Z",
          "2026-11-01T00:00:00Z",
          "2026-12-22T23:59:59Z", // last second of the period
        ),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 60, "month"), NOW);
      expect(report?.range).toMatchObject({ from: "2026-10-24", to: "2026-12-22", interval: "month" });
      expect(report?.series).toEqual([
        { date: "2026-10-01", clicks: 2 },
        { date: "2026-11-01", clicks: 1 },
        { date: "2026-12-01", clicks: 1 },
      ]);
      expect(report?.totals).toEqual({ inRange: 4, allTime: 5 });
    });

    it("days without clicks are returned as zero, so the series has no gaps", async () => {
      const { alice, link } = await aliceWithLink();
      await addClicks(link.id, clicksAt("2026-12-18T10:00:00Z"));

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.series).toEqual([
        { date: "2026-12-16", clicks: 0 },
        { date: "2026-12-17", clicks: 0 },
        { date: "2026-12-18", clicks: 1 },
        { date: "2026-12-19", clicks: 0 },
        { date: "2026-12-20", clicks: 0 },
        { date: "2026-12-21", clicks: 0 },
        { date: "2026-12-22", clicks: 0 },
      ]);
    });
  });

  describe("empty data", () => {
    it("a link with no clicks gets a full zero series and empty lists", async () => {
      const { alice, link } = await aliceWithLink();

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 30), NOW);
      expect(report?.series).toHaveLength(30);
      expect(nonZero(report!)).toEqual([]);
      expect(report).toMatchObject({
        totals: { inRange: 0, allTime: 0 },
        referrers: [],
        otherReferrerClicks: 0,
        devices: [],
        browsers: [],
      });
    });

    it("an account with no links gets zeros, empty lists and no top links", async () => {
      const alice = await makeUser("alice");

      const report = await getAccountAnalytics(prisma, alice.id, query("UTC", 7), NOW);
      expect(report.series).toHaveLength(7);
      expect(nonZero(report)).toEqual([]);
      expect(report).toMatchObject({
        totals: { inRange: 0, allTime: 0 },
        referrers: [],
        otherReferrerClicks: 0,
        devices: [],
        browsers: [],
        topLinks: [],
      });
    });
  });

  describe("totals and breakdowns", () => {
    it("clicks outside the period count only in allTime, never in the series or breakdowns", async () => {
      const { alice, link } = await aliceWithLink();
      await addClicks(link.id, [
        { at: "2025-06-01T10:00:00Z", referrer: "https://old.example/", userAgent: USER_AGENT_SAMPLES[8].userAgent },
        { at: "2026-12-15T23:59:59Z", referrer: "https://old.example/" }, // the day before a 7-day period
        { at: "2026-12-20T10:00:00Z", referrer: "https://new.example/", userAgent: USER_AGENT_SAMPLES[0].userAgent },
      ]);

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.totals).toEqual({ inRange: 1, allTime: 3 });
      expect(report?.referrers).toEqual([{ referrer: "https://new.example/", clicks: 1 }]);
      expect(report?.devices).toEqual([{ name: "Desktop", clicks: 1 }]);
      expect(report?.browsers).toEqual([{ name: "Chrome", clicks: 1 }]);
    });

    it("an expired link still reports its old clicks", async () => {
      const alice = await makeUser("alice");
      const link = await makeLink(alice.id, "expired-link", new Date("2026-12-01T00:00:00Z"));
      await addClicks(link.id, clicksAt("2026-11-30T10:00:00Z"));

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 30), NOW);
      expect(report?.totals).toEqual({ inRange: 1, allTime: 1 });
    });

    it("lists the top 10 referrers (null included, as Direct or unknown) and adds the rest up in otherReferrerClicks", async () => {
      const { alice, link } = await aliceWithLink();
      // 20 clicks with no referrer, and site-01..site-12 with 1..12 clicks each.
      await addClicks(link.id, repeat(20, { at: "2026-12-21T10:00:00Z", referrer: null }));
      for (let n = 1; n <= 12; n++) {
        const site = `https://site-${String(n).padStart(2, "0")}.example/`;
        await addClicks(link.id, repeat(n, { at: "2026-12-21T10:00:00Z", referrer: site }));
      }

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.referrers).toEqual([
        { referrer: null, clicks: 20 },
        ...[12, 11, 10, 9, 8, 7, 6, 5, 4].map((n) => ({ referrer: `https://site-${String(n).padStart(2, "0")}.example/`, clicks: n })),
      ]);
      expect(report?.otherReferrerClicks).toBe(3 + 2 + 1);
      expect(report?.totals.inRange).toBe(20 + 78);
      expectTotalsAgree(report!);
    });

    it("groups devices and browsers, sorted by clicks then name, and never returns a raw User-Agent", async () => {
      const { alice, link } = await aliceWithLink();
      // Every sample once, Chrome on Windows twice more, and one click with no User-Agent.
      await addClicks(link.id, [
        ...USER_AGENT_SAMPLES.map(({ userAgent }) => ({ at: "2026-12-21T10:00:00Z", userAgent })),
        ...repeat(2, { at: "2026-12-21T11:00:00Z", userAgent: USER_AGENT_SAMPLES[0].userAgent }),
        { at: "2026-12-21T12:00:00Z", userAgent: null },
      ]);

      const expected = (field: "device" | "browser") => {
        const counts = new Map<string, number>([["Other", 1]]); // the null User-Agent
        for (const sample of USER_AGENT_SAMPLES) counts.set(sample[field], (counts.get(sample[field]) ?? 0) + 1);
        counts.set(USER_AGENT_SAMPLES[0][field], (counts.get(USER_AGENT_SAMPLES[0][field]) ?? 0) + 2);
        return [...counts].map(([name, clicks]) => ({ name, clicks })).sort(byClicksThenName);
      };

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.devices).toEqual(expected("device"));
      expect(report?.browsers).toEqual(expected("browser"));
      expect(report?.totals.inRange).toBe(USER_AGENT_SAMPLES.length + 3);
      expectTotalsAgree(report!);

      const json = JSON.stringify(report);
      for (const { userAgent } of USER_AGENT_SAMPLES) expect(json).not.toContain(userAgent);
      expect(json).not.toContain("userAgent");
    });

    it("with more than 1,000 distinct User-Agents, those beyond the limit count as Other and every total still agrees", async () => {
      const { alice, link } = await aliceWithLink();
      // 1,005 different Chrome-on-Windows strings, one click each.
      const base = USER_AGENT_SAMPLES[0].userAgent;
      await addClicks(
        link.id,
        Array.from({ length: 1005 }, (_, i) => ({ at: "2026-12-21T10:00:00Z", userAgent: `${base} Build/${i}` })),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.totals.inRange).toBe(1005);
      expect(report?.devices).toEqual([
        { name: "Desktop", clicks: 1000 },
        { name: "Other", clicks: 5 },
      ]);
      expect(report?.browsers).toEqual([
        { name: "Chrome", clicks: 1000 },
        { name: "Other", clicks: 5 },
      ]);
      expectTotalsAgree(report!);
    });

    // Referrers and User-Agents are grouped in one query: a NULL in one list must
    // not be mistaken for a row of the other.
    it("keeps a NULL referrer and a NULL User-Agent in their own lists", async () => {
      const { alice, link } = await aliceWithLink();
      const chrome = USER_AGENT_SAMPLES[0]; // Desktop, Chrome
      await addClicks(link.id, [
        ...repeat(3, { at: "2026-12-21T10:00:00Z", referrer: null, userAgent: chrome.userAgent }),
        ...repeat(2, { at: "2026-12-21T10:00:00Z", referrer: "https://a.example", userAgent: null }),
        { at: "2026-12-21T10:00:00Z", referrer: null, userAgent: null },
      ]);

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.referrers).toEqual([
        { referrer: null, clicks: 4 },
        { referrer: "https://a.example", clicks: 2 },
      ]);
      expect(report?.otherReferrerClicks).toBe(0);
      expect(report?.devices).toEqual([
        { name: chrome.device, clicks: 3 },
        { name: "Other", clicks: 3 },
      ]);
      expect(report?.browsers).toEqual([
        { name: chrome.browser, clicks: 3 },
        { name: "Other", clicks: 3 },
      ]);
      expectTotalsAgree(report!);
    });

    it("orders referrers with equal clicks by value, NULL first", async () => {
      const { alice, link } = await aliceWithLink();
      await addClicks(link.id, [
        ...repeat(2, { at: "2026-12-21T10:00:00Z", referrer: "https://b.example" }),
        ...repeat(2, { at: "2026-12-21T10:00:00Z", referrer: "https://a.example" }),
        ...repeat(2, { at: "2026-12-21T10:00:00Z", referrer: null }),
        { at: "2026-12-21T10:00:00Z", referrer: "https://c.example" },
      ]);

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(report?.referrers.map((row) => row.referrer)).toEqual([
        null,
        "https://a.example",
        "https://b.example",
        "https://c.example",
      ]);
    });

    // Both limits at once: each list is cut to its own limit, not a shared one.
    it("with more than 10 referrers and 1,000 User-Agents, each list keeps its own limit and every total agrees", async () => {
      const { alice, link } = await aliceWithLink();
      const base = USER_AGENT_SAMPLES[0].userAgent;
      // 1,010 clicks: referrers null and site-1..site-12 in turn; 5 clicks with no
      // User-Agent, then 1,005 different User-Agents with one click each.
      await addClicks(
        link.id,
        Array.from({ length: 1010 }, (_, i) => ({
          at: "2026-12-21T10:00:00Z",
          referrer: i % 13 === 0 ? null : `https://site-${i % 13}.example`,
          userAgent: i < 5 ? null : `${base} Build/${i}`,
        })),
      );

      const report = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      // 1,010 = 13 × 77 + 9: null and site-1..site-8 have 78 clicks, site-9..site-12 have 77.
      expect(report?.referrers).toEqual([
        { referrer: null, clicks: 78 },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ referrer: `https://site-${n}.example`, clicks: 78 })),
        { referrer: "https://site-10.example", clicks: 77 },
      ]);
      expect(report?.otherReferrerClicks).toBe(3 * 77);
      // The NULL group ranks first, so 999 User-Agents fit; the other 6 and the NULL group are Other.
      expect(report?.devices).toEqual([
        { name: "Desktop", clicks: 999 },
        { name: "Other", clicks: 11 },
      ]);
      expectTotalsAgree(report!);
    });

    it("account top links: at most 10, sorted by clicks, only links with clicks in the period", async () => {
      const alice = await makeUser("alice");
      const links: Link[] = [];
      for (let n = 1; n <= 12; n++) {
        const link = await makeLink(alice.id, `link-${String(n).padStart(2, "0")}`);
        await addClicks(link.id, repeat(n, { at: "2026-12-21T10:00:00Z" }));
        links.push(link);
      }
      await makeLink(alice.id, "no-clicks");
      const oldOnly = await makeLink(alice.id, "old-only");
      await addClicks(oldOnly.id, repeat(50, { at: "2025-01-01T10:00:00Z" }));

      const report = await getAccountAnalytics(prisma, alice.id, query("UTC", 7), NOW);
      expect(report.topLinks).toEqual(
        [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((n) => ({
          id: links[n - 1]!.id,
          code: links[n - 1]!.shortCode,
          originalUrl: links[n - 1]!.originalUrl,
          clicks: n,
        })),
      );
      expect(report.totals).toEqual({ inRange: 78, allTime: 128 });
      expectTotalsAgree(report);
    });
  });

  describe("consistency", () => {
    // Each report reads inside one RepeatableRead transaction, so all its numbers
    // come from the same snapshot. While new clicks keep arriving, a report built
    // from separate reads could disagree with itself. All clicks here are inside
    // the period, so allTime must also equal inRange exactly.
    // A race test can show a problem but cannot prove its absence.
    it("every total in a report agrees while clicks are being added at the same time", async () => {
      const { alice, link } = await aliceWithLink();
      const click = (i: number): ClickSpec => ({
        at: `2026-12-2${1 + (i % 2)}T0${i % 10}:00:00Z`,
        referrer: i % 3 === 0 ? null : `https://r${i % 13}.example/`,
        userAgent: USER_AGENT_SAMPLES[i % USER_AGENT_SAMPLES.length]!.userAgent,
      });
      await addClicks(link.id, Array.from({ length: 50 }, (_, i) => click(i)));

      const writes = Array.from({ length: 20 }, (_, batch) =>
        addClicks(link.id, Array.from({ length: 25 }, (_, i) => click(batch * 25 + i))),
      );
      const reads = Array.from({ length: 20 }, () => getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW));
      const [reports] = await Promise.all([Promise.all(reads), Promise.all(writes)]);

      for (const report of reports) {
        expectTotalsAgree(report!);
        expect(report!.totals.allTime).toBe(report!.totals.inRange);
      }
      const final = await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW);
      expect(final?.totals).toEqual({ inRange: 550, allTime: 550 });
    });
  });

  describe("time zones PostgreSQL does not know", () => {
    it("throws UnsupportedTimeZoneError for a zone PostgreSQL rejects, from both reports", async () => {
      const { alice, link } = await aliceWithLink();
      // Passed straight to the service, skipping the route's format check.
      await expect(getLinkAnalytics(prisma, alice.id, link.id, query("Nope/Zone"), NOW)).rejects.toBeInstanceOf(
        UnsupportedTimeZoneError,
      );
      await expect(getAccountAnalytics(prisma, alice.id, query("Nope/Zone"), NOW)).rejects.toBeInstanceOf(
        UnsupportedTimeZoneError,
      );
    });

    it("does not turn a different database error into UnsupportedTimeZoneError", async () => {
      // A user id that is not a UUID makes PostgreSQL fail with another error
      // code (22P02) after the period query has succeeded.
      const failure = await getAccountAnalytics(prisma, "not-a-uuid", query("UTC"), NOW).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(UnsupportedTimeZoneError);
    });
  });
});
