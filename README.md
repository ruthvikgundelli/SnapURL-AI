# SnapURL-AI

SnapURL-AI is a full-stack URL shortening and link intelligence platform. The goal is a production-quality application where users can create short links, see how those links are used, and get AI-generated insight into the pages they point to.

> **Status:** in development. Milestones 0–4 are complete: project foundation, database, authentication, links with redirects and click recording, and analytics with a React web app. One analytics speed target was missed and accepted as an exception. Milestone 5 (AI link analysis) is built but turned off: it has never been run against the real Gemini service, and real use is on hold until it is clear that Google's terms allow it. Milestone 6 (public link profiles) is built, but profiles must not be opened to the public before the [safeguards listed below](#required-before-public-launch) exist. Milestone 7 (deployment) is planned. See [Implementation status](#implementation-status) for what works now and what is planned.

## Technology stack

| Area | Technology | Status |
|---|---|---|
| Frontend | React 19, React Router 8, Vite 8, TypeScript, Tailwind CSS v4 | In use |
| Backend | Node.js, Express 5, TypeScript | In use |
| Testing | Vitest, Supertest (backend), Testing Library (frontend) | In use |
| Linting | Oxlint | In use (frontend) |
| Database | PostgreSQL 18 with Prisma 7 (`@prisma/adapter-pg`) | In use |
| Validation | Zod | In use (environment variables and API requests) |
| Authentication | JWT in httpOnly cookies | In use |
| AI | Google Gemini API (server-side only) | Built, turned off; tested with simulated responses only |
| Charts | Recharts | In use |
| Deployment | Vercel (client) and Railway (server), to be confirmed | Planned |

## Repository structure

```
SnapURL-AI/
├── client/                 React + Vite + TypeScript frontend
│   ├── src/
│   │   ├── analytics/      Analytics report, chart and breakdown lists
│   │   ├── auth/           Session state, page protection, login/register form
│   │   ├── links/          Create-link form, copy button, page analysis and profile title control
│   │   ├── pages/          One component per page
│   │   ├── profile/        Profile editor data and the list of published links
│   │   ├── api.ts          Every call to the backend
│   │   ├── App.tsx         Routes
│   │   ├── main.tsx        React entry point
│   │   └── index.css       Tailwind CSS entry
│   └── vite.config.ts      Vite config, including the /api dev proxy
├── server/                 Express + TypeScript backend
│   ├── prisma/
│   │   ├── schema.prisma   Data model: users, profiles, links, clicks, AI analyses and usage counters
│   │   └── migrations/     SQL migrations, committed to Git
│   ├── src/
│   │   ├── app.ts          Builds the Express app (mounts /api once, 404 and error handling)
│   │   ├── index.ts        Validates the environment, starts the server, shuts down cleanly
│   │   ├── ai/             Safe page fetching, text extraction, Gemini client, analysis jobs and worker
│   │   ├── analytics/      Report queries, query validation, device and browser classifier
│   │   ├── auth/           Passwords, session tokens and cookies, request schemas, auth service, requireAuth
│   │   ├── clicks/         Click events and the bounded in-memory click buffer
│   │   ├── config/         Zod environment validation and env-file selection for Prisma
│   │   ├── db/             Prisma client factory
│   │   ├── errors/         Safe error labels for logs (describeError)
│   │   ├── lib/            UUIDv7 generator, concurrency limit
│   │   ├── lifecycle/      Bounded graceful shutdown
│   │   ├── links/          Short codes and aliases, link request schemas, link service, list cursors
│   │   ├── profiles/       Profile validation, text rules and profile service
│   │   ├── routes/         API router (CSRF guard, health, /api/auth, /api/links, /api/analytics, /api/profile, /api/profiles), redirect, reserved paths, route registry
│   │   ├── security/       CSRF (Origin) guard and rate limiter
│   │   └── generated/      Generated Prisma client (not committed; rebuilt on npm install)
│   ├── test/               Test-database safety helpers and integration test setup
│   ├── prisma.config.ts    Prisma CLI configuration
│   ├── vitest.config.ts    Unit test configuration
│   ├── vitest.integration.config.ts  Integration test configuration (snapurl_test only)
│   └── .env.example        Server environment variable template
├── docs/                   Milestone requirements and the click analytics policy
└── .env.example            Full list of environment variables planned for the project
```

The `client/` and `server/` folders are separate npm projects, each with its own `package.json` and dependencies. `client/` is the React + Vite application and `server/` is the Express backend. The `frontend/` folder is an older, local experimental frontend and is not the active application.

## Prerequisites

- **Node.js 22.22.2 or later in 22, 24.15 or later in 24, or 26 and newer** (developed on Node 26). The client's test tools set this range; the server alone needs 22.12 or newer. The server scripts use Node's built-in `--env-file-if-exists` flag.
- **npm** (ships with Node.js).
- **Git**.
- **PostgreSQL 18**, running locally on port 5432. Development used the EDB installer for macOS, which puts the tools in `/Library/PostgreSQL/18/bin/`; the commands below use that path. With another installation, use its PostgreSQL 18 `psql` instead.

## Installation

Clone the repository, then install dependencies for each app:

