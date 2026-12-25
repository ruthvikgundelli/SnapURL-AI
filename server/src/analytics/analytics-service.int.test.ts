import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { USER_AGENT_SAMPLES } from "../../test/user-agents.js";
import { Prisma, type Link, type PrismaClient } from "../generated/prisma/client.js";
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

  // Expected numbers here are worked out by hand from the inserted clicks. Groups
  // of 1, 2, 4, 8... clicks give every wrong combination its own total.
  describe("account reports and exact period edges", () => {
    const CHROME = USER_AGENT_SAMPLES[0].userAgent; // Desktop, Chrome
    const doubling = (times: string[]): ClickSpec[] => times.flatMap((at, i) => repeat(2 ** i, { at }));

    // Spreads the clicks over two links, so an account report has to combine them.
    async function accountWithClicks(clicks: ClickSpec[]) {
      const alice = await makeUser("alice");
      const one = await makeLink(alice.id, "alice-one");
      const two = await makeLink(alice.id, "alice-two");
      await addClicks(one.id, clicks.filter((_, i) => i % 2 === 0));
      await addClicks(two.id, clicks.filter((_, i) => i % 2 === 1));
      return { alice, one, two };
    }

    it("both reports include a click exactly at the start, exclude one exactly at the end, and keep all in allTime", async () => {
      const { alice, link } = await aliceWithLink();
      // 7 days in Kolkata: 16 Dec 00:00 (15 Dec 18:30Z) up to 23 Dec 00:00 (22 Dec 18:30Z).
      const outside = { referrer: "https://outside.example/", userAgent: null };
      await addClicks(link.id, [
        { at: "2026-12-15T18:29:59.999Z", ...outside }, // just before the start
        ...repeat(2, { at: "2026-12-15T18:30:00.000Z", referrer: "https://first.example/", userAgent: CHROME }),
        ...repeat(4, { at: "2026-12-22T18:29:59.999Z", referrer: "https://last.example/", userAgent: CHROME }),
        ...repeat(8, { at: "2026-12-22T18:30:00.000Z", ...outside }), // exactly at the end
        ...repeat(16, { at: "2026-12-24T10:00:00.000Z", ...outside }), // after the last day
      ]);

      const expected = {
        range: { timeZone: "Asia/Kolkata", from: "2026-12-16", to: "2026-12-22", interval: "day" },
        totals: { inRange: 2 + 4, allTime: 1 + 2 + 4 + 8 + 16 },
        series: [
          { date: "2026-12-16", clicks: 2 },
          { date: "2026-12-17", clicks: 0 },
          { date: "2026-12-18", clicks: 0 },
          { date: "2026-12-19", clicks: 0 },
          { date: "2026-12-20", clicks: 0 },
          { date: "2026-12-21", clicks: 0 },
          { date: "2026-12-22", clicks: 4 },
        ],
        referrers: [
          { referrer: "https://last.example/", clicks: 4 },
          { referrer: "https://first.example/", clicks: 2 },
        ],
        otherReferrerClicks: 0,
        devices: [{ name: "Desktop", clicks: 6 }],
        browsers: [{ name: "Chrome", clicks: 6 }],
      };
      const account = await getAccountAnalytics(prisma, alice.id, query("Asia/Kolkata", 7), NOW);
      expect(account).toEqual({
        ...expected,
        topLinks: [{ id: link.id, code: "alice-link", originalUrl: "https://alice-link.example/", clicks: 6 }],
      });
      expect(await getLinkAnalytics(prisma, alice.id, link.id, query("Asia/Kolkata", 7), NOW)).toEqual({ ...expected, link });
    });

    it("both reports leave out a NULL referrer and NULL User-Agent that appear only outside the period", async () => {
      const { alice, link } = await aliceWithLink();
      await addClicks(link.id, [
        ...repeat(5, { at: "2026-12-10T10:00:00Z" }), // before the 7 days
        ...repeat(2, { at: "2026-12-20T10:00:00Z", referrer: "https://a.example/", userAgent: CHROME }),
        ...repeat(3, { at: "2026-12-23T10:00:00Z" }), // after them
      ]);

      const expected = {
        totals: { inRange: 2, allTime: 10 },
        referrers: [{ referrer: "https://a.example/", clicks: 2 }],
        otherReferrerClicks: 0,
        devices: [{ name: "Desktop", clicks: 2 }],
        browsers: [{ name: "Chrome", clicks: 2 }],
      };
      expect(await getAccountAnalytics(prisma, alice.id, query("UTC", 7), NOW)).toMatchObject(expected);
      expect(await getLinkAnalytics(prisma, alice.id, link.id, query("UTC", 7), NOW)).toMatchObject(expected);
    });

    it("orders top links with equal clicks by short code, including which one takes tenth place", async () => {
      const alice = await makeUser("alice");
      // Tied links are created in reverse, so creation order cannot give the right answer.
      const counts: [code: string, clicks: number][] = [
        ["last-c", 2], ["last-b", 2], ["last-a", 2],
        ["mid-3", 3], ["mid-4", 4], ["mid-5", 5], ["mid-6", 6], ["mid-7", 7], ["mid-8", 8], ["mid-9", 9],
        ["top-b", 20], ["top-a", 20],
      ];
      for (const [code, clicks] of counts) {
        const link = await makeLink(alice.id, code);
        await addClicks(link.id, repeat(clicks, { at: "2026-12-21T10:00:00Z" }));
      }

      const report = await getAccountAnalytics(prisma, alice.id, query("UTC", 7), NOW);
      expect(report.topLinks.map(({ code, clicks }) => [code, clicks])).toEqual([
        ["top-a", 20], ["top-b", 20],
        ["mid-9", 9], ["mid-8", 8], ["mid-7", 7], ["mid-6", 6], ["mid-5", 5], ["mid-4", 4], ["mid-3", 3],
        ["last-a", 2],
      ]);
      // The two links left out still count: 40 + 42 + 6.
      expect(report.totals).toEqual({ inRange: 88, allTime: 88 });
    });

    it("account weeks have the right edges when New York's clocks go forward inside the period", async () => {
      // Thu 26 Feb to Wed 11 Mar 2026. Midnight is 05:00Z until 8 March, then 04:00Z.
      const { alice } = await accountWithClicks(
        doubling([
          "2026-02-26T04:59:59.999Z", // 1: before the period
          "2026-02-26T05:00:00.000Z", // 2: its first instant, week of Mon 23 Feb
          "2026-03-02T04:59:59.999Z", // 4: the last instant of that week
          "2026-03-02T05:00:00.000Z", // 8: week of Mon 2 Mar
          "2026-03-09T03:59:59.999Z", // 16: the last instant of that 167-hour week
          "2026-03-09T04:00:00.000Z", // 32: week of Mon 9 Mar
          "2026-03-12T03:59:59.999Z", // 64: the period's last instant
          "2026-03-12T04:00:00.000Z", // 128: exactly at the end, so outside
        ]),
      );

      const now = new Date("2026-03-11T12:00:00Z");
      const report = await getAccountAnalytics(prisma, alice.id, query("America/New_York", 14, "week"), now);
      expect(report.range).toEqual({ timeZone: "America/New_York", from: "2026-02-26", to: "2026-03-11", interval: "week" });
      expect(report.series).toEqual([
        { date: "2026-02-23", clicks: 2 + 4 },
        { date: "2026-03-02", clicks: 8 + 16 },
        { date: "2026-03-09", clicks: 32 + 64 },
      ]);
      expect(report.totals).toEqual({ inRange: 126, allTime: 255 });
    });

    it("account months have the right edges when New York's clocks go back inside the period", async () => {
      // 24 Oct to 2 Dec 2026. Midnight is 04:00Z up to 1 November, then 05:00Z.
      const { alice } = await accountWithClicks(
        doubling([
          "2026-10-24T03:59:59.999Z", // 1: before the period
          "2026-10-24T04:00:00.000Z", // 2: its first instant
          "2026-11-01T03:59:59.999Z", // 4: the last instant of October
          "2026-11-01T04:00:00.000Z", // 8: 1 November
          "2026-12-01T04:59:59.999Z", // 16: the last instant of November
          "2026-12-01T05:00:00.000Z", // 32: 1 December
          "2026-12-03T04:59:59.999Z", // 64: the period's last instant
          "2026-12-03T05:00:00.000Z", // 128: exactly at the end, so outside
        ]),
      );

      const now = new Date("2026-12-02T12:00:00Z");
      const report = await getAccountAnalytics(prisma, alice.id, query("America/New_York", 40, "month"), now);
      expect(report.range).toEqual({ timeZone: "America/New_York", from: "2026-10-24", to: "2026-12-02", interval: "month" });
      expect(report.series).toEqual([
        { date: "2026-10-01", clicks: 2 + 4 },
        { date: "2026-11-01", clicks: 8 + 16 },
        { date: "2026-12-01", clicks: 32 + 64 },
      ]);
      expect(report.totals).toEqual({ inRange: 126, allTime: 255 });
    });

    // A one-day period puts both of its edges on the day the clocks change.
    it.each([
      { day: "23-hour", timeZone: "America/New_York", date: "2026-03-08", start: "2026-03-08T05:00:00Z", end: "2026-03-09T04:00:00Z" },
      { day: "25-hour", timeZone: "America/New_York", date: "2026-11-01", start: "2026-11-01T04:00:00Z", end: "2026-11-02T05:00:00Z" },
      { day: "no-midnight", timeZone: "America/Santiago", date: "2026-09-06", start: "2026-09-06T04:00:00Z", end: "2026-09-07T03:00:00Z" },
    ])("an account period of one $day day ($timeZone, $date) has exact edges", async ({ timeZone, date, start, end }) => {
      const justBefore = (at: string) => new Date(Date.parse(at) - 1).toISOString();
      const { alice } = await accountWithClicks(doubling([justBefore(start), start, justBefore(end), end]));

      const report = await getAccountAnalytics(prisma, alice.id, query(timeZone, 1), new Date(`${date}T16:00:00Z`));
      expect(report.series).toEqual([{ date, clicks: 2 + 4 }]);
      expect(report.totals).toEqual({ inRange: 6, allTime: 15 });
    });

    it("an account with more than 10 referrers and 1,000 User-Agents keeps each limit across its links", async () => {
      // 1,010 clicks in the period: referrers null and site-1..site-12 in turn, 5 clicks
      // with no User-Agent, then 1,005 different ones. Plus 3 clicks before the period.
      const { alice, one, two } = await accountWithClicks([
        ...Array.from({ length: 1010 }, (_, i) => ({
          at: "2026-12-21T10:00:00Z",
          referrer: i % 13 === 0 ? null : `https://site-${i % 13}.example`,
          userAgent: i < 5 ? null : `${CHROME} Build/${i}`,
        })),
        ...repeat(3, { at: "2026-12-01T10:00:00Z", referrer: "https://old.example" }),
      ]);

      const report = await getAccountAnalytics(prisma, alice.id, query("UTC", 7), NOW);
      expect(report.totals).toEqual({ inRange: 1010, allTime: 1013 });
      // 1,010 = 13 × 77 + 9: null and site-1..site-8 have 78 clicks, site-9..site-12 have 77.
      expect(report.referrers).toEqual([
        { referrer: null, clicks: 78 },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ referrer: `https://site-${n}.example`, clicks: 78 })),
        { referrer: "https://site-10.example", clicks: 77 },
      ]);
      expect(report.otherReferrerClicks).toBe(3 * 77);
      // The NULL group ranks first, so 999 User-Agents fit; the other 6 and the 5 NULLs are Other.
      expect(report.devices).toEqual([{ name: "Desktop", clicks: 999 }, { name: "Other", clicks: 11 }]);
      expect(report.browsers).toEqual([{ name: "Chrome", clicks: 999 }, { name: "Other", clicks: 11 }]);
      expect(report.topLinks.map(({ id, clicks }) => [id, clicks])).toEqual([[one.id, 505], [two.id, 505]]);
    });

    it("another user's clicks at the same instants never reach any part of an account report", async () => {
      const alice = await makeUser("alice");
      const bob = await makeUser("bob");
      const aliceLink = await makeLink(alice.id, "alice-link");
      const bobLink = await makeLink(bob.id, "bob-link");
      // Same times, referrer and User-Agent for both, so only ownership separates them.
      const clicks = (before: number, inside: number, after: number) => [
        ...repeat(before, { at: "2026-12-10T10:00:00Z", referrer: "https://same.example/", userAgent: CHROME }),
        ...repeat(inside, { at: "2026-12-21T10:00:00Z", referrer: "https://same.example/", userAgent: CHROME }),
        ...repeat(after, { at: "2026-12-23T10:00:00Z", referrer: "https://same.example/", userAgent: CHROME }),
      ];
      await addClicks(aliceLink.id, clicks(1, 2, 4));
      await addClicks(bobLink.id, clicks(8, 16, 32));

      const expected = (link: Link, inRange: number, allTime: number) => ({
        range: { timeZone: "UTC", from: "2026-12-21", to: "2026-12-22", interval: "day" },
        totals: { inRange, allTime },
        series: [
          { date: "2026-12-21", clicks: inRange },
          { date: "2026-12-22", clicks: 0 },
        ],
        referrers: [{ referrer: "https://same.example/", clicks: inRange }],
        otherReferrerClicks: 0,
        devices: [{ name: "Desktop", clicks: inRange }],
        browsers: [{ name: "Chrome", clicks: inRange }],
        topLinks: [{ id: link.id, code: link.shortCode, originalUrl: link.originalUrl, clicks: inRange }],
      });
      expect(await getAccountAnalytics(prisma, alice.id, query("UTC", 2), NOW)).toEqual(expected(aliceLink, 2, 7));
      expect(await getAccountAnalytics(prisma, bob.id, query("UTC", 2), NOW)).toEqual(expected(bobLink, 16, 56));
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

  describe("click rows read per account report", () => {
    // Runs the real service, but counts the click rows (table and index entries)
    // PostgreSQL reads between the start and end of its transaction. The counter
    // can still hold earlier work from the same connection, so only the difference
    // counts. Sequential scans are off because on a tiny table the planner prefers
    // them to the index that a large table uses.
    async function rowsRead(run: (client: PrismaClient) => Promise<unknown>): Promise<number> {
      let read = -1;
      const counter = () => prisma.$queryRaw<{ rows: number }[]>`
        SELECT sum(pg_stat_get_xact_tuples_returned(oid))::int AS rows FROM (
          SELECT 'clicks'::regclass::oid AS oid
          UNION ALL SELECT indexrelid FROM pg_index WHERE indrelid = 'clicks'::regclass) r`;
      const transaction = async (statements: Prisma.PrismaPromise<unknown>[], options: object) => {
        const results = await prisma.$transaction(
          [prisma.$executeRaw`SET LOCAL enable_seqscan = off`, counter(), ...statements, counter()],
          options,
        );
        const rows = (result: unknown) => (result as { rows: number }[])[0]!.rows;
        read = rows(results.at(-1)) - rows(results[1]);
        return results.slice(2, -1);
      };
      await run(
        new Proxy(prisma, { get: (target, key) => (key === "$transaction" ? transaction : Reflect.get(target, key)) }),
      );
      return read;
    }

    // A8 part 2: the totals, series, breakdowns and top links each read every
    // click in the period again. At 1 million clicks that made reports too slow
    // for the rate they arrived at, so they piled up and redirects slowed down.
    it.each([7, 365])("reads each of the account's clicks once for a %i-day report, however many sections it has", async (days) => {
      const { alice, link } = await aliceWithLink();
      const second = await makeLink(alice.id, "second1");
      await addClicks(link.id, repeat(600, { at: "2026-12-20T10:00:00Z", referrer: "https://a.example/" }));
      await addClicks(second.id, repeat(300, { at: "2026-12-21T10:00:00Z", userAgent: "curl/8" }));
      await addClicks(link.id, repeat(100, { at: "2024-01-01T00:00:00Z" })); // before both periods

      let report: AnalyticsReport | undefined;
      const read = await rowsRead(async (client) => {
        report = await getAccountAnalytics(client, alice.id, query("UTC", days), NOW);
      });

      expect(report?.totals).toEqual({ inRange: 900, allTime: 1000 });
      // Planning can also read a few index entries, depending on what statistics
      // the table has. One more read of the period would add 900.
      expect(read).toBeGreaterThanOrEqual(1000);
      expect(read).toBeLessThan(1100);
    });

    // With PostgreSQL's default 4 MB, counting many links and referrers at once
    // sorted every click and spilled to disk, slower than separate queries.
    it("counts an account with many links and referrers without temporary files", async () => {
      const alice = await makeUser("alice");
      await prisma.$executeRaw`INSERT INTO links (id, user_id, short_code, original_url, updated_at)
        SELECT gen_random_uuid(), ${alice.id}::uuid, 'many-' || i, 'https://example.com/' || i, now() FROM generate_series(1, 500) i`;
      await prisma.$executeRaw`INSERT INTO clicks (id, link_id, clicked_at, referrer, user_agent)
        SELECT gen_random_uuid(), l.id, ${NOW}::timestamptz - (i % 360) * interval '1 day',
          'https://site' || (i * 101 + l.n) % 20000 || '.example/', 'agent ' || i % 200
        FROM (SELECT id, row_number() OVER () AS n FROM links) l, generate_series(1, 200) i`;
      await prisma.$executeRaw`ANALYZE clicks`;

      let tempBlocks = -1;
      const transaction = async (statements: Prisma.PrismaPromise<unknown>[], options: object) => {
        const results = await prisma.$transaction(statements, options);
        const plan = results.at(-1) as { "QUERY PLAN": { Plan: { "Temp Written Blocks": number } }[] }[];
        tempBlocks = plan[0]!["QUERY PLAN"][0]!.Plan["Temp Written Blocks"];
        throw new Error("measured"); // a plan isn't report rows, so stop here
      };
      const explain = (strings: TemplateStringsArray, ...values: unknown[]) =>
        strings.join("").includes("GROUPING SETS")
          ? prisma.$queryRaw`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${Prisma.sql(strings, ...values)}`
          : prisma.$queryRaw(strings, ...values);
      const client = new Proxy(prisma, {
        get: (target, key) => (key === "$transaction" ? transaction : key === "$queryRaw" ? explain : Reflect.get(target, key)),
      });
      await expect(getAccountAnalytics(client, alice.id, query("UTC", 365), NOW)).rejects.toThrow("measured");
      expect(tempBlocks).toBe(0);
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
