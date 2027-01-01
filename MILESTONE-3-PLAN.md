# Milestone 3 — Implementation task plan (revision 2)

**Source of truth:** [`docs/MILESTONE-3-REQUIREMENTS.md`](docs/MILESTONE-3-REQUIREMENTS.md), the approved revised requirements (2026-12-16, including amendments D1 and D8). Requirement ids (M1–M9, S1–S3, C1) refer to that document.

**Status:**
- The T1–T17 structure and order were approved on 2026-12-16. Decisions D1–D8 were resolved (see the end of this file).
- This revision is for review. **T1 starts only on separate authorization.**
- Each task is one Conventional Commit, shown with its staged file list and full diff, and committed only after explicit approval. Nothing is pushed.

**Revision 2 changes:**
- D1–D8 recorded as decided.
- D1: the migration's SQL review and data-impact check are spelled out in T3.
- D8: HEAD is excluded in T12; T15 now covers prefetch, missing User-Agent and bots only.
- The requirements are now saved in the repository.

## Ground rules for every task
- **Tests first** (red, then green), then implementation.
- **Standard verification**, run in `server/`:
  ```
  npm run typecheck          # exit 0
  npm run test:unit          # all pass; count grows by the task's new tests
  npm run test:integration   # all pass, against snapurl_test only (the guard is never bypassed)
  npm run build              # exit 0; dist/ is git-ignored and removed afterwards
  git diff --check           # clean
  ```
  Actual counts and outputs are reported, never assumed.
- **Reuse Milestone 2 code:** `createApp(deps)`, `createRequireAuth` / `req.user`, `createRateLimiter` / `sendTooManyRequests`, the CSRF guard (already covering all of `/api`), `errorHandler`, `getTestPrisma` / `resetDatabase`, `parseEnv` / `EnvValidationError`, and the P2002 detection pattern in `auth-service.ts`.
- **No new runtime dependencies.** The only new devDependency is `autocannon` (T16), installed only after approval.
- **New env vars** are added in the task that first uses them: Zod in `src/config/env.ts`, placeholders in `server/.env.example` and the root `.env.example`, and the README env table.
- **Off-limits:** `frontend/`, `experiment/`, `HANDOFF.md`.

## Order at a glance
| # | Task | Req | Depends on | Type |
|---|---|---|---|---|
| T1 | Review and commit step 1 (route registry) | M4 prerequisite, M9 | — | MUST |
| T2 | Short codes and alias validation (pure) | M1, M4 | T1 | MUST |
| T3 | Migration: `expires_at`, owner list index, `created_at` precision | M8 | — | MUST |
| T4 | `POST /api/links` | M1 | T2, T3 | MUST |
| T5 | Rate limit on link creation | M7 | T4 | MUST |
| T6 | `GET /api/links` with cursor pagination | M2 | T3, T4 | MUST |
| T7 | `GET`, `PATCH`, `DELETE /api/links/:id` | M3 | T4 | MUST |
| T8 | Redirect `GET /:code` (no clicks yet) | M4 | T2, T4 | MUST |
| T9 | UUIDv7 helper (pure) | M5 | — | MUST |
| T10 | Click buffer (not wired yet) | M5 | T9 | MUST |
| T11 | Bounded graceful shutdown, draining the buffer | M6 | T10 | MUST |
| T12 | Record clicks from the redirect (HEAD never counted), plus the analytics policy doc | M5 | T8, T10, T11 | MUST |
| T13 | MUST closure: docs, STATE.md, full manual check | M9 | T1–T12 | MUST |
| T14 | Expiry: `expiresAt` on create and PATCH, 410 on redirect | S1 | T13 | SHOULD |
| T15 | Click filtering (prefetch, missing or empty UA, bots) | S2 | T13 | SHOULD |
| T16 | Benchmark of the PostgreSQL-only redirect | S3 | T13 (T14, T15 recommended) | SHOULD |
| T17 | Cache decision checkpoint | C1 | T16 | CONDITIONAL |

Why this order:
- The migration (T3) comes before any code that reads `expires_at` or the new index.
- The buffer (T10) and shutdown (T11) land **before** the redirect feeds the buffer (T12). So there is never a commit where a restart silently drops buffered clicks.
- The SHOULD tasks start only after the MUST closure (T13).

---

## MUST tasks

