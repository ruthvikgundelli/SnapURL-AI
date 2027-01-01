# Redirect benchmark (Milestone 3, T16)

This page records how fast the redirect `GET /:code` is with **no cache**. Every request reads PostgreSQL by the unique `short_code` and hands one click to the in-memory click buffer. The numbers feed the cache decision (Milestone 3 T17, requirement C1). No target was set in advance.

> **Status: measured on 2026-12-18** (one session, 21:36–21:39 UTC, commit `d568b9c`). All values below come from that run; nothing is extrapolated.

## What is measured
- The production build (`npm run build`, then `node dist/index.js`) with `NODE_ENV=production`.
- Click recording on: every request sends `User-Agent: Mozilla/5.0`, so the bot filter counts it.
- Redirects are not followed: the 302 response is what is timed.
- Two scenarios:
  - **hot:** every request asks for one link, `/bench-00001`.
  - **random:** each request asks for a random link among 10,000.

## Setup
The benchmark uses its own database, `snapurl_bench`. It never uses `snapurl_dev` or `snapurl_test`.

1. Create the database and `server/.env.bench`. That file is Git-ignored. Copy it from `server/.env.example`, then set:
   - `DATABASE_URL` naming `snapurl_bench`
   - `NODE_ENV=production`
   - `APP_ORIGIN` and `PUBLIC_BASE_URL` set to `http://localhost:5050`
   - a `JWT_SECRET`
2. Apply the existing migrations, from `server/`: `PRISMA_ENV_FILE=.env.bench npx prisma migrate deploy`.
3. Seed it: `npm run bench:seed`. This adds 1 user (who cannot log in) and 10,000 links, `bench-00001` … `bench-10000`.
   - It refuses unless both the URL and the live connection name `snapurl_bench`.
   - It stops if the data already exists. It never deletes anything.
4. Start the server on that database only, from `server/`:
   ```bash
   env -u DATABASE_URL node --env-file=.env.bench dist/index.js
   ```
   Don't use `npm start`: it loads `.env`, which is the development database.

## Procedure
Each `npm run bench:redirect` call first sends **one guard request**. It must return 302, which only `snapurl_bench` can do. That request also records one click.

1. Read the `clicks` row count; it should be 0.
2. Warm up: `npm run bench:redirect -- hot 10 10`, which is 10 connections for 10 s. Its latency figures are discarded; its 302 count is kept for the session check. Then wait 3 s, so the warm-up's clicks are written before run 1's starting count is read.
3. Measured runs, each 50 connections for 30 s:
   - `npm run bench:redirect -- hot` (run 1 and run 2)
   - `npm run bench:redirect -- random` (run 3 and run 4)
   - Before and after each run, read the `clicks` row count. The "after" count is read 3 s after the run, which is three flush intervals.
   - Wait about 10 s between runs.
4. Stop the server with Ctrl+C (SIGINT) and copy its `Click buffer drained: …` line.

## Conditions
| Item | Value |
|---|---|
| Commit measured | `d568b9c` |
| Machine, CPU, RAM | Apple M2, 8 cores, 8 GiB |
| OS | macOS 27.2.1 |
| Node.js | v26.13.1 |
| PostgreSQL (and `shared_buffers`) | 18.6, `shared_buffers` 128MB |
| `NODE_ENV` | `production` |
| Database pool | `pg` default, 10 connections |
| Click buffer | capacity 10,000; flush every 1,000 ms; batch 500; 3 attempts |
| Data | 1 user, 10,000 links; click rows at the start of each run are in the results table |
| Load generator | autocannon 9.0.0, on the same machine as the server and PostgreSQL |
| Warm-up | 10 connections, 10 s, hot |
| Measured runs | 50 connections, 30 s each; 2 per scenario |

## Results (measured runs)
| Run | Scenario | Req/s (avg) | Requests | p50 ms | p97.5 ms | p99 ms | max ms | avg ms | Errors / timeouts | Non-302 | Click rows at start |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | hot | 9,388.54 | 281,615 | 2 | 24 | 26 | 90 | 4.75 | 0 / 0 | 0 | 90,192 |
| 2 | hot | 9,147.60 | 274,421 | 2 | 24 | 26 | 177 | 4.89 | 0 / 0 | 0 | 371,858 |
| 3 | random | 9,612.80 | 288,358 | 2 | 23 | 25 | 85 | 4.62 | 0 / 0 | 0 | 646,330 |
| 4 | random | 9,924.80 | 297,713 | 2 | 23 | 24 | 81 | 4.46 | 0 / 0 | 0 | 934,739 |

