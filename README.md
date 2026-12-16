# SnapURL-AI

SnapURL-AI is a full-stack URL shortening and link intelligence platform. The goal is a production-quality application where users can create short links, see how those links are used, and get AI-generated insight into the pages they point to.

> **Status:** early development. The project foundation (Milestone 0) and the database foundation (Milestone 1) exist today; no user-facing features yet. See [Implementation status](#implementation-status) for what works now and what is planned.

## Technology stack

| Area | Technology | Status |
|---|---|---|
| Frontend | React 19, Vite 8, TypeScript, Tailwind CSS v4 | In use |
| Backend | Node.js, Express 5, TypeScript | In use |
| Testing | Vitest, Supertest | In use (backend) |
| Linting | Oxlint | In use (frontend) |
| Database | PostgreSQL 18 with Prisma 7 (`@prisma/adapter-pg`) | In use |
| Validation | Zod | In use (environment variables) |
| Authentication | JWT in httpOnly cookies | Planned |
| AI | Google Gemini API (server-side only) | Planned |
| Charts | Recharts | Planned |
| Deployment | Vercel (client) and Railway (server), to be confirmed | Planned |

## Repository structure

```
SnapURL-AI/
├── client/                 React + Vite + TypeScript frontend
│   ├── src/
│   │   ├── App.tsx         Landing page with live API status indicator
│   │   ├── main.tsx        React entry point
│   │   └── index.css       Tailwind CSS entry
│   └── vite.config.ts      Vite config, including the /api dev proxy
├── server/                 Express + TypeScript backend
│   ├── prisma/
│   │   ├── schema.prisma   Data model: users, links, clicks
│   │   └── migrations/     SQL migrations, committed to Git
│   ├── src/
│   │   ├── app.ts          Builds the Express app (mounts /api once, 404 and error handling)
│   │   ├── index.ts        Validates the environment, starts the server, shuts down cleanly
│   │   ├── auth/           Passwords, session tokens and cookies, request schemas, auth service, requireAuth
│   │   ├── config/         Zod environment validation and env-file selection for Prisma
│   │   ├── db/             Prisma client factory
│   │   ├── routes/         API router (CSRF guard, health, /api/auth), reserved paths, route registry
│   │   ├── security/       CSRF (Origin) guard
│   │   └── generated/      Generated Prisma client (not committed; rebuilt on npm install)
│   ├── test/               Test-database safety helpers and integration test setup
│   ├── prisma.config.ts    Prisma CLI configuration
│   ├── vitest.config.ts    Unit test configuration
│   ├── vitest.integration.config.ts  Integration test configuration (snapurl_test only)
│   └── .env.example        Server environment variable template
├── CLAUDE.md               Project rules and engineering guidelines
└── .env.example            Full list of environment variables planned for the project
```

The `client/` and `server/` folders are separate npm projects, each with its own `package.json` and dependencies. The empty `frontend/` and `backend/` folders are placeholders from the initial repository setup and are not used by the current application.

## Prerequisites

- **Node.js 22.12 or newer** (developed on Node 26). Vitest and Vite require at least this version, and the server scripts use Node's built-in `--env-file-if-exists` flag.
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

- The schema has three tables: `users`, `links` and `clicks` (see [Implementation status](#implementation-status)).
- Four CHECK constraints (lowercase emails, non-negative `users.token_version`, lowercase short codes, two-letter uppercase country codes) live only in the migration SQL, because Prisma's schema language cannot express them. Prisma ignores them when comparing schemas, so it never proposes dropping them, but it also cannot tell you if they are missing.
- Before committing a new migration, confirm the schema and the development database agree. This command changes nothing; an empty migration (exit code 0) means no drift:

  ```bash
  cd server
  PRISMA_ENV_FILE=.env npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
  ```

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

**Integration test safety.** Integration tests empty the `users`, `links` and `clicks` tables before every test, so they only ever run against `snapurl_test`:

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

### Planned milestones

None of the following features exist yet.

3. **Links:** create and manage short URLs, fast redirects and click tracking.
4. **Analytics:** click statistics and charts with Recharts.
5. **AI link analysis:** asynchronous analysis of destination pages with Google Gemini. Redirects never depend on the AI service.
6. **Public link profiles.**
7. **Deployment:** Vercel and Railway (subject to verification).

Other ideas from earlier planning, such as QR code generation and geo-location tracking, are not yet scheduled.