### T1. Review and commit step 1: the reserved-path route registry
- **Goal and reason:** short links share the root path with app routes. A single reserved list plus a registry that only mounts reserved segments stops codes and routes from colliding (M4, M1). The work already exists uncommitted; this task **reviews** it, doesn't rewrite it.
- **Files (already changed):**
  - `server/src/app.ts`, `server/src/app.test.ts`, `server/src/routes/auth.ts` (one comment), `README.md` (two structure lines)
  - new: `server/src/routes/reserved-paths.ts`, `route-registry.ts`, `api-router.ts`, `reserved-paths.test.ts`, `route-registry.test.ts`
  - plus `STATE.md` (record step 1, close the "/api/health/db into createApiRouter" Deferred item, and point at the requirements and this plan)
  - plus the two planning documents, so they become durable in Git with the first Milestone 3 commit: `docs/MILESTONE-3-REQUIREMENTS.md` and `MILESTONE-3-PLAN.md`
- **Review checklist before committing:**
  - The mount order comment in `app.ts` matches M4: json → `/api` → redirect → 404 → errors.
  - The CSRF guard still runs first for every `/api` path.
  - No behaviour change for existing routes.
  - The source-scan regex allows the planned `app.use(createRedirectRouter(deps))`, which has no literal path (see T8).
- **Dependencies:** none.
- **Tests (already written):** the reserved list's shape and content; the registry rejecting unreserved and duplicate segments; `createApp` mounting only reserved segments with `/api` once; a second `/api` mount throwing; subrouters reachable; the CSRF guard covering unknown `/api` paths; the source scan.
- **Verification:** standard. Expected: unit 258, integration 41 (last run, re-run fresh). Live: `/api/health` 200, `/api/auth/me` 401, `/abc1234` JSON 404, foreign-Origin POST 403.
- **Commit:** `refactor(routes): mount the API through a reserved-path route registry`

### T2. Short codes and alias validation (no database)
- **Goal and reason:** one place that defines what a code may look like. It's used by creation (M1) and by the redirect's no-lookup 404 (M4).
- **Files:** new `server/src/links/short-code.ts` and `short-code.test.ts`.
  - `SHORT_CODE_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/`. Random 7-character base36 codes match it too, so the redirect needs only this one check.
  - `generateShortCode(randomInt = crypto.randomInt)`: 7 characters of base36, regenerated while the result is in `RESERVED_SEGMENTS`.
  - `aliasSchema` (Zod): trim → lowercase → pattern → not reserved, with clear messages.
  - `isLookupableCode(code)`: the pattern matches and the code isn't reserved (used by T8).
- **Dependencies:** T1 (`RESERVED_SEGMENTS`).
- **Tests:**
  - generated codes: alphabet, length, lowercase
  - a stubbed `randomInt` that spells `profile` first gets skipped
  - alias lengths: 1 and 2 rejected, 3 and 32 accepted, 33 rejected
  - hyphen rules (no leading or trailing hyphen)
  - uppercase input normalised; whitespace trimmed
  - dots, slashes and `favicon.ico` rejected
  - **every** reserved word rejected as an alias
- **Verification:** standard (unit only changes).
- **Commit:** `feat(links): add short code generation and alias validation`

### T3. Migration: link expiry column, owner list index, `created_at` precision
- **Goal and reason:** M8. Add the one additive migration before any code uses it.
- **Files:**
  - `server/prisma/schema.prisma` (Link model):
    - `expiresAt DateTime? @map("expires_at") @db.Timestamptz(6)`
    - replace `@@index([userId])` with `@@index([userId, createdAt(sort: Desc), id(sort: Desc)])`
    - `createdAt … @db.Timestamptz(3)` (D1, approved)
  - new migration folder `server/prisma/migrations/<timestamp>_links_expiry_and_owner_index/migration.sql`
  - `server/src/db/schema.int.test.ts`: extend it with the new column, index and precision assertions
