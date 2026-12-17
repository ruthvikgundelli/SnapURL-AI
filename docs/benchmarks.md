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
