# Milestone 3 — Revised requirements (approved 2026-12-16)

> **Status: approved by the developer on 2026-12-16.** This replaces the frozen plan (2026-12-15) as the source of truth for Milestone 3's scope. The implementation tasks are in `MILESTONE-3-PLAN.md` at the repository root.
>
> **Amendment D8 (approved with the task plan, 2026-12-16):** `HEAD` requests are excluded from click recording as part of M5 (from the first commit that records clicks), not only in S2. S2 adds the remaining filters: prefetch, a missing or empty User-Agent, and bots.

## Context
The frozen Milestone 3 plan was written before Milestone 2 existed, and it went deeper than a two-week portfolio deadline needs: stale-flag cache coalescing, a full click-accounting invariant, and trusted-proxy country lookup. The developer chose to re-plan from the product requirements backwards. This document records every decision made on 2026-12-16 as one coherent set of requirements.

## Baseline (verified read-only)
- `develop` @ `97f1848`, 27 commits ahead of `origin/develop`, not pushed.
- **Uncommitted step 1 work, kept as it is:** the reserved-path list, the route registry, and the single `/api` router with the CSRF guard, health, health/db and auth inside it.
  - Files: `server/src/app.ts`, `app.test.ts`, `routes/auth.ts`, `README.md`, plus the untracked `routes/{reserved-paths,route-registry,api-router}.ts` and their tests.
  - Verified this session: unit 258/258, integration 41/41, typecheck and build exit 0.
- **Reused from Milestones 1–2:** `createApp(deps)`, `createPrismaClient`, the test-DB guard (it applies migrations), `requireAuth`/`req.user`, `createRateLimiter` and `sendTooManyRequests`, the CSRF guard, and `errorHandler`.
- Off-limits: `frontend/`, `experiment/`, `HANDOFF.md`.

## Product goal
A logged-in user can turn a long URL into a short link and manage it. Anyone who opens the short link is redirected to the destination without waiting on anything else, and each real visit is stored as a click event for Milestone 4. Backend only.

---

## MUST — core link functionality (never held up by SHOULD items)

### M1. Create a link — `POST /api/links` (login required)
- Body: `{ url, alias? }` (plus `expiresAt?` once S1 lands).
- `url`: `http:` or `https:` only, at most 2048 characters, and not on SnapURL's own host (`PUBLIC_BASE_URL`), which prevents redirect loops.
- With no alias, the server generates a **random code**: 7 characters of base36 (`0-9a-z`) from `crypto.randomInt`. A code that is a reserved word is regenerated. A unique-constraint clash (P2002) is retried up to 5 times, then gives a 500. There is no pre-check query.
- **Alias:** trimmed and lowercased, matching `^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$` (3–32 characters, hyphens only inside). It must not be in `RESERVED_SEGMENTS`. A taken alias gives a **409** with no retry.
- Response **201**: `{ id, code, shortUrl, originalUrl, expiresAt, createdAt }`.
- Errors: 400 (validation), 401 (not logged in), 403 (CSRF), 409 (alias taken), 429 (rate limit).

### M2. List my links — `GET /api/links?limit=&cursor=` (login required)
- Only the caller's links, ordered by `created_at DESC, id DESC`.
- **Cursor pagination:** `limit` defaults to 20, maximum **100** (more gives a 400).
- **Cursor format:** Base64URL-encoded JSON `{ createdAt, id }` taken from the last row of the previous page. It's opaque to clients but **not signed (no HMAC in v1)**.
  - On input it's decoded and validated: Base64URL decoding, JSON parsing, then a Zod check that `createdAt` is an ISO timestamp and `id` is a UUID. Anything malformed or structurally invalid gives a **400**.
  - **Authorization always comes from `req.user`, never from the cursor.** The query is always `WHERE user_id = req.user.id`. A cursor only sets where the next page starts (`(created_at, id) < (cursor.createdAt, cursor.id)`), so a forged cursor can at most skip or repeat the caller's own links.
- Response: `{ links: [...], nextCursor: string | null }`.
- **No click counts.** All reporting belongs to Milestone 4.

### M3. Manage a link (login required, owner only)
- `GET /api/links/:id`, `PATCH /api/links/:id`, `DELETE /api/links/:id`.
- **Ownership:** someone else's link, or an id that doesn't exist, gives **404** (never 403), so other users' links stay hidden.
- **PATCH:** only `url` (same rules as M1) and, once S1 lands, `expiresAt` (a future time, or `null` to remove it). The **code or alias never changes.**
- **DELETE:** a **hard delete**. The link's clicks are removed by the existing `ON DELETE CASCADE`, and the code or alias becomes **free to reuse**. Response 204.
  - *Documented consequence:* a short URL shared before deletion could later point at a different link, possibly another user's.