Every response in every run was a 302. The two runs of each scenario agree within about 3%, and the random scenario was not slower than the hot one.

**Warm-up** (hot, 10 connections, 10 s; latency kept only for reference): 9,019.21 req/s, 90,181 requests, all 302, 0 errors, 0 timeouts. Click rows 3 s after it: 90,192.

## Click accounting
**Per run.** Δrows is the click rows after the run minus the rows before it. Each call's guard adds 1, so the planned expectation was Δrows = 1 + the run's 302s, with any shortfall meaning dropped or still-pending clicks. There was no shortfall. Instead, every call persisted **exactly one extra click per connection**:

| Call | Connections | Guard 302 | Run 302s (autocannon) | Δrows | Δrows − (1 + 302s) |
|---|---|---|---|---|---|
| Warm-up | 10 | 1 | 90,181 | 90,192 | +10 |
| 1 | 50 | 1 | 281,615 | 281,666 | +50 |
| 2 | 50 | 1 | 274,421 | 274,472 | +50 |
| 3 | 50 | 1 | 288,358 | 288,409 | +50 |
| 4 | 50 | 1 | 297,713 | 297,764 | +50 |

**Unconfirmed explanation:** the extra clicks are consistent with each connection having one request in flight when autocannon's time runs out. The server still answers it with a 302 and records the click, but autocannon has stopped counting responses. This fits every call exactly, but it was not observed directly (for example with a packet capture or a server-side request counter).

**Session totals.** These cover every 302 the server sent: the guards, the warm-up and all four runs. The shutdown line's totals are cumulative for the whole server process.

| Item | Value |
|---|---|
| 302s counted by autocannon: warm-up | 90,181 |
| 302s counted by autocannon: runs 1–4 | 1,142,107 |
| **302s counted by autocannon, total** | **1,232,288** |
| Guard requests (5, one per call) | 5 |
| Additional persisted clicks (one per connection per call: 10 + 4 × 50) | 210 |
| **Total persisted clicks** | **1,232,503** |
| Click rows at the end | 1,232,503 |
| Shutdown `written` | 1,232,503 |
| Shutdown drops (full / after retries / deleted links / on shutdown) | 0 / 0 / 0 / 0 |

Shutdown line: `Click buffer drained: written 1232503; dropped: full 0, after retries 0, deleted links 0, on shutdown 0.`

The session checks out: the click rows at the end equal `written`, no click was dropped, and 1,232,288 + 5 + 210 = 1,232,503. `snapurl_dev` and `snapurl_test` had identical row counts before and after the session.

## Limitations
- The load generator, the server and PostgreSQL share one laptop. These numbers compare designs on this machine; they don't predict production capacity.
- 10,000 links fit in PostgreSQL's memory, so the random scenario measures index lookups from cache, not from disk.
- The click table grows during the session (from 0 to about 1.23 million rows). The row count at the start of each run is recorded above.
- autocannon reports latency in whole milliseconds, so p50 values of 2 ms (and 0 ms in the warm-up) are coarse.
- One session only, with two runs per scenario; no repeat on another day or machine.

## Conclusion and T17 decision
With no cache, the redirect served about 9,100–9,900 requests per second at 50 connections on this laptop, with a p50 of 2 ms, a p99 of 24–26 ms, no errors and no dropped clicks. The hot and random scenarios performed alike.

**T17 decision (2026-12-18): no cache.** Caching (requirement C1) is not implemented. The measured PostgreSQL-only path does not justify the extra complexity at this stage: a cache would add invalidation on link update, delete and expiry, plus another moving part, for latency that is already low. The decision can be revisited if a measurement on deployed infrastructure or with a much larger link table shows the lookup becoming the bottleneck.

# Analytics benchmark (Milestone 4, A8 part 1)