```bash
git clone https://github.com/ruthvikgundelli/SnapURL-AI.git
cd SnapURL-AI

cd server
npm install

cd ../client
npm install
```

`npm install` in `server/` also generates the Prisma client (`postinstall` runs `prisma generate`).

## Database setup

The server needs PostgreSQL: one database for development (`snapurl_dev`) and a separate one for automated tests (`snapurl_test`). Both belong to a dedicated `snapurl` role.

### 1. Create the role and databases

Open `psql` as the PostgreSQL superuser (it asks for the `postgres` password):

```bash
/Library/PostgreSQL/18/bin/psql -U postgres -h localhost -d postgres
```

Then run these statements inside `psql`:

```sql
CREATE ROLE snapurl WITH LOGIN CREATEDB;
\password snapurl
CREATE DATABASE snapurl_dev OWNER snapurl;
CREATE DATABASE snapurl_test OWNER snapurl;
\q
```

- `\password` sets the password interactively, so it never appears in your shell history.
- `CREATEDB` lets `prisma migrate dev` create and drop its temporary "shadow" database. It also allows the role to create any other database on this server, so use it for **local development only**; a production role must not have it.

Check that the role can log in:

```bash
/Library/PostgreSQL/18/bin/psql -h localhost -U snapurl -d snapurl_dev -c "select current_user"
```

It should print `snapurl`.

### 2. Create `server/.env` and `server/.env.test`

```bash
cd server
cp .env.example .env
cp .env.example .env.test
```

- In **`.env`**, replace `CHANGE_ME` in `DATABASE_URL` with the `snapurl` password, and replace `JWT_SECRET=CHANGE_ME` with your own secret of at least 43 characters. `.env.example` shows a command that generates one; never share or commit it.
- In **`.env.test`**, replace `CHANGE_ME` in `DATABASE_URL` the same way (`.env.test` does not need `JWT_SECRET`: test setup and the Prisma CLI ignore it), change the database at the end of the URL to `snapurl_test`, **and change `NODE_ENV=development` to `NODE_ENV=test`**. Test commands refuse to run if `.env.test` does not set `NODE_ENV=test`, names any database other than `snapurl_test`, or points at the same database as `.env`.
- **URL-encoding:** `DATABASE_URL` is a URL, so special characters in the password must be percent-encoded. For example, `@` becomes `%40`, `:` becomes `%3A`, `/` becomes `%2F` and `%` becomes `%25`. A password of only letters and digits avoids this.

Both files are ignored by Git. Never commit real secrets. The server refuses to start without a valid `DATABASE_URL`, and its error messages name the variable but never print its value.

### 3. Apply the migrations

```bash
cd server
npm run db:migrate        # development database (snapurl_dev)
npm run db:migrate:test   # test database (snapurl_test)
```

Prisma reads the connection URL **only** from the file these scripts name (`.env` or `.env.test`), never from a `DATABASE_URL` exported in your shell, and stops with an error if that file is missing. The scripts use the `VAR=value command` syntax, which works in macOS and Linux shells but not in Windows `cmd`/PowerShell.

> **Known limitation (deployment):** because the Prisma commands read `DATABASE_URL` only from an env file, they cannot use a `DATABASE_URL` that is provided only through the process environment. Hosting platforms such as Railway provide it exactly that way, with no `.env` file, so `prisma migrate deploy` would find no database URL there. This needs an explicit solution before the first deployment (Milestone 7). Running the server itself is not affected: `npm run dev` and `npm start` do read `DATABASE_URL` from the environment.

> **Shell variables and the server:** `npm run dev` and `npm start` load `server/.env` with Node's `--env-file-if-exists`, which never overrides a variable that is already set. So if your shell has a `DATABASE_URL` exported, the server uses that one instead of the value in `server/.env`. The Prisma scripts above do the opposite and read only the env file. If the server connects to an unexpected database, run `unset DATABASE_URL` first.

### Schema notes

