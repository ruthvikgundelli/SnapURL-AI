import { z } from "zod";

// Also the answer when PostgreSQL refuses a zone that passes the check below.
export const TIME_ZONE_RULE = "timeZone must be a supported IANA time zone, such as Asia/Kolkata";
const TIME_ZONE_MAX_LENGTH = 64;
const DAYS_RULE = "days must be a whole number from 1 to 365";

function isKnownToNode(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

// Only "UTC" or an Area/City name. Node also accepts abbreviations and offsets,
// but PostgreSQL can read them differently: IST is India to Node and Israel to
// PostgreSQL, and +05:30 has the opposite sign. This is only the format check:
// PostgreSQL makes the final decision when the report runs.
const isTimeZoneName = (value: string) =>
  value.length <= TIME_ZONE_MAX_LENGTH && (value === "UTC" || (/^[A-Za-z].*\//.test(value) && isKnownToNode(value)));

// Digits only: Number() alone would also accept "1e2", "+30", "30.0" and " 30 ".
const isDayCount = (value: string) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 365;

const emptyToDefault = (value: unknown) => (value === "" ? undefined : value);

// Query of both analytics endpoints. Express gives strings, or arrays when a
// parameter is repeated (refused). Empty days or interval means the default.
// Unknown parameters are ignored, as is usual for GET.
export const analyticsQuery = z.object({
  timeZone: z.string({ error: TIME_ZONE_RULE }).refine(isTimeZoneName, { error: TIME_ZONE_RULE }),
  days: z.preprocess(
    emptyToDefault,
    z.string({ error: DAYS_RULE }).refine(isDayCount, { error: DAYS_RULE }).transform(Number).default(30),
  ),
  interval: z.preprocess(
    emptyToDefault,
    z.enum(["day", "week", "month"], { error: "interval must be day, week or month" }).default("day"),
  ),
});

export type AnalyticsQuery = z.infer<typeof analyticsQuery>;