### M4. Redirect — `GET /:code` (public)
- Mounted after the `/api` router and before the 404 and error handlers (the order the step 1 comment already fixes).
- Codes are case-insensitive (lowercased first). An invalid format or a reserved word gives **404 without any database lookup.**
- Found: **302** with `Location` set to the destination. 302 rather than 301, so browsers don't cache the redirect and repeat visits still reach the server.
- Unknown code: **404** (JSON, from the redirect route).
- **No cache:** every redirect reads PostgreSQL by the unique `short_code`. An edit or delete takes effect on the next visit.
- **The redirect never waits for analytics, the click insert, or AI.**

### M5. Click recording — a simplified in-memory buffer
- The redirect hands a click event to the buffer synchronously and responds at once. **It never awaits a database insert.**
- **`HEAD` requests are redirected but never recorded** (amendment D8). Express routes HEAD to GET handlers, so the handler checks `req.method`.
- **Stored per click:** `id`, `link_id`, `clicked_at`, `user_agent` (truncated to 512 characters), and `referrer` as **origin only** (`scheme://host[:port]`; anything invalid or not http(s) becomes null). `country` stays null (deferred). **No IP address is ever stored or logged.**
- **Id:** a UUIDv7 from a new helper, `src/lib/uuidv7.ts` (RFC 9562, `crypto.randomBytes`, no dependency, focused unit tests). It's assigned **when the click enters the buffer**, and retries reuse the same id.
- **Bounded capacity (`CLICK_BUFFER_MAX`).** An event counts toward capacity from the moment it's accepted until it's **successfully written or permanently dropped**. That covers events that are queued, in a batch waiting to retry, or in the batch being written. When accepting a new event would exceed capacity, the **new** event is dropped and counted. A retry therefore never pushes the buffer over capacity, and memory has a hard upper bound.
- **Background batch inserts:** on a timer (`CLICK_FLUSH_INTERVAL_MS`, `.unref()`'d) or when the queue reaches `CLICK_FLUSH_MAX_BATCH`.
- **No concurrent processing of a batch.** Only one flush runs at a time; a flush requested while one is running joins it. A flush takes its batch out of the queue (or the retry slot) synchronously, before awaiting the insert, so two flushes can never hold the same event.
- Inserts use `createMany({ skipDuplicates: true })` (PostgreSQL `ON CONFLICT DO NOTHING`), so a retry after a lost acknowledgement doesn't double-count.
- **Retries:** a failed batch is retried as the **same batch with the same ids**, up to `CLICK_FLUSH_MAX_ATTEMPTS`, then permanently dropped and logged.
- **Simple counters** (written; dropped because full, after retries, or on shutdown), exposed through `stats()` for tests and the shutdown log. There is no formal invariant machinery.
- **Shutdown accounting (one rule, matching M6 step 4):** when the drain deadline passes, every event still held (queued, retrying, or in a write that hasn't settled yet) is added to `droppedOnShutdown` exactly once and logged as **potentially lost**. An in-flight write may in fact have committed, so "potentially lost" is an upper bound, not a certainty. If that write settles after the deadline, it only produces a log line. It never changes a counter and is never retried, so no event is counted twice.

### M6. Bounded graceful shutdown, compatible with the buffer
- **One overall deadline:** `deadline = signal time + SHUTDOWN_TIMEOUT_MS` (default 10 s), shared by every phase below.
- On SIGTERM or SIGINT, in order:
  1. **Stop accepting** new connections (`server.close()`, and close idle keep-alive sockets).
  2. **Let in-flight requests finish**, up to the deadline. If they're still running at the deadline, force their connections closed and log a warning.
  3. **Drain the click buffer with whatever time remains** before the same deadline. Clicks recorded by requests that finished in step 2 are included.
  4. **If the deadline passes,** every event still held (queued, retrying or in flight) is counted as dropped on shutdown and **logged as potentially lost**, with counts only.
  5. **Disconnect Prisma exactly once,** after the drain finishes or the deadline passes, whichever comes first. Errors are logged.
  6. Set `process.exitCode` (0, or 1 on failure). Don't call `process.exit()`.
- A second signal is logged and ignored. This replaces the deadline-free `// shortcut:` in `index.ts`.
- *Moved from SHOULD to MUST:* without the drain, every restart or deploy would lose the clicks waiting in the buffer.

### M7. Rate limit on link creation
- **30 per minute per user id** (`LINK_CREATE_LIMIT_PER_MINUTE`), reusing `createRateLimiter`, whose memory is capped by `maxKeys`.
- Over the limit: 429 with `Retry-After`. Per process: `// shortcut:` until there's more than one instance (Milestone 7).

### M8. Schema change — one additive migration (dev, then test, after approval)
- `links.expires_at TIMESTAMPTZ NULL`. Null means it never expires, and existing rows need no backfill. It's added now so S1 needs no second migration.
- Composite index `links (user_id, created_at DESC, id DESC)`, **replacing** the plain `links(user_id)` index. Its leading column still serves user lookups and the user→links cascade.
- `links.created_at` changes from `TIMESTAMPTZ(6)` to `TIMESTAMPTZ(3)` (millisecond precision, decision D1), so pagination cursors round-trip exactly through JavaScript `Date`.
- The init and token_version migrations are never edited.

### M9. Definition of Done (project working rules)
Tests first. Typecheck, unit tests, integration tests (`snapurl_test` only) and the build pass. Manual curl checks. README and `.env.example` updated. Shown for review before each commit.

## SHOULD — strengthens the redirect story; done after the MUST items
- **S1. Expiry:** `expiresAt` on create and PATCH (a valid future ISO time; `null` on PATCH removes it). Stored as `TIMESTAMPTZ`, an absolute instant.
  - **On every redirect,** expiry is checked against the current UTC time at that moment: the link is expired when `expiresAt <= now`.
  - An expired link gives **410 Gone** and **generates no click event**.
  - Expired links still appear in M2, and PATCH can extend them.
- **S2. Click filtering:** these are **redirected but not recorded** (`HEAD` is already excluded by M5, amendment D8):
  - prefetch (`Sec-Purpose: prefetch` / `Purpose: prefetch`)
  - a missing or empty `User-Agent`
  - user agents matching the documented bot pattern (case-insensitive substring match):
    `bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|embedly|preview|headless|curl|wget|python-requests|go-http-client`
  - **curl is listed explicitly.** Plain curl sends `User-Agent: curl/<version>`, which matches `curl`, so it's redirected but not counted. That comes from the pattern, not the empty-UA rule. Manual click tests must set a browser UA (`curl -A "Mozilla/5.0" …`).
  - `docs/analytics-policy.md` lists exactly this pattern and these rules, and a unit test checks that the documented pattern matches the code.
- **S3. Benchmark of the PostgreSQL-only redirect path:**
  - A seed script plus `autocannon`, a devDependency that **needs install approval**.
  - Report real numbers and the **test conditions:** machine, Node and PostgreSQL versions, data size, connections, duration, p50/p99 latency and requests per second. These go in `docs/benchmarks.md`.
  - Click recording stays active during the run, so the numbers reflect real behaviour.

## CONDITIONAL — decided together after S3
- **C1. Redirect cache:** added **only if** the benchmark numbers justify it, decided with the developer. There is no fixed target in advance. If it's added, it gets its own requirements (LRU, TTL capped by expiry, invalidation after commit).

## Environment variables (validated with Zod in `env.ts`, placeholders in `.env.example`)
- `PUBLIC_BASE_URL`
- `CLICK_BUFFER_MAX`, `CLICK_FLUSH_INTERVAL_MS`, `CLICK_FLUSH_MAX_BATCH`, `CLICK_FLUSH_MAX_ATTEMPTS`
- `SHUTDOWN_TIMEOUT_MS`
- `LINK_CREATE_LIMIT_PER_MINUTE` (default 30)

Defaults for the buffer and timeout values are proposed at task mapping. The frozen plan's cache and country variables are dropped.

## Documented consequences and limits
1. Clicks can be lost only through a crash, a full buffer, exhausted retries, or the shutdown deadline. Duplicates are prevented by buffer-assigned UUIDv7 ids plus `skipDuplicates`.
2. A deleted code or alias can be reused, so old shared URLs may point somewhere new.
3. With no cache, every redirect costs one indexed database read, which S3 measures.
4. The rate limiter and buffer work per process; Redis or a durable queue come later if needed.
5. The bot filter is heuristic.
6. The reserved-path list must be updated when client pages are added (step 1 tests cover backend mounts only).

## Out of scope / deferred
- Redirect cache (conditional, C1)
- Visitor country through a trusted proxy (a later milestone, likely with deployment)
- Click counts and all analytics (Milestone 4)
- Dashboard UI (its own milestone)
- Soft delete and alias renaming (not planned)
- Redis, a shared limiter, a durable click queue (only with more than one instance)

**Dropped from the frozen plan:**
- stale-flag request coalescing with its 3-pass re-resolution and fallback read
- the full click-accounting invariant, with the abandoned-attempt guard and randomized invariant tests
- trusted-proxy country and its environment variables

## Implementation
The approved task plan (T1–T17, with decisions D1–D8) is `MILESTONE-3-PLAN.md` at the repository root. Every MUST task comes before any SHOULD task, and each task is one reviewed Conventional Commit.