- **Migration procedure (D1):**
  1. Generate the SQL **without applying it**: `npm run db:migrate -- --name links_expiry_and_owner_index --create-only`.
  2. **Show you the full generated SQL.** It must contain only:
     - `ALTER TABLE "links" ADD COLUMN "expires_at" TIMESTAMPTZ(6)`
     - `ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMPTZ(3)`
     - `DROP INDEX "links_user_id_idx"`
     - `CREATE INDEX … ("user_id", "created_at" DESC, "id" DESC)`
     Anything else is stopped and discussed.
  3. **Precision-loss explanation:** changing `TIMESTAMPTZ(6)` to `(3)` makes PostgreSQL **round** each existing `created_at` to the nearest millisecond. That moves a value by at most 0.5 ms; it isn't truncated. Nothing else references `links.created_at`. The only possible visible effect is that two links created within the same millisecond tie, and the `id DESC` tiebreak then orders them.
  4. **Data-impact check, run right before applying,** on both `snapurl_dev` and `snapurl_test`: count links, and links whose `created_at` has a sub-millisecond part. **Measured on 2026-12-16: both databases have 0 links, so nothing would be rounded.** The counts are re-run and reported at T3 time.
  5. Apply only after your approval:
     - `npm run db:migrate` on dev, which applies the reviewed file
     - `npm run db:migrate:test` on test