> **A8 status: COMPLETE, accepted by the developer on 2026-12-25 with one exception.**
> - Whole-account reports, 30 and 365 days: **passed** (206 and 456 ms, target under 1.5 s).
> - Redirect safety under report load: **passed** (median p99 ratio 1.0, limit 2.0; 0 clicks dropped).
> - Small-link report, 365 days: **not met** (72 ms, target under 50 ms). This is an accepted exception, not a passed target. The target is unchanged.

Recorded 2026-12-22 on `snapurl_bench`. Part 1 covers report speed only. Part 2, the redirect check with and without reports, **passed on 2026-12-25** after earlier failed runs; see "Redirects under report load" below. The whole-account report was re-timed on 2026-12-25; see "Report speed retest" below.

## Setup
- **Server:** the production build of `feature/analytics` at `86c7ff0`, with the covering index `clicks (link_id, clicked_at, referrer, user_agent)`.
- **Data:** 2,232,503 clicks in total. The demo account holds over a million of them; the small link `demo-survey` has 40,037 clicks, 36,440 of them in the last 365 days.
- **Client:** `npm run bench:analytics -- time`. It sends 10 requests per target and range, each starting 1.1 s after the one before, and prints the first and the median client round trip. It runs the targets one after another, so the 10 `demo-survey` 365-day requests are consecutive.
- **Targets (unchanged):** small link under 50 ms for 30 and 365 days; the 1M-click account under 1.5 s.

## Time runs
Two runs of the same command, with the same data and build. Medians in ms:

| Target | Run 1, 30 d | Run 1, 365 d | Run 2, 30 d | Run 2, 365 d |
|---|---|---|---|---|
| `demo-survey` (target under 50) | 39 | **60** | 28 | **47** (max 58) |
| Whole account (target under 1.5 s) | 224 | 834 | 229 | 909 |

Run 2 also recorded per-query timings in the server. Both runs had 0 failures.

The whole-account target passes in both runs. The small-link 365-day target **missed in run 1 and passed narrowly in run 2, with one request at 58 ms**. That isn't a reliable pass, so the small-link target is recorded as **not met**.

Before the covering index, the whole-account 365-day report failed with a 5 s statement timeout (Prisma P2028).

## Warm versus idle-spaced requests
The same `demo-survey` 365-day request was measured three ways: back to back, isolated with 1.1 s spacing, and inside the time run. The server recorded each pg query's duration and the process CPU time. Medians of requests 2–10, in ms:

| | Back to back | Spaced 1.1 s | Time run 2 |
|---|---|---|---|
| Client round trip | 25.7 | 47.6 | 47 |
| Server wall time | 25.0 | 46.3 | 45.9 |
| Waiting on PostgreSQL | 22.5 | 41.1 | 41.0 |
| totals query (runs first) | 4.2 | 16.0 | 15.9 |
| series query (second) | 8.3 | 13.8 | 14.6 |
| breakdowns query (last) | 9.7 | 10.2 | 10.2 |
| Node CPU per request | 5.0 | 8.6 | 8.9 |

Node's own work is small: 5–9 ms of process CPU per request (2.6–4.8 ms on the main JavaScript thread in the CPU profile), with no single hotspot. The extra time when requests are spaced is almost all in PostgreSQL, and most of it lands on the first heavy query.

A direct psql test isolated the effect. Each query ran 10 times in read-only RepeatableRead transactions, first with a 1.1 s idle pause before each run, then back to back. Medians in ms:

| Query | After a 1.1 s pause | Back to back | Ratio |
|---|---|---|---|
| totals | 17.6 | 5.5 | 3.2× |
| series | 26.7 | 8.5 | 3.1× |

**Finding:** whichever query runs first after about a second of idle time runs roughly **3× slower**, and the penalty grows with the query's work. Totals has no special cost: series slows by the same factor when it runs first. Round trips such as BEGIN and SET barely change, so this isn't network or connection latency.

**Hypothesis, not proven:** after idle time the laptop's CPU (an Apple M2 with 4 performance and 4 efficiency cores) runs the next work at a lower clock speed or on slower cores, then speeds up. CPU frequency and core placement weren't measured. A production database under steady load may not behave the same way.

