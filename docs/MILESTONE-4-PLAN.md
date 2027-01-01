# Milestone 4: Analytics — implementation plan

Written 2026-12-22 against `develop` at `3916f13`. **Revision 2, approved 2026-12-22**, with the A8 targets accepted and PR #1 left alone. This is the plan as approved; progress is tracked in `STATE.md`.

**B8 documentation approved 2026-12-28.** The plan is kept as approved, with three corrections: the link analytics page route, the exception to "No migration", and the completed [final checklist](#final-verification-checklist).

## Context
SnapURL-AI already records clicks (Milestone 3), but a link owner has no way to see them, and `client/` is one status page. Milestone 4 adds an analytics API and the smallest web app that makes it usable: register, log in, create links, see how they perform.

**Approved decisions (not reopened)**
1. Reports use the viewer's local timezone; storage stays UTC.
2. Device and browser come from a small built-in classifier.
3. Minimal frontend inside M4: M4A is the backend, M4B is the client.
4. Live queries on `clicks`: no totals table, no cache.

**Fixed limits:** no microservices, Redis, IP reading, unique visitors or country stats. The redirect, click buffer and database schema don't change. **No migration.** *Exception, approved during A8: one index migration and three click-recording changes. See the [final checklist](#final-verification-checklist).*

## Order at a glance
| # | Task | Depends on | Size |
|---|---|---|---|
| P0 | Cubot bot-filter fix (separate prerequisite) | – | XS |
| A1 | Save this plan; correct STATE.md | P0 | XS |
| A2 | User-Agent classifier (pure) | A1 | S |
| A3 | Query validation (pure) | A1 | S |
| A4 | Analytics service (SQL) | A2, A3 | M |
| A5 | `GET /api/analytics/links/:id` | A4 | S |
| A6 | `GET /api/analytics` (whole account) | A5 | S |
| A7 | Varied sample-data script | A2 | S |
| A8 | Performance and redirect-safety check | A6, A7 | S |
| A9 | M4A documentation and STATE.md | A8 | S |
| B1 | Client test setup and API module | A6 | S |
| B2 | Routing and session state | B1 | M |
| B3 | Login, register, logout | B2 | S |
| B4 | My Links: list, create, copy | B3 | M |
| B5 | Dashboard and chart | B3 | M |
| B6 | Link analytics page | B4, B5 | S |
| B7 | Browser and accessibility check | B6 | S |
| B8 | M4 documentation and closure | B7 | S |

M4A can be reviewed and merged before M4B starts.

## Ground rules for every task
- Tests first (red, then green). Smallest diff. Functions about 25 lines, files about 150.
- Nothing is staged, committed, pushed or merged without your approval. Show the staged list and full diff first.
- **Off-limits:** `frontend/` (including its deleted `.gitkeep`), `experiment/`, `HANDOFF.md`, `docs/PROJECT-OVERVIEW.md`. The working rules file stays local.
- **Server check**, in `server/`: `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npm run build`, then `git diff --check`. Expected: all exit 0 and no existing test lost. Last recorded baseline: 504 unit, 110 integration, at `e92c958`; P0 re-runs it. Remove `dist/` afterwards.
- **Client check**, in `client/`: `npm run lint`, `npm run typecheck`, `npm test` (from B1), `npm run build`. Expected: all exit 0.
- **Git:** creating a branch, staging, committing, pushing and merging each need your approval. No history changes. PR #1 is not merged or edited. Before A1, I ask which branch M4A starts from, because P0 may not be in `develop` yet.
- Report real counts. Never claim a check that wasn't run.

---

## Settled details

### API
| Endpoint | Returns |
|---|---|
| `GET /api/analytics` | All the caller's links combined, plus their top links |
| `GET /api/analytics/links/:id` | One of the caller's links |

One request fills one page, so its numbers always agree with each other.

**Query parameters (same for both)**
| Name | Rule |
|---|---|
| `timeZone` | **Required.** `UTC` or an `Area/City` IANA name such as `Asia/Kolkata`, at most 64 characters. See "Timezone handling". |
| `days` | Whole number 1–365. Default **30**. |
| `interval` | `day` (default), `week` or `month`. |

The period is the last `days` local calendar days, **ending today** in `timeZone`. PostgreSQL works out the dates, so a wrong browser clock can't shift them. Custom start and end dates are left out of M4.

**Shared response**
```json
{
  "range": { "timeZone": "Asia/Kolkata", "from": "2026-11-23", "to": "2026-12-22", "interval": "day" },
  "totals": { "inRange": 42, "allTime": 118 },
  "series": [{ "date": "2026-11-23", "clicks": 0 }],
  "referrers": [{ "referrer": null, "clicks": 20 }, { "referrer": "https://news.example", "clicks": 9 }],
  "otherReferrerClicks": 13,
  "devices": [{ "name": "Mobile", "clicks": 30 }, { "name": "Desktop", "clicks": 12 }],
  "browsers": [{ "name": "Chrome", "clicks": 25 }, { "name": "Safari", "clicks": 17 }]
}
```
- The link endpoint adds `"link"`: the existing `LinkResponse` from `toLinkResponse`.
- The account endpoint adds `"topLinks"`: up to 10 of `{ "id", "code", "originalUrl", "clicks" }` with at least one click in the period.
- `inRange` is the sum of `series`. Referrers plus `otherReferrerClicks`, devices, and browsers each add up to `inRange`.
- Lists are sorted by clicks, then name. Empty categories are omitted. Raw User-Agents are never returned.
- `Cache-Control: no-store`.

**Errors (existing shapes)**
| Status | When |
|---|---|
| 401 | No valid session |
| 429 | Over 60 analytics requests per user per minute, with `Retry-After` |
| 404 `Link not found` | Malformed id, missing link or someone else's link: identical |
| 400 `Invalid query parameters` | Bad `days` or `interval`, or a `timeZone` that Node **or PostgreSQL** doesn't accept; the value is never echoed |
| 503 `Server is busy, please try again` | 2 reports are running and 20 are waiting, across both endpoints and all users, with `Retry-After: 5` |
| 500 | Anything unexpected, including the 5-second query limit |

Order of checks: session, rate limit, id format, query format, report slot (503), ownership, PostgreSQL's timezone check.

### Timezone handling
Node and PostgreSQL each carry their own timezone database, and either can be newer. Compared on this Mac (Node tz 2026e, PostgreSQL 18.6):

| Input | Node | PostgreSQL | Rule |
|---|---|---|---|
| `Asia/Kolkata`, and its alias `Asia/Calcutta` | Accepts | Accepts, same time | Allowed |
| `IST` | India | **Israel** | **Refused:** short names can mean different places |
| `CET`, `PST` and similar | Follows summer time | Fixed offset | Refused, same reason |
| `+05:30` | Ahead of UTC | **Behind** UTC | Refused |
| `US/Pacific-New` | Accepts | Rejects | 400 from PostgreSQL's check |

1. **Format check (Node):** must be exactly `UTC` or contain `/`, start with a letter, and be accepted by `Intl.DateTimeFormat`. This removes short names and offsets.
2. **PostgreSQL decides:** the service's first query asks PostgreSQL for today's date in that zone. If the zone is unknown, PostgreSQL raises code `22023`, which becomes the same 400: `{ "path": "timeZone", "message": "timeZone must be a supported IANA time zone, such as Asia/Kolkata" }`. It is never a 500. Only this small query is treated this way, so the code can't be confused with another failure.
3. **One source of truth:** PostgreSQL works out both the period and the buckets, so different rule versions can't make them disagree.
4. **In the browser:** on that one error the page retries once with `UTC` and says so: "Your timezone isn't supported, so dates are shown in UTC." Local time remains the default, as approved.

**Accepted limit:** if a country changes its clock rules, days near midnight there can be an hour off until PostgreSQL's timezone data is updated.

### Dates
- **Weeks start on Monday** (ISO 8601), which is what PostgreSQL's `date_trunc('week')` does.
- **`date` is the bucket's first calendar day.** The first week or month can start before `from`, and the first and last can be partial. Only clicks inside the period are counted; the page says so.
- **Empty buckets are returned as 0**, so the chart has no gaps.
- **Daylight saving:** a day runs from local midnight to the next local midnight, so it can be 23 or 25 hours. Adding 24 hours is never used.

Tested read-only on PostgreSQL 18.6: New York's 23- and 25-hour days, Kolkata, Santiago (where midnight itself is skipped), weeks and months. All were right.

### No-referrer clicks
Stored as `null` and returned as `null`. The page labels them **"Direct or unknown"**, because many sites and apps deliberately hide the referrer. They count in the top 10 like any other source.

### Device and browser categories
- **Devices:** Desktop, Mobile, Tablet, Other.
- **Browsers:** Chrome, Safari, Firefox, Edge, Opera, Samsung Internet, Other.

**Browser rules, checked in this order; the first match wins**
| # | Browser | Matches | Why here |
|---|---|---|---|
| 1 | Edge | `Edg/`, `EdgA/`, `EdgiOS/`, `Edge/` | Also contains `Chrome/` or `Safari/` |
| 2 | Opera | `OPR/`, `OPT/`, `OPiOS/`, `Opera` | Also contains `Chrome/` or `Safari/` |
| 3 | Samsung Internet | `SamsungBrowser/` | Also contains `Chrome/` |
| 4 | Firefox | `Firefox/`, **`FxiOS/`** | iPhone version also contains `Safari/` |
| 5 | Chrome | `Chrome/`, **`CriOS/`** | Also contains `Safari/` |
| 6 | Safari | `Version/` followed by `Safari/` | Only what's left |
| 7 | Other | Everything else | |

These rules gave the right answer for nine real-format User-Agents, including Edge, Opera, Chrome and Firefox on iPhone.

- Missing or unrecognised values are Other. Known limits: iPads usually look like Macs, Brave looks like Chrome, and in-app iPhone browsers are Other.

### Frontend dependencies
Versions checked on npm on 2026-12-22. All are MIT and have no install scripts. React 19.3.1 is installed and compatible. Pinned exactly; **your approval is needed at the install step.**

| Package | Type | Why |
|---|---|---|
| `react-router` 8.5.5 | runtime | Six pages with ids, protected pages and working Back. Hand-writing this is more code and easier to get wrong. |
| `recharts` 3.11.3 | runtime | Already in the approved stack. It's large (it brings in Redux Toolkit), so only the analytics pages load it. |
| `vitest` 5.1.2 | dev | Same runner as the server |
| `jsdom` 31.3.0 | dev | A browser-like page for tests |
| `@testing-library/react` 16.3.3, `@testing-library/dom` 10.4.2 | dev | Test pages the way a user reads them; the second is required by the first |

Not adding: a data-fetching library, form library, date library, UI kit, `user-event` or `jest-dom`.

### Node.js version
**The client needs `^22.22.2 || ^24.15.0 || >=26.0.0`**: 22.22.2 or later in 22, 24.15 or later in 24, or 26 and newer. Versions 23 and 25 are not supported. `jsdom` sets this limit; `react-router` alone needs 22.22.0. The server's own minimum stays 22.12. You run 26.13.1.

| Location | Change | Task |
|---|---|---|
| `README.md` line 64 (Prerequisites) | Replace "22.12 or newer" with the range and the reason | B1 |
| `client/README.md` | Add the requirement; none is stated today | B1 |
| `client/package.json` | Add `engines.node` with the range | B1 |
| `client/package-lock.json` | Updated by npm to match | B1 |
| `STATE.md` | Record it in the B1/B8 entry; old entries (lines 22 and 258) are history and stay | B8 |

Checked and needing no change: `server/package.json` (no `engines`), `docs/benchmarks.md` (records what was run). The repository has no `.nvmrc`, Dockerfile or CI file.

### Test data
- **Tests:** a shared list of about 15 real-format User-Agents, and explicit UTC times placed on either side of local midnight.
- **Manual use:** a repeatable script (A7), because every existing click has the User-Agent `Mozilla/5.0`.

---

## P0. Cubot bot-filter fix (prerequisite, own branch and commit)
- **Objective:** count clicks from Cubot phones. Their name contains `bot`, so they're treated as bots today.
- **Before touching anything, a fresh check** (today's results are not reused):
  1. `git fetch origin`, then `git status -sb` and `git log -1 --oneline`: on `develop`, level with `origin/develop`, nothing staged.
  2. Working tree: only the known local items (`frontend/`, `HANDOFF.md`, `docs/PROJECT-OVERVIEW.md`, `experiment/`). Anything else: stop and ask.
  3. PR #1: open, merged or closed, and its current head commit. Report it only. I don't merge or edit it.
  4. Ask before creating the branch `fix/cubot-bot-filter`.
- **Files:** modify `server/src/clicks/bot-filter.ts`, `server/src/clicks/bot-filter.test.ts`, `docs/analytics-policy.md`.
- **Approach:** in `BOT_PATTERN`, change the first word `bot` to `(?<!cu)bot`, meaning "bot, unless it follows `cu`". Nothing else changes. Update `APPROVED_PATTERN` in the test and the pattern in the policy, which a test requires to match exactly, and add one sentence on the exception.
- **API, validation, authorization:** no change.
- **Unit tests:** `CUBOT_X19` and `cubot` are counted. Googlebot, bingbot, TelegramBot, Slackbot and a plain `bot` are still filtered. A Cubot User-Agent that also contains `Googlebot` is still filtered.
- **Integration tests:** existing redirect tests stay green; no new one, since the decision is pure.
- **Edge cases:** old clicks can't be recovered, because they were never stored.
- **Verify:** server check. First run it unchanged to record the baseline.
- **Done when:** a Cubot GET is counted and every existing bot test passes.
- **Commit:** `fix(clicks): count visits from Cubot phones`

---

# M4A: Analytics backend

## A1. Save the plan and correct STATE.md
- **Objective:** make the repository's record accurate before new work starts.
- **Files:** create `docs/MILESTONE-4-PLAN.md` (this plan); modify `STATE.md`.
- **Approach:** in STATE.md, fix only current-status lines:
  - The header's "not pushed" and Milestone 3's final "Not pushed".
  - "Next: Milestone 4, not started" becomes in progress, linking to the plan.
  - The reference to the working rules says the file is local and not in the repository.
  - Record P0 and the PR #1 status. Dated history entries stay as written.
- **Tests:** none (documentation only). **Edge case:** check `git log origin/develop` and PR #1 on the day; don't copy today's status.
- **Verify:** `git diff --check` clean; only these two files changed.
- **Commit:** `docs: add Milestone 4 plan and correct project state`

## A2. User-Agent classifier
- **Objective:** turn a stored User-Agent into a device and a browser.
- **Files:** create `server/src/analytics/user-agent.ts`, `server/src/analytics/user-agent.test.ts`, `server/test/user-agents.ts` (samples shared with A4 and A7).
- **Approach:** two pure functions, `deviceOf(ua: string | null)` and `browserOf(ua: string | null)`, with ordered rules:
  - **Device:** Tablet (iPad, "Tablet", or Android without "Mobile"), then Mobile, then Desktop (Windows, Macintosh, X11, CrOS), else Other.
  - **Browser:** the ordered table in "Device and browser categories", as one array of `[name, pattern]` pairs. `CriOS/` is Chrome and `FxiOS/` is Firefox.
  - Mark it: `// shortcut: major browsers only, switch to a parsing library if "Other" becomes a large share`.
- **Unit tests:** a table of each browser on desktop and mobile. Order tests use User-Agents that match several rules: Edge (`Edg/`, `EdgA/`, `EdgiOS/`), Opera (`OPR/`, `OPT/`) and Samsung Internet must not become Chrome or Safari; `CriOS/` is Chrome and `FxiOS/` is Firefox, never Safari. Also Android tablet, Instagram on iPhone, bare `Mozilla/5.0`, null and empty. The iPad-as-Mac and Brave limits are asserted, so they stay documented.
- **Integration tests:** none; pure code.
- **Edge cases:** 512-character cut-off values; no regex that can become slow on crafted text.
- **Verify:** server check. **Done when:** every sample gets its expected pair.
- **Commit:** `feat(analytics): classify devices and browsers`

## A3. Query validation
- **Objective:** accept only inputs that are safe and mean the same thing to Node and PostgreSQL.
- **Files:** create `server/src/analytics/analytics-query.ts` and `server/src/analytics/analytics-query.test.ts`.
- **Approach:** `analyticsQuery`, a Zod object in the style of `listQuery` in `link-schemas.ts`: repeated parameters refused, empty `days` or `interval` means the default, unknown ones ignored. `timeZone` follows step 1 of "Timezone handling".
- **Unit tests:**
  - Accept `Asia/Kolkata`, the alias `Asia/Calcutta`, `America/New_York`, `UTC`.
  - Refuse missing, empty, repeated, `IST`, `CET`, `+05:30`, `-08`, `Nope/Zone` and an over-long value; messages never include the value.
  - `days`: 1 and 365 accepted; 0, 366, 1.5 and `abc` refused.
- **Integration tests:** none; PostgreSQL's part is tested in A4.
- **Verify:** server check.
- **Commit:** `feat(analytics): validate report queries`

## A4. Analytics service
- **Objective:** compute one report from the click rows.
- **Files:** create `server/src/analytics/analytics-service.ts` and `server/src/analytics/analytics-service.int.test.ts`.
- **Approach:** two exported functions share one internal report:
  - `getLinkAnalytics(prisma, userId, linkId, query, now?)`: calls the existing `getLink` first and returns null if it isn't the caller's.
  - `getAccountAnalytics(prisma, userId, query, now?)`.
  - **First, the period**, in its own small query: `(now AT TIME ZONE $tz)::date` is `to`, and `to - (days - 1)` is `from`. Error `22023` here becomes `UnsupportedTimeZoneError`; anything else is rethrown.
  - A SQL fragment picks the rows: `c.link_id = $id`, or `c.link_id IN (SELECT id FROM links WHERE user_id = $userId)`.
  - Period filter, which can use the existing `(link_id, clicked_at)` index:
    ```sql
    c.clicked_at >= ($from::date::timestamp AT TIME ZONE $tz)
    AND c.clicked_at < (($to::date + 1)::timestamp AT TIME ZONE $tz)
    ```
  - Series: `generate_series` over the local buckets, left-joined to clicks grouped by `date_trunc($unit, c.clicked_at AT TIME ZONE $tz)`.
  - All-time count; top 10 referrers; User-Agents grouped and limited to the 1,000 most common, then classified in TypeScript. Anything beyond the limit is added to Other, so invented User-Agents can't fill the server's memory.
  - The account report adds top links, joined on `l.user_id`.
  - The report queries then run in one `prisma.$transaction([...], { isolationLevel: RepeatableRead })`. They see the same data, so totals agree, and a report uses **one** database connection. Its first statement is `SET LOCAL statement_timeout = 5000`.
  - Every value is a bound parameter through `Prisma.sql` / `$queryRaw`. `$queryRawUnsafe` is not used.
  - Mark it: `// shortcut: counts live rows on every request, add precomputed totals if account reports regularly exceed 500 ms on the deployed database`.
- **Authorization:** the user id always comes from the session, never from input.
- **Integration tests** (fixed `now`, `snapurl_test` only):
  - A click one second before and one at local midnight in Kolkata fall on different days.
  - New York's 23-hour and 25-hour days; Santiago's skipped midnight.
  - Weeks start on Monday; month buckets; partial first bucket.
  - A link with no clicks: full zero series and empty lists.
  - Clicks outside the period count only in `allTime`.
  - Null referrer; more than 10 referrers fills `otherReferrerClicks`; all sums equal `inRange`.
  - More than 1,000 distinct User-Agents: the sums still match.
  - Another user's link returns null; account totals never include another user's clicks.
  - Today's date at one fixed instant differs between Kolkata and Los Angeles; the period crosses a month, a year and 29 February correctly; `days=1` gives `from` equal to `to`.
  - `Asia/Calcutta` and `Asia/Kolkata` give identical reports.
  - A zone PostgreSQL doesn't know (`Nope/Zone`, passed straight to the service) throws `UnsupportedTimeZoneError`; a different database error is not turned into one.
  - No test compares Node's and PostgreSQL's full zone lists: they come from different releases, so it could fail without any bug.
- **Edge cases:** link deleted mid-request gives null or zeros, not an error. Expired links still report their old clicks.
- **Verify:** server check.
- **Commit:** `feat(analytics): compute reports from click rows`

## A5. `GET /api/analytics/links/:id`
- **Objective:** expose one link's report.
- **Files:** create `server/src/routes/analytics.ts` and `server/src/routes/analytics.int.test.ts`; modify `server/src/routes/api-router.ts` (one import, one `api.use("/analytics", …)`).
- **Approach:** the pattern of `routes/links.ts`: `createRequireAuth`, then `createRateLimiter({ limit: 60, windowMs: 60_000 })` by user id, `linkIdParam`, the query schema, the service. `UnsupportedTimeZoneError` is answered with `sendInvalidQuery`. Reuse `sendInvalidQuery`, `sendTooManyRequests` and `toLinkResponse`. `sendLinkNotFound` is private to `links.ts`; repeat its one line rather than refactor. No new environment variable.
- **Contract, validation, authorization:** as in "API" above.
- **Integration tests:** 200 with the exact keys and `no-store`; defaults applied; 401; 400 for each bad parameter without echoing it; the same 404 for malformed, missing and another user's id; 429 on the 61st request with a second user unaffected; the response contains no raw User-Agent and no `userId`.
- **Unit test** (`server/src/routes/analytics.test.ts`, new, fake Prisma): a zone Node accepts but the database rejects with `22023` returns the 400 above, not 500, whatever versions are installed.
- **Edge cases:** `GET` needs no Origin header; reserved paths and the redirect are unaffected.
- **Verify:** server check, plus a live curl with a throwaway account: record a click with `-A "Mozilla/5.0"`, wait 2 seconds, and see `inRange: 1`.
- **Commit:** `feat(analytics): add the link analytics endpoint`

## A6. `GET /api/analytics`
- **Objective:** expose the account report with top links.
- **Files:** modify `server/src/routes/analytics.ts` and `server/src/routes/analytics.int.test.ts`.
- **Approach:** add one route to the same router. It shares the 60-per-minute limit.
- **Integration tests:** clicks add up across several links; top links sorted, capped at 10, no zero-click links; a new user gets zeros and empty lists; two users never see each other's data; 401, 400 and the shared 429.
- **Verify:** server check, plus a live curl. **Commit:** `feat(analytics): add the account analytics endpoint`

## A7. Varied sample data
- **Objective:** realistic data for the charts and the speed check.
- **Files:** create `server/scripts/seed-analytics.ts`; modify `server/package.json` (`seed:analytics`, `bench:analytics:seed`).
- **Approach:** follow `bench-seed.ts`:
  - Refuses unless both the URL and the live connection name `snapurl_dev` (about 5,000 clicks) or `snapurl_bench` (1,000,000).
  - Creates its own account, `analytics-demo@example.com`, and stops if it exists. It never deletes or changes existing rows.
  - 8 links with uneven popularity, one of them with no clicks. Clicks span 400 days, with more in the daytime and on weekdays.
  - Weighted sample User-Agents, about 40% null referrers, and 15 referrer sites on `.example` domains.
  - A fixed random seed, so the shape is repeatable.
  - The password comes from `DEMO_PASSWORD`, is hashed with `hashPassword`, and is never printed or saved.
- **Tests:** none automated, as with `bench-seed.ts`; typecheck covers it. Check by hand that it refuses a `snapurl_test` URL and a second run.
- **Edge cases:** one transaction, so a failure leaves nothing behind.
- **Verify:** typecheck. **Running it writes to a database, so I ask you before each run.**
- **Commit:** `chore(analytics): add a sample data script`

## A8. Performance and redirect-safety check
- **Objective:** replace today's numbers, measured on very repetitive data, with realistic ones, and find out whether reports slow redirects.
- **Files:** create `server/scripts/bench-analytics.ts`; modify `server/package.json` (`bench:analytics`) and `docs/benchmarks.md` (new Milestone 4 section).
- **The new script** logs in as the A7 account using `DEMO_PASSWORD`, confirms it's on the benchmark data, and has two modes:
  - `time`: each report 10 times in a row; prints the first and the median.
  - `load`: for 30 s, starts **two whole-account 365-day reports together every 1.2 s**. That's 50 requests, under the 60-per-minute limit, with at least two overlapping. It prints successes, failures, latency and the most in flight at once.
- **Part 1, report speed:** `time` for 30 and 365 days, for a small link, the busiest link and the whole account.
- **Part 2, redirects with and without reports:**
  1. Production build on `snapurl_bench`. Warm up for 10 s and discard it.
  2. Six runs of the existing `bench:redirect -- random` (50 connections, 30 s), alternating **baseline, with reports, baseline, with reports, baseline, with reports**. Alternating spreads the effect of the growing click table and a warming laptop across both.
  3. Wait 10 s between runs and record the click row count each time.
- **Enough requests for p99:** each run must complete at least **100,000 redirects**, so at least 1,000 are slower than its p99. Earlier runs did about 280,000. If a run falls short, repeat all six with a longer time.
- **Comparison:** for each of the three pairs, divide the with-reports value by its baseline, for p50, p97.5, p99 and requests per second. Report all three ratios and their median, not only the best one.
- **When a result doesn't count:** baseline p99 values more than 25% apart, any failed report, or fewer than two reports in flight. Then it's **inconclusive**, not a pass.
- **Acceptance criteria (approved as initial targets):** small link under 50 ms; 1M-click account under 1.5 s; median p99 ratio at most 2.0; no redirect errors, timeouts, non-302 replies or dropped clicks.
- **If any target is missed or the result is inconclusive: stop** and report the evidence. The architecture doesn't change without your approval. No cache, extra connection pool, index or totals table is added, and A9 waits.
- **Limits to record:** one laptop runs everything; autocannon reports whole milliseconds; only one account asks for reports, so many heavy accounts at once stays untested.
- **Verify:** typecheck, plus the recorded output. Takes about 5 minutes. **It adds roughly 1.7 million clicks to `snapurl_bench`, so I ask first.**
- **Commit:** `docs(bench): record analytics performance`

## A9. M4A documentation
- **Files:** modify `README.md`, `docs/analytics-policy.md`, `STATE.md`.
- **Approach:**
  - **README:** an Analytics section with endpoints, parameters, errors and a curl example; `analytics/` in the folder tree; the new scripts. Also fix lines already out of date: Authentication shown as "Planned", Zod as "environment variables" only, and a local-only file listed in the tree.
  - **Policy:** what reports show, "Direct or unknown", the category limits, no unique visitors or countries, and that owners never see raw User-Agents.
  - **STATE.md:** M4A results with real test counts and commit hashes.
- **Verify:** run every new curl example; `git diff --check`. **Commit:** `docs: document analytics`

**M4A is accepted when** both endpoints match their contracts, totals agree in every test, users can't see each other's data, the redirect code is unchanged since P0, and A8 is recorded.

---

# M4B: Minimal React frontend

**Pages**
| Path | Page | Access |
|---|---|---|
| `/` | Existing landing page, plus Log in / Register or Dashboard links | Public |
| `/login`, `/register` | Forms | Logged-out only |
| `/dashboard` | Account analytics | Logged in |
| `/links` | My Links | Logged in |
| `/links/:id/analytics` | One link's analytics | Logged in |
| anything else | "Page not found" | Public |

Every first segment is already in `RESERVED_SEGMENTS`, so no short link can collide.

**Rules for every page**
- **Security:** no tokens in JavaScript or `localStorage`; the httpOnly cookie does the work. Text goes through React only, never `dangerouslySetInnerHTML`. Referrers are plain text, not links, because anyone can fake one. Destination links use `rel="noopener noreferrer"`.
- **States:** loading, empty, error with a Retry button, and success.
- **Accessibility (WCAG 2.1 AA target):** labelled inputs, errors tied to their fields, visible focus, full keyboard use, `aria-live` for status, no meaning by colour alone, reduced motion respected, usable at 375 px. The chart always has a data table.

## B1. Test setup and API module
- **Objective:** client tests that run, and one tested way to call the API.
- **Files:**
  - Modify `client/package.json`, `client/package-lock.json`, `client/vite.config.ts`, `client/README.md`, `README.md` (Node version line only).
  - Create `client/src/test-setup.ts`, `client/src/api.ts`, `client/src/api.test.ts`, `client/src/App.test.tsx`.
- **Test configuration:** it lives in the existing `client/vite.config.ts`, so tests use the same React plugin as the app. There is no separate `vitest.config.ts`.
  ```ts
  import { defineConfig } from 'vitest/config' // was 'vite'; also types the test block

  export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: { /* unchanged */ },
    test: {
      environment: 'jsdom',               // a browser-like page for every test
      setupFiles: ['./src/test-setup.ts'], // runs before each test file
      restoreMocks: true,
      unstubGlobals: true,                // undoes a stubbed fetch after each test
    },
  })
  ```
  ```ts
  // client/src/test-setup.ts
  import { cleanup } from '@testing-library/react'
  import { afterEach } from 'vitest'

  // Vitest globals are off, so Testing Library can't register this itself.
  afterEach(cleanup)
  ```
- **Package changes:** script `"test": "vitest run"`, the `engines` entry, and the four dev packages, installed after your approval and followed by `npm audit`.
- **TypeScript:** no config file changes.
  - `tsconfig.app.json` already includes all of `src`, so tests and `test-setup.ts` are type-checked by `npm run typecheck`. Tests import `describe`, `it` and `expect` from `vitest`, so no global types are needed.
  - `tsconfig.node.json` already covers `vite.config.ts`.
  - Tests aren't shipped: the build only bundles what `index.html` reaches.
- **`api.ts`:** typed functions for the auth, links and analytics endpoints over one `request` helper, plus an `ApiError` with `status`, `message`, `issues` and `retryAfterSeconds`. Same-origin `fetch`, with an `AbortSignal` passed through. A registered callback runs on any 401 except from login, so an expired session is handled in one place.
- **Tests:**
  - `App.test.tsx` renders today's page and sees "Checking API…" become "API online". This proves jsdom, React and the setup file work together.
  - `api.test.ts`, with `fetch` stubbed: JSON success; 204 with no body; 400 issues; 429 `Retry-After`; non-JSON error page; network failure; abort isn't shown as an error; the 401 callback fires, but not for login.
- **Edge case:** the config was checked against the installed Vitest 5.1.2 exports, not run in `client/`. If it needs another file, I stop and tell you.
- **Verify:** client check; two test files pass; the build output contains no test code. **Commit:** `test(client): add test setup and API module`

## B2. Routing and session state
- **Objective:** know who is logged in, and protect pages.
- **Files:** modify `client/package.json`, `client/package-lock.json`, `client/src/main.tsx`, `client/src/App.tsx`; create `client/src/pages/LandingPage.tsx` (today's `App` body, moved), `client/src/pages/NotFoundPage.tsx`, `client/src/auth/session-context.ts`, `client/src/auth/SessionProvider.tsx`, `client/src/auth/RequireSession.tsx`, `client/src/Layout.tsx`. Extend `client/src/App.test.tsx`.
- **Approach:** install `react-router` after approval. On load, call `/api/auth/me`: 200 means logged in, 401 logged out, anything else shows an error with Retry instead of pretending you're logged out. `RequireSession` sends visitors to `/login` and remembers the page in router state, never in the URL, so it can't be used to redirect elsewhere.
- **Tests:** logged-out visit to `/links` goes to login; logged-in stays; no flash of protected content while loading; server down shows Retry; unknown path; the landing page still shows API status.
- **Edge cases:** session expires while using the app; React StrictMode runs effects twice.
- **Verify:** client check. **Commit:** `feat(client): add routing and session state`

## B3. Login, register and logout
- **Files:** create `client/src/pages/LoginPage.tsx`, `client/src/pages/RegisterPage.tsx`, `client/src/pages/auth-pages.test.tsx`; modify `client/src/App.tsx`, `client/src/Layout.tsx`.
- **Approach:** plain controlled forms with the right `autocomplete` values. The server decides validity, and its `issues` appear under the matching field. The register page states 8–128 characters. The button is disabled while sending. Logout is labelled **"Log out on all devices"**, because that's what the API does.
- **Tests:** success goes to the remembered page, else the dashboard; 401 shows the server's message; 409 on register; 400 under its field; 429 shows the wait; 503 asks to retry; double submit sends once; the password is cleared after a failed login; logout returns to `/`.
- **Edge cases:** Unicode passwords are left for the server to count. If logout fails with 500, the cookie is already cleared, so the page treats you as logged out but warns that other devices may still be logged in.
- **Verify:** client check, plus a real register, login and logout through the Vite proxy. Registration allows 5 per hour per address.
- **Commit:** `feat(client): add login, registration and logout`

## B4. My Links
- **Files:** create `client/src/pages/LinksPage.tsx`, `client/src/links/CreateLinkForm.tsx`, `client/src/links/CopyButton.tsx`, `client/src/pages/LinksPage.test.tsx`; modify `client/src/App.tsx`.
- **Approach:** list from `GET /api/links` with a **Load more** button using `nextCursor`. The form takes a URL and an optional alias; a new link goes to the top. Each row has the short URL, destination, created date, an "Expired" label when relevant, Copy, and a link to its analytics. No edit, delete or expiry form, as approved, and no per-row click counts, because the list API doesn't return them.
- **Tests:** empty state; pages append without duplicates; create success, 400, 409, 429; copy success and failure; expired label; long URLs don't break the layout.
- **Edge cases:** the clipboard needs HTTPS or localhost; on failure the text is selectable and a message says so.
- **Verify:** client check, plus create and open a link in the browser. **Commit:** `feat(client): add My Links`

## B5. Dashboard
- **Files:** modify `client/package.json`, `client/package-lock.json`, `client/src/App.tsx`; create `client/src/analytics/useAnalytics.ts`, `client/src/analytics/AnalyticsReport.tsx`, `client/src/analytics/ClicksChart.tsx`, `client/src/analytics/BreakdownList.tsx`, `client/src/pages/DashboardPage.tsx`, `client/src/pages/DashboardPage.test.tsx`.
- **Approach:**
  - Install `recharts` after approval. Load the analytics pages with `React.lazy`, so login stays light.
  - Timezone from `Intl.DateTimeFormat().resolvedOptions().timeZone`, or `UTC` if missing; always shown on the page. If the API refuses the zone, retry once with `UTC` and show the notice from "Timezone handling".
  - Controls: 7, 30, 90 or 365 days; day, week or month; Refresh.
  - Totals, a single-colour bar chart, a "Show as table" section, top links, referrers, devices and browsers. Breakdowns are plain lists with CSS bars, not more charts.
  - Bucket dates are formatted as calendar dates, never through `new Date("2026-12-22")`, which shows the previous day in the Americas.
- **Tests:** the right query is sent; changing a control refetches and ignores the older reply; null referrer reads "Direct or unknown"; an unsupported timezone retries once with UTC and shows the notice, without looping; date labels are right; zero clicks shows a helpful empty state; 429, 500 and Retry. The chart itself is replaced in tests because jsdom has no layout; its table is tested.
- **Edge cases:** 365 daily bars at 375 px; percentages when the total is 0; note that new clicks take about a second and counts are best-effort.
- **Verify:** client check; `TZ=America/Los_Angeles npm test` also passes, which catches dates shifting a day; the build shows Recharts in its own file. **Commit:** `feat(client): add the analytics dashboard`

## B6. Link analytics page
- **Files:** create `client/src/pages/LinkAnalyticsPage.tsx`, `client/src/pages/LinkAnalyticsPage.test.tsx`; modify `client/src/App.tsx`.
- **Approach:** reuse `AnalyticsReport` and `useAnalytics`; add the link's short URL, destination and Copy button.
- **Tests:** success; the same "Link not found" page for any 404; switching from one link to another never shows the first link's numbers.
- **Verify:** client check. **Commit:** `feat(client): add the link analytics page`

## B7. Browser and accessibility check
- **Objective:** prove the whole journey in a real browser.
- **Files:** none expected; any fix is a small, separately reviewed change.
- **Steps:** register, create a link, open it from a browser, see the click on the dashboard and link page, refresh, log out, and confirm `/dashboard` is protected. Repeat with the sample data. Try keyboard only, 375 px, 200% zoom and reduced motion; check colour contrast and the console. Emulate `America/Los_Angeles` and `Asia/Kolkata`, and confirm a click near midnight moves between days.
- **Done when:** every step passes or its fix is made and rechecked.

## B8. Closure
- **Files:** modify `README.md`, `client/README.md`, `STATE.md`.
- **Approach:** pages, scripts, stack table (React Router, Recharts, client tests), Milestone 4 marked done and Milestone 5 next. Record real test counts, the A8 numbers, known limits and the account A7 created. Check the Git and PR status that day.
- **Verify:** both checks; follow the README steps as written. **Commit:** `docs: record Milestone 4 completion`

---

## Security, privacy and performance summary
| Area | Requirement | Where |
|---|---|---|
| Ownership | User id from the session only; identical 404s | A4–A6 |
| SQL injection | Bound parameters only | A4 |
| Overload | 60 per minute, 365 days, 1,000 User-Agents, 5-second limit, one connection | A4, A5 |
| Redirect | Never waits for a report; code unchanged after P0; measured under load | A8 |
| Privacy | No IPs, visitors or countries; raw User-Agents stay on the server | A4, A9 |
| Logs | Error labels only, through the existing `describeError` | A5 |
| Browser | httpOnly cookie, escaped text, referrers not clickable | B1–B6 |

## Left out of M4
Custom date ranges, CSV export, live updates, per-row counts in My Links, link edit/delete/expiry pages, UTM reports, CI, and deployment.

## Open questions
1. **PR #1 is your decision; I won't merge or edit it.** If it's still open when P0 is merged into `develop`, P0 joins it, although its title says Milestones 0–3. This doesn't block coding.
2. **A8 targets:** settled. Accepted on 2026-12-22 as initial acceptance criteria.
3. **Redirects under heavy reporting:** unknown until A8, and many heavy accounts at once stays untested. Any fix needs a new decision.
4. **Timezone data on the future host:** check its version in Milestone 7. An unknown zone is handled safely either way.
5. **Recharts bundle size:** unknown until B5; reported then.
6. **Database writes for A7 and A8** need your approval each time: a demo account in `snapurl_dev`, a million sample clicks and about 1.7 million load-test clicks in `snapurl_bench`.

## Final verification checklist
Completed 2026-12-28 at `4a25c91`. A ticked item has recorded evidence. Two are unticked: one did not hold as written, and one is only partly verified. Details and what stays unverified: `STATE.md`.

- [x] P0 is its own commit, and Cubot visits are counted. `2db3ccf`.
- [x] Server check and client check pass, with real counts recorded. At `4a25c91`: client 299/299, server unit 613/613. Server integration 226/226 was last run at `70e4c33`; server code has not changed since.
- [ ] No migration, no schema change, and no redirect or buffer change after P0. **Did not hold; exception approved during A8:**
  - `bf75fda` added an index migration, `20261222080538_clicks_covering_index`, and limited stored referrers to 1,024 characters. No table or column changed.
  - `7f5e605`, `a3c0abf` and `4909ffc` changed the click buffer and how it writes batches.
  - `server/src/routes/redirect.ts` is unchanged since P0.
- [x] Totals, series, referrers, devices and browsers agree. Covered by the server tests; device and browser counts shown in the web app were not compared with the database by hand.
- [x] Clock-change, midnight, Monday and month tests pass.
- [x] One user can't read another's analytics, by any id.
- [x] Short timezone names and offsets are refused; a zone PostgreSQL doesn't know gives 400, never 500.
- [x] Client tests run from `npm test`, and the Node range is the same everywhere it's stated.
- [x] A8: every run has at least 100,000 redirects, all three pairs are recorded, and targets are met or you've decided. Runs had 454,111–530,388 redirects. **One target was missed, not passed:** the small link over 365 days took a median of 72 ms against under 50 ms. The developer accepted it on 2026-12-25 as an exception; the target is unchanged.
- [x] Full browser journey passes, including keyboard and 375 px. Checked in Chrome on a Mac. At 375 px the 365 daily bars are very thin, an accepted limitation.
- [ ] Only approved packages added; `npm audit` reviewed. **Audit only partly verified:** B5 reported 0 vulnerabilities on 2026-12-25, but the B1 and B2 audit figures were not recorded, and the audit was not rerun for B8. Packages: `react-is` was also added in B5, because Recharts requires it; it isn't in the package table above, but was shown and approved before the B5 commit.
- [x] README, policy, benchmarks and STATE.md match reality. Checked against the code and Git history; the README setup steps were not rerun from scratch.
- [x] `frontend/`, `experiment/` and other local files untouched.
- [x] Nothing committed, pushed or merged without approval.