- **Dependencies:** none (independent of T2; it's placed here so T4 can rely on it).
- **Tests (integration, `snapurl_test`):**
  - `expires_at` exists, is nullable and is `timestamptz`
  - index `links_user_id_created_at_id_idx` exists with columns `(user_id, created_at DESC, id DESC)`, checked via `pg_indexes`
  - the old `links_user_id_idx` is gone
  - `links.created_at` has precision 3 (`information_schema.columns.datetime_precision = 3`)
  - existing CHECK constraints are still present
- **Verification:**
  - standard, after `npm run db:generate`
  - `npm run db:migrate:test` reports no pending migrations (the global setup also applies it)
  - `psql … -c '\d links'` on dev and test shows the column and the index
- **Commit:** `feat(db): add link expiry and owner list index`

### T4. Create a link: `POST /api/links`
- **Goal and reason:** M1, the core of the product.
- **Files:**
  - `server/src/config/env.ts` + `env.test.ts`: `PUBLIC_BASE_URL` (D2: a bare http(s) origin; default `http://localhost:5050` outside production, required in production)
  - `server/.env.example`, root `.env.example`
  - `server/src/app.ts`: `AppDeps` gains the required `links: LinkConfig` (`{ publicBaseUrl }`, extended in T5) (D5)
  - `server/src/index.ts`: builds `links` from the env
  - new `server/src/links/link-schemas.ts` + test: `createLinkBody` (url: string, `URL.canParse`, `http:`/`https:` only, ≤ 2048 characters, host ≠ `PUBLIC_BASE_URL` host; optional `alias` via `aliasSchema`)
  - new `server/src/links/link-service.ts`: `createLink(prisma, userId, input)`
    - random code: insert, retrying on P2002 up to 5 attempts, then throw (→ 500 via `errorHandler`)
    - alias: one insert; P2002 → `AliasTakenError`
    - `toLinkResponse(link, publicBaseUrl)` → `{ id, code, shortUrl, originalUrl, expiresAt, createdAt }`
  - new `server/src/routes/links.ts`: `createLinksRouter(deps)` with `router.use(createRequireAuth(deps))` and `POST /` (201 / 400 / 409)
  - `server/src/routes/api-router.ts`: `api.use("/links", createLinksRouter(deps))`, with no new top-level mount
  - `sendInvalidBody` moves unchanged from `routes/auth.ts` to new `server/src/routes/validation-error.ts`, imported by both routers (D6)
  - existing tests that build `createApp` get the new `links` field (`app.test.ts`, `health.test.ts`, `auth.int.test.ts`, `health-db.int.test.ts`); this is a mechanical one-line change each
- **Dependencies:** T2, T3.
- **Tests:**
  - **unit** (`link-schemas.test.ts`):
    - accepts http and https
    - rejects `javascript:`, `ftp:`, relative URLs, more than 2048 characters, and the self host (including an uppercase host)
    - alias rules delegate to `aliasSchema`
  - **integration** (`links.int.test.ts`, real test database):
    - 201 with the expected shape and a stored lowercase code
    - alias created; alias taken → 409
    - reserved alias `api` → 400
    - unauthenticated → 401
    - foreign Origin → 403
    - invalid body → 400 with issues
  - **unit with a fake Prisma** (`link-service.test.ts`):
    - P2002 twice and then success → three inserts
    - five P2002s → throws
    - an alias P2002 → `AliasTakenError` with no retry
- **Verification:** standard, plus live: register or login with curl, then `POST /api/links` with the cookie and `Origin` → 201; repeat with the same alias → 409.
- **Commit:** `feat(links): create short links`

### T5. Rate limit on link creation
- **Goal and reason:** M7, stopping a runaway client from filling the table.
- **Files:**
  - `env.ts` + test: `LINK_CREATE_LIMIT_PER_MINUTE` (positive integer, default 30)
  - `.env.example` files
  - `LinkConfig` gains `createLimitPerMinute`, wired in `index.ts`
  - `routes/links.ts`: `createRateLimiter({ limit, windowMs: 60_000 })` keyed by `req.user.id`, checked after `requireAuth` and before validation; `sendTooManyRequests` on deny. This adds a `// shortcut:` comment matching the auth limiter's.
- **Dependencies:** T4.
- **Tests (integration, with a limit of 2 through deps):**
  - the 3rd create → 429 with `Retry-After`
  - a second user is unaffected
  - a new app (new window) resets the count
- **Verification:** standard, plus live: 31 quick creates → the 31st returns 429.
- **Commit:** `feat(links): rate-limit link creation per user`

### T6. List my links with cursor pagination
- **Goal and reason:** M2.
- **Files:**
  - new `server/src/links/cursor.ts` + test:
    - `encodeCursor({ createdAt, id })` → Base64URL JSON
    - `decodeCursor(raw)` → Base64URL decode, JSON parse, Zod (`createdAt` ISO datetime, `id` UUID); throws `InvalidCursorError` → 400
  - `link-service.ts`: `listLinks(prisma, userId, { limit, cursor })`
    - `where: { userId, OR: [{ createdAt: { lt } }, { createdAt: c, id: { lt } }] }`
    - `orderBy: [{ createdAt: "desc" }, { id: "desc" }]`, `take: limit + 1`
    - `nextCursor` comes from the last returned row when an extra row exists
  - `link-schemas.ts`: `listQuery` (`limit`: integer 1–100, default 20; `cursor`: optional string)
  - `routes/links.ts`: `GET /`
- **Dependencies:** T3 (index; precision decision D1), T4.
- **Tests:**
  - **unit:**
    - the cursor round-trips
    - malformed Base64URL, non-JSON, a missing field, a bad UUID and a bad date → `InvalidCursorError`
  - **integration:**
    - 25 links → page 1 has 20 and a `nextCursor`; page 2 has 5 and `nextCursor: null`; no duplicates or gaps
    - links with **identical `created_at`** are still split correctly by `id`
    - another user's links never appear, even with a cursor built from them
    - `limit=0`, `101` or `abc` → 400
    - a garbage cursor → 400
    - unauthenticated → 401
- **Verification:**
  - standard
  - manual: `EXPLAIN` of the page query on `snapurl_dev` after seeding about 1,000 links for one user shows `links_user_id_created_at_id_idx` and no separate Sort node. The real plan is reported.
- **Commit:** `feat(links): list a user's links with cursor pagination`

### T7. Manage a link: `GET`, `PATCH`, `DELETE /api/links/:id`
- **Goal and reason:** M3.
- **Files:**
  - `link-service.ts`:
    - `getLink`: `findFirst({ where: { id, userId } })`
    - `updateLinkUrl`: `updateMany({ where: { id, userId }, data: { originalUrl } })`, then re-read; count 0 → not found
    - `deleteLink`: `deleteMany({ where: { id, userId } })`; count 0 → not found
  - `link-schemas.ts`: `updateLinkBody` (only `url`; unknown keys such as `code` or `alias` → 400 via `.strict()`)
  - `routes/links.ts`: the three routes. A malformed `:id` (not a UUID) → 404 (D4).
- **Dependencies:** T4.
- **Tests (integration):**
  - the owner can GET, PATCH (200 with the new URL) and DELETE (204), and GET afterwards → 404
  - another user's link → 404 for all three verbs, and the row is unchanged
  - a malformed id → 404
  - PATCH with `alias` or `code` → 400
  - PATCH with a bad URL → 400
  - DELETE cascades: clicks inserted directly for the link are gone
  - after DELETE, the same alias can be created again (reuse is documented)
- **Verification:** standard, plus live curl for each verb.
- **Commit:** `feat(links): view, update and delete own links`

### T8. Redirect: `GET /:code` (no click recording yet)
- **Goal and reason:** M4, the public redirect.
- **Files:**
  - new `server/src/routes/redirect.ts`: `createRedirectRouter(deps)` with `router.get("/:code", …)`
    - lowercase the code
    - `!isLookupableCode` → 404 with **no** database call
    - `prisma.link.findUnique({ where: { shortCode }, select: { originalUrl } })`
    - null → 404 `{ error: "Short link not found" }`; otherwise `res.redirect(302, originalUrl)`
  - `server/src/app.ts`: `app.use(createRedirectRouter(deps))` after `registry.mount(app, API_PREFIX, …)` and before `notFoundHandler`. It has no literal path, so the T1 source scan still passes.
- **Dependencies:** T2, T4.
- **Tests:**
  - **unit, fake Prisma:**
    - reserved (`api`, `dashboard`) and invalid (`a`, `has.dot`) codes → 404 and `findUnique` never called
    - an uppercase code is looked up lowercase
  - **integration:**
    - 302 with the exact `Location`
    - an uppercase code resolves
    - unknown → JSON 404
    - a link row with code `api` inserted directly doesn't shadow `GET /api/health`
    - `/no/such/path` → `notFoundHandler`'s JSON 404
    - after PATCH the next redirect uses the new URL; after DELETE → 404
    - HEAD → 302 (Express routes HEAD to GET)
- **Verification:** standard, plus live: `curl -i localhost:5050/<code>` → 302.
- **Commit:** `feat(redirect): redirect short codes to their destination`

### T9. UUIDv7 helper
- **Goal and reason:** M5. A click id must exist when the event enters the buffer, so retries reuse it. Prisma's `uuid(7)` default runs only at insert time.
- **Files:** new `server/src/lib/uuidv7.ts` and `uuidv7.test.ts`.
  - `uuidv7(now = Date.now, random = crypto.randomBytes)`: RFC 9562 §5.7 layout
    - bytes 0–5: 48-bit big-endian ms timestamp
    - version nibble 7
    - variant bits `10`
    - output: lowercase 8-4-4-4-12 hex
  - No monotonic counter (documented in a comment).
- **Dependencies:** none (can be done earlier if convenient).
- **Tests (fixed clock and fixed random bytes):**
  - matches `^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
  - version and variant bits checked on the raw bytes
  - the first 48 bits decode back to the injected timestamp, including 2^47
  - ids from different milliseconds sort by time
  - 10,000 ids in the same millisecond are unique (no ordering assertion)
  - the value passes Zod's `z.uuid()` (the format Postgres accepts)
- **Verification:** standard.
- **Commit:** `feat(lib): add an RFC 9562 UUIDv7 generator`

### T10. Click buffer (built and tested, not yet fed)
- **Goal and reason:** M5. Batch click inserts off the redirect path with bounded memory.
- **Files:**
  - new `server/src/clicks/click-buffer.ts` (≈150 lines) and `click-buffer.test.ts`
  - `createClickBuffer({ prisma, maxHeld, flushIntervalMs, maxBatch, maxAttempts, log, newId = uuidv7 })` returns `{ start, record, flush, drain, stats }`
  - **State:** `queue`, `retry: { batch, attempts } | null`, `inFlight: { batch, abandoned } | null`, `closed`, `flushPromise`
  - **`record(event)`:** assigns the id; if `held + 1 > maxHeld` (`held = queue + retry + inFlight`) → `droppedFull++`; otherwise it pushes, and triggers a flush at `maxBatch`. After close → `droppedOnShutdown++`.
  - **`flush()`:** returns `flushPromise` if one is running. Otherwise it takes the batch **synchronously** (the retry slot first), sets `inFlight`, then awaits `prisma.click.createMany({ data, skipDuplicates: true })`.
    - success → `written += batch.length`
    - failure → `retry = { batch, attempts + 1 }`, or `droppedAfterRetries += n` at `maxAttempts` and log
    - an abandoned attempt only logs (shutdown accounting rule)
  - **`drain(deadline)`:** stops the timer, flushes until empty or the deadline. At the deadline, synchronously: held events (queued, retrying, unsettled in-flight) → `droppedOnShutdown`, logged as potentially lost; mark in-flight abandoned; `closed = true`.
  - **`stats()`:** `{ written, droppedFull, droppedAfterRetries, droppedOnShutdown, held }`
  - `env.ts` + test: `CLICK_BUFFER_MAX` (default 10000), `CLICK_FLUSH_INTERVAL_MS` (1000), `CLICK_FLUSH_MAX_BATCH` (500), `CLICK_FLUSH_MAX_ATTEMPTS` (3), all positive integers (D3); `.env.example` files
- **Dependencies:** T9.
- **Tests (fake timers, fake `createMany`):**
  - overflow: fill to the max, then 5 more → `droppedFull = 5`, `held = max`
  - capacity counts the retry and in-flight batches: overflow while one batch is retrying and another in flight
  - a failed flush retries the same ids (same array contents); dropped after the max attempts
  - concurrent `flush()` calls → one `createMany` at a time; batches never share an id
  - `skipDuplicates: true` is always passed
  - lost acknowledgement: the first call rejects after "saving"; the retry resolves with `count: 0` → `written` counts the full batch once
  - the timer flushes; the `maxBatch` trigger flushes
  - drain empties the buffer before the deadline
  - deadline with a write in flight → counted in `droppedOnShutdown`; a late resolve or reject leaves the counters unchanged, has no unhandled rejection, and logs one line
  - a write that settles just before the deadline counts in `written`, not dropped
  - `record()` after close → `droppedOnShutdown + 1`
- **Verification:** standard.
- **Commit:** `feat(clicks): add a bounded in-memory click buffer`

### T11. Bounded graceful shutdown, draining the buffer
- **Goal and reason:** M6. One deadline covering request completion and the buffer drain, with Prisma disconnected exactly once. This replaces the `// shortcut:` in `index.ts` and closes the STATE.md Deferred item "second Ctrl+C".
- **Files:**
  - new `server/src/lifecycle/shutdown.ts` + `shutdown.test.ts`: `createShutdown({ server, clickBuffer, prisma, timeoutMs, log, now = Date.now })` returns an idempotent `shutdown(signal)`:
    1. `deadline = now() + timeoutMs`
    2. `server.close()` and `closeIdleConnections()`
    3. wait for close or the deadline, then `closeAllConnections()` with a warning
    4. `await clickBuffer.drain(deadline)`
    5. `await prisma.$disconnect()` once, with errors logged
    6. set `process.exitCode`
    A second call logs and returns.
  - `env.ts` + test: `SHUTDOWN_TIMEOUT_MS` (default 10000); `.env.example` files
  - `server/src/index.ts`:
    - build the click buffer from the env and `start()` it
    - pass it in `AppDeps.clickBuffer` (unused until T12)
    - wire SIGINT and SIGTERM to `createShutdown`
    - the listen-error path keeps its single disconnect, through the same memoised function
- **Dependencies:** T10.
- **Tests (a real `http.Server` on an ephemeral port, fake buffer and Prisma):**
  - new connections are refused after shutdown starts
  - a slow in-flight request still completes
  - `drain` is called before `$disconnect`, and `$disconnect` exactly once
  - deadline path: a hanging request is force-closed, `drain` gets the same deadline, and a warning is logged
  - a second `shutdown()` is a no-op
  - a `$disconnect` failure → `exitCode = 1`
- **Verification:** standard, plus live: `npm run dev`, Ctrl+C → logs in order: close, drain (with counters), disconnect.
- **Commit:** `feat(lifecycle): add bounded graceful shutdown with click drain`

### T12. Record clicks from the redirect (HEAD never counted), plus the analytics policy doc
- **Goal and reason:** M5 end to end. The redirect records a click synchronously and never awaits the insert. **HEAD requests are never recorded, from this commit on (D8).**
- **Files:**
  - new `server/src/clicks/click-event.ts` + test:
    - `referrerOrigin(header)`: origin of an http(s) URL, else null
    - `toClickEvent(linkId, req)`: `user_agent` truncated to 512 characters, referrer origin, `country: null`, `clicked_at: new Date()`
    - no IP is read
  - `routes/redirect.ts`: on a hit, `if (req.method === "GET") deps.clickBuffer.record(toClickEvent(link.id, req))`, then the 302. Express routes HEAD to GET handlers, so this check is what keeps HEAD out. The lookup selects `id` too.
  - `app.ts`: `AppDeps.clickBuffer` (type `Pick<ClickBuffer, "record">`); existing test fixtures get a no-op fake
  - new `docs/analytics-policy.md`:
    - what is stored, and that no IP is stored
    - origin-only referrer
    - the four loss cases and the shutdown accounting rule
    - HEAD is never counted; until T15, every GET is counted (including curl and bots)
- **Dependencies:** T8, T10, T11.
- **Tests:**
  - **unit:**
    - referrer: path, query and fragment stripped; `ftp:`, invalid and missing → null; with a port
    - UA truncated to 512; missing UA → null
    - the event has no IP-like field
  - **integration:**
    - GET on a code → 302 immediately; after `flush()` one click row with an origin-only referrer and a truncated UA
    - HEAD on a code → 302 and the fake buffer's `record` not called
    - a redirect still returns 302 when the fake buffer's `record` would fail (it's synchronous and never throws to the request)
    - unknown and reserved codes record nothing