## Limitations
- One laptop runs the client, the server and PostgreSQL.
- The small-link result depends on idle timing on this machine. Back to back, the same request takes about 26 ms; spaced, about 47–60 ms.
- Run 1 recorded no per-query timings, so its extra ~13 ms over run 2 is unexplained.
- Only one account requests reports.

## Status
- The whole-account target is met.
- The small-link 365-day target is **not met and sensitive to measurement conditions**. It stays at 50 ms, unchanged.
- No query, benchmark, index or architecture change has been made on the strength of these results.
- Part 2 (redirect safety) failed twice and was inconclusive once on 2026-12-23, then passed on 2026-12-25.

# Report speed retest (Milestone 4, A8 part 1)

> **Status: the 1M-click account target is MET (2026-12-25, 14:34–14:36, one run).** The small-link 365-day target is still not met. That limitation was already accepted and isn't reopened here.

The whole-account report was re-timed because `f184665` changed its SQL after the December 22 runs. The output is in `evidence/a8-part1-pass-2026-12-25/`.

## Method
- `npm run bench:analytics -- time`, unchanged, run once: 10 requests per target and range, starts 1.1 s apart, client round trip.
- The production build with the server code of `f184665` (HEAD was `9223ef3`, which changed only documentation and evidence).
- `snapurl_bench` with 14,637,375 click rows. The added clicks belong to other links, not to the demo account the reports read.
- **Target (unchanged):** under 1.5 s for 30 and 365 days. As before, the median is compared with it.

## Measured results
| Whole account | First ms | Median ms | Min ms | Max ms | Failures | Result |
|---|---|---|---|---|---|---|
| 30 days | 236 | **206** | 202 | 236 | 0 of 10 | Met |
| 365 days | 460 | **456** | 447 | 466 | 0 of 10 | Met |

The command always times every target, so these rows were measured too:

| Target | Days | First ms | Median ms | Min ms | Max ms | Failures |
|---|---|---|---|---|---|---|
| `demo-survey` (small link) | 30 | 47 | 37 | 29 | 47 | 0 of 10 |
| `demo-survey` (small link) | 365 | 80 | **72** | 71 | 80 | 0 of 10 |
| `demo-idle` (no clicks) | 30 | 13 | 13 | 9 | 16 | 0 of 10 |
| `demo-idle` (no clicks) | 365 | 14 | 14 | 12 | 29 | 0 of 10 |
| `demo-launch` (busiest link) | 30 | 106 | 97 | 94 | 106 | 0 of 10 |
| `demo-launch` (busiest link) | 365 | 237 | 235 | 233 | 238 | 0 of 10 |

The small link met its 50 ms target for 30 days and missed it for 365 days (60 and 47 ms on December 22).

## Compared with December 22
Whole account, in ms. All rows had 0 failures.

| Run | Days | First | Median | Min | Max | Retest median against this run |
|---|---|---|---|---|---|---|
| Run 1 | 30 | 322 | 224 | 215 | 322 | 8% lower |
| Run 1 | 365 | 842 | 834 | 807 | 850 | 45% lower |
| Run 2 (server also profiled) | 30 | 342 | 229 | 219 | 342 | 10% lower |
| Run 2 (server also profiled) | 365 | 900 | 909 | 880 | 1,014 | 50% lower |

## Safety checks
**Before the run,** all of these passed:
- expected HEAD, no uncommitted server changes, and a build containing the new account SQL;
- AC power, Low Power Mode off, thermal state 0, and a 1-minute load of 2.31 (limit 4). macOS reported no CPU speed limit value;
- port 5050 free;
- a local `snapurl_bench` with no other clients and no vacuum running, and the server connected only to that database.

An earlier start at 14:27 was refused because the load was 7.54. No server was started and no request was sent, so the benchmark ran only once.

**Afterwards:**
- PostgreSQL's insert, update and delete counters, for the database and for each table, were identical before and after.
- `clicks` held 14,637,375 rows, the same number as after part 2. The rows were counted only after the run, so that counting couldn't load data into memory first.
- The server shut down cleanly: 0 clicks written and 0 dropped.
- Power and thermal state were unchanged, and the load was 1.91.

