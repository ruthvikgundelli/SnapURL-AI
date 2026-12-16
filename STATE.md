# SnapURL-AI — Project State

Last updated: 2026-12-17 · Branch: `develop` (not pushed)

## Milestones
| # | Milestone | Status |
|---|---|---|
| 0 | Project foundation | Done |
| 1 | Database foundation (PostgreSQL 18, Prisma 7, users/links/clicks, /api/health/db) | Done, reviewed |
| 2 | Authentication (register, login, logout, /me; sessions, CSRF guard, rate limits) | Done: Tasks 0–8 complete, independently reviewed |
| 3 | Links, redirect and click recording (backend only) | In progress: T1–T9 of T1–T17 done; T10 next |
| 4–7 | Analytics, AI, profiles, deployment | Planned |

## Milestone 1 verification

### Task 7 final verification, run at `c0012c1`
- server: typecheck ✅ build ✅ unit 75/75 ✅ integration 16/16 ✅ (snapurl_test only)
- client: typecheck ✅ lint ✅ build ✅
- Vite proxy: /api/health 200, /api/health/db 200, badge "API online"
- Secret scan: matches were test placeholder passwords only (e.g. `TestS3cret`, `S3cretPw`) in test files; no real secrets in the unpushed history
- `server/.env` and `server/.env.test` are Git-ignored (never committed)
- Independent review: no Critical; Important #1 rejected (Prisma 7.10.1 supports Node 22.12); Important #2 fixed in `b5d1561`