- The schema has six tables: `users`, `profiles`, `links`, `clicks`, `link_analyses` and `ai_usage_counters` (see [Implementation status](#implementation-status)).
- Eleven CHECK constraints (lowercase emails, non-negative `users.token_version`, lowercase short codes, two-letter uppercase country codes, five that keep each `link_analyses` row consistent, and two for current and previous usernames in `profiles`) live only in the migration SQL, because Prisma's schema language cannot express them. Prisma ignores them when comparing schemas, so it never proposes dropping them, but it also cannot tell you if they are missing.
- Before committing a new migration, confirm the schema and the development database agree. This command changes nothing; an empty migration (exit code 0) means no drift:

  ```bash
  cd server
  PRISMA_ENV_FILE=.env npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
  ```

## Environment variables

The server validates these at startup from `server/.env` (template: `server/.env.example`). Invalid values stop the server with a message that names the variable but never prints its value. An empty value (`NAME=`) counts as unset: an optional variable then takes its default, while an empty `DATABASE_URL` or `JWT_SECRET`, or an empty `APP_ORIGIN` or `PUBLIC_BASE_URL` when `NODE_ENV=production`, stops the server as missing.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | no | `development` | `development`, `test` or `production` |
| `PORT` | no | `5050` | HTTP port |
| `DATABASE_URL` | **yes** | none | PostgreSQL connection URL (contains the password; never commit it) |
| `JWT_SECRET` | **yes** | none | Signs session tokens; at least 43 characters |
| `APP_ORIGIN` | in production | `http://localhost:5173` | The browser origin allowed by the CSRF guard, also used to build a profile's address |
| `PUBLIC_BASE_URL` | in production | `http://localhost:5050` | The origin short links are served from, used to build `shortUrl` |
| `LINK_CREATE_LIMIT_PER_MINUTE` | no | `30` | Link creations allowed per user per minute |
| `CLICK_BUFFER_MAX` | no | `20000` | Most clicks held in memory before new ones are dropped |
| `CLICK_FLUSH_INTERVAL_MS` | no | `1000` | How often buffered clicks are written |
| `CLICK_FLUSH_MAX_BATCH` | no | `500` | Most clicks written in one insert; a full batch is written at once |
| `CLICK_FLUSH_MAX_ATTEMPTS` | no | `3` | Failed write attempts before a batch of clicks is dropped |
| `SHUTDOWN_TIMEOUT_MS` | no | `10000` | One deadline for finishing requests, writing buffered clicks, stopping AI work and disconnecting on shutdown |
| `GEMINI_API_KEY` | no | none | Turns AI analysis on. **Leave it unset for now**: see [Page analysis (AI)](#page-analysis-ai) |
| `GEMINI_MODEL` | no | `gemini-3.5-flash-lite` | The Gemini model to use |
| `AI_DAILY_LIMIT_TOTAL` | no | `200` | Gemini calls per UTC day for the whole app, retries included. Limits calls, not cost |
| `AI_DAILY_LIMIT_PER_USER` | no | `10` | Accepted analysis requests per user per UTC day |

The numeric settings must be positive whole numbers. The root `.env.example` also lists variables planned for later milestones.

## Running locally

Run the backend and frontend in two separate terminals. Start the backend first so the frontend can reach it.

**Backend** (Express, restarts on file changes):

```bash
cd server
npm run dev
```

**Frontend** (Vite dev server with hot reload):

```bash
cd client
npm run dev
```

### Local URLs

| What | URL |
|---|---|
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:5050 |
| Health check (direct) | http://localhost:5050/api/health |
| Health check (via the Vite proxy) | http://localhost:5173/api/health |
| Database health check | http://localhost:5050/api/health/db |

The health check returns `200 OK` with `{"status":"ok"}` and never touches the database. The landing page shows **API online** when it can reach this endpoint and **API unreachable** when it cannot.

The database health check runs `SELECT 1` against PostgreSQL. It returns `200` with `{"status":"ok","database":"ok"}` when the database answers, and `503` with `{"status":"error","database":"unreachable"}` when it does not (within about 5 seconds if the server cannot be reached). The server still starts while PostgreSQL is down; only this endpoint reports the problem.

In development, Vite forwards every request starting with `/api` to the backend on port 5050, so the browser only talks to one origin and no CORS configuration is needed.

> **macOS note:** the backend uses port 5050 rather than 5000 because macOS AirPlay Receiver occupies port 5000. If 5050 is taken, the server exits with a clear error; set a different `PORT` in `server/.env` and update the proxy target in `client/vite.config.ts` to match.

### Web app pages

| Route | Page | Access |
|---|---|---|
| `/` | Landing page with live API status | Anyone |
| `/login` | Log in | Logged out; otherwise goes to the dashboard |
| `/register` | Create an account | Logged out; otherwise goes to the dashboard |
| `/dashboard` | Analytics for the whole account | Logged in |
| `/links` | My Links: create, copy and list links, and choose which appear on your profile | Logged in |
| `/links/:id/analytics` | Page analysis and analytics for one link | Logged in |
| `/profile` | Profile editor, with a preview of the published links | Logged in |
| `/u/:username` | A public link profile | Anyone |

Any other address shows "Page not found". Editing, deleting and setting an expiry for a link work through the API only; the web app has no pages for them yet. See [client/README.md](client/README.md) for the client's structure and tests.

## Authentication

The API uses email and password accounts with a session cookie. All routes live under `/api/auth`, take and return JSON, and never return the password hash.

| Endpoint | Request body | Success | Expected failures |
|---|---|---|---|
| `POST /api/auth/register` | `{ "email", "password", "name"? }` | `201` `{ "user" }`, and sets the session cookie (you are logged in) | `400` invalid body, `409` email already registered, `429` too many attempts |
| `POST /api/auth/login` | `{ "email", "password" }` | `200` `{ "user" }`, and sets the session cookie | `400` invalid body, `401` `"Invalid email or password"` (the same for a wrong password and an unknown email), `429` too many attempts |
| `POST /api/auth/logout` | none | `204`, and clears the cookie | none: it returns `204` even without a valid session |
| `GET /api/auth/me` | none | `200` `{ "user" }` for the current session | `401` `"Authentication required"`, and clears the cookie |

- **`user`** is `{ "id", "email", "name", "createdAt" }`.
- **Validation:** the email is trimmed, lowercased and at most 254 characters, so `Alice@Example.com` and `alice@example.com` are the same account. Passwords are normalised to Unicode NFC first, so canonically equivalent text has a consistent representation. They are then counted in Unicode code points: registration passwords are 8 to 128 code points (an emoji counts as one, a multi-part emoji as several), and text that is not valid Unicode is rejected; `name` is optional, 1 to 100 characters. Unknown fields are rejected. A `400` lists each failing field with a message, never the submitted value.
- **Rate limits:** register allows 5 requests per hour per client address. Login allows 50 requests per 15 minutes per client address and 10 per 15 minutes per email (successful or not, in any letter case). Over a limit, the response is `429` `"Too many requests, please try again later"` with a `Retry-After` header (seconds). Counts are kept in the server's memory: a restart resets them, and they are not shared between server instances.
- **Password hashing cost:** passwords are hashed with scrypt, which uses about 128 MiB of memory per hash. At most 2 hashes run at once (about 256 MiB peak), up to 32 more wait in a queue, and beyond that register and login return `503` with `Retry-After: 1`. Size the server's memory with this in mind.
- **Session cookie:** `snapurl_session`, holding a signed token valid for 7 days. It is `HttpOnly` (page JavaScript cannot read it), `SameSite=Lax`, `Path=/`, and `Secure` (HTTPS only) when `NODE_ENV=production`.
- **Logout signs out every session** of that user, on all devices, by incrementing `users.token_version`. Every request checks it, so revoked sessions stop working at once.
- **CSRF protection:** every `POST`, `PUT`, `PATCH` and `DELETE` under `/api` must send an `Origin` header exactly equal to `APP_ORIGIN` (default `http://localhost:5173`); otherwise the response is `403` `"Request origin not allowed"`. Browsers add this header themselves. **Non-browser clients such as curl must send it explicitly.** `GET` requests are not checked.

**Environment:** the server needs `DATABASE_URL` and `JWT_SECRET` in `server/.env` (see [step 2](#2-create-serverenv-and-serverenvtest)). `APP_ORIGIN` is optional in development and required when `NODE_ENV=production`. Start the server with `cd server && npm run dev`.

**Trying it with curl** (port 5050; use a throwaway email and password). `-c` saves the cookie to a file and `-b` sends it back:

```bash
curl -i -c /tmp/snapurl-session.jar -H 'Origin: http://localhost:5173' -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.com","password":"a-throwaway-password"}' \
  http://localhost:5050/api/auth/register
```

```bash
curl -i -b /tmp/snapurl-session.jar http://localhost:5050/api/auth/me
```

```bash
curl -i -b /tmp/snapurl-session.jar -c /tmp/snapurl-session.jar -H 'Origin: http://localhost:5173' -X POST http://localhost:5050/api/auth/logout
```

Log in later with the same body at `/api/auth/login`. The jar lives in `/tmp`, outside the repository, so it can never be committed; to try a second session (for example, to see logout revoke it too), log in with `-c /tmp/snapurl-session-2.jar`. Delete the jar files afterwards, because they contain session tokens.

## Links and redirects

Logged-in users create and manage short links under `/api/links`. Every route needs the session cookie (otherwise `401`), and `POST`, `PATCH` and `DELETE` need the `Origin` header described in [Authentication](#authentication) (otherwise `403`).

| Endpoint | Request | Success | Expected failures |
|---|---|---|---|
| `POST /api/links` | `{ "url", "alias"?, "expiresAt"? }` | `201` with the link | `400` invalid body, `409` `"This alias is already taken"`, `429` too many creations |
| `GET /api/links` | query `limit`? (1–100, default 20), `cursor`? | `200` `{ "links", "nextCursor" }` | `400` invalid query or cursor |
| `GET /api/links/:id` | none | `200` with the link | `404` `"Link not found"` |
| `PATCH /api/links/:id` | `{ "url"?, "expiresAt"?, "profileTitle"? }`, at least one | `200` with the updated link | `400` invalid body, `404` `"Link not found"`, `409` profile already shows 50 links, `429` too many title changes |
| `DELETE /api/links/:id` | none | `204` | `404` `"Link not found"` |

- **A link** is `{ "id", "code", "shortUrl", "originalUrl", "expiresAt", "profileTitle", "createdAt" }`. `shortUrl` is `PUBLIC_BASE_URL` followed by `/` and the code. `expiresAt` is an ISO time, or `null` when the link never expires. `profileTitle` is the link's title on the owner's [public profile](#public-link-profiles), or `null` when it isn't shown there.
- **Expiry:** `expiresAt` must be an ISO 8601 time with `Z` or an explicit offset (for example `2030-01-01T09:00:00Z` or `2030-01-01T10:00:00+01:00`) and must be in the future; a time without an offset is rejected. `PATCH` can set, extend or shorten it, and `"expiresAt": null` removes it. An expired link still appears in the list and can be extended.
- **Destination URL:** an absolute `http://` or `https://` URL of at most 2048 characters, without spaces or control characters, and not on SnapURL's own hostname (that would redirect to another short link or loop). It is stored exactly as submitted, after trimming.
- **Codes:** without an alias, the server generates a random 7-character code of lowercase letters and digits. An alias is 3 to 32 characters of letters, digits and hyphens, cannot start or end with a hyphen, is stored lowercase, and cannot be a reserved word (`api`, `login`, `dashboard` and others listed in `server/src/routes/reserved-paths.ts`). The code never changes: `PATCH` accepts only `url`, `expiresAt` and `profileTitle`. Unknown fields are rejected.
- **Ownership:** users only see and change their own links. A malformed id, a missing link and another user's link all return the same `404`.
- **Listing** returns the newest links first. When `nextCursor` is not `null`, pass it as `cursor` to get the next page; treat it as an opaque value.
- **Creation limit:** `LINK_CREATE_LIMIT_PER_MINUTE` (default 30) per user per minute, counted before the body is validated. Over the limit the response is `429` with a `Retry-After` header. Like the auth limits, counts live in the server's memory.
- **Deleting a link** also deletes its recorded clicks, and **frees its code**: anyone can then create a link with the same alias, and the old short URL then leads to the new link's destination.

### The redirect

`GET /:code` at the site root (for example `http://localhost:5050/my-alias`) looks the code up in any letter case and answers `302 Found` with the destination in `Location`. It uses `302` rather than `301` (which is cacheable by default, and browsers often keep it for a long time) and sends no `Cache-Control`, `Expires` or `ETag` header, so the redirect is not cacheable by default and clients normally ask the server again on each visit. The server reads PostgreSQL on every request and has no cache of its own, so an edit or delete applies to the next request that reaches it.

- A valid code with no link: `404` `{"error":"Short link not found"}`.
- Reserved words and malformed codes are not looked up; they fall through to the normal `404`, so a short link can never hide an application route.
- An expired link (its `expiresAt` is now or earlier, checked on every visit): `410` `{"error":"Short link has expired"}` with `Cache-Control: no-store`, so a browser asks again once the link is extended. No click is recorded.
- `HEAD` requests get the same response as `GET`.

### Click recording

Each `GET` redirect records one click: the time, the `User-Agent` (cut to 512 characters) and the referrer's origin only (for example `https://news.example`). **No IP address is stored.** `HEAD` requests, prefetches, requests with a missing or empty `User-Agent`, and bots (including plain curl, whose `User-Agent` is `curl/<version>`) still get the redirect but are not counted.

The redirect never waits for the database: clicks go into a bounded in-memory buffer that writes them in batches in the background, so a click appears in `clicks` shortly after the redirect. On shutdown the server writes what it can within `SHUTDOWN_TIMEOUT_MS`. Counts are best-effort: clicks can be dropped when the buffer is full, after repeated write failures, when the link was deleted first, at the shutdown deadline, or in a crash. [docs/analytics-policy.md](docs/analytics-policy.md) describes exactly what is stored and when clicks can be lost.

**Trying it with curl** (after registering as in [Authentication](#authentication), with the same cookie jar). A browser `User-Agent` is set so the visit looks like a real click:

```bash
curl -i -b /tmp/snapurl-session.jar -H 'Origin: http://localhost:5173' -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/","alias":"my-demo"}' \
  http://localhost:5050/api/links
```

```bash
curl -i -A 'Mozilla/5.0' http://localhost:5050/my-demo
```

## Analytics

Logged-in users can read click reports for one link or for their whole account. Both endpoints need the session cookie. They are `GET` requests, so no `Origin` header is needed.

| Endpoint | Report | Extra field |
|---|---|---|
| `GET /api/analytics` | All of your links | `topLinks`: up to 10 `{ "id", "code", "originalUrl", "clicks" }`, most clicks in the period first |
| `GET /api/analytics/links/:id` | One link | `link`: the link, as in [Links and redirects](#links-and-redirects) |

| Parameter | Values | Default |
|---|---|---|
| `timeZone` | `UTC`, or an IANA name such as `Asia/Kolkata`. Abbreviations (`IST`) and offsets (`+05:30`) are refused | required |
| `days` | a whole number from 1 to 365 | `30` |
| `interval` | `day`, `week` (starting Monday) or `month` | `day` |

Both return `200` with these fields:

- **`range`:** `{ "timeZone", "from", "to", "interval" }`. The period is the last `days` calendar days in `timeZone`, including today.
- **`totals`:** `{ "inRange", "allTime" }`.
- **`series`:** `[{ "date", "clicks" }]`, including periods with 0 clicks. `date` is the first day of the week or month, so the first one can be earlier than `from`. The first and last entries can cover only part of a week or month.
- **`referrers`:** the top 10 `[{ "referrer", "clicks" }]`. `null` means direct or unknown. **`otherReferrerClicks`** counts the rest.
- **`devices`** and **`browsers`:** `[{ "name", "clicks" }]`, estimated from the `User-Agent`.

Referrers (with `otherReferrerClicks`), devices and browsers each add up to `totals.inRange`. What the numbers mean, and their limits, is in [docs/analytics-policy.md](docs/analytics-policy.md#what-reports-show).

| Status | When |
|---|---|
| `400` `"Invalid query parameters"` | A parameter is missing, invalid or repeated; `issues` says which |
| `401` `"Authentication required"` | No valid session |
| `404` `"Link not found"` | The id is malformed, the link doesn't exist, or it belongs to someone else |
| `429` | More than 60 report requests per user per minute, over both endpoints; see `Retry-After` |
| `503` `"Server is busy, please try again"` | 2 reports are running and 20 are waiting, across all users; `Retry-After: 5` |

Responses are sent with `Cache-Control: no-store`. A click appears in reports once the buffer has written it, shortly after the redirect.

**Trying it with curl** (logged in, after visiting the `my-demo` link from [Click recording](#click-recording)):

```bash
curl -i -b /tmp/snapurl-session.jar 'http://localhost:5050/api/analytics?timeZone=Asia/Kolkata&days=7'
```

For one link, replace `<link-id>` with the `id` returned when you created it:

```bash
curl -i -b /tmp/snapurl-session.jar 'http://localhost:5050/api/analytics/links/<link-id>?timeZone=Asia/Kolkata&days=7&interval=week'
```

## Page analysis (AI)

A link's owner can ask for a short AI description of the page the link points to: a summary, a category and up to 5 topics.

> **Turned off for now.** Without `GEMINI_API_KEY`, the web app shows "AI analysis is not available." and the server makes no Gemini calls. Leave the key unset: it is not yet clear that Google's terms allow this product, so real calls are on hold. The feature has been tested with simulated Gemini responses only.

Both endpoints need the session cookie, and `POST` also needs the `Origin` header described in [Authentication](#authentication) (otherwise `403`).

| Endpoint | Request | Success | Expected failures |
|---|---|---|---|
| `GET /api/links/:id/analysis` | none | `200` `{ "enabled", "analysis" }` | `404` `"Link not found"` |
| `POST /api/links/:id/analysis` | no body, or `{}` | `202` with the same fields | `400` invalid body, `404` `"Link not found"`, `429` over a limit, `503` `"Analysis is not available right now"` |

- **`enabled`** is `false` when AI is turned off. **`analysis`** is `null` until the owner has asked for one.
- **`analysis.job`** is the latest request: `{ "status", "errorCode", "requestedAt", "url", "isCurrent" }`. `status` is `queued`, `running`, `succeeded` or `failed`.
- **`analysis.result`** is the latest successful result, or `null`: `{ "summary", "category", "topics", "analysedAt", "url", "isCurrent" }`. A later failure doesn't remove it.
- **`isCurrent`** is `false` when the link's destination has changed since.
- **Error codes:** `page_unreachable`, `page_refused`, `page_unsupported`, `content_blocked`, `ai_unavailable`, `daily_limit` and `interrupted`.
- **Limits:** 5 `POST` requests per user per minute, and `AI_DAILY_LIMIT_PER_USER` accepted requests per UTC day. Both answer `429` with `Retry-After`. Asking again while a job is queued or running returns that job and doesn't use the daily limit.
- **`503`** means AI is turned off, the app's daily limit is reached, or too many jobs are waiting.

**How it works:** `POST` only saves a job in PostgreSQL. A background worker in the same server process fetches the page, extracts its text, sends the text to Gemini and saves the checked result. Creating links and following them never wait for it.

**Safety:** the server only fetches pages from public IP addresses, checks every redirect again, and limits time and size. Page text and AI output are treated as untrusted, and the web app shows results as plain text.

## Public link profiles

A user can publish a page at `/u/:username` with a display name, a short bio and the links they choose.

> **Not ready for unrestricted public use.** Anyone can register without confirming an email address, and a profile puts user-written text and links under the site's name. See [Required before public launch](#required-before-public-launch).

| Endpoint | Who | Request | Success | Expected failures |
|---|---|---|---|---|
| `GET /api/profile` | Owner | none | `200` `{ "userId", "profile", "profileUrl", "links" }` | `401` |
| `PUT /api/profile` | Owner | `{ "username", "displayName", "bio", "isPublic", "basedOn" }`, all required | `200` with the same fields | `400` invalid body, `401`, `403` wrong `Origin`, `409` username taken or too many usernames, `412` profile changed since it was loaded, `429` |
| `GET /api/profiles/:username` | Anyone | none | `200` `{ "username", "displayName", "bio", "links" }` | `404` `"Profile not found"`, `429` |

- **Private by default.** A profile is visible only after its owner makes it public, and a link only after its owner gives it a title (`profileTitle`). Setting the title to `null` hides the link again; the short link keeps working.
- **`links`** holds `{ "title", "shortUrl", "destination" }`, newest first. `destination` is the host the link leads to (with an unusual port), never the full URL. Expired links are left out. A profile can have at most 50 titled links, expired ones included.
- **The same `404`** answers for a private, unknown, old or malformed username. The public endpoint ignores cookies and never returns an email address, a user id, old usernames or analytics.
- **Usernames** have 3 to 32 lowercase letters, digits and hyphens. Any letter case works in the address. After a change the old address stops working, with no redirect, and the old name stays reserved for its owner. A user can hold at most 4 names, the current one included.
- **Text:** a display name has at most 50 characters, a bio 300 and a link title 80. Control characters and characters that change the text direction are refused; only a bio may contain line breaks. The web app shows everything as plain text.
- **`basedOn`** is the `{ "userId", "profile" }` the form was loaded from. If the account or the profile differs by now, the save is refused with `412`, so an old tab can't undo a newer change.
- **Limits per minute:** 60 public views per address, 10 saves and 30 title changes per user. Counts live in the server's memory.
- **Search engines** are asked not to list profiles (`noindex`). That is a request, not access control.

### Required before public launch

Profiles must not be opened to unrestricted public use until all of these exist. None of them does yet:

1. A way for visitors to report a profile, and someone who reads the reports.
2. A takedown that the owner can't undo. Making a profile private is not enough, because its owner can publish it again.
3. Published rules for acceptable content.
4. A correct Express `trust proxy` setting, and a decision about the view limiter's capacity. Behind a hosting proxy, all visitors would otherwise share one limit of 60 views per minute.

## Available scripts

**`server/`**

| Command | Description |
|---|---|
| `npm run dev` | Run the TypeScript source with `tsx`, restarting on changes |
| `npm run build` | Compile to JavaScript in `dist/` |
| `npm start` | Run the compiled build |
| `npm run typecheck` | Type-check without emitting files (source, tests and config files) |
| `npm test` | Run the unit tests, then the integration tests (needs PostgreSQL and `.env.test`) |
| `npm run test:unit` | Run the unit tests only (no database needed) |
| `npm run test:integration` | Run the integration tests against `snapurl_test` only |
| `npm run db:generate` | Regenerate the Prisma client after changing `schema.prisma` |
| `npm run db:migrate` | Create and apply migrations on the development database (`.env`) |
| `npm run db:migrate:test` | Apply existing migrations to the test database (`.env.test`) |
| `npm run db:studio` | Open Prisma Studio, a visual browser for the development database |
| `npm run seed:analytics` | Add a sample account with 8 links and about 5,000 clicks to the development database; needs `DEMO_PASSWORD` in `.env` |
| `npm run bench:analytics:seed` | Add the same sample account with 1,000,000 clicks to `snapurl_bench` (`.env.bench`) |
| `npm run bench:analytics -- <time\|load>` | Measure report speed against a server running on `snapurl_bench`; see [docs/benchmarks.md](docs/benchmarks.md) |

**Integration test safety.** Integration tests empty all the application's tables (users, profiles, links, clicks and AI data) before every test, so they only ever run against `snapurl_test`:

- the test database URL comes only from `server/.env.test`, never from your shell;
- the run stops before connecting if `.env.test` is missing, does not set `NODE_ENV=test`, names a database other than exactly `snapurl_test`, or points at the same database as `.env`;
- before applying migrations and before every table reset, the tests check that `NODE_ENV` is `test`, that the URL names `snapurl_test`, and that the live connection reports `snapurl_test`.

Before each run, the integration setup applies any pending migrations to `snapurl_test`.

**`client/`**

| Command | Description |
|---|---|
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check and build for production into `dist/` |
| `npm run typecheck` | Type-check without emitting files |
| `npm run lint` | Run Oxlint |
| `npm test` | Run the Vitest tests once; no server or database needed |
| `npm run preview` | Serve the production build locally |

## Implementation status

### Implemented (Milestone 0: project foundation)

- Express 5 + TypeScript backend with strict type checking.
- `GET /api/health` endpoint.
- JSON 404 responses for unknown routes and a central error handler that does not leak internal details on server errors.
- JSON body parsing with a 100 KB size limit; malformed JSON returns `400`.
- Clear startup failure (non-zero exit) when the port is already in use or `PORT` is invalid.
- Backend tests: health check, unknown route and malformed JSON (Vitest + Supertest).
- React 19 + Vite + TypeScript frontend styled with Tailwind CSS v4.
- Vite dev proxy from the frontend to the backend, with a live API status indicator on the landing page.

### Implemented (Milestone 1: database foundation)

- PostgreSQL 18 with Prisma 7, using the `pg` driver adapter. One Prisma client is created at startup and passed into the app, so tests can supply a fake or a test-database client.
- Database tables, created by the initial migration:

  | Table | Columns | Rules |
  |---|---|---|
  | `users` | `id`, `email`, `password_hash`, `name`, `created_at`, `updated_at` | UUID primary key; email unique and lowercase (CHECK) |
  | `links` | `id`, `user_id`, `short_code`, `original_url`, `created_at`, `updated_at` | Every link has an owner (foreign key to `users`, deleted with the user); short code unique and lowercase (CHECK); indexed by owner |
  | `clicks` | `id`, `link_id`, `clicked_at`, `referrer`, `user_agent`, `country` | Foreign key to `links`, deleted with the link; country is two uppercase letters or not set (CHECK); indexed by link and time. No IP addresses are stored |

- Environment variables (`NODE_ENV`, `PORT`, `DATABASE_URL`) validated with Zod at startup, with error messages that never include values.
- Separate development and test databases, with env-file selection that ignores shell variables.
- `GET /api/health/db` database health check (`200` or `503`).
- Graceful shutdown: on Ctrl+C or `SIGTERM` the server stops accepting connections, lets in-flight requests finish, then disconnects from the database.
- Unit tests that need no database, and guarded integration tests against `snapurl_test` covering the schema's constraints, cascades and the database health check.

### Implemented (Milestone 2: authentication)

- Registration, login, logout and current-user endpoints, described in [Authentication](#authentication).
- Passwords hashed with scrypt; logins with an unknown email still run one password check, which removes the obvious timing difference.
- Session tokens (JWT, HS256) in an `HttpOnly` cookie, revocable through `users.token_version`.
- `JWT_SECRET` and `APP_ORIGIN` validated at startup.
- Exact-`Origin` CSRF guard on unsafe `/api` requests.
- In-memory rate limits on registration and login (per client address, and per email for login).
- Unit tests, and integration tests against `snapurl_test` for the auth service and endpoints.

### Implemented (Milestone 3: links, redirects and click recording, required scope)

- Link creation with random codes or custom aliases, owner-only listing with cursor pagination, viewing, changing the destination, and deleting, described in [Links and redirects](#links-and-redirects).
- A per-user rate limit on link creation.
- The public `GET /:code` redirect, read from PostgreSQL on every visit, with reserved paths kept in one list shared by the route registry and the alias rules.
- Click recording through a bounded in-memory buffer with batched background writes, retries, and counted drops; HEAD requests are never counted; no IP addresses are stored ([docs/analytics-policy.md](docs/analytics-policy.md)).
- Click ids are UUIDv7, from a small built-in generator.
- Shutdown bounded by one deadline (`SHUTDOWN_TIMEOUT_MS`): finish requests, write buffered clicks, then disconnect from the database. A second Ctrl+C is ignored.
- A migration adding `links.expires_at`, an index for listing a user's newest links, and millisecond precision for `links.created_at`.
- Unit tests, and integration tests against `snapurl_test` for the links endpoints, the redirect and click recording.

### Implemented (Milestone 3 follow-ups)

- Link expiry: an optional `expiresAt` on create and `PATCH`; an expired link answers `410 Gone` and is not counted.
- Click filtering: prefetch requests, a missing or empty `User-Agent`, and recognized bots (including plain curl) are redirected but not counted.
- A PostgreSQL-only redirect benchmark, with results in [docs/benchmarks.md](docs/benchmarks.md). Based on it, no redirect cache was added.

### Implemented (Milestone 4A: analytics API)

- Click reports for one link or the whole account, described in [Analytics](#analytics): totals, clicks over time in the viewer's time zone, referrers, devices, browsers and top links.
- A small built-in device and browser classifier. Raw `User-Agent` values are never returned.
- Reports read the `clicks` table directly, with no cache or totals table. At most 2 run at once.
- A covering index on `clicks`, a larger click buffer and faster batch inserts.
- Performance results in [docs/benchmarks.md](docs/benchmarks.md). One target was missed and accepted as an exception: a small link over 365 days took a median of 72 ms, against a target of under 50 ms.

### Implemented (Milestone 4B: web app)

- Registration, login and logout, with logged-in pages protected in the browser as well as on the server.
- My Links: create a link, copy it, and page through existing links.
- Analytics for the whole account and for one link: clicks over time, referrers, devices and browsers, with a choice of period and grouping.
- Keyboard and screen-reader support: a skip link, focus that moves to the page heading, visible focus outlines and announced errors.
- Checked in Chrome on a Mac. Safari and physical phones have not been tested. The accepted limitations are listed in [STATE.md](STATE.md).

### Implemented, turned off (Milestone 5: AI link analysis)

- Page analysis on request, described in [Page analysis (AI)](#page-analysis-ai), with its section on the link page.
- A page fetcher that refuses private and special-purpose addresses, and a streaming HTML text extractor (`htmlparser2`).
- A job queue in PostgreSQL with retries, crash recovery and daily limits; no extra service is needed.
- A migration adding `link_analyses` (one job and its latest result per link) and `ai_usage_counters` (daily use).
- Unit, integration and client tests with simulated pages and Gemini responses. The web app was also checked in Chrome against the real backend with AI turned off.
- **Not done:** any real Gemini call. What is still unverified is listed in [STATE.md](STATE.md).

### Implemented, not ready for public launch (Milestone 6: public link profiles)

- A profile editor, controls on My Links for choosing and naming published links, and the public page, described in [Public link profiles](#public-link-profiles).
- A migration adding the `profiles` table and `links.profile_title`.
- Unit, integration and client tests. The public API had an independent security review.
- The profile editor was checked in Chrome and with VoiceOver against the real backend. The My Links controls and the public page were checked in Chrome with simulated API responses only.
- **Not done:** the safeguards under [Required before public launch](#required-before-public-launch).
- **Not tested:** the My Links controls and the public page against the real server or with VoiceOver. These gaps were accepted and are listed in [STATE.md](STATE.md).

### Planned milestones

This doesn't exist yet.

7. **Deployment:** Vercel and Railway (subject to verification).

Other ideas from earlier planning, such as QR code generation and geo-location tracking, are not yet scheduled.