## Interpretation
- The whole-account target is met with a wide margin on this laptop: the 365-day median is about 30% of the limit.
- The faster 365-day report is consistent with `f184665`, which reads each click once. This isn't a controlled comparison: the table was about 6.6 times larger, the 365-day window had moved by about three days, and other server changes were made in between.
- Why the small-link 365-day median was higher than on December 22 wasn't investigated. Its report SQL hasn't changed since then.
- This is one run, with one report at a time, on one laptop.

# Redirects under report load (Milestone 4, A8 part 2)

> **Status: PASSED on 2026-12-25 (run 4, `f184665`).** Runs 1 and 2 failed and run 3 was inconclusive, all on 2026-12-23. Those results stand as recorded. The targets are unchanged. This covers part 2 only, not all of A8.

## Method
- Database `snapurl_bench`, production build. A 10 s warm-up is discarded.
- Three pairs, alternating **B** (redirects only) and **R** (redirects plus reports). Each run is `bench:redirect -- random`: 50 connections for 30 s.
- During R, `bench:analytics -- load` starts two whole-account 365-day reports every 1.2 s, 50 in all.
- **Targets:** median p99 ratio (R ÷ B) at most 2.0, and no redirect errors, timeouts, non-302 replies or dropped clicks.

## Summary
| | Run 1 (07:19) | Run 2 (09:25) |
|---|---|---|
| Code | `464c82b` (same server code as `86c7ff0`) | `4909ffc` |
| Power | battery | AC |
| Median p99 ratio (at most 2.0) | 1.125, met | **4.0, missed** |
| Dropped clicks (0) | **1,556, missed** | 0, met |
| Errors / timeouts / non-302 | 0 / 0 / 0 | 0 / 0 / 0 |
| Failed reports | 0 of 150 | 0 of 150 |
| **Result** | **FAIL** | **FAIL** |

Between runs 1 and 2, the click buffer default went from 10,000 to 20,000 (`a3c0abf`), buffered clicks stopped retaining full headers (`7f5e605`), and batches were inserted with one `unnest` statement (`4909ffc`).

| | Run 3 (2026-12-23, 13:34) | Run 4 (2026-12-25, 13:43) |
|---|---|---|
| Code | `960a867` | `f184665` |
| Power | AC | AC |
| Median p99 ratio (at most 2.0) | 1.0 | 1.0, met |
| Baseline p99, B1 / B2 / B3 (within 25%) | **12 / 5 / 4 ms, missed** | 4 / 4 / 5 ms, met at the limit |
| Dropped clicks (0) | 0 | 0, met |
| Errors / timeouts / non-302 | 0 / 0 / 0 | 0 / 0 / 0 |
| Failed reports | 0 of 150 | 0 of 150 |
| **Result** | **INCONCLUSIVE** | **PASS** |

Before run 3, at most two reports could run at once, with 20 more waiting (`960a867`). Before run 4, the account report was changed to read each click once (`f184665`). Run 3's unstable baseline makes its ratio unusable. Its median report times were 7.6–10.8 s.

## Run 1: clicks dropped
| Run | Req/s | p50 ms | p97.5 ms | p99 ms | max ms | Report p50 ms | Click rows at start |
|---|---|---|---|---|---|---|---|
| B1 | 9,987 | 2 | 23 | 24 | 74 | – | 2,328,058 |
| R1 | 9,604 | 2 | 25 | 27 | 56 | 2,238 | 2,627,681 |
| B2 | 9,925 | 2 | 23 | 24 | 101 | – | 2,915,841 |
| R2 | 9,717 | 2 | 26 | 27 | 49 | 1,429 | 3,213,588 |
| B3 | 9,646 | 2 | 24 | 25 | 127 | – | 3,505,132 |
| R3 | 9,256 | 2 | 26 | 27 | 46 | 1,553 | 3,794,544 |

| Ratio, R ÷ B | Pair 1 | Pair 2 | Pair 3 | Median |
|---|---|---|---|---|
| p50 | 1.00 | 1.00 | 1.00 | 1.00 |
| p97.5 | 1.09 | 1.13 | 1.08 | 1.09 |
| p99 | 1.125 | 1.125 | 1.08 | 1.125 |
| Req/s | 0.96 | 0.98 | 0.96 | 0.96 |

All 1,556 drops happened in R3 because the 10,000-click buffer was full. The shutdown summary shows 1,838,219 written, equal to the rows added. Why inserts fell behind was not established.