- **Verification:**
  - standard
  - live: `curl -i -A "Mozilla/5.0" -e "https://news.example/path?x=1" localhost:5050/<code>` → 302; `curl -I …` (HEAD) → 302 with no new row
  - after the flush interval, the row in Prisma Studio or psql shows the referrer `https://news.example`
- **Commit:** `feat(clicks): record redirect clicks through the buffer`

### T13. MUST closure: docs, STATE.md, full manual check
- **Goal and reason:** M9. Meet the Definition of Done for the MUST scope before any SHOULD work.
- **Files:**
  - `README.md`: Links API table (endpoints, statuses), the redirect, the click recording summary, env vars, the reuse-after-delete consequence
  - `STATE.md`: MUST tasks and verification
  - `server/.env.example` / root `.env.example` checked complete
- **Dependencies:** T1–T12.
- **Tests:** none new; a full fresh run.
- **Verification:**
  - standard, plus an end-to-end manual run:
    - register → create (random + alias) → list (2 pages) → patch → redirect uses the new URL → delete → 404
    - 31 creates → 429
    - Ctrl+C under light load → ordered shutdown logs with counters
  - a secret scan of added lines (as in Milestone 2 Task 8)
  - an independent automated read-only review of the MUST diff
- **Commit:** `docs: document links, redirects and click recording`

