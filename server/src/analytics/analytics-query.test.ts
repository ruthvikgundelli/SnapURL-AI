import { describe, expect, it } from "vitest";
import { analyticsQuery, TIME_ZONE_RULE } from "./analytics-query.js";

const DAYS_RULE = "days must be a whole number from 1 to 365";
const INTERVAL_RULE = "interval must be day, week or month";

const parse = (input: object) => analyticsQuery.parse({ timeZone: "UTC", ...input });
// The field paths and messages of a failed parse, as the route will send them.
const issuesOf = (input: object) =>
  analyticsQuery.safeParse(input).error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];

describe("analyticsQuery", () => {
  it("defaults to 30 days by day, including when they are empty", () => {
    const defaults = { timeZone: "UTC", days: 30, interval: "day" };
    expect(analyticsQuery.parse({ timeZone: "UTC" })).toEqual(defaults);
    expect(analyticsQuery.parse({ timeZone: "UTC", days: "", interval: "" })).toEqual(defaults);
  });

  // GET is safe to call with extra parameters, e.g. a cache buster.
  it("ignores unknown parameters", () => {
    expect(parse({ _: "123" })).toEqual({ timeZone: "UTC", days: 30, interval: "day" });
  });

  it("reports every invalid parameter at once", () => {
    expect(issuesOf({ days: "0", interval: "year" })).toEqual([
      { path: "timeZone", message: TIME_ZONE_RULE },
      { path: "days", message: DAYS_RULE },
      { path: "interval", message: INTERVAL_RULE },
    ]);
  });
});

describe("analyticsQuery timeZone", () => {
  // Asia/Calcutta is an alias that browsers often report for India.
  it.each(["UTC", "Asia/Kolkata", "Asia/Calcutta", "America/New_York", "America/Argentina/Buenos_Aires"])(
    "accepts %s and keeps it as sent",
    (timeZone) => {
      expect(parse({ timeZone }).timeZone).toBe(timeZone);
    },
  );

  // This only checks the format and Node's list. PostgreSQL does not know this
  // zone, and it decides later, when the report runs.
  it("accepts a zone that Node knows, even if PostgreSQL will refuse it", () => {
    expect(parse({ timeZone: "US/Pacific-New" }).timeZone).toBe("US/Pacific-New");
  });

  // Node accepts the abbreviations and offsets, but PostgreSQL reads some of
  // them differently: IST is India to one and Israel to the other.
  it.each([
    ["a missing value", undefined],
    ["an empty value", ""],
    ["a repeated value", ["UTC", "Asia/Kolkata"]],
    ["the abbreviation IST", "IST"],
    ["the abbreviation CET", "CET"],
    ["the abbreviation GMT", "GMT"],
    ["lowercase utc", "utc"],
    ["the offset +05:30", "+05:30"],
    ["the offset -08", "-08"],
    ["an unknown zone", "Nope/Zone"],
    ["a leading slash", "/Asia/Kolkata"],
    ["surrounding spaces", " Asia/Kolkata "],
    ["more than 64 characters", `Asia/${"K".repeat(60)}`],
  ])("rejects %s with one fixed message", (_label, timeZone) => {
    expect(issuesOf({ timeZone })).toEqual([{ path: "timeZone", message: TIME_ZONE_RULE }]);
  });
});

describe("analyticsQuery days", () => {
  it.each([["1", 1], ["30", 30], ["365", 365]])("accepts %s as a number", (days, expected) => {
    expect(parse({ days }).days).toBe(expected);
  });

  it.each([["0"], ["366"], ["-1"], ["1.5"], ["abc"], [["7", "30"]]])("rejects %j", (days) => {
    expect(issuesOf({ timeZone: "UTC", days })).toEqual([{ path: "days", message: DAYS_RULE }]);
  });

  // Number() would read all of these as whole numbers from 1 to 365.
  it.each(["1e2", "1e1", "0x10", "+30", "30.0", " 30", "30 ", " 30 "])("rejects %j, which is not a plain whole number", (days) => {
    expect(issuesOf({ timeZone: "UTC", days })).toEqual([{ path: "days", message: DAYS_RULE }]);
  });
});

describe("analyticsQuery interval", () => {
  it.each(["day", "week", "month"])("accepts %s", (interval) => {
    expect(parse({ interval }).interval).toBe(interval);
  });

  it.each([["year"], ["Day"], [["day", "week"]]])("rejects %j", (interval) => {
    expect(issuesOf({ timeZone: "UTC", interval })).toEqual([{ path: "interval", message: INTERVAL_RULE }]);
  });
});