### After Task 7: `b5d1561` (documentation-only)
- Added a `// shortcut:` comment in `server/src/config/prisma-env.ts` and a matching README note (Important #2). No runtime behaviour changed.
- Re-checked: server typecheck ✅. The full Task 7 suite was not re-run for this comment-and-docs change.

## Milestone 2 progress
Plan (Revision 3): `~/.claude/plans/pasted-content-id-f3bb-we-are-abstract-feigenbaum-of-cfc98f91-4267-4165-b37f-f9770eaf4d69.md`. D1–D4 approved; Task 4 decisions approved (below); other D-decisions are proposals to confirm at the task that needs each.
- Task 0 `2dfa135`: Prisma CLI validates only DATABASE_URL + NODE_ENV; `.env.example` says `.env.test` needs NODE_ENV=test.
- Task 1 `a789d09`: error handler never leaks error details (`src/errors/describe-error.ts`).
- Task 2 `f14eaaa`: `src/auth/password.ts`, scrypt N=2^17 r=8 p=1, 16-byte salt, timing-safe compare, concurrency cap.
- Task 3 `a0ecbc2` "feat(db): add users.token_version for session revocation": INTEGER NOT NULL DEFAULT 0 + CHECK `users_token_version_nonnegative_chk` (>= 0). Migration applied to `snapurl_dev` and `snapurl_test`.
- Verified with the Task 3 changes: typecheck ✅, build ✅, unit 154/154 ✅, integration 19/19 ✅.
- Task 4 `9caddeb` "feat(auth): validate app-only JWT settings and sign session tokens with jose": `JWT_SECRET` and `APP_ORIGIN` in the app schema only (`src/config/env.ts`); `src/auth/tokens.ts` signs HS256 session tokens and verifies them with jose plus an independent Zod claim check; `jose` pinned at 6.3.1.
- Verified with the Task 4 changes: unit 215/215 ✅, integration 19/19 ✅, typecheck ✅, build ✅. Manual checks ✅: `db:generate`, `db:migrate:test` (no pending), integration without `JWT_SECRET`, `npm run dev` starts, and it refuses to start with an empty `JWT_SECRET` (safe message, no value shown).
- Task 4 decisions (approved):
  - D3: `jose`, HS256 only, with independent Zod claim validation.
  - D5: strong app-only `JWT_SECRET`, minimum 43 characters, placeholders rejected.
  - D6: seven-day token lifetime.
  - D7: fixed issuer `snapurl-api`, audience `snapurl-web`, five-second clock tolerance.
  - D9 (Task 4 part): `APP_ORIGIN` defaults to `http://localhost:5173` outside production and is required in production; validated and normalized as a bare origin.
  - D17: exact dependency pin `jose@6.3.1`.
- Applied in `CLAUDE.md` (committed in `e2ebae6`): the size limits are now guidance for new production modules (functions about 25 lines, files about 150), exceeded when splitting would hurt readability; tests, configuration and generated files are exempt; existing code is not refactored to meet them.
- Task 5 plan (simplified from Revision 3): `~/.claude/plans/pasted-content-id-ae79-we-are-rustling-glacier-of-cd64afbf-9126-4c1b-9d48-ce786f6f1c5c.md`. Built in five stages, each reviewed before the next.
- Task 5 `5ace4e6` "feat(auth): add session cookie, CSRF guard and request validation": `src/auth/cookies.ts`, `src/security/csrf-guard.ts`, `src/auth/auth-schemas.ts`, with unit tests.
- Task 5 `f6d3382` "feat(auth): add register, login, logout and me endpoints": `src/auth/auth-service.ts`, `src/auth/require-auth.ts`, `src/routes/auth.ts`, `src/types/express.d.ts`; `app.ts` takes an `auth` config and mounts the CSRF guard on `/api`; `index.ts` builds it from the validated env; README Authentication section.
- Endpoints: `POST /api/auth/register` (201), `POST /api/auth/login` (200; 401 for wrong password or unknown email), `POST /api/auth/logout` (204, always), `GET /api/auth/me` (200, or 401 and the cookie cleared).
- Task 5 verification (reported by Claude, run locally at the final working tree before `f6d3382`): integration 38/38 ✅, unit 238/238 ✅, typecheck ✅, build ✅, `git diff --check` clean. 17 live curl checks against `npm run dev` all gave the expected status: register 201, duplicate 409, login 200/401/401, `/me` 200/401, logout without Origin 403, foreign Origin 403, logout 204 revoking both sessions, malformed JSON 400, oversized body 413, invalid body 400.
- Task 5 decisions (approved):
  - D8: cookie `snapurl_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, seven-day `Max-Age`, `Secure` only in production; clearing uses the same options without `Max-Age`.
  - D9: unsafe `/api` requests need an `Origin` exactly equal to `APP_ORIGIN`; `Sec-Fetch-Site` `cross-site`/`none` rejected; no CORS; no 415 content-type rule.
  - D10: duplicate email returns 409.
  - D12: registration logs the user in.
  - D14: logout revokes every session of the user (increments `token_version`).
  - Login timing: unknown emails still verify against `DUMMY_PASSWORD_HASH`; this reduces the obvious timing difference but is not exactly constant-time.
- Task 6 `0c12b0d` "feat(auth): rate-limit login and registration" (plan: the Task 5 plan file above, rewritten for Task 6; decisions L1–L9 approved, L6 with a clarification):
  - `src/security/rate-limiter.ts`: an in-memory fixed-window limiter (`createRateLimiter`, `sendTooManyRequests`), wired into `src/routes/auth.ts`.
  - Login: 10 requests per 15 minutes per normalised email, and 50 per 15 minutes per client address (`req.ip`, `trust proxy` off). Registration: 5 per hour per client address. Logout and `/me` are not limited.
  - Over a limit: 429 `"Too many requests, please try again later"` with `Retry-After` (seconds until the window resets).
  - Memory cap: 10,000 keys per limiter. When full, expired entries are deleted; if it is still full, a new key gets 429 with `Retry-After` from the earliest reset. Active entries are never evicted.
  - README: 429 in the Authentication table and a "Rate limits" note.
- Task 6 verification (reported by Claude, run locally at the final working tree before `0c12b0d`): limiter unit 6/6 ✅, auth integration 14/14 ✅, full integration 41/41 ✅, unit 244/244 ✅, typecheck ✅, build ✅, `git diff --check` clean ✅. Manual check with `npm run dev`: registration attempts 1–5 returned 409, the 6th returned 429 with `Retry-After: 3599`, and after a restart the next attempt returned 409 again (counts reset).
- Task 7 (documentation, practical closure of the Revision 3 checklist): README gained the password rules (NFC, code points), scrypt memory figures, the shell `DATABASE_URL` precedence note and the `.env.test` `JWT_SECRET` clarification, and marks Milestone 2 Implemented. The root `.env.example` is now labelled as a reference overview and aligned with `server/.env.example`. One Milestone 7 deferred item added (deployment topology and the session cookie). These documentation changes are included in the Milestone 2 closure commit.
- Task 8 verification (reported by Claude, run locally at `3f0be22` plus the Task 7 documentation changes; no implementation code changed):
  - Fresh server run: typecheck ✅, build ✅ (`dist/` confirmed Git-ignored build output, then removed), unit 244/244 ✅, integration 41/41 ✅.
  - Through the Vite proxy (`localhost:5173`): `/api/health` 200; login 200 with the session cookie; `/me` 200; logout 204 with a clearing cookie; `/me` with the pre-logout cookie 401; logout with a foreign Origin 403; landing-page badge "API online" ✅.
  - Client checks skipped: `client/` unchanged since its Milestone 1 verification (`c0012c1`).
  - Secret scan of added lines in `git log -p origin/develop..HEAD` (26 commits): no real secrets; every match classified (lockfile hashes, SVG data, code references, named test placeholders); no values printed.
  - Independent read-only review agent (security and correctness of the Milestone 2 server changes): no actionable findings.
  - Not re-run, already verified in Tasks 5 and 6: the direct curl checks (wrong password vs unknown email, garbage-cookie logout, 403s, 429 with `Retry-After`, 400/413).
- Next: Milestone 3 (see below).

## Milestone 3 progress
- **Re-planned on 2026-12-16.** The frozen 2026-12-15 plan is superseded.
  - Source of truth: `docs/MILESTONE-3-REQUIREMENTS.md` (approved, with amendments D1 and D8).
  - Task plan: `MILESTONE-3-PLAN.md` (revision 2, approved; decisions D1–D8 settled).
- Scope: MUST tasks T1–T13 come before SHOULD tasks T14–T16. The redirect cache is conditional on the benchmark (T17).
- **T1** "refactor(routes): mount the API through a reserved-path route registry":
  - `src/routes/reserved-paths.ts`: `API_PREFIX` and `RESERVED_SEGMENTS`
  - `src/routes/route-registry.ts`: only reserved segments can be mounted, each at most once; a mistake throws when `createApp` runs
  - `src/routes/api-router.ts`: one `/api` router with the CSRF guard first, then health, health/db and auth
  - `app.ts` mounts it once through the registry; a source-scan test forbids literal top-level paths in `app.ts`
- T1 verification (reported by Claude, run locally before the T1 commit):
  - typecheck ✅, build ✅, unit 258/258 ✅, integration 41/41 ✅, `git diff --check` clean
  - live checks against the built server: `/api/health` 200, `/api/health/db` 200, `/api/auth/me` 401, `/api/nope` and `/abc1234` JSON 404, logout with a foreign Origin 403 and with `APP_ORIGIN` 204
  - an old-vs-new comparison on 18 requests gave identical responses except `OPTIONS /api/health` and `/api/health/db`, which now return `200 Allow: GET, HEAD` (Express Router's automatic OPTIONS) instead of 404. `/api/auth/*` already behaved this way before T1. No CORS headers are sent.
- **T2** "feat(links): add short code generation and alias validation": complete
  - `src/links/short-code.ts`:
    - `SHORT_CODE_PATTERN`: 3–32 lowercase letters, digits and hyphens, with no hyphen at either end
    - `generateShortCode()`: 7 base36 characters from `crypto.randomInt`, generated again when the result is a reserved word
    - `aliasSchema` (Zod): trims, lowercases, checks the pattern, rejects reserved words, never echoes the input
    - `isLookupableCode()`: lets the redirect (T8) answer 404 without a lookup
  - It reuses `RESERVED_SEGMENTS`; there is no second list of reserved words.
- T2 verification (reported by Claude, run locally):
  - 14 new unit tests, written first; they failed before the module existed
  - unit 272/272 ✅, typecheck ✅, `git diff --check` clean
  - removing each reserved-word rule, or the lowercasing, makes a test fail
- **T3** "feat(db): add link expiry and owner list index" (`4afe9ef`): complete
  - Migration `20261216032854_links_expiry_and_owner_index`, generated with `--create-only`, SQL reviewed, then applied to `snapurl_dev` and `snapurl_test` (both report the schema up to date)
    - added nullable `links.expires_at TIMESTAMPTZ(6)`; null means the link never expires
    - changed `links.created_at` to `TIMESTAMPTZ(3)` (D1); both databases had 0 links, so no value was rounded
    - replaced `links_user_id_idx` with `links_user_id_created_at_id_idx (user_id, created_at DESC, id DESC)`
  - Five new integration assertions in `src/db/schema.int.test.ts`:
    - the column types and precision
    - a new link has no expiry, and an expiry is stored when given
    - `created_at` is rounded to the millisecond
    - the new index exists and replaces the old one
    - all four hand-written CHECK constraints are kept
- T3 verification (reported by Claude, run locally):
  - typecheck ✅, build ✅, unit 272/272 ✅, integration 46/46 ✅, `git diff --check` clean
- **Time-zone issue found during T3: fixed** in "fix(db): run database sessions in UTC" (`5ba0cab`)
  - Observed: Prisma and SQL disagreed by 5 h 30 m on writes, reads and SQL `now()`. Prisma-only round trips hid it.
  - Root cause, verified in the `@prisma/adapter-pg` 7.10.1 source:
    - its timestamp handling assumes a UTC session: it sends a `Date` as UTC clock text with no offset (`formatDateTime`), and when parsing `timestamptz` it replaces PostgreSQL's offset with `+00:00` (`normalize_timestamptz`)
    - the local PostgreSQL server sets `TimeZone = Asia/Kolkata` (source: configuration file), so sessions used that time zone
  - Fix: `options: "-c TimeZone=UTC"` in the shared factory `src/db/create-prisma.ts`, which the server (dev and production) and the integration tests all use
    - The server's own setting and the Prisma schema and migrations are unchanged.
  - Four regression tests in `src/db/schema.int.test.ts` ("time zones"):
    - the session runs in UTC
    - a `Date` written through Prisma is stored at the same instant
    - a timestamp written in SQL reads back as the same instant
    - SQL `now()` agrees with the JavaScript clock
  - Results:
    - Before the fix, all four failed and showed the 5 h 30 m difference: `Asia/Kolkata`, `2029-12-31T18:30:00`, `2030-01-01T05:30:00.000Z`, and 19,800,000 ms.
    - After the fix, all four passed.
  - Verification (reported by Claude, run locally): typecheck ✅, unit 272/272 ✅, integration 50/50 ✅, build ✅, `git diff --check` clean
    - `snapurl_dev` and `snapurl_test` were both checked with read-only probes: UTC session, writes and reads at the correct instant, SQL `now()` within a few ms of the JavaScript clock
  - The dev user's timestamps were deliberately left unchanged. They may be approximately 5 h 30 m earlier than intended, but their original intended values have not been independently established. Prisma now reads the stored values as they are. No feature displays them yet.
- **T4** "feat(links): create short links" (`361ad752bce9d9617935548bb167bda33a517163`): complete
  - `PUBLIC_BASE_URL` (D2) in `src/config/env.ts`:
    - a bare http(s) origin, stored normalised
    - defaults to `http://localhost:5050` outside production and is required in production
    - shares one validator with `APP_ORIGIN`; added to both `.env.example` files
  - `AppDeps` gains the required `links: LinkConfig` (`{ publicBaseUrl }`) (D5); `index.ts` builds it from the validated env
  - `src/links/link-schemas.ts`: `createLinkBody(publicBaseUrl)`, a strict Zod schema `{ url, alias? }`
    - the URL is trimmed, then must be at most 2048 characters, contain no spaces or control characters, be absolute (`URL.canParse`) and use `http:` or `https:`
    - it must not use SnapURL's own hostname, whatever the scheme, port, letter case or a trailing dot. Other hostnames, including subdomains, are allowed. In development this refuses every `localhost` port.
    - the URL is stored and returned exactly as submitted (trimmed only); the parser is used to validate, not to rewrite
    - `alias` uses the existing `aliasSchema`; unknown keys, including `expiresAt`, get 400 until T14
  - `src/links/link-service.ts`:
    - `createLink`: a random code is inserted with no lookup first; only P2002 is retried, with a new code, for at most 5 attempts, then it throws (500 through `errorHandler`). Other errors are not retried.
    - an alias is inserted once; P2002 becomes `AliasTakenError` (409) with no retry
    - `toLinkResponse` returns `{ id, code, shortUrl, originalUrl, expiresAt, createdAt }`, where `shortUrl` is `PUBLIC_BASE_URL/<code>`
  - `src/routes/links.ts`: `createLinksRouter` with `requireAuth`, then `POST /` (201 / 400 / 409); mounted in `api-router.ts` as `/links`, with no new top-level mount
    - order of checks: CSRF 403, then authentication 401, then body validation 400
  - `sendInvalidBody` moved unchanged from `routes/auth.ts` to `src/routes/validation-error.ts` (D6)
  - Existing tests that build `createApp` got a `links` fixture, including `src/db/create-prisma.test.ts`, which the plan did not list
  - Review changes before implementation (requested by the developer): the own-host check compares hostnames only (an earlier host-and-port proposal would have allowed another port), and the URL is stored as submitted rather than normalised
- T4 verification, **reported by Claude** (run locally at the final working tree before `361ad75`; not re-run by anyone else):
  - tests written first and shown failing: the two new unit files could not load their modules; `env.test.ts` 9 failed / 39 passed; `links.int.test.ts` 7 failed / 1 passed (the foreign-Origin 403 already passed through the T1 CSRF guard)
  - after implementation: typecheck ✅, build ✅, unit 315/315 ✅ (20 files), integration 58/58 ✅ (6 files), `git diff --check` clean
  - two test expectations written in the red phase were wrong and were corrected (not code bugs): a one-letter alias reports two issues, and `"not a url"` is now caught by the whitespace rule
  - live checks against the built server and `snapurl_dev`: register 201; create 201 with `originalUrl` unchanged; alias `T4-Live` 201 stored as `t4-live`; same alias again 409; `http://localhost:3000/x` 400 (own hostname, other port); no session 401; foreign Origin 403; clean shutdown. `createdAt` values were correct UTC.
  - before staging, the four code-generation guarantees were checked in the source and its tests (7 base36 characters from `crypto.randomInt`, reserved codes regenerated, at most 5 random-code attempts, alias clash not retried); link unit tests 49/49 ✅
- T4 checks **independently confirmed by the developer**: the full staged diff was reviewed and approved before the commit. Git confirms the commit: exactly 20 files, 617 insertions, 35 deletions; the staged diff was byte-identical to the reviewed one. No independent review agent was run for T4.
- Git status after T4: `develop` at `361ad75`, 35 commits ahead of `origin/develop`, not pushed. The only working-tree changes are off-limits and untouched: the deleted `frontend/.gitkeep`, untracked `frontend/` pages, `experiment/` and `HANDOFF.md` (this `STATE.md` update is uncommitted).
- Remaining tasks at T4 completion (historical record; superseded by the post-T5 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T5 creation rate limit, T6 list with cursor pagination, T7 get/update/delete by id, T8 redirect, T9 UUIDv7 helper, T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T5** "feat(links): rate-limit link creation per user" (`2fac97c`): complete
  - `LINK_CREATE_LIMIT_PER_MINUTE` in `src/config/env.ts`: a positive whole number, default 30; an empty value also gives 30; `0`, negative numbers, decimals and non-numbers are rejected with "must be a positive whole number". Added to both `.env.example` files.
  - `LinkConfig` gains the required `createLimitPerMinute` (D5); `index.ts` passes the validated value
  - `src/routes/links.ts`: one limiter per links router, built in `createLinksRouter` with the existing `createRateLimiter({ limit, windowMs: 60_000 })`, keyed by the user id; refused requests get `sendTooManyRequests` (429 with `Retry-After`)
    - per user and in memory only, with a `// shortcut:` comment matching the auth limiter's (per process until Milestone 7); no Redis, no new dependencies
    - order of checks on `POST /api/links`: CSRF (403) → authentication (401) → rate limit (429) → validation (400) → create (201 / 409). Requests without a session are not counted; invalid bodies and alias clashes are.
  - Tests, written first and reviewed red: 7 `env.test.ts` tests and 5 integration tests with a limit of 2 through deps (3rd create 429 with `Retry-After`; a second user unaffected; a new app resets the window; counted before validation; 401s not counted). The `TEST_LINKS` fixtures in five existing test files gained the new field.
- T5 verification, **reported by Claude** (run locally at the final working tree before `2fac97c`; not re-run by anyone else):
  - red phase: `env.test.ts` 7 failed / 47 passed; `links.int.test.ts` 4 failed / 9 passed (the 401 ordering test already passed)
  - after implementation: typecheck ✅, unit 321/321 ✅, integration 63/63 ✅, build ✅, `git diff --check` clean
  - live check against the built server and `snapurl_dev`: creates 1–30 returned 201, the 31st returned 429, and a further request showed `Retry-After: 60`; clean shutdown
- T5 commit: made by the developer. Claude confirmed with Git that it contains the same 13 files (155 insertions, 16 deletions) and is byte-identical to the reviewed diff. No independent review agent was run for T5.
- Git status after T5: `develop` at `2fac97c`, 37 commits ahead of `origin/develop`, not pushed. The working tree contains this uncommitted `STATE.md` update and the pre-existing off-limits changes.
- Remaining tasks at T5 completion (historical record; superseded by the post-T6 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T6 list with cursor pagination, T7 get/update/delete by id, T8 redirect, T9 UUIDv7 helper, T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T6** "feat(links): list a user's links with cursor pagination" (`e2e6821`): complete
  - `GET /api/links?limit=&cursor=`, behind the existing `requireAuth` (401 without a session); not rate-limited, and GET needs no CSRF check
    - response 200 `{ links: [...], nextCursor: string | null }`; each link has the T4 response fields
    - `limit`: a whole number from 1 to 100, default 20 (an empty value also gives 20); `cursor`: an optional single string; repeated parameters are refused; unknown parameters are ignored
  - Stable ordering `createdAt DESC, id DESC`, served by `links_user_id_created_at_id_idx` (T3). `limit + 1` rows are fetched; `nextCursor` comes from the last returned row only when the extra row exists.
  - Ownership isolation: the query always filters by `req.user.id`. The cursor holds only a position (`createdAt`, `id`), never a user. A cursor taken from another user's link therefore cannot expose that user's links; it can only change where the caller's own list starts, so it can skip or repeat the caller's own links (M2). Cursors are not signed (no HMAC in v1).
  - `src/links/cursor.ts`: `encodeCursor` (Base64URL JSON of `{ createdAt, id }`) and `decodeCursor`
    - the Base64URL character set is checked first, because `Buffer` silently ignores invalid characters
    - the JSON is parsed in a try/catch, then checked with Zod: `createdAt` must be an ISO datetime in the exact canonical `toISOString()` form (so a rolled-over date such as 30 February is refused), and `id` must be a UUID
    - any failure throws `InvalidCursorError`, whose message never includes the cursor
  - Invalid query responses: 400 `{ error: "Invalid query parameters", issues }` through the new `sendInvalidQuery` in `routes/validation-error.ts`; a bad cursor gives `issues: [{ path: "cursor", message: "Invalid cursor" }]`. `sendInvalidBody` output is unchanged (the issue mapping is now a shared private helper).
  - Cursor condition: the plan's `createdAt < c OR (createdAt = c AND id < cid)` is written as the equivalent `createdAt <= c AND (createdAt < c OR id < cid)`, so `createdAt <= c` bounds the index scan. Chosen after the EXPLAIN comparison below.
  - Green-phase fix: Zod 4 runs `.refine` even after `z.iso.datetime()` fails, so `toISOString()` threw a `RangeError` for dates like `"yesterday"`; the refine now checks the date is valid first. Caught by 3 cursor unit tests; no test was changed.
  - No schema change and no migration.
- T6 verification, **reported by Claude** (run locally at the final working tree before `e2e6821`; not re-run by anyone else):
  - tests written first and reviewed red: `cursor.test.ts` could not load its module; `link-schemas.test.ts` 10 failed / 28 passed; `links.int.test.ts` 14 failed (all 404) / 14 passed (the 401 test already passed through `requireAuth`)
  - after implementation: typecheck ✅, unit 359/359 ✅ (21 files), integration 78/78 ✅ (6 files), build ✅, `git diff --check` clean
  - integration tests cover: 25 links paged as 20 + 5 with no duplicates or gaps; an exactly-full last page; identical `createdAt` values split by `id`; a page boundary inside a group of equal timestamps; another user's links never returned; a cursor built from another user's link; limits `0`, `101`, `abc`; four kinds of bad cursor; no session; an empty list
- T6 EXPLAIN investigation on `snapurl_dev`, **reported by Claude** (separately approved):
  - target verified before any write: the URL and the session both reported `snapurl_dev` (localhost:5432, PostgreSQL 18.6, session TimeZone UTC)
  - seeded a throwaway user `t6-explain@example.com` with 1,000 links, one per minute, then `ANALYZE links`; inserts only, no existing data changed
  - the exact SQL Prisma generated was captured from its query log and run with `EXPLAIN (ANALYZE, BUFFERS)`; both forms used the same data, columns, ordering and `LIMIT 21`; each was run once to warm the cache, and the second run is reported
  - every plan was `Limit → Index Scan using links_user_id_created_at_id_idx` with no separate Sort node; both forms returned identical rows
  - page 2 (cursor at link 20): OR form had Index Cond `user_id` only, 20 rows removed by Filter, 4 shared buffers, 0.063 ms; `lte` form had Index Cond `user_id AND created_at <= c`, 1 row removed, 4 buffers, 0.067 ms
  - deep page (cursor at link 900, an extra case): OR form removed 900 rows by Filter, 23 buffers, 0.435 ms; `lte` form removed 1 row, 3 buffers, 0.058 ms
  - limitations: 1,000 links for one throwaway user only; warm local cache (all shared hits) on one machine; seeded timestamps were 1 minute apart, so there was no equal-timestamp benchmark data (that case is covered by the integration tests only)
- T6 commit: made by the developer. Claude confirmed with Git that it contains the same 8 files (435 insertions, 7 deletions) and is byte-identical to the verified diff. No independent review agent was run for T6.
- Git status after T6: `develop` at `e2e6821`, 39 commits ahead of `origin/develop`, not pushed. The working tree contains this uncommitted `STATE.md` update and the pre-existing off-limits changes.
- Remaining tasks at T6 completion (historical record; superseded by the post-T7 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T7 get/update/delete by id, T8 redirect, T9 UUIDv7 helper, T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T7** "feat(links): view, update and delete own links" (`866d610700c512c4331ee6ec346642240e6c6eca`): implemented, verified and committed
  - `GET`, `PATCH` and `DELETE /api/links/:id`, behind the existing `requireAuth` (401 without a session); PATCH and DELETE also pass the CSRF guard (403 for a foreign `Origin`); not rate-limited
  - Ownership: every query matches both `id` and `req.user.id`. A malformed id, a missing link and another user's link all get the same 404 `{ error: "Link not found" }`, never 403, and the id is never echoed (D4).
  - `link-schemas.ts`: `linkIdParam = z.uuid()`, checked before any query (PostgreSQL would reject a malformed uuid with an error); `updateLinkBody(publicBaseUrl)` uses the same URL rules as creation and `.strict()`, so `alias`, `code`, `expiresAt` and any other key give 400
  - `link-service.ts`:
    - `getLink`: `findFirst({ where: { id, userId } })`
    - `updateLinkUrl`: `updateMany({ where: { id, userId }, data: { originalUrl } })`; count 0 → `null`, otherwise re-read. Only `originalUrl` is written, so the short code never changes.
    - `deleteLink`: `deleteMany({ where: { id, userId } })`, returning `count === 1`
  - `routes/links.ts`: GET 200 and PATCH 200 return the T4 link fields; a bad PATCH body gives 400 through `sendInvalidBody`; DELETE gives 204 with no body. Order of checks: CSRF → auth → id format (404) → body (400, PATCH only) → ownership query (404).
  - DELETE is a hard delete: clicks are removed by the existing `ON DELETE CASCADE`, and the code or alias becomes free to reuse (documented consequence of M3).
  - No schema change, no migration, no new dependency, no expiry support (S1).
- T7 verification, **reported by Claude**:
  - tests written first and reviewed red: `link-schemas.test.ts` 12 failed / 38 passed (`updateLinkBody`, `linkIdParam` not yet exported); `links.int.test.ts` 12 failed / 30 passed (the new 401 and 403 tests already passed through `requireAuth` and the CSRF guard)
  - green-phase fix: the first `npm run typecheck` failed with 6 errors in `links.int.test.ts`, because three loops labelled assertions with `res.req.method`, which supertest's types don't declare. With approval, the labels became explicit `"GET"`, `"PATCH"`, `"DELETE"` tuples; no assertion or test case changed.
  - final run on the working tree: typecheck ✅, unit 371/371 ✅ (21 files), integration 92/92 ✅ (6 files), build ✅, `git diff --check` clean
  - integration tests cover: owner GET, PATCH (code, id and `createdAt` unchanged) and DELETE then 404; another user gets 404 for all three methods and the row is unchanged; malformed and missing ids give 404; PATCH with `alias`, `code`, a `javascript:` URL or SnapURL's own host gives 400 with the row unchanged; DELETE removes the link's clicks and leaves another link's; a deleted alias can be created again; 401 without a session; 403 for a foreign `Origin`
- T7 live check on `snapurl_dev`, **reported by Claude** (built server on port 5050, stopped cleanly afterwards):
  - first attempt (`t7-live-check@example.com`) was invalid: a script bug left the link id empty, so PATCH, DELETE and the later GETs hit `/api/links/` instead of the link; only the malformed-id 404 and the CSRF 403 were genuinely exercised. That account and its one untouched link remain.
  - second attempt with a fixed script (id parsed with `jq` and checked to be a UUID, cookie-free helper for the unauthenticated call, stop at the first unexpected status) and the throwaway `t7-live-check-2@example.com`: all 8 checks passed
    - register 201; create 201; GET 200; PATCH 200 (URL changed, code unchanged); PATCH with `alias` 400; DELETE 204; GET after delete 404 `Link not found`; GET with no Cookie header 401
  - the test link was deleted in the check
- T7 commit: made by the developer. Claude confirmed with Git that `866d610` has parent `4938c70`, contains the same 5 files (336 insertions, 4 deletions), and is byte-identical to the verified working tree. No independent review agent was run for T7.
- Git status after T7: `develop` at `866d610`, 41 commits ahead of `origin/develop`, not pushed. The working tree contains this uncommitted `STATE.md` update and the pre-existing off-limits changes.
- Remaining tasks at T7 completion (historical record; superseded by the post-T8 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T8 redirect, T9 UUIDv7 helper, T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T8** "feat(redirect): redirect short codes to their destination" (`08743fbf1acba4c85050f30d60854da65c74e955`): implemented, verified and committed
  - New `src/routes/redirect.ts`: `createRedirectRouter(deps)` with one public `GET /:code` (no session, no CSRF check, not rate-limited). `app.ts` mounts it without a path, after the `/api` router and before `notFoundHandler`; the source-scan test that forbids literal top-level paths still passes.
  - Flow: lowercase the code → `isLookupableCode` (reused from `short-code.ts`) → `prisma.link.findUnique({ where: { shortCode }, select: { originalUrl: true } })` → 302 to `originalUrl`, or 404 `{ error: "Short link not found" }` when no link has the code
  - A reserved word or malformed code calls `next()` without a database query, so the existing `notFoundHandler` answers 404 `Route not found: GET /<path>` (developer decision during T8 planning). `/api/...` and multi-segment paths never reach the handler.
  - Every visit reads PostgreSQL (no cache), so a PATCH or DELETE applies on the next visit. 302 rather than 301; no `Cache-Control` header added. Express routes HEAD to the GET handler (302). `res.redirect` percent-encodes characters not allowed in a header (non-ASCII URLs come out encoded; same address).
  - No click recording (T12), cache, rate limit, middleware, dependency, schema change or migration.
  - After code review, the `app.ts` mount-order comment was reworded: "Every mount with a top-level path goes through registry.mount. The redirect router is mounted without a path and claims no top-level segment."
- T8 verification, **reported by Claude**:
  - tests written first and reviewed red: `redirect.test.ts` 3 failed / 6 passed; `redirect.int.test.ts` 5 failed / 3 passed. The passing tests were guards for existing behaviour (reserved and invalid codes, `/api/health` not shadowed by a row coded `api`, multi-segment paths, `/dashboard`, no query while building the app).
  - after implementation: focused redirect tests 9/9 unit and 8/8 integration; typecheck ✅, unit 380/380 ✅ (22 files), integration 100/100 ✅ (7 files), build ✅, `git diff --check` clean
  - the comment-only rewording came after that full run; for it, only `src/app.test.ts` (16/16, includes the source-scan test) and `git diff --check` were re-run
- T8 live check on `snapurl_dev`, **reported by Claude** (built server on port 5050; same script pattern as T7's fixed script):
  - throwaway account `t8-live-check@example.com`, one link to `https://example.com/t8` (code `4mj2pya`)
  - all 5 checks passed: `GET /4mj2pya` 302 to `https://example.com/t8`; `GET /4MJ2PYA` 302; `HEAD /4mj2pya` 302 with the same `Location`; unknown `GET /t8-no-such-link` 404 `Short link not found`; `GET /dashboard` 404 `Route not found: GET /dashboard`
  - cleanup: the test link was deleted (204, then the code gave 404); the account remains with no links; the server was stopped (port 5050 free) and `server/dist/` removed
- T8 commit: made by Claude after the developer's explicit approval. Claude confirmed with Git that `08743fb` has parent `66b618e`, contains exactly the 4 approved files (243 insertions, 2 deletions), and matches the reviewed staged diff. Not pushed. No independent review agent was run for T8.
- Remaining tasks at T8 completion (historical record; superseded by the post-T9 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T9 UUIDv7 helper, T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T9** "feat(lib): add an RFC 9562 UUIDv7 generator" (`644f6df4c11f815eeeb3a362571c1f2a76aa722c`): implemented, verified and committed
  - New `src/lib/uuidv7.ts` (new `src/lib/` folder): `uuidv7(now = Date.now, random = randomBytes)`, a pure helper with no state, I/O or environment variables. Not used yet: T10's click buffer will take it as `newId`, so a click has its id when it enters the buffer and a retried insert reuses it (Prisma's `uuid(7)` default runs only at insert time).
  - RFC 9562 §5.7 layout: bytes 0–5 the 48-bit big-endian millisecond timestamp; bytes 6–15 from `random(10)`, with version nibble 7 and variant bits `10` forced (74 random bits); lowercase 8-4-4-4-12 hex.
  - No monotonic counter (stated in a comment): ids from different milliseconds sort by time; ids within one millisecond are unique but not ordered.
  - Guards: a timestamp that is not a safe integer in 0 to 2^48−1 throws `RangeError` (`Buffer.writeUIntBE` would otherwise silently write `1.5` as 1 and `NaN` as 0); a random source returning anything other than exactly 10 bytes throws `RangeError` (developer adjustment at plan review).
  - Node 26's built-in `crypto.randomUUIDv7()` was not used: it takes no clock or random source, so it cannot meet the injectable signature or the fixed-clock tests.
  - No dependency, schema change or migration; the generated `Click` create input already accepts `id?: string`.
- T9 verification, **reported by Claude**:
  - tests written first and reviewed red: `uuidv7.test.ts` failed to load (`Cannot find module './uuidv7.js'`), no tests ran
  - `uuidv7.test.ts`, 19 cases with a fixed clock and fixed random bytes: format regex (real, all-ones and all-zero random bytes); version and variant on the raw bytes, other random bits kept; timestamp read back for 0, a fixed time, 2^47 and 2^48−1; different milliseconds sort by time whatever the random bytes; 10,000 ids in one millisecond unique (no ordering assertion); passes `z.uuid()`; defaults use the real clock; timestamps −1, 2^48, 1.5 and `NaN` rejected; random sources of 9 and 11 bytes rejected
  - after implementation: focused 19/19; typecheck ✅, unit 399/399 ✅ (23 files), integration 100/100 ✅ (7 files), build ✅ (`dist/lib/uuidv7.js` present, test file not built; `server/dist/` removed afterwards), `git diff --check` clean
- T9 live check: none, by plan. The helper is pure (no endpoint, no database effect), so the unit tests are its full verification.
- T9 commit: made by Claude after the developer's explicit approval. Claude confirmed with Git that `644f6df` has parent `4f952a3`, contains exactly the 2 approved files (122 insertions), and matches the reviewed staged diff. Not pushed. No independent review agent was run for T9.
- Remaining tasks after T9, as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- Next: **T10** (click buffer, not wired into the redirect yet), not started; waits for approval.

## Deferred (with when)
- ~~Time-zone issue (see Milestone 3 progress): investigate and fix separately before T4, after approval~~: done in `5ba0cab` (sessions run in UTC)
- Second Ctrl+C doesn't force exit (`src/index.ts`): Milestone 3 T11 (bounded graceful shutdown)
- ~~README: server lets shell DATABASE_URL win, Prisma CLI doesn't~~: done (README "Shell variables and the server" note, Milestone 2 closure)
- IP-column test regex too broad (`schema.int.test.ts:229`): next change to `clicks`
- Unfailable NODE_ENV check in `test/global-setup.ts`; `.env.test`-only name match in `prisma-env.ts`: later test cleanup
- Prisma CLI can't use a process-env DATABASE_URL (Railway): before deployment, Milestone 7
- ~~Milestone 3 plan (frozen): carry /api/health/db into createApiRouter; "only route" wording stale~~: done in Milestone 3 T1 (`/api/health/db` is served by `createApiRouter`). The frozen plan is superseded by `docs/MILESTONE-3-REQUIREMENTS.md`
- `describeError` allowlist: checked in Task 5; the auth routes turn expected errors into 409/401/503 themselves, so no change was needed. Revisit if a new error type reaches `errorHandler`
- Raising scrypt minimum cost later rejects older hashes: needs a rehash-on-login plan
- scrypt memory: about 128 MiB per hash, at most 2 at once (Task 2 benchmark: peak RSS +257 MiB at concurrency 2); measure and tune concurrency for the container at Milestone 7
- Prod `postinstall` needs `prisma` devDependency; Vite proxy port hard-coded; POSIX-only scripts: Milestone 7
- Rate limiting behind Railway's proxy: configure Express `trust proxy` correctly, otherwise every request appears to come from the proxy and all users share one address limit: Milestone 7
- README documentation gaps: no environment-variable table, `PUBLIC_BASE_URL` (T4) and `LINK_CREATE_LIMIT_PER_MINUTE` (T5) undocumented, and the endpoint table lacks `POST /api/links` (with its 429) and `GET /api/links` (with its query parameters and cursor) and `GET`/`PATCH`/`DELETE /api/links/:id` (with alias reuse after delete), and the public `GET /:code` redirect (302, its 404 body, reserved paths falling through): Milestone 3 T13 (docs closure)
- Rate-limit counts are per process (reset on restart, not shared): evaluate a shared store if more than one server instance is deployed: Milestone 7
- Deployment topology and the session cookie (Revision 3's D16): different origins are not necessarily different sites, but the default Vercel (`*.vercel.app`) and Railway (`*.up.railway.app`) domains are separate sites, so calls from the client to the API would be cross-site and the `SameSite=Lax` session cookie would not be sent. `APP_ORIGIN` must also be the client's origin. Plan same-site serving (for example the client and API on subdomains of one custom domain, or the API behind the client's domain), or else revisit the cookie and CSRF settings: Milestone 7

## Optional cleanup (not blockers)
- `snapurl_dev` has one throwaway account from the Task 5 curl checks, `demo-1797375687@example.com`; delete it if you want a clean dev database
- `snapurl_dev` also has the T4 live-check account `t4-live-check@example.com` and its 2 links (codes `5hbpjmr` and `t4-live`); same option
- `snapurl_dev` also has the T5 live-check account `t5-live-check@example.com` and its 30 links; keep them for now (developer decision, not to be deleted)
- `snapurl_dev` also has the T6 EXPLAIN account `t6-explain@example.com` (cannot log in) and its 1,000 links; keep them for now (not to be deleted without approval)
- `snapurl_dev` also has the T7 live-check accounts: `t7-live-check@example.com` with 1 link (code `qkjihb2`, from the invalid first attempt) and `t7-live-check-2@example.com` with no links; neither password was kept; keep them for now (not to be deleted without approval)
- `snapurl_dev` also has the T8 live-check account `t8-live-check@example.com` with no links (its test link was deleted); the password was not kept; keep it for now (not to be deleted without approval)

## Local setup facts
- PostgreSQL 18.6 at /Library/PostgreSQL/18 (port 5432); use its psql, not Homebrew's 14 client
- Role `snapurl`; databases `snapurl_dev`, `snapurl_test`
- Backend port 5050 (5000 is taken by AirPlay); Vite on 5173 proxies /api

## Working rules
See CLAUDE.md: explicit staging by path, full diff and approval before every commit, no Co-Authored-By, never push without approval.
- Practical engineering philosophy: prioritise working functionality, readable code and meaningful tests; avoid unnecessary abstractions and speculative edge-case machinery.