---

## SHOULD tasks (start only after T13)

### T14. Expiry
- **Goal and reason:** S1.
- **Files:**
  - `link-schemas.ts`: `expiresAt` on create (an optional ISO datetime that must be in the future) and PATCH (a future time, or `null` to clear)
  - `link-service.ts`: pass it through
  - `routes/redirect.ts`: select `expiresAt`; `expiresAt !== null && expiresAt <= new Date()` → 410 `{ error: "Short link has expired" }` with **no** `record()`
  - `README.md`; `docs/analytics-policy.md` (expired links aren't counted)
- **Dependencies:** T13 (the column exists since T3).
- **Tests:**
  - **unit:** past and now times rejected on create and PATCH; null clears on PATCH; non-ISO → 400
  - **integration:**
    - a link with `expires_at` in the past (set directly in the database) → 410 and the fake buffer's `record` not called
    - a future expiry → 302
    - PATCH extends an expired link → 302 again
    - expired links still listed
- **Verification:** standard, plus live: create with `expiresAt` 1 minute ahead → 302 now, 410 after.
- **Commit:** `feat(links): support link expiry`

### T15. Click filtering
- **Goal and reason:** S2. Don't count prefetch, a missing or empty User-Agent, or bots. (HEAD is already excluded since T12, D8.)
- **Files:**
  - new `server/src/clicks/bot-filter.ts` + test: `BOT_PATTERN` (exactly the approved pattern, case-insensitive) and `shouldRecordClick(req)`, which folds in T12's HEAD check so there's one decision point
  - `routes/redirect.ts`: the T12 `req.method === "GET"` condition becomes `shouldRecordClick(req)`
  - `docs/analytics-policy.md`: the rules and the exact pattern; curl listed explicitly
- **Dependencies:** T13.
- **Tests:**
  - **unit:**
    - each rule; `curl/8.7.1` filtered by the pattern (not by the empty-UA rule)
    - `Mozilla/5.0` counted
    - a test reads `docs/analytics-policy.md` and asserts it contains `BOT_PATTERN.source` verbatim
  - **integration:** `Sec-Purpose: prefetch`, `Purpose: prefetch`, a missing UA, an empty UA and a bot UA → 302 and `record` not called; HEAD still not recorded (regression); a browser UA → called once
- **Verification:** standard, plus live: `curl -i localhost:5050/<code>` → 302 with no new row; with `-A "Mozilla/5.0"` → one new row.
- **Commit:** `feat(clicks): skip bots, prefetch and requests without a user agent`

### T16. Benchmark of the PostgreSQL-only redirect path
- **Goal and reason:** S3. Real numbers to decide C1.
- **Files:**
  - `server/package.json`: devDependency `autocannon`, **installed only after approval** (name, source, what it runs, as per the install rules), plus a `bench:redirect` script
  - new `server/scripts/bench-seed.ts`: creates a benchmark user and N links **only in `snapurl_bench`** (D7), printing the codes. It reads `server/.env.bench`, which you create and Git ignores, and refuses to run unless the database name is `snapurl_bench`, so it can never seed `snapurl_test` or `snapurl_dev`.
  - `.gitignore`: add `.env.bench`. Checked on 2026-12-16: the current rules list `.env` and `.env.test` by name, so `server/.env.bench` would **not** be ignored. This line is added before the file is created.
  - you create the `snapurl_bench` database yourself and apply migrations to it with `PRISMA_ENV_FILE=.env.bench npx prisma migrate deploy` (command explained before running)
  - new `docs/benchmarks.md`
- **Dependencies:** T13 (T14 and T15 recommended so the measured path is final).
- **Tests:** none (measurement only). A manual check confirms the seed script refuses any database other than `snapurl_bench`.
- **Method:**
  - production build (`npm run build && npm start`)
  - click recording on, with a browser UA so clicks are counted
  - scenario A: one hot code; scenario B: random codes across N links
  - `autocannon -c 50 -d 30` (exact settings recorded)
  - report p50, p97.5, p99, max latency, req/s, errors
  - **conditions:** machine, CPU, RAM, Node, PostgreSQL, row counts, connections, duration
- **Verification:** two runs per scenario agree roughly; the click rows written match the counted requests minus reported drops.
- **Commit:** `docs(bench): measure the PostgreSQL-backed redirect path`

---

## CONDITIONAL

### T17. Cache decision checkpoint (C1)
- **No code.** We review `docs/benchmarks.md` together.
- If a cache is justified, I write separate cache requirements (LRU, TTL capped by expiry, invalidation after commit in T7's update and delete) for your approval, followed by their own task plan.
- If not, record the decision and the numbers in STATE.md.

---

## Decisions (resolved 2026-12-16)
| # | Decision | Outcome | Applied in |
|---|---|---|---|
| D1 | `links.created_at` precision | **Approved:** `Timestamptz(3)`. Generated SQL shown before applying; rounding explained and data impact verified (0 links in dev and test on 2026-12-16; re-checked at T3) | T3 |
| D2 | `PUBLIC_BASE_URL` | **Approved:** bare http(s) origin; default `http://localhost:5050` outside production, required in production | T4 |
| D3 | Buffer defaults | **Approved:** capacity 10,000; flush interval 1,000 ms; batch 500; 3 attempts (`SHUTDOWN_TIMEOUT_MS` 10,000 per requirement M6) | T10, T11 |
| D4 | Malformed `:id` | **Approved:** 404, same as not found | T7 |
| D5 | `AppDeps` shape | **Approved:** required `links` and `clickBuffer` fields; existing test fixtures updated mechanically, no shared fixture helper | T4, T11, T12 |
| D6 | `sendInvalidBody` | **Approved:** moved unchanged to `src/routes/validation-error.ts` | T4 |
| D7 | Benchmark database | **Approved:** a separate local `snapurl_bench`; the seed script refuses every other database; `snapurl_test` is never seeded | T16 |
| D8 | HEAD counting | **Modified:** HEAD is excluded in T12 itself and is never counted. T15 adds prefetch, missing or empty User-Agent and bot filtering | T12, T15 |

**Scope guard:** task boundaries and scope stay as listed. No abstractions or dependencies beyond the approved `autocannon` devDependency (T16), which still goes through the install checks (name, source, what it runs) before installation.