## Run 2: no drops, slower redirects
| Run | Req/s | p50 ms | p97.5 ms | p99 ms | max ms | Report p50 ms | Click rows at start |
|---|---|---|---|---|---|---|---|
| B1 | 16,907 | 2 | 4 | 4 | 50 | – | 4,431,846 |
| R1 | 12,370 | 3 | 11 | 15 | 130 | 2,339 | 4,939,104 |
| B2 | 16,810 | 2 | 4 | 4 | 37 | – | 5,310,242 |
| R2 | 12,090 | 3 | 12 | 16 | 128 | 2,390 | 5,814,529 |
| B3 | 16,022 | 2 | 4 | 5 | 64 | – | 6,177,231 |
| R3 | 9,783 | 3 | 22 | 34 | 168 | 3,751 | 6,657,981 |

| Ratio, R ÷ B | Pair 1 | Pair 2 | Pair 3 | Median |
|---|---|---|---|---|
| p50 | 1.50 | 1.50 | 1.50 | 1.50 |
| p97.5 | 2.75 | 3.00 | 5.50 | 3.00 |
| p99 | 3.75 | 4.00 | 6.80 | **4.00** |
| Req/s | 0.73 | 0.72 | 0.61 | 0.72 |

All 2,686,706 clicks recorded were accepted, written and found in PostgreSQL.

**Reading the two ratios:** baseline p99 fell from 24–25 ms to 4–5 ms between the runs. With reports it was 27 ms in run 1 and 15, 16 and 34 ms in run 2. The higher ratio therefore partly reflects a much faster baseline. Code, power source and table size all changed, so the runs don't isolate the effect of any one change. The target is a ratio, and run 2 missed it.

## Diagnostic: inconclusive
One B/R pair ran at 09:58 on `4909ffc`, on AC power. A probe timed connection acquisition and the query round trip separately. It was not an A8 run.

| | B1 | R1 |
|---|---|---|
| Req/s | 16,450 | 16,646 |
| p99 ms (client) | 4 | 5 |
| Acquisition, reused connection, mean / p99 ms | 1.57 / 2.98 | 2.01 / 3.78 |
| Query round trip, mean / p99 ms | 0.58 / 1.91 | 0.39 / 1.79 |
| Connections used by lookups, mean | 9.54 | 6.53 |
| Connections used by report transactions, mean | 0.00 | 2.87 |

- The p99 ratio was 1.25, so **the slowdown did not reproduce** and its cause remains unknown.
- All 1,148,182 clicks were written; none were dropped.
- The server's records show seven unfinished requests at the very end of R1. The load client reported no errors. They were most likely cut off when it stopped, but that wasn't observed directly.
- Acquisition includes handover and Node scheduling, so it isn't pure queueing. Round trip isn't PostgreSQL execution time.

## Run 4: passed
Ran once on 2026-12-25 at 13:43 on `f184665`, on AC power with Low Power Mode off and thermal state 0. The full output is in `evidence/a8-part2-pass-2026-12-25/`.

### Measured results
| Run | Req/s | Redirects | p50 ms | p97.5 ms | p99 ms | max ms | Report p50 / max ms | Click rows at start |
|---|---|---|---|---|---|---|---|---|
| B1 | 17,375 | 521,222 | 2 | 4 | 4 | 32 | – | 11,585,546 |
| R1 | 17,589 | 527,660 | 2 | 4 | 4 | 41 | 755 / 816 | 12,106,819 |
| B2 | 17,159 | 514,735 | 2 | 4 | 4 | 78 | – | 12,634,530 |
| R2 | 17,679 | 530,388 | 2 | 4 | 4 | 35 | 756 / 875 | 13,149,316 |
| B3 | 16,780 | 503,407 | 2 | 4 | 5 | 42 | – | 13,679,755 |
| R3 | 15,137 | 454,111 | 2 | 6 | 8 | 72 | 924 / 1,371 | 14,183,213 |

| Ratio, R ÷ B | Pair 1 | Pair 2 | Pair 3 | Median |
|---|---|---|---|---|
| p50 | 1.00 | 1.00 | 1.00 | 1.00 |
| p97.5 | 1.00 | 1.00 | 1.50 | 1.00 |
| p99 | 1.00 | 1.00 | 1.60 | **1.00** |
| Req/s | 1.01 | 1.03 | 0.90 | 1.01 |

