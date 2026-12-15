# SnapURL-AI — Project State

Last updated: 2026-12-16 · Branch: `develop` @ `b5d1561` · 15 commits ahead of `origin/develop` (not pushed)

## Milestones
| # | Milestone | Status |
|---|---|---|
| 0 | Project foundation | Done |
| 1 | Database foundation (PostgreSQL 18, Prisma 7, users/links/clicks, /api/health/db) | Done, reviewed |
| 2 | Authentication | Next: needs a plan first |
| 3–7 | Links, analytics, AI, profiles, deployment | Planned |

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

## Do before or at the start of Milestone 2
1. Prisma CLI validates the full app env schema (`server/src/config/prisma-env.ts`). Narrow it to DATABASE_URL + NODE_ENV before adding JWT_SECRET, test-first.
2. `server/.env.example`: the `.env.test` comment must say to set NODE_ENV=test.

## Deferred (with when)
- Second Ctrl+C doesn't force exit (`src/index.ts`): Milestone 3 step 10 bounded drain
- README: server lets shell DATABASE_URL win, Prisma CLI doesn't: next README update
- IP-column test regex too broad (`schema.int.test.ts:141`): next change to `clicks`
- Unfailable NODE_ENV check in `test/global-setup.ts`; `.env.test`-only name match in `prisma-env.ts`: later test cleanup
- Prisma CLI can't use a process-env DATABASE_URL (Railway): before deployment, Milestone 7
- Milestone 3 plan: carry /api/health/db into createApiRouter; "only route" wording stale
- Prod `postinstall` needs `prisma` devDependency; Vite proxy port hard-coded; POSIX-only scripts: Milestone 7

## Local setup facts
- PostgreSQL 18.6 at /Library/PostgreSQL/18 (port 5432); use its psql, not Homebrew's 14 client
- Role `snapurl`; databases `snapurl_dev`, `snapurl_test`
- Backend port 5050 (5000 is taken by AirPlay); Vite on 5173 proxies /api

## Working rules
See CLAUDE.md: explicit staging by path, full diff and approval before every commit, no Co-Authored-By, never push without approval.
