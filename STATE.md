# SnapURL-AI — Project State

Last updated: 2027-01-02

## Current integration status

Milestones 0–6 are integrated into `develop`. Milestones 0–3 were already on the branch. [PR #3](https://github.com/ruthvikgundelli/SnapURL-AI/pull/3) merged Milestones 4–6 from `feature/public-profiles` into `develop` on 2027-01-02 (IST).

- Merge commit `378f5c93d3af5a6aa47aea97a8af8ab53d114c6d` preserved all 60 commits from source tip `653ae0677d39135b8456aca5fe6fc04cd4aad26c`. The diff covered 172 files (+34,053 / −373).
- PR #2 was closed without merging because PR #3 included its changes. PR #1 (`develop` into `main`) remains open. This integration left `main` unchanged.

**Milestone 7 deployment has not started.** Keep `GEMINI_API_KEY` unset. Gemini remains disabled. All four safeguards listed under Milestone 6 remain outstanding, so public profiles are not ready for unrestricted public launch.

## Milestones
| # | Milestone | Status |
|---|---|---|
| 0 | Project foundation | Complete and integrated into `develop` |
| 1 | Database foundation (PostgreSQL 18, Prisma 7, users/links/clicks, /api/health/db) | Complete, reviewed and integrated |
| 2 | Authentication (register, login, logout, /me, sessions, CSRF guard, rate limits) | Tasks 0–8 complete, independently reviewed and integrated |
| 3 | Links, redirect and click recording (backend only) | **Complete** (2026-12-18) and integrated. MUST T1–T13 reviewed and live-checked. SHOULD T14 expiry (`40c8913`), T15 click filtering (`daaa5d0`), T16 benchmark (`d568b9c`, `9020d53`). CONDITIONAL T17 decision retained — no cache |
| 4 | Analytics API and minimal React frontend | **Complete** (2026-12-28) and integrated through PR #3. M4A (P0, A1–A9) and M4B (B1–B8, closed in `ec35d50`). A8 accepted exception — the small-link 365-day median was 72 ms, missing the target of under 50 ms. See `docs/MILESTONE-4-PLAN.md` |
| 5 | AI link analysis | **Implemented** (2026-12-30) and integrated through PR #3. **Gemini disabled.** C1–C9 and C11 complete. C10 complete except for the live Gemini check, on hold pending clarification of Google's terms |
| 6 | Public link profiles | **Implemented** (2027-01-02) and integrated through PR #3. Two accepted gaps remain — the My Links title controls and public page were not tested against the real server or with VoiceOver. **Unrestricted launch blocked** pending all four safeguards |
| 7 | Deployment | **Planned. Not started.** |

## Integration verification — PR #3

Before integration, `feature/ai-analysis` at `eab63d9` was 47 commits ahead of `develop` at `3916f13`. The `feature/public-profiles` branch started at `eab63d9` and was first recorded as pushed at `d56f582`.

Claude reviewed Milestones 4, 5 and 6 separately. Two regression tests reproduced the HTML extraction issues before the fix in `653ae06` and passed afterward. The fix preserves an empty first title and resumes visible text after a template containing mismatched heading tags.

Graphify passed on `653ae06` with no new findings. The existing P2 finding about clearing the password after a failed sign-in was accepted as non-blocking for this merge. Claude assessed three earlier AI findings that Graphify did not recheck.

| Check | Recorded result |
|---|---|
| Server unit tests after the fixes | 1,508/1,508 passed |
| Client tests after the fixes | 616/616 passed |
| Server typecheck after the fixes | Passed |
| Server integration tests | 694/694 passed at `4dc230b`. No rerun after `653ae06` |
| Merge verification | The merged file tree matched `653ae06` |

These are recorded results, not a fresh test run on the merge commit. The performance exceptions, accessibility limitations, testing gaps, AI restrictions and launch safeguards below still apply.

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
Plan (Revision 3): kept outside the repository. D1–D4 approved; Task 4 decisions approved (below); other D-decisions are proposals to confirm at the task that needs each.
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
- Applied in the project's working rules (committed in `e2ebae6`): the size limits are now guidance for new production modules (functions about 25 lines, files about 150), exceeded when splitting would hurt readability; tests, configuration and generated files are exempt; existing code is not refactored to meet them.
- Task 5 plan (simplified from Revision 3): kept outside the repository. Built in five stages, each reviewed before the next.
- Task 5 `5ace4e6` "feat(auth): add session cookie, CSRF guard and request validation": `src/auth/cookies.ts`, `src/security/csrf-guard.ts`, `src/auth/auth-schemas.ts`, with unit tests.
- Task 5 `f6d3382` "feat(auth): add register, login, logout and me endpoints": `src/auth/auth-service.ts`, `src/auth/require-auth.ts`, `src/routes/auth.ts`, `src/types/express.d.ts`; `app.ts` takes an `auth` config and mounts the CSRF guard on `/api`; `index.ts` builds it from the validated env; README Authentication section.
- Endpoints: `POST /api/auth/register` (201), `POST /api/auth/login` (200; 401 for wrong password or unknown email), `POST /api/auth/logout` (204, always), `GET /api/auth/me` (200, or 401 and the cookie cleared).
- Task 5 local verification, recorded at the final working tree before `f6d3382`: integration 38/38 ✅, unit 238/238 ✅, typecheck ✅, build ✅, `git diff --check` clean. 17 live curl checks against `npm run dev` all gave the expected status: register 201, duplicate 409, login 200/401/401, `/me` 200/401, logout without Origin 403, foreign Origin 403, logout 204 revoking both sessions, malformed JSON 400, oversized body 413, invalid body 400.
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
- Task 6 local verification, recorded at the final working tree before `0c12b0d`: limiter unit 6/6 ✅, auth integration 14/14 ✅, full integration 41/41 ✅, unit 244/244 ✅, typecheck ✅, build ✅, `git diff --check` clean ✅. Manual check with `npm run dev`: registration attempts 1–5 returned 409, the 6th returned 429 with `Retry-After: 3599`, and after a restart the next attempt returned 409 again (counts reset).
- Task 7 (documentation, practical closure of the Revision 3 checklist): README gained the password rules (NFC, code points), scrypt memory figures, the shell `DATABASE_URL` precedence note and the `.env.test` `JWT_SECRET` clarification, and marks Milestone 2 Implemented. The root `.env.example` is now labelled as a reference overview and aligned with `server/.env.example`. One Milestone 7 deferred item added (deployment topology and the session cookie). These documentation changes are included in the Milestone 2 closure commit.
- Task 8 local verification, recorded at `3f0be22` plus the Task 7 documentation changes; no implementation code changed:
  - Fresh server run: typecheck ✅, build ✅ (`dist/` confirmed Git-ignored build output, then removed), unit 244/244 ✅, integration 41/41 ✅.
  - Through the Vite proxy (`localhost:5173`): `/api/health` 200; login 200 with the session cookie; `/me` 200; logout 204 with a clearing cookie; `/me` with the pre-logout cookie 401; logout with a foreign Origin 403; landing-page badge "API online" ✅.
  - Client checks skipped: `client/` unchanged since its Milestone 1 verification (`c0012c1`).
  - Secret scan of added lines in `git log -p origin/develop..HEAD` (26 commits): no real secrets; every match classified (lockfile hashes, SVG data, code references, named test placeholders); no values printed.
  - Independent automated read-only review (security and correctness of the Milestone 2 server changes): no actionable findings.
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
- T1 local verification, recorded before the T1 commit:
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
- T2 local verification, as recorded:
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
- T3 local verification, as recorded:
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
  - Local verification, as recorded: typecheck ✅, unit 272/272 ✅, integration 50/50 ✅, build ✅, `git diff --check` clean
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
- T4 local verification, recorded at the final working tree before `361ad75`; not re-run by anyone else:
  - tests written first and shown failing: the two new unit files could not load their modules; `env.test.ts` 9 failed / 39 passed; `links.int.test.ts` 7 failed / 1 passed (the foreign-Origin 403 already passed through the T1 CSRF guard)
  - after implementation: typecheck ✅, build ✅, unit 315/315 ✅ (20 files), integration 58/58 ✅ (6 files), `git diff --check` clean
  - two test expectations written in the red phase were wrong and were corrected (not code bugs): a one-letter alias reports two issues, and `"not a url"` is now caught by the whitespace rule
  - live checks against the built server and `snapurl_dev`: register 201; create 201 with `originalUrl` unchanged; alias `T4-Live` 201 stored as `t4-live`; same alias again 409; `http://localhost:3000/x` 400 (own hostname, other port); no session 401; foreign Origin 403; clean shutdown. `createdAt` values were correct UTC.
  - before staging, the four code-generation guarantees were checked in the source and its tests (7 base36 characters from `crypto.randomInt`, reserved codes regenerated, at most 5 random-code attempts, alias clash not retried); link unit tests 49/49 ✅
- T4 checks **independently confirmed by the developer**: the full staged diff was reviewed and approved before the commit. Git confirms the commit: exactly 20 files, 617 insertions, 35 deletions; the staged diff was byte-identical to the reviewed one. No independent review was run for T4.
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
- T5 local verification, recorded at the final working tree before `2fac97c`; not re-run by anyone else:
  - red phase: `env.test.ts` 7 failed / 47 passed; `links.int.test.ts` 4 failed / 9 passed (the 401 ordering test already passed)
  - after implementation: typecheck ✅, unit 321/321 ✅, integration 63/63 ✅, build ✅, `git diff --check` clean
  - live check against the built server and `snapurl_dev`: creates 1–30 returned 201, the 31st returned 429, and a further request showed `Retry-After: 60`; clean shutdown
- T5 commit: made by the developer. Git confirms that it contains the same 13 files (155 insertions, 16 deletions) and is byte-identical to the reviewed diff. No independent review was run for T5.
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
- T6 local verification, recorded at the final working tree before `e2e6821`; not re-run by anyone else:
  - tests written first and reviewed red: `cursor.test.ts` could not load its module; `link-schemas.test.ts` 10 failed / 28 passed; `links.int.test.ts` 14 failed (all 404) / 14 passed (the 401 test already passed through `requireAuth`)
  - after implementation: typecheck ✅, unit 359/359 ✅ (21 files), integration 78/78 ✅ (6 files), build ✅, `git diff --check` clean
  - integration tests cover: 25 links paged as 20 + 5 with no duplicates or gaps; an exactly-full last page; identical `createdAt` values split by `id`; a page boundary inside a group of equal timestamps; another user's links never returned; a cursor built from another user's link; limits `0`, `101`, `abc`; four kinds of bad cursor; no session; an empty list
- T6 EXPLAIN investigation on `snapurl_dev`, as recorded (separately approved):
  - target verified before any write: the URL and the session both reported `snapurl_dev` (localhost:5432, PostgreSQL 18.6, session TimeZone UTC)
  - seeded a throwaway user `t6-explain@example.com` with 1,000 links, one per minute, then `ANALYZE links`; inserts only, no existing data changed
  - the exact SQL Prisma generated was captured from its query log and run with `EXPLAIN (ANALYZE, BUFFERS)`; both forms used the same data, columns, ordering and `LIMIT 21`; each was run once to warm the cache, and the second run is reported
  - every plan was `Limit → Index Scan using links_user_id_created_at_id_idx` with no separate Sort node; both forms returned identical rows
  - page 2 (cursor at link 20): OR form had Index Cond `user_id` only, 20 rows removed by Filter, 4 shared buffers, 0.063 ms; `lte` form had Index Cond `user_id AND created_at <= c`, 1 row removed, 4 buffers, 0.067 ms
  - deep page (cursor at link 900, an extra case): OR form removed 900 rows by Filter, 23 buffers, 0.435 ms; `lte` form removed 1 row, 3 buffers, 0.058 ms
  - limitations: 1,000 links for one throwaway user only; warm local cache (all shared hits) on one machine; seeded timestamps were 1 minute apart, so there was no equal-timestamp benchmark data (that case is covered by the integration tests only)
- T6 commit: made by the developer. Git confirms that it contains the same 8 files (435 insertions, 7 deletions) and is byte-identical to the verified diff. No independent review was run for T6.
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
- T7 local verification, as recorded:
  - tests written first and reviewed red: `link-schemas.test.ts` 12 failed / 38 passed (`updateLinkBody`, `linkIdParam` not yet exported); `links.int.test.ts` 12 failed / 30 passed (the new 401 and 403 tests already passed through `requireAuth` and the CSRF guard)
  - green-phase fix: the first `npm run typecheck` failed with 6 errors in `links.int.test.ts`, because three loops labelled assertions with `res.req.method`, which supertest's types don't declare. With approval, the labels became explicit `"GET"`, `"PATCH"`, `"DELETE"` tuples; no assertion or test case changed.
  - final run on the working tree: typecheck ✅, unit 371/371 ✅ (21 files), integration 92/92 ✅ (6 files), build ✅, `git diff --check` clean
  - integration tests cover: owner GET, PATCH (code, id and `createdAt` unchanged) and DELETE then 404; another user gets 404 for all three methods and the row is unchanged; malformed and missing ids give 404; PATCH with `alias`, `code`, a `javascript:` URL or SnapURL's own host gives 400 with the row unchanged; DELETE removes the link's clicks and leaves another link's; a deleted alias can be created again; 401 without a session; 403 for a foreign `Origin`
- T7 live check on `snapurl_dev`, as recorded (built server on port 5050, stopped cleanly afterwards):
  - first attempt (`t7-live-check@example.com`) was invalid: a script bug left the link id empty, so PATCH, DELETE and the later GETs hit `/api/links/` instead of the link; only the malformed-id 404 and the CSRF 403 were genuinely exercised. That account and its one untouched link remain.
  - second attempt with a fixed script (id parsed with `jq` and checked to be a UUID, cookie-free helper for the unauthenticated call, stop at the first unexpected status) and the throwaway `t7-live-check-2@example.com`: all 8 checks passed
    - register 201; create 201; GET 200; PATCH 200 (URL changed, code unchanged); PATCH with `alias` 400; DELETE 204; GET after delete 404 `Link not found`; GET with no Cookie header 401
  - the test link was deleted in the check
- T7 commit: made by the developer. Git confirms that `866d610` has parent `4938c70`, contains the same 5 files (336 insertions, 4 deletions), and is byte-identical to the verified working tree. No independent review was run for T7.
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
- T8 local verification, as recorded:
  - tests written first and reviewed red: `redirect.test.ts` 3 failed / 6 passed; `redirect.int.test.ts` 5 failed / 3 passed. The passing tests were guards for existing behaviour (reserved and invalid codes, `/api/health` not shadowed by a row coded `api`, multi-segment paths, `/dashboard`, no query while building the app).
  - after implementation: focused redirect tests 9/9 unit and 8/8 integration; typecheck ✅, unit 380/380 ✅ (22 files), integration 100/100 ✅ (7 files), build ✅, `git diff --check` clean
  - the comment-only rewording came after that full run; for it, only `src/app.test.ts` (16/16, includes the source-scan test) and `git diff --check` were re-run
- T8 live check on `snapurl_dev`, as recorded (built server on port 5050; same script pattern as T7's fixed script):
  - throwaway account `t8-live-check@example.com`, one link to `https://example.com/t8` (code `4mj2pya`)
  - all 5 checks passed: `GET /4mj2pya` 302 to `https://example.com/t8`; `GET /4MJ2PYA` 302; `HEAD /4mj2pya` 302 with the same `Location`; unknown `GET /t8-no-such-link` 404 `Short link not found`; `GET /dashboard` 404 `Route not found: GET /dashboard`
  - cleanup: the test link was deleted (204, then the code gave 404); the account remains with no links; the server was stopped (port 5050 free) and `server/dist/` removed
- T8 commit: made after the developer's explicit approval. Git confirms that `08743fb` has parent `66b618e`, contains exactly the 4 approved files (243 insertions, 2 deletions), and matches the reviewed staged diff. Not pushed. No independent review was run for T8.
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
- T9 local verification, as recorded:
  - tests written first and reviewed red: `uuidv7.test.ts` failed to load (`Cannot find module './uuidv7.js'`), no tests ran
  - `uuidv7.test.ts`, 19 cases with a fixed clock and fixed random bytes: format regex (real, all-ones and all-zero random bytes); version and variant on the raw bytes, other random bits kept; timestamp read back for 0, a fixed time, 2^47 and 2^48−1; different milliseconds sort by time whatever the random bytes; 10,000 ids in one millisecond unique (no ordering assertion); passes `z.uuid()`; defaults use the real clock; timestamps −1, 2^48, 1.5 and `NaN` rejected; random sources of 9 and 11 bytes rejected
  - after implementation: focused 19/19; typecheck ✅, unit 399/399 ✅ (23 files), integration 100/100 ✅ (7 files), build ✅ (`dist/lib/uuidv7.js` present, test file not built; `server/dist/` removed afterwards), `git diff --check` clean
- T9 live check: none, by plan. The helper is pure (no endpoint, no database effect), so the unit tests are its full verification.
- T9 commit: made after the developer's explicit approval. Git confirms that `644f6df` has parent `4f952a3`, contains exactly the 2 approved files (122 insertions), and matches the reviewed staged diff. Not pushed. No independent review was run for T9.
- Remaining tasks after T9 (historical record; superseded by the post-T10 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T10 click buffer, T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T10** "feat(clicks): add a bounded in-memory click buffer" (`0d36b2eb59099af0fe433f80711525d1f0517499`): implemented, verified and committed
  - Files: new `src/clicks/click-buffer.ts` and `src/clicks/click-buffer.test.ts` (new `src/clicks/` folder); modified `src/config/env.ts`, `src/config/env.test.ts`, `server/.env.example` and the root `.env.example`.
  - `createClickBuffer(options)` returns `start`, `record`, `flush`, `drain(deadline)` and `stats`. Not used yet: T11 starts and drains it, T12 has the redirect call `record`.
  - New optional environment variables (positive whole numbers, empty means the default): `CLICK_BUFFER_MAX=10000`, `CLICK_FLUSH_INTERVAL_MS=1000`, `CLICK_FLUSH_MAX_BATCH=500`, `CLICK_FLUSH_MAX_ATTEMPTS=3` (D3). A local `positiveInteger(default)` helper in `env.ts`; `LINK_CREATE_LIMIT_PER_MINUTE` unchanged.
  - Bounded: at most `CLICK_BUFFER_MAX` clicks held (queued, retrying or being written); beyond that a new click is dropped and counted. `record` is synchronous and gives each click a `uuidv7` id on entry; an id failure propagates and nothing is accepted.
  - Batched: one `createMany` at a time, up to `CLICK_FLUSH_MAX_BATCH` rows, on the interval timer or as soon as a full batch is queued; after a successful write, a waiting full batch is written at once.
  - Retries: a failed batch is retried with the same ids on the next tick (at once during `drain`), then dropped after `CLICK_FLUSH_MAX_ATTEMPTS` failed tries. Duplicate-safe: every insert uses `skipDuplicates: true`, and `written` counts the batch length, so a retry after a lost acknowledgement counts once.
  - Deleted links (added after code review, developer's choice): a P2003 foreign-key failure triggers one lookup of the batch's links; clicks of deleted links are dropped into a separate `droppedMissingLink` counter and the rest are retried with the same ids, without spending an attempt. Other errors, or a failed lookup, take the normal retry.
  - Drain: `drain(deadline)` stops the timer and writes until nothing is held or the deadline passes; whatever remains counts once as `droppedOnShutdown` ("potentially lost"), and a write that settles later changes no counter.
  - Logs hold counts and `describeError` labels only, never click contents. No dependency, schema change or migration.
- T10 local verification, as recorded:
  - tests written first and reviewed red, in two rounds (the buffer suite, then the deleted-link tests)
  - after implementation: focused 113/113 (buffer 35, env 78); typecheck ✅, unit 458/458 ✅ (24 files), integration 100/100 ✅ (7 files), build ✅ (`dist/clicks/click-buffer.js` present; `server/dist/` removed afterwards), `git diff --check` clean
  - the deleted-link path is covered by unit tests with a fake Prisma client only; a real P2003 on a `clicks` insert is not yet observed (T12's live check is the natural place)
- T10 live check: none. Nothing calls the buffer until T11 and T12.
- T10 commit: made after the developer's explicit approval. Git confirms that `0d36b2e` has parent `ec3e26d`, contains exactly the 6 approved files (1009 insertions), and matches the reviewed staged diff. Not pushed. No independent review was run for T10.
- Remaining tasks after T10 (historical record; superseded by the post-T11 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T11 bounded graceful shutdown, T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T11** "feat(lifecycle): add bounded graceful shutdown with click drain" (`362060fa6dc7498cb2ca7dd621b0bd1821501bee`): implemented, verified, live-checked and committed
  - Files: new `src/lifecycle/shutdown.ts` and `src/lifecycle/shutdown.test.ts` (new `src/lifecycle/` folder); modified `src/index.ts`, `src/config/env.ts`, `src/config/env.test.ts`, `server/.env.example` and the root `.env.example`.
  - New optional environment variable `SHUTDOWN_TIMEOUT_MS=10000` (positive whole number, via T10's `positiveInteger` helper).
  - `index.ts` builds the click buffer from the T10 variables and calls `start()` (its timer is `unref`'d), then wires SIGINT and SIGTERM to `createShutdown`. The old deadline-free inline shutdown and its `// shortcut:` are gone; the listen-error path still uses the same memoised `disconnectPrisma()`.
  - One deadline, `first signal + SHUTDOWN_TIMEOUT_MS`, shared by every step: `server.close()` stops accepting connections (idle keep-alive connections close too) → wait for in-flight requests → at the deadline, `closeAllConnections()` with a warning → `clickBuffer.drain(deadline)` and one summary line with its counters → disconnect Prisma once.
  - A second SIGINT/SIGTERM is logged and ignored.
  - The disconnect wait is bounded by the same deadline (developer decision): if it hasn't finished, or no time is left, a warning is logged and `process.exitCode = 1`. The disconnect itself is not cancelled or retried (`pg`'s `Pool.end()` waits for any query still running). No `process.exit()`, no query timeout, no PostgreSQL configuration change.
  - The click buffer is deliberately **not** added to `AppDeps` yet (a difference from `MILESTONE-3-PLAN.md` T11): nothing uses it before T12, which wires it into the redirect and updates the `createApp` test fixtures.
- T11 local verification, as recorded:
  - tests written first and run red: `shutdown.test.ts` failed to load (`Cannot find module './shutdown.js'`); `env.test.ts` 7 failed of 84
  - `shutdown.test.ts`, 5 cases on a real `http.Server` with a fake buffer and disconnect: a running request finishes and new connections are refused, then drain and disconnect in order; a hanging request is force-closed at the deadline and drain gets the same deadline; a second signal is ignored; a disconnect still pending at the deadline sets exit code 1; with no time left, even a healthy disconnect is not awaited and sets exit code 1. The file passed 5 repeated runs.
  - after implementation: focused 89/89 (shutdown 5, env 84); typecheck ✅, unit 469/469 ✅ (25 files), integration 100/100 ✅ (7 files), build ✅ (`dist/lifecycle/shutdown.js` present; `server/dist/` removed afterwards), `git diff --check` clean
- T11 live check on `snapurl_dev`, as recorded (built server on port 5050):
  - `GET /api/health` 200 and `GET /api/health/db` 200 (one read-only query, so the pool had a connection to close), then SIGINT
  - logs in order: received SIGINT → HTTP server closed → click buffer drained with every counter 0 → database client disconnected; exit code 0; port 5050 free afterwards; no clicks written (nothing records them before T12); `server/dist/` removed
- T11 commit: made after the developer's explicit approval. Git confirms that `362060f` has parent `33ed8f1`, contains exactly the 7 approved files (260 insertions, 27 deletions), and matches the reviewed staged diff. Not pushed. No independent review was run for T11.
- Remaining tasks after T11 (historical record; superseded by the post-T12 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T12 record clicks, T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T12** "feat(clicks): record redirect clicks through the buffer" (`a8dd198d27b6fcf371ea2aad875c2be9d4759403`): implemented, verified, live-checked and committed
  - Files: new `src/clicks/click-event.ts`, `src/clicks/click-event.test.ts` and `docs/analytics-policy.md`; modified `src/routes/redirect.ts`, `src/app.ts`, `src/index.ts`, `src/routes/redirect.test.ts` and `src/routes/redirect.int.test.ts`, plus fixture-only edits to `src/app.test.ts`, `src/db/create-prisma.test.ts`, `src/routes/health.test.ts`, `src/routes/health-db.int.test.ts`, `src/routes/auth.int.test.ts` and `src/routes/links.int.test.ts`.
  - `click-event.ts`: `referrerOrigin(header)` keeps only the origin of an `http:`/`https:` Referer (path, query and fragment discarded; anything else → null). `toClickEvent(linkId, req)` reads only the `User-Agent` (cut to 512 characters, null when missing) and `Referer` headers; `country` is null and `clickedAt` is `new Date()`. No IP is read.
  - `redirect.ts`: the lookup selects `id` too. On a hit, only a `GET` calls `deps.clickBuffer.record(toClickEvent(link.id, req))`, then the 302 is sent; `record` is synchronous, so the redirect never waits for the database. **HEAD is redirected but never counted** (D8; Express routes HEAD to GET handlers, so the handler checks `req.method`). A throw from `record` (only an id failure can throw) is caught and logged as `Click not recorded (<describeError label>)`, and the redirect still succeeds. Unknown, reserved and malformed codes record nothing.
  - `AppDeps` gains the required `clickBuffer: Pick<ClickBuffer, "record">` (D5); `index.ts` passes the buffer it already builds and starts. The 22 `createApp(...)` test calls pass a per-file no-op `TEST_CLICKS = { record: () => {} }` (no shared fixture helper).
  - `index.ts` comments only: the buffer comment no longer says nothing records into it, and the stale post-start `"error"` comment ("Milestone 3 step 10 lifecycle work") now describes the behaviour (logged, exit code 1, server keeps running; stopping is left to SIGINT/SIGTERM). No behaviour change (developer chose T12 over T13 for this).
  - `docs/analytics-policy.md`: what is stored per click, no IP, origin-only referrer, HEAD never counted, and that until T15 every other GET counts (curl, bots, prefetches included).
  - Limits, as the policy states: counts are **best-effort, not guaranteed**. Clicks are written in background batches, so a row appears shortly after the redirect. Counted and logged losses: buffer full (`droppedFull`), failed after retries (`droppedAfterRetries`), link deleted before its clicks were written (`droppedMissingLink`), and clicks still held at the shutdown deadline (`droppedOnShutdown`, "potentially lost"). A crash or SIGKILL loses the held clicks uncounted. Counters live in memory and reset on restart.
  - No dependency, schema change or migration.
- T12 local verification, as recorded:
  - tests written first and reviewed red: `click-event.test.ts` failed to load (`Cannot find module './click-event.js'`); `redirect.test.ts` 3 failed of 12; `redirect.int.test.ts` 1 failed of 9 (no click row after `flush()`). The HEAD and "records nothing" cases passed while red, as expected; they guard against regressions.
  - unit: `click-event.test.ts` 9 cases (origin kept with path, query and fragment stripped; non-default port kept; `ftp:`, garbage, empty and missing → null; exact event keys with no IP field and `country` null; UA cut to 512; missing UA and referrer → null). `redirect.test.ts` adds: GET records once with the link id, HEAD returns 302 without recording, a throwing `record` still gives 302 and the log line, and 404 or reserved codes record nothing.
  - integration: one test with a real, unstarted `createClickBuffer` on `snapurl_test`: GET with a 600+ character UA and `Referer: https://news.example/path?x=1#frag` → 302 with no row yet → after `flush()`, exactly one row for that link id with referrer `https://news.example`, the UA cut to 512 and `country` null.
  - the first typecheck failed on an untyped `vi.fn()` mock for `record` in `redirect.test.ts`; fixed in the test by typing it `vi.fn<(event: ClickEvent) => void>()`
  - after implementation: focused 21/21 unit and 9/9 integration; typecheck ✅, unit 481/481 ✅ (26 files), integration 101/101 ✅ (7 files), build ✅ (`dist/clicks/click-event.js` present; `server/dist/` removed afterwards), `git diff --check` clean (new files checked separately)
- T12 live check on `snapurl_dev`, as recorded (built server on port 5050; throwaway account `t12-live-check@example.com` with links `t12-live-a` and `t12-live-b`, a second link so the deleted one's cascade would not remove link A's evidence row):
  - `GET /t12-live-a` with `-A "Mozilla/5.0" -e "https://news.example/path?x=1"` → 302 to the destination; 0 rows straight after the response, then after about 2 s exactly 1 row with referrer `https://news.example`, UA `Mozilla/5.0` and null country
  - `HEAD /t12-live-a` (`curl -I`, same headers) → 302; still 1 row after 2 s
  - SIGINT: `Click buffer drained: written 1; dropped: full 0, after retries 0, deleted links 0, on shutdown 0.`; exit code 0
  - **real P2003** (first time against PostgreSQL rather than a fake client): restarted with a one-off `CLICK_FLUSH_INTERVAL_MS=60000` in the command's environment (`.env` not edited); `GET /t12-live-b` → 302 with no row yet; `DELETE /api/links/<id>` → 204; SIGINT → `Click buffer: dropped 1 clicks for deleted links (PrismaClientKnownRequestError: P2003)` and `Click buffer drained: written 0; dropped: full 0, after retries 0, deleted links 1, on shutdown 0.`; exit code 0; 0 rows for link B, link A's row kept
  - afterwards: only the processes started for the check were stopped, port 5050 free, `server/dist/` removed; the throwaway account kept (developer instruction)
- T12 commit: made after the developer's explicit approval. Git confirms that `a8dd198` has parent `f232d45`, contains exactly the 14 approved files (258 insertions, 30 deletions), and matches the reviewed staged diff. Not pushed. No independent review was run for T12.
- Remaining tasks after T12 (historical record; superseded by the post-T13 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - MUST: T13 MUST closure
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark; CONDITIONAL: T17 cache decision
- **T13** MUST closure (M9): documented, reviewed, verified and live-checked. **The Milestone 3 MUST scope (T1–T13) is complete.** Two commits before this record:
  - `220e8ee` "fix(clicks): drop referrer origins too long for the column": `src/clicks/click-event.ts`, `src/clicks/click-event.test.ts`, `docs/analytics-policy.md`
  - `ac74d6a` "docs: document links, redirects and click recording": `README.md`
- T13 README: new "Environment variables" table (all 12 variables in `env.ts`: required, default, purpose); new "Links and redirects" section (endpoint table with statuses, link fields, URL and alias rules, owner-only 404, cursor pagination, the creation limit counted before validation, alias reuse after delete), "The redirect" (302 not 301, database read on every visit, 404 body, reserved paths falling through, HEAD) and "Click recording" (stored fields, no IP, HEAD never counted, curl and bots counted until T15, best-effort, link to `docs/analytics-policy.md`, curl examples); repository tree updated; new "Implemented (Milestone 3 …)" section; the planned item now lists only the T14–T17 follow-ups. Statuses, defaults and limits were checked against the code, not the plan.
- T13 environment check: `server/.env.example` and the root `.env.example` both have the same 12 keys and defaults as `env.ts` (secrets as `CHANGE_ME` placeholders; the root file also lists the planned `GEMINI_API_KEY` and `GEOIP_API_KEY`). No discrepancy, so neither file changed.
- T13 independent automated read-only review, as recorded (`97f1848..e0e4632`, the whole MUST diff; developer-approved): no high-severity findings. Ownership, validation, redirect safety, CSRF, reserved paths, pagination, the rate limiter, click-buffer accounting, shutdown, logs and M1–M8 found sound. Findings:
  1. **Medium, fixed:** `referrerOrigin()` did not cap the origin's length, but `clicks.referrer` is `VarChar(2048)`. One request with a very long Referer hostname (reproduced in Node: a 5,011-character origin from a 5,013-byte header, under Node's 16 KB limit) would make PostgreSQL reject the whole batch insert, which is retried and then dropped with up to 500 real clicks (`droppedAfterRetries`). The database rejection itself was not observed. Fix: an origin longer than 2048 characters becomes null, plus one unit test (written first, red: 1 failed of 10).
  2. **Low, deferred:** the "not SnapURL itself" check compares hostnames only (see Deferred).
  3. **Low, deferred, not investigated:** `CLICK_FLUSH_MAX_BATCH` has no upper bound (see Deferred).
  4. **Nit, fixed:** `docs/analytics-policy.md` said clicks after the drain "in practice" never arrive; it now says they rarely arrive and explains the in-flight request case at the deadline.
  5. **Nit, fixed:** the README tree was out of date (covered by the README work).
  - The same agent then reviewed the follow-up fix: correct and sufficient (the check runs on the final, ASCII `url.origin`, covering punycode, IPv6 and ports), the wording accurate, no blocking issues; its one nit on the finding-2 Deferred wording was applied.
- T13 local verification, as recorded:
  - fresh run before the fix: typecheck ✅, unit 481/481 ✅ (26 files), integration 101/101 ✅ (7 files), build ✅
  - after the fix: focused `click-event.test.ts` 10/10; typecheck ✅, unit 482/482 ✅ (26 files), integration 101/101 ✅ (7 files), build ✅ (`server/dist/` removed afterwards), `git diff --check` clean
  - secret scan of the 4,957 added lines in `97f1848..e0e4632` plus the README diff: no credentials, keys, tokens or real env assignments; the 11 long-string matches were 7 commit hashes and 1 migration folder name in `STATE.md`, and 3 `test-only-…` signing-key fixtures in tests; no values printed
- T13 live check on `snapurl_dev`, as recorded (built server on port 5050, including the referrer fix; throwaway account `t13-live-check@example.com`):
  - register → 201; create random (`pwksze1`) and alias (`t13-live`) → 201 each
  - `GET /api/links?limit=1` → the alias (newest) plus `nextCursor`; the second page → `pwksze1` and `nextCursor: null`; only the account's own links listed
  - redirect `/t13-live` → 302 to the original URL; PATCH the URL → 200; redirect → 302 to the updated URL
  - DELETE → 204; `/t13-live` → 404 `{"error":"Short link not found"}`; its 2 written clicks removed by the cascade
  - after the 60-second creation window reset: 31 creates → exactly 30 × 201, then 429 with `Retry-After: 60`
  - `POST /api/links` with `Origin: https://evil.example` → 403 `{"error":"Request origin not allowed"}`
  - light load (browser-UA GETs to `/pwksze1` every 50 ms), SIGINT after 22 → logs in order: SIGINT received → `HTTP server closed; all requests finished.` → `Click buffer drained: written 24; dropped: full 0, after retries 0, deleted links 0, on shutdown 0.` → `Database client disconnected.`; exit code 0; port 5050 free. `written 24` = the alias's 2 clicks + 22; `pwksze1` has exactly 22 click rows (referrer `https://news.example`, UA `Mozilla/5.0`); requests after the close were refused
  - afterwards: only the process started for the check was stopped, `server/dist/` and temporary files removed; the account and its 31 links kept (developer instruction)
- T13 commits: made after the developer's explicit approval. Not pushed.
- Remaining tasks after T13 (historical record; superseded by the post-T14 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - SHOULD: T14 expiry (410), T15 click filtering, T16 redirect benchmark (installing `autocannon` needs approval)
  - CONDITIONAL: T17 cache decision
- **T14** "feat(links): support link expiry" (`40c8913`): complete (S1)
  - Decisions approved by the developer before implementation:
    - D9: PATCH takes `{ url?, expiresAt? }`, at least one (otherwise 400 "Provide url or expiresAt"); `.strict()` still refuses `alias`, `code` and any other key
    - D10: `updateLinkUrl` renamed `updateLink(…, changes)`, writing only the fields given (Prisma skips undefined; `null` clears the expiry)
    - D11: the 410 carries `Cache-Control: no-store`, because a 410 is cacheable by default and a PATCH can still extend the link
    - D12: `expiresAt` must be an ISO 8601 date-time with `Z` or an explicit offset; a time without one is ambiguous and gets 400
  - `link-schemas.ts`: one shared `futureDateTime` (ISO with offset → `Date`, later than now each time a request is validated); optional on create, nullable and optional on PATCH
  - `link-service.ts`: `createLink` stores `expiresAt`; `updateLink` replaces `updateLinkUrl` (one caller, `routes/links.ts`)
  - `routes/redirect.ts`: the lookup also selects `expiresAt`; after the 404 check, `expiresAt <= now` gives 410 `{"error":"Short link has expired"}` with `no-store`, before click recording, so neither GET nor HEAD records a click. The header comment's absolute "browsers don't cache the redirect" claim was corrected to match the T13 README
  - Expired links stay in `GET /api/links` with their `expiresAt`, and a PATCH can extend them. No migration (the column exists since T3), no schema change, no new dependency
  - `README.md`: the endpoint table, the link fields, an "Expiry" bullet, the 410 in "The redirect", a short "Implemented (Milestone 3 follow-ups)" section; expiry removed from the planned follow-ups. `docs/analytics-policy.md`: expired links are not counted
  - Tests written first and shown red (unit 9 failed of 69, integration 2 failed of 53), then:
    - unit: create accepts a future time with an offset and rejects a past time, no offset and a non-date; PATCH requires url or expiresAt, accepts `expiresAt` alone or `null`, rejects a past time; the redirect selects `expiresAt`, a future expiry gives 302 with a click, a past one gives 410 with `no-store`, no `Location` and no click
    - integration: create with `expiresAt` returns and stores it and lists the link; an expired link (set in the database, since the API refuses past times) gives 410 with 0 click rows after `flush()`, is still listed with its `expiresAt`, and redirects again after a PATCH of only `expiresAt`
  - Local verification, as recorded: focused unit 69/69 and integration 53/53; typecheck ✅, unit 489/489 ✅ (26 files), integration 103/103 ✅ (7 files), build ✅ (`server/dist/` removed afterwards), `git diff --check` clean
  - Live check on `snapurl_dev`, as recorded (built server on port 5050; throwaway account `t14-live-check@example.com`; read-only queries with PostgreSQL 18's psql):
    - register → 201; create `t14-live` with `expiresAt` 65 s ahead → 201 with that `expiresAt`
    - before expiry: GET → 302 to the destination; 1 click row
    - about 1.4 s after expiry: GET → 410 `{"error":"Short link has expired"}` with `Cache-Control: no-store` and no `Location`; HEAD → 410 with `no-store`; still 1 click row after the flush
    - PATCH with only `expiresAt` (one hour ahead) → 200, URL and code unchanged; GET → 302 again; 2 click rows
    - `GET /api/links` → 200, the link listed with the new `expiresAt`
    - SIGINT → `Click buffer drained: written 2; dropped: full 0, after retries 0, deleted links 0, on shutdown 0.`, then `Database client disconnected.`; port 5050 free
    - afterwards: only the process started for the check was stopped, `server/dist/` and temporary files removed; the account and its link kept (developer instruction)
  - T14 commit: made by the developer. Git confirms that `40c8913` has parent `49e26d8` and contains exactly the 10 reviewed files (186 insertions, 34 deletions), with no difference from the reviewed working tree. Not pushed.
- Remaining tasks after T14 (historical record; superseded by the post-T15 list below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - SHOULD: T15 click filtering, T16 redirect benchmark (installing `autocannon` needs approval)
  - CONDITIONAL: T17 cache decision
- **T15** "feat(clicks): skip bots, prefetch and requests without a user agent" (`daaa5d0`): complete (S2)
  - Every request still gets its normal redirect; these are not counted: `HEAD` (D8, unchanged), a `Purpose` or `Sec-Purpose` value containing `prefetch` in any letter case (e.g. `prefetch;prerender`), a missing or empty `User-Agent`, and a `User-Agent` matching the case-insensitive `BOT_PATTERN` `bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|embedly|preview|headless|curl|wget|python-requests|go-http-client`. Plain curl (`curl/<version>`) is filtered by the pattern, not the empty-UA rule; `Mozilla/5.0` is counted
  - New `server/src/clicks/bot-filter.ts`: exports `BOT_PATTERN` and `shouldRecordClick(req)`, the one decision point; `routes/redirect.ts` calls it instead of `req.method === "GET"` (lookup, 404, T14's 410 and the try/catch unchanged)
  - Files (7): `bot-filter.ts` and `bot-filter.test.ts` (new), `routes/redirect.ts`, `redirect.test.ts` (2 approved fixture-only `User-Agent: Mozilla/5.0` lines, since supertest sends no User-Agent), `redirect.int.test.ts`, `docs/analytics-policy.md` (the rules and the exact pattern; a unit test checks the pattern appears there verbatim), `README.md` (click-recording sentence, "Implemented" bullet, planned follow-ups)
  - No schema change, no migration, no new dependency
  - Tests written first and shown red (the unit file failed to load without `bot-filter.js`; 5 filtered integration cases failed, 12 passed), then:
    - unit: browser GET counted, HEAD not; `Purpose`/`Sec-Purpose: prefetch`, `prefetch;prerender` and `Prefetch` not counted; a browser GET with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document` still counted; missing and empty UA, curl, `Googlebot`, `facebookexternalhit`, `HeadlessChrome` not counted; `BOT_PATTERN` is exactly the approved pattern with the `i` flag
    - integration: prefetch (both headers), missing UA, empty UA and curl each get 302 with the right `Location` and no `record()` call; HEAD records nothing; a browser GET records exactly one click for that link
  - Local verification, as recorded: focused unit 29/29 and integration 17/17; typecheck ✅, unit 504/504 ✅ (27 files), integration 110/110 ✅ (7 files), build ✅ (`server/dist/` removed afterwards), `git diff --check` clean
  - Live check on `snapurl_dev`, as recorded (built server on port 5050; throwaway account `t15-live-check@example.com`; read-only queries with PostgreSQL 18's psql; counts read 2 s after each request, twice the 1 s flush interval):
    - register → 201; create alias `t15-live` → 201; 0 click rows
    - plain `curl -i` (UA `curl/8.7.1`) → 302 to the destination; still 0 click rows
    - `curl -i -A "Mozilla/5.0"` → 302 to the destination; exactly 1 click row (UA `Mozilla/5.0`, no referrer)
    - SIGINT → `Click buffer drained: written 1; dropped: full 0, after retries 0, deleted links 0, on shutdown 0.`, then `Database client disconnected.`; still 1 click row; port 5050 free
    - afterwards: only the process started for the check was stopped, `server/dist/` and temporary files removed; the account and its link kept; the T14 account and link untouched
  - T15 commit: made after the developer's explicit approval, containing exactly the 7 reviewed files (170 insertions, 13 deletions). Not pushed.
- Remaining tasks after T15 (historical record; both done below), as in `MILESTONE-3-PLAN.md` (unchanged):
  - SHOULD: T16 redirect benchmark (installing `autocannon` needs approval)
  - CONDITIONAL: T17 cache decision
- **T16** PostgreSQL-only redirect benchmark: complete (S3). Full method, conditions and numbers: `docs/benchmarks.md`
  - `d568b9c` "chore(bench): prepare PostgreSQL redirect benchmark" (committed by the developer): devDependency `autocannon` pinned to exactly 9.0.0 (approved; `npm audit` shows the same 3 pre-existing high findings via `prisma` → `@prisma/config` → `effect`, none added); `server/scripts/bench-seed.ts` and `bench-redirect.ts`; npm scripts `bench:seed` and `bench:redirect`; `scripts` added to `tsconfig.json`'s typecheck (the build still covers only `src`); `.env.bench` Git-ignored; the `docs/benchmarks.md` method
  - Separate database `snapurl_bench` (D7), created by the developer (owner `snapurl`); `server/.env.bench` (mode 600, Git-ignored) targets it; read-only checks confirmed the file and the live connection name `snapurl_bench` as `snapurl` before the existing 3 migrations were applied with `migrate deploy`. The seed script refused a `snapurl_test` URL before connecting, then seeded 1 user (cannot log in) and 10,000 links `bench-00001` … `bench-10000`
  - Local run, recorded at `d568b9c`: production build started with `env -u DATABASE_URL node --env-file=.env.bench dist/index.js` (never `npm start`); warm-up, then 4 runs of 50 connections × 30 s:
    - hot: 9,389 and 9,148 req/s; random: 9,613 and 9,925 req/s
    - p50 2 ms, p99 26 / 26 / 25 / 24 ms; 0 errors, 0 timeouts, every response a 302
  - Click persistence: 1,232,503 clicks written, 0 dropped, matching the final row count and the shutdown line. That total is 1,232,288 autocannon-counted 302s + 5 guard requests + 210 extra clicks, exactly one per connection per call; the extra clicks are consistent with in-flight requests completing after autocannon stops counting (unconfirmed)
  - `snapurl_dev` and `snapurl_test` row counts were identical before and after; the server was stopped with SIGINT (port 5050 free) and `server/dist/` removed
  - `9020d53` "docs(bench): record PostgreSQL redirect benchmark" (committed by the developer): results, click accounting, limitations (one laptop, one session, 10,000 links fit in memory, whole-millisecond latency) and the T17 decision
- **T17** cache decision checkpoint (C1): decided by the developer on 2026-12-18, **no cache**. The measured PostgreSQL-only path does not justify the added complexity (invalidation on update, delete and expiry) at this stage; revisit if a measurement on deployed infrastructure or with a much larger link table shows the lookup becoming the bottleneck. Recorded in `docs/benchmarks.md` (`9020d53`); no code change
- **Milestone 3 is complete** (2026-12-18): MUST T1–T13, SHOULD T14–T16 and CONDITIONAL T17 are all done. Pushed to `origin/develop`.
- Next: **Milestone 4** (analytics), see below.

## Milestone 4 progress
Plan (Revision 2, approved 2026-12-22): `docs/MILESTONE-4-PLAN.md`. Every branch, stage, commit, push, merge, install and seed or benchmark run needs its own approval.
- Decisions (approved, not to be reopened): reports in the viewer's local time zone with UTC storage; a small built-in device and browser classifier; a minimal React frontend inside Milestone 4; live queries on `clicks`, with no cache and no totals table. The A8 performance targets are accepted as initial acceptance criteria.
- On 2026-12-28, PR #1 (`develop` into `main`) was open at `3916f13` and covered Milestones 0–3. It now includes Milestones 0–6. Merging it still requires the developer's approval and a merge commit.
- **P0** Cubot bot-filter fix (prerequisite, branch `fix/cubot-bot-filter`): done, `2db3ccf` "fix(clicks): count visits from Cubot phones"
  - `bot` became `(?<!cu)bot` in `BOT_PATTERN`, its test and `docs/analytics-policy.md`. Earlier Cubot visits were never stored, so they can't be recovered.
  - Baseline at `3916f13`: typecheck ✅, build ✅, unit 504/504 ✅, integration 110/110 ✅. The new tests failed before the fix (3 failed, 19 passed in `bot-filter.test.ts`).
  - Verified with the P0 changes: typecheck ✅, build ✅, unit 511/511 ✅, integration 110/110 ✅ (`snapurl_test` only), `git diff --check` clean.
  - P0 commit: made after the developer's explicit approval; parent `3916f13`, exactly the 3 approved files (20 insertions, 3 deletions). Pushed 2026-12-30 with `feature/ai-analysis`.
- **A1** save the plan and correct this file: done, `f365362`. Documentation only, so no tests were run.
- **A2–A7** are done on `feature/analytics`; pushed 2026-12-30 with `feature/ai-analysis`:
  - A2 `c2aa97d` device and browser classifier; A3 `0f31cb4` query validation; A4 `d55b8cb` report service; A5 `117573e` link endpoint; A6 `9624499` account endpoint; A7 `45f8b1b` sample data script (run on `snapurl_bench`; `snapurl_dev` also holds its demo account, but who ran it there and when is not recorded)
- **Changes made during A8**, each approved separately. The plan expected no migration, and no redirect or buffer change after P0:
  - `bf75fda` covering index (migration `20261222080538_clicks_covering_index`), and stored referrers limited to 1,024 characters
  - `7f5e605` buffered clicks no longer keep full request headers in memory
  - `a3c0abf` click buffer default raised to 20,000
  - `4909ffc` click batches inserted with `unnest`
  - `960a867` at most 2 reports run at once and 20 wait; beyond that, `503`
  - `f184665` account reports read each click once, in one merged query with 16 MB of `work_mem`, instead of A4's separate queries
  - `server/src/routes/redirect.ts` is unchanged since P0 (`2db3ccf`), but the click recording code it calls changed as listed above
- **M4A tests** (2026-12-25, at `70e4c332af7b5bbe84ddd452b4fa3730278aa3ff`): typecheck ✅, build ✅, unit 613/613 ✅, integration 226/226 ✅ (`snapurl_test` only).
- **A8** performance check: **complete**, accepted by the developer on 2026-12-25 **with one exception**: the small-link 365-day target was missed, not passed. Full results: `docs/benchmarks.md`.
  - Part 1 (report speed): both whole-account targets **passed** (1M-click account, under 1.5 s). Re-timed once on 2026-12-25 with the `f184665` server code: medians 206 ms (30 days) and 456 ms (365 days), 0 failures, no rows written.
  - **Accepted exception:** the small-link 365-day target is **not met**: median 72 ms in the retest, against a target of under 50 ms. The developer accepted this as a known limitation. It is not a pass, and the target is unchanged.
  - Part 2 (redirects under report load): **passed** on 2026-12-25 at `f184665`. Median p99 ratio 1.0 (limit 2.0), 3,221,736 clicks recorded and written, 0 dropped. Baseline p99 spread was exactly at the 25% limit, and pair 3 was slower (p99 ratio 1.6) for an unexplained reason. Two earlier runs failed and one was inconclusive.
  - Evidence: `evidence/a8-part1-pass-2026-12-25/` and `evidence/a8-part2-pass-2026-12-25/`.
- **A9** (M4A documentation): done, `a3860d5`. Changed `README.md`, `docs/analytics-policy.md` and this file.
  - Both README curl examples were run on 2026-12-25 against `snapurl_dev`, with one new account, link and click: each returned `200` with `inRange` 1.
- **M4A** is closed: A8 was accepted on 2026-12-25 with its exception, and the developer then approved starting M4B from `a3860d5`.

### Milestone 4B (React web app)
Branch `feature/analytics-frontend`; its commits were pushed 2026-12-30 with `feature/ai-analysis`. No server code changed: `git diff a3860d5..4a25c91 -- server` is empty.

| Task | Commit | Client tests |
|---|---|---|
| **B1** test setup and API module | `c1c8500` | 23 |
| **B2** routing and session state | `59644c2` | 42 |
| **B3** login, registration and logout | `d1b06f1` | 99 |
| **B4** My Links | `bab2ef8` | 147 |
| **B5** analytics dashboard | `8a5fe41` | 184 |
| **B6** link analytics page | `f542f4e` | 210 |
| **B7** page titles | `037b6f3` | 228 (1 failed in the B8 rerun) |
| **B7** flaky and order-dependent tests | `3d61cb2` | 228 (38 skipped in the B8 rerun) |
| **B7** control border contrast | `9898af9` | 228 |
| **B7** focus moves to the page heading | `23d508a` | 261 |
| **B7** focus after retrying the session check | `8fe7849` | 265 |
| **B7** repeated session errors announced once | `dce71f0` | 268 |
| **B7** focus after retrying My Links | `d50b1fe` | 290 |
| **B7** skip link and clearer focus outlines | `f8eb352` | 298 |
| **B7** Refresh outline while loading | `4a25c91` | 299 |
| **B8** documentation and closure | `ec35d50` | – |

- **Where the counts come from:** B1–B4 and the first three B7 rows were measured on 2026-12-28 by running each commit's client with today's installed packages. The rest were recorded when each commit was made.
- **The two reruns that did not pass:** at `037b6f3` a registration-form test failed; that commit is older than the flaky-test fix. At `3d61cb2` the dashboard test file failed waiting for its page to load. That looks like the open test-timing gap below, but the cause was not investigated.
- **Checks at `4a25c91`** (2026-12-28): client lint ✅, typecheck ✅, build ✅, tests 299/299 ✅ in 6 files, in the default time zone and in `America/Los_Angeles`. Server typecheck ✅, unit 613/613 ✅.
- **Server integration tests were not rerun for B8.** Last recorded run: 226/226 at `70e4c33`; server code is unchanged since.

**B7 browser and accessibility check: complete** (2026-12-25 to 2026-12-28, Chrome and VoiceOver on a Mac, partly with simulated API responses).
- Passed: the full journey, page protection after logout, 375 px, time zones, the skip link, focus after navigation and retries, and focus outlines of at least 3:1 contrast. External links open with no access back to the app.
- Passed by hand (developer): clipboard copy, opening new tabs, choosing the period by keyboard, and 200% zoom on every page, including the home page.
- The AppleScript permission used to control VoiceOver is turned off again.

**Accepted limitations** (not passes, and not to be fixed or reopened)
- **A8:** the small-link 365-day report takes a median of 72 ms, against a target of under 50 ms.
- **F7:** at 375 px, 365 daily bars are very thin (about 0.67 px each). The data table shows the same numbers.
- VoiceOver's automatic page reading repeats the heading of an error shown on first load: after about 9 seconds for a session error, 12 for a page load error.
- VoiceOver doesn't speak the first click summary on the link page by itself.

**Unverified**
- VoiceOver: the field name after a wrong password and "Loading…" while a page downloads were not captured, in one attempt each. The UTC notice is not spoken automatically, but was read when the cursor reached it. Whether captured speech is clearly audible was not measured.
- Safari, a physical phone, a production build in a browser, and focus outlines on a high-density screen.
- Device and browser counts and the per-day link table compared with the database by hand.
- Changing "Group by" with the arrow keys in the open menu. Typing the first letter works.
- The README setup steps, from scratch with a new database.

**Remaining test gaps**
- A page-loading test can time out under heavy load: the two analytics pages are downloaded on demand and may take longer than the 1-second wait. Known, not fixed.
- No test catches the redirect to login adding an extra browser-history entry.
- The timing of the logout warning's announcement needs further thought.

- **Milestone 4 closed at `ec35d50`.** Its commits were pushed with `feature/ai-analysis` and integrated into `develop` through PR #3.

## Milestone 5 progress
Plan (Revision 4, approved 2026-12-28): kept outside the repository. Every stage, install, migration, commit, push and real Gemini call needs its own approval.

- Decisions (approved): analysis only when the owner asks; a summary, a category and topics; PostgreSQL is the job queue; 10 requests per user and 200 Gemini calls in total per UTC day; Gemini's free tier for local work and paid before launch.
- **Gemini is turned off.** Without `GEMINI_API_KEY` the server creates no worker and makes no Gemini calls. No key has been set and **no real Gemini request has ever been made**.
- `server/src/routes/redirect.ts` was not changed in this milestone, and redirects don't use the AI code.

| Stage | Commit | Unit | Integration | Client |
|---|---|---|---|---|
| **C1** public IP address check | `964d2f3` | 777 | – | 299 |
| **C2** safe page fetcher | `2b25a6a` | 939 | – | – |
| **C3** page text extraction (adds `htmlparser2` 12.0.0) | `96d595e` | 1,082 | 226 | – |
| **C4** Gemini client, tested with simulated responses only | `81c1983` | 1,181 | 226 | 299 |
| **C5** migration `20261229064226_add_link_analyses` | `bbd5a74` | 1,181 | 268 | 299 |
| **C6** analysis service, jobs and daily limits | `a30adea` | 1,181 | 334 | 299 |
| **C7** background worker, startup and shutdown | `7b30931` | 1,190 | 417 | 299 |
| **C8** `GET` and `POST /api/links/:id/analysis` | `3bb0cf0` | 1,196 | 470 | 299 |
| **C9** "Page analysis" on the link page | `b14319e` | – | – | 381 |
| **C11** documentation, and one corrected code comment | `532cc91` | 1,196 | – | 381 |

- **The counts** are the tests that passed when each stage was finished; "–" means that suite was not recorded for that stage. Integration tests ran on `snapurl_test` only.

**C9 (frontend), 2026-12-30.** Client only; no server or API change and no new dependency.
- The section loads the link by itself, so it works even when the analytics report fails.
- Typecheck ✅, lint ✅, build ✅, 381/381 tests ✅ (82 new; no existing expectation changed). 28 of 28 deliberate breaks were caught.
- Checked in Chrome 159 with a **simulated API**: 11 situations, polling, the two-minute stop, both `429` messages, keyboard use and focus, and 320 to 1280 px.
- One fix came after that check and is covered by an automated test only: "Analysis finished." is now announced when the job is already finished at the first read.

**C10 (development database and real backend), 2026-12-30**
- A backup of `snapurl_dev` was made and its contents checked first. It is kept outside the repository. Restoring it was not tried.
- `prisma migrate deploy` applied the two migrations that were pending on `snapurl_dev`: `20261222080538_clicks_covering_index` (Milestone 4) and `20261229064226_add_link_analyses`. All 5 migrations are now applied, with no difference from `schema.prisma`.
- The 22 users, 1,090 links and 5,065 clicks were identical before and after, by content checksum.
- **Real backend with Gemini off: passed.** `npm run dev` on `snapurl_dev`, in Chrome 159 with the demo account: the page showed "AI analysis is not available." with no button; `GET` returned `enabled: false`; `POST` returned `503`; analytics worked, and its totals matched the database for the link and account compared. The server log had no errors and no data changed.
- **On hold:** the live check with real Gemini calls.

**Gemini's terms: unresolved.** The Gemini API Additional Terms contain "not for consumer use" wording, and it is unclear whether a public product built on the API is allowed. Until Google gives a clear answer, the terms change, or the developer chooses another provider: no API key, no real calls and no public access to the feature. Paying for the API does not settle it by itself.

**Known limitations**
- The summary can be wrong, and a page can influence its own summary. It is shown as plain text with "AI-generated, may be wrong".
- Pages that need JavaScript to show their text, and pages sent compressed, can't be analysed.
- A failed analysis still uses one of the user's 10 for the day. Automatic retries don't.
- The global limit caps the number of Gemini calls, not the cost.
- Reading a page's text targets 50 ms, but the worst case measured was 58.5 ms, on a hostile 512 KB page (C3). Redirects can wait for that long.
- If the server crashes during a job, the same Gemini call can be made again (at most 3 attempts per request).
- If AI is turned off while the page's button has focus, the button disappears and focus is lost.
- `server/src/ai/page-text.ts` overrides two internal `htmlparser2` methods, so check it before changing that package's version.

**Unverified**
- Everything that needs a real Gemini call: Google's actual behaviour, the quality of the results, token use and cost.
- The worker running in the real server. `index.ts` has only been run with AI off; the worker itself is covered by integration tests.
- Fetching real pages from the Internet. Tests use local servers.
- "Analysing…", results and failures against the real backend (seen only with the simulated API).
- VoiceOver on the new section, Safari and a physical phone.
- The C10 check left out short-link redirects and logout, because both write to the database.

- **Integration complete.** PR #3 merged Milestone 5 into `develop`. Resolving the question about Gemini's terms still requires a separate decision. Keep Gemini disabled.

## Milestone 6 progress
Plan (Revision 6, approved 2026-12-30): kept outside the repository. Every stage, migration, commit and push needs its own approval.

- Decisions (approved): `/u/:username`; private by default; links chosen one by one; old usernames stay reserved for their owner (at most 3); destination hostname only; expired links hidden; newest first; `noindex`; AI summaries excluded.
- `server/src/routes/redirect.ts` was not changed in this milestone.

| Stage | Commit | Unit | Integration | Client |
|---|---|---|---|---|
| **D1** migration `20261229215336_add_profiles` | `82aea57` | 1,196 | 599 | – |
| **D2** `profileTitle` on links, at most 50 | `645f280` | 1,229 | 621 | – |
| **D3** `GET` and `PUT /api/profile` | `9617889` | 1,401 | 657 | – |
| **D4** `GET /api/profiles/:username` | `ccf4741` | 1,493 | 673 | – |
| **D5** `snapurl_dev` migrated (no commit) | – | – | – | – |
| **D6a** outdated and wrong-account saves refused (`412`) | `4dc230b` | 1,506 | 694 | – |
| **D6b** profile editor | `2ad4e26` | – | – | 487 |
| **D6c** real-backend check of the editor, and announcement fixes | `1c2fcf2` | – | – | 501 |
| **D7** profile titles on My Links | `de2efe4` | – | – | 566 |
| **D8** public page | `e37802e` | – | – | 616 |

- **The counts** are the tests that passed when each stage was finished; "–" means that suite was not recorded for that stage. Integration tests ran on `snapurl_test` only.

**D4 security review (2026-12-30):** two independent, read-only reviews found nothing above low severity. The low findings were fixed or covered by tests before the commit.

**D5 (2026-12-30):** a backup of `snapurl_dev` was made first and is kept outside the repository. `add_profiles` was applied; existing users, links and clicks were identical before and after, by content checksum. `snapurl_bench` was not migrated, so its single-link benchmark can't run on this branch until it is.

**D6c (2026-12-31 and 2027-01-01):** the profile editor passed 41 of 41 checks in Chrome against the real backend. VoiceOver showed that three messages were not announced reliably. Two (loading and saved) were fixed in `1c2fcf2` and checked again; the rename warning remains a known limitation.

**D7 (2027-01-01):** checked in Chrome 159 with a **simulated API**, from 320 to 1280 px. No defect found.

**D8 (2027-01-01):** checked in Chrome 159 (headless, production build) with a **simulated API**, at 320, 375, 768, 1024 and 1280 px. 880 of 880 checks passed in the final run, with no defect found.
- Covered: loading, success, no links, long text, private, unknown and malformed names, `429`, `500`, no connection, Retry, changing the username, title, `noindex`, keyboard use and layout. The page was the same when logged in, logged out, and when the session check failed.
- Retry was tried with 4 outcomes and 7 ways of using it at each width. Focus moves to the result, but stays where it is if the visitor has moved to another control. A later error is then an alert instead.
- Links opened in the same tab and sent the site as `Referer`. They led to a local stand-in for the redirect, not the real one.
- An earlier run reported one failure and stopped once. Both were timing mistakes in the check script, which were corrected before the final run.
- A malformed address such as `/u/%zz` shows "Profile not found", and React Router writes one warning to the console.

**Final checks (2027-01-01, D8 and D9 uncommitted):** client typecheck ✅, lint ✅, build ✅, tests 616/616 ✅ in the default time zone and in `America/Los_Angeles`. Server typecheck ✅, unit 1,506/1,506 ✅. Server integration tests were not rerun, because they empty and refill `snapurl_test`; the last recorded run is 694/694 at `4dc230b`, and server code is unchanged since.

**Required before unrestricted public launch.** Anyone can register without confirming an email address, and profiles put user-written text and links under the site's name. Profiles must not be opened to the public until these exist. None of them does yet:
1. A way for visitors to report a profile, and someone who reads the reports.
2. A takedown that the owner can't undo. Making a profile private is not enough.
3. Published rules for acceptable content.
4. `trust proxy` set correctly, and a decision about the view limiter's capacity (10,000 addresses at once; above that, new visitors get `429` for up to a minute).

**Known limitations**
- VoiceOver announces the rename warning only the first time. Saves made with Enter in a field are silent when "Profile saved." was spoken before. "Loading your links…" on My Links is not spoken.
- If a visitor moves to another control during Retry, a profile or "Profile not found" appears without an announcement. Only errors are announced then.
- A page that is already open, or reached with Back, can still show a profile that has become private until it is reloaded.
- A logged-in user who tries to save a taken username learns that it is taken, even if that profile is private.
- Nobody can take another user's old username, but one service function ensures this, not a database constraint.
- During a burst of 30 title changes by one user, the slowest redirect took about 68 ms, compared with 34 ms during URL changes (local measurement, D2).
- The editor shows the profile's address with a copy button, but has no "View profile" link yet.

**Unverified, accepted by the developer as gaps (2027-01-02).** These checks were not run, so nothing here counts as passed:
- **Real server:** the My Links title controls (D7) and the public page (D8). Their Chrome checks used simulated API responses. This includes publishing in the browser and then viewing the page, making it private again, and a click on a profile link being counted.
- **VoiceOver:** the D7 controls and the public page. The browser check shows which elements are alerts and where focus goes, not what is spoken.
- Safari, a physical phone and touch input.
- Opening `/u/:username` directly on the production host (Milestone 7).

- **Integration complete.** PR #3 merged Milestone 6 into `develop`. All four safeguards above remain outstanding before unrestricted public launch.

## Deferred (with when)
- ~~Time-zone issue (see Milestone 3 progress): investigate and fix separately before T4, after approval~~: done in `5ba0cab` (sessions run in UTC)
- ~~Second Ctrl+C doesn't force exit (`src/index.ts`): Milestone 3 T11 (bounded graceful shutdown)~~: done in Milestone 3 T11 (`362060f`): shutdown is bounded by `SHUTDOWN_TIMEOUT_MS`, and a second signal is logged and ignored
- ~~README: server lets shell DATABASE_URL win, Prisma CLI doesn't~~: done (README "Shell variables and the server" note, Milestone 2 closure)
- IP-column test regex too broad (`schema.int.test.ts:229`): next change to `clicks`
- Known limit (T13 review, accepted): the "not SnapURL itself" destination check compares hostnames only, so another name for the same server (e.g. `127.0.0.1` vs `localhost`, or a platform's default domain beside a custom `PUBLIC_BASE_URL`) can create a redirect loop whose GET hops are each counted as clicks. Matches M1 as written; revisit before deployment (Milestone 7). Click filtering (T15) would not prevent the loop, since a real browser's hops still count
- Known limit (T13 review, not investigated): `CLICK_FLUSH_MAX_BATCH` has no upper bound; a very large value (above about 10,900 rows × 6 columns) might exceed PostgreSQL's 65,535 bind-parameter limit unless Prisma splits `createMany`. The default 500 is far below it; revisit if the batch size is ever raised
- Unfailable NODE_ENV check in `test/global-setup.ts`; `.env.test`-only name match in `prisma-env.ts`: later test cleanup
- Prisma CLI can't use a process-env DATABASE_URL (Railway): before deployment, Milestone 7
- ~~Milestone 3 plan (frozen): carry /api/health/db into createApiRouter; "only route" wording stale~~: done in Milestone 3 T1 (`/api/health/db` is served by `createApiRouter`). The frozen plan is superseded by `docs/MILESTONE-3-REQUIREMENTS.md`
- `describeError` allowlist: checked in Task 5; the auth routes turn expected errors into 409/401/503 themselves, so no change was needed. Revisit if a new error type reaches `errorHandler`
- Raising scrypt minimum cost later rejects older hashes: needs a rehash-on-login plan
- scrypt memory: about 128 MiB per hash, at most 2 at once (Task 2 benchmark: peak RSS +257 MiB at concurrency 2); measure and tune concurrency for the container at Milestone 7
- Prod `postinstall` needs `prisma` devDependency; Vite proxy port hard-coded; POSIX-only scripts: Milestone 7
- Rate limiting behind Railway's proxy: configure Express `trust proxy` correctly, otherwise every request appears to come from the proxy and all users share one address limit: Milestone 7
- ~~README documentation gaps: no environment-variable table, `PUBLIC_BASE_URL` (T4) and `LINK_CREATE_LIMIT_PER_MINUTE` (T5) undocumented, and the endpoint table lacks `POST /api/links` (with its 429) and `GET /api/links` (with its query parameters and cursor) and `GET`/`PATCH`/`DELETE /api/links/:id` (with alias reuse after delete), and the public `GET /:code` redirect (302, its 404 body, reserved paths falling through): Milestone 3 T13 (docs closure)~~: done in Milestone 3 T13 (`ac74d6a`)
- Rate-limit counts are per process (reset on restart, not shared): evaluate a shared store if more than one server instance is deployed: Milestone 7
- Deployment topology and the session cookie (Revision 3's D16): different origins are not necessarily different sites, but the default Vercel (`*.vercel.app`) and Railway (`*.up.railway.app`) domains are separate sites, so calls from the client to the API would be cross-site and the `SameSite=Lax` session cookie would not be sent. `APP_ORIGIN` must also be the client's origin. Plan same-site serving (for example the client and API on subdomains of one custom domain, or the API behind the client's domain), or else revisit the cookie and CSRF settings: Milestone 7
- Before AI analysis is offered to the public (Milestone 7): Gemini's terms question resolved in writing; paid tier with API logging off; spending caps set on Google's side; age and business-use terms met and a privacy policy published; Google's Prohibited Use Policy that applies from 2027-01-05 read; the project's real rate limits compared with ours
- AI page fetching (Milestone 7): compare `server/src/ai/address-registries.ts` with IANA's current lists, and check whether the hosting provider has internal services on public-looking addresses
- AI worker (Milestone 7): 2 jobs at once and the 5-per-minute request limit are per server process; review them if more than one instance is deployed
- AI summaries on public profiles: excluded in Milestone 6. Before adding them, review the risk of a page influencing its own summary again, and resolve the question about Gemini's terms
- Public profiles (Milestone 7): the four safeguards under "Milestone 6 progress", and serving `/u/…` directly on the host

## Optional cleanup (not blockers)
- `snapurl_dev` has one throwaway account from the Task 5 curl checks, `demo-1797375687@example.com`; delete it if you want a clean dev database
- `snapurl_dev` also has the T4 live-check account `t4-live-check@example.com` and its 2 links (codes `5hbpjmr` and `t4-live`); same option
- `snapurl_dev` also has the T5 live-check account `t5-live-check@example.com` and its 30 links; keep them for now (developer decision, not to be deleted)
- `snapurl_dev` also has the T6 EXPLAIN account `t6-explain@example.com` (cannot log in) and its 1,000 links; keep them for now (not to be deleted without approval)
- `snapurl_dev` also has the T7 live-check accounts: `t7-live-check@example.com` with 1 link (code `qkjihb2`, from the invalid first attempt) and `t7-live-check-2@example.com` with no links; neither password was kept; keep them for now (not to be deleted without approval)
- `snapurl_dev` also has the T8 live-check account `t8-live-check@example.com` with no links (its test link was deleted); the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the T12 live-check account `t12-live-check@example.com` with 1 link (code `t12-live-a`) and its 1 click (link `t12-live-b` was deleted in the P2003 check); the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the T13 live-check account `t13-live-check@example.com` with 31 links (code `pwksze1` with 22 clicks, plus 30 links from the rate-limit check; alias `t13-live` was deleted in the check); the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the T14 live-check account `t14-live-check@example.com` with 1 link (alias `t14-live`, expiring 2026-12-17T04:44:03.013Z) and its 2 clicks; the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the T15 live-check account `t15-live-check@example.com` with 1 link (alias `t15-live`) and its 1 click (the browser-UA GET; the plain curl GET was not counted); the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the A6 live-check account `a6-live-check-1797919584@example.com`; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the A9 live-check account `a9-live-check-1798191473@example.com` with 1 link (alias `a9-demo-1798191473`) and its 1 click; the password was not kept; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the A7 demo account `analytics-demo@example.com` with 8 `demo-*` links and 5,000 sample clicks; keep it for now (not to be deleted without approval)
- `snapurl_dev` also has the M4B browser-check accounts `b3-browser-check-1798199900@example.com`, `b4-browser-check-1798201367@example.com`, `b5-browser-check-1798205019@example.com`, `b6-browser-check-1798208126@example.com` and `b7-browser-check-1798210116@example.com` (the last with link `us42jug`), and `pwtest-1797905020647@example.com`; keep them for now (not to be deleted without approval)
- `snapurl_dev` also has the D6c check accounts `d6-check-a@example.com` with 4 links and `d6-check-b@example.com` with 1 link, each with a private profile; keep them for now (not to be deleted without approval)
- `snapurl_bench` (T16 and A8) held 14,637,375 click rows after A8 part 2 (1,232,503 after T16), kept so the benchmarks can be repeated; dropping it (`dropdb snapurl_bench`, permanent) is the developer's decision

## Local setup facts
- PostgreSQL 18.6 at /Library/PostgreSQL/18 (port 5432); use its psql, not Homebrew's 14 client
- Role `snapurl`; databases `snapurl_dev`, `snapurl_test`, `snapurl_bench` (T16 and A8 benchmarks only, via `server/.env.bench`)
- Backend port 5050 (5000 is taken by AirPlay); Vite on 5173 proxies /api

## Working rules
Working rules (kept locally and not in the repository since `06822bb`): explicit staging by path, full diff and approval before every commit, never push without approval.
- Practical engineering philosophy: prioritise working functionality, readable code and meaningful tests; avoid unnecessary abstractions and speculative edge-case machinery.