### Acceptance criteria
| Criterion | Measured | Result |
|---|---|---|
| Median p99 ratio at most 2.0 | 1.0 | Met |
| Baseline p99 within 25% across B1–B3 | 4, 4 and 5 ms (5 ÷ 4 = 1.25) | Met, **exactly at the limit** |
| At least 100,000 redirects per run | 454,111–530,388 | Met |
| No redirect errors, timeouts or non-302 replies | 0 / 0 / 0 | Met |
| No failed reports | 0 of 150 | Met |
| At least 2 report requests in flight at once in each R run | peaks of 2, 2 and 4 | Met |
| No dropped clicks, and every click accounted for | 0 dropped, all counts equal | Met |

### Click accounting
These totals include the discarded warm-up.

| Count | Clicks |
|---|---|
| Recorded | 3,221,736 |
| Accepted by the buffer | 3,221,736 |
| Written, by the buffer's counter | 3,221,736 |
| Written, by completed INSERTs | 3,221,736 |
| Rows added in PostgreSQL (11,415,639 → 14,637,375) | 3,221,736 |
| Refused, or dropped because the buffer was full | 0 |
| Dropped after retries, for deleted links, or at shutdown | 0 |
| Still held at the end | 0 |

The load client counted 3,221,419 redirects. The other 317 are the runner's own check requests plus an assumed one unfinished request per connection when each run stopped (310). That assumption matches the row count, but those requests weren't observed individually.

The fullest the buffer got was 11,344 of 20,000 clicks, in B1. The longest gap between inserts in that run was about 1 s.

### What "in flight" means
The figure is the most report requests the load client had started and not yet finished at the same moment. It shows that report requests overlapped. It does **not** show how many reports were executing: some may have been waiting in the server's report queue. Active report slots and PostgreSQL concurrency were not measured.

Of the 150 reports, 142 finished while redirects were running (48, 48 and 46 per run). Two in each R run started after redirects had ended.

### Pair 3 was slower
**Measured:**
- p99 rose from 5 ms in B3 to 8 ms in R3, and throughput fell by 10%. Pairs 1 and 2 showed no increase in p99.
- R3 also had the slowest reports, and its insert p99 was 50.8 ms, against 23 ms in R1 and 22 ms in R2. B1 reached 47.2 ms without a redirect slowdown.
- The 1-minute load was 4.11 when R3 started, the highest of any run.
- The autovacuum, analyze and checkpoint activity seen in earlier runs was not seen during R3.

**Interpretation:** the cause is not established. Higher load came with the slowdown, but that doesn't show it caused it.

### Interpretation of the result
- The original criteria were met, so part 2 passes. The baseline had no margin: a 6 ms p99 in B3 would have made the run inconclusive.
- Reports took 0.76–0.92 s at the median, against 7.6–10.8 s in run 3. That is consistent with the `f184665` change, but the runs were on different days with different table sizes, so it isn't a controlled comparison.
- One passing run on one laptop doesn't show how often the test would pass.

## Limitations
- One laptop ran the client, the server and PostgreSQL. Only one account requested reports.
- autocannon reports whole milliseconds, so ratios over a 4–5 ms baseline are coarse.
- Runs 2, 3 and 4 and the diagnostic also ran measurement probes; run 1 did not.
- The click table grew throughout. A separate 20 s redirect check between runs 1 and 2 added 194,093 rows.

## Status
- A8 part 2 is **passed**, on run 4 only. Runs 1 and 2 remain failures, and run 3 and the diagnostic remain inconclusive.
- The cause of run 2's slowdown was not proven by a controlled test, and the pair 3 slowdown in run 4 is unexplained.
- The whole-account report has since been re-timed in part 1's conditions and meets its target; see "Report speed retest" above. The small-link 365-day target is still not met (accepted as a documented limitation).
- Both parts of A8 have been measured on the `f184665` server code. The developer accepted A8 as **complete** on 2026-12-25, with the small-link 365-day miss (72 ms against 50 ms) as an accepted exception, not a pass.
