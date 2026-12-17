# Redirect benchmark (Milestone 3, T16)

This page records how fast the redirect `GET /:code` is with **no cache**. Every request reads PostgreSQL by the unique `short_code` and hands one click to the in-memory click buffer. The numbers feed the cache decision (Milestone 3 T17, requirement C1). No target was set in advance.

> **Status: no measurements yet.** The method below is fixed; the result sections stay empty until a real run fills them in.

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
| Commit measured | |
| Machine, CPU, RAM | |
| OS | |
| Node.js | |
| PostgreSQL (and `shared_buffers`) | |
| `NODE_ENV` | `production` |
| Database pool | `pg` default, 10 connections |
| Click buffer | capacity 10,000; flush every 1,000 ms; batch 500; 3 attempts |
| Data | 1 user, 10,000 links; click rows at the start of each run are in the results table |
| Load generator | autocannon 9.0.0, on the same machine as the server and PostgreSQL |
| Warm-up | 10 connections, 10 s, hot |
| Measured runs | 50 connections, 30 s each; 2 per scenario |

## Results (measured runs)
| Run | Scenario | Req/s (avg) | p50 ms | p97.5 ms | p99 ms | max ms | Errors / timeouts | Non-302 | Click rows at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | hot | | | | | | | | |
| 2 | hot | | | | | | | | |
| 3 | random | | | | | | | | |
| 4 | random | | | | | | | | |

## Click accounting
**Per run.** Δrows is the click rows after the run minus the rows before it. Each call's guard adds 1, so the expected Δrows is 1 + the run's 302s; a shortfall means dropped or still-pending clicks.

| Run | Guard 302 | Run 302s | Δrows | Shortfall |
|---|---|---|---|---|
| 1 | 1 | | | |
| 2 | 1 | | | |
| 3 | 1 | | | |
| 4 | 1 | | | |

**Session totals.** These cover every 302 the server sent: the guards, the warm-up and all four runs. The shutdown line's totals are cumulative for the whole server process.

| Item | Value |
|---|---|
| 302s: guards (5, one per call) | |
| 302s: warm-up | |
| 302s: runs 1–4 | |
| **Total 302s** | |
| Click rows at the end | |
| Shutdown `written` | |
| Shutdown drops (full / after retries / deleted links / on shutdown) | |

The session checks out if the click rows at the end equal `written`, and `written` plus all drops equals the total 302s.

## Limitations
- The load generator, the server and PostgreSQL share one laptop. These numbers compare designs on this machine; they don't predict production capacity.
- 10,000 links fit in PostgreSQL's memory, so the random scenario measures index lookups from cache, not from disk.
- The click table grows during the session. The row count at the start of each run is recorded above.

## Conclusion
To be written after the measurements, for the T17 cache decision.
