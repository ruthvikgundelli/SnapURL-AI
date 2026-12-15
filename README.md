# SnapURL-AI

SnapURL-AI is a full-stack URL shortening and link intelligence platform. The goal is a production-quality application where users can create short links, see how those links are used, and get AI-generated insight into the pages they point to.

> **Status:** early development. Only the project foundation (Milestone 0) exists today. See [Implementation status](#implementation-status) for what works now and what is planned.

## Technology stack

| Area | Technology | Status |
|---|---|---|
| Frontend | React 19, Vite 8, TypeScript, Tailwind CSS v4 | In use |
| Backend | Node.js, Express 5, TypeScript | In use |
| Testing | Vitest, Supertest | In use (backend) |
| Linting | Oxlint | In use (frontend) |
| Database | PostgreSQL with Prisma 7 | Planned |
| Validation | Zod | Planned |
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
│   ├── src/
│   │   ├── app.ts          Builds the Express app (routes, 404 and error handling)
│   │   ├── app.test.ts     API tests (Vitest + Supertest)
│   │   └── index.ts        Starts the HTTP server
│   └── .env.example        Server environment variable template
├── CLAUDE.md               Project rules and engineering guidelines
└── .env.example            Full list of environment variables planned for the project
```

The `client/` and `server/` folders are separate npm projects, each with its own `package.json` and dependencies. The empty `frontend/` and `backend/` folders are placeholders from the initial repository setup and are not used by the current application.

## Prerequisites

- **Node.js 22.12 or newer** (developed on Node 26). Vitest and Vite require at least this version, and the server scripts use Node's built-in `--env-file-if-exists` flag.
- **npm** (ships with Node.js).
- **Git**.

PostgreSQL is not needed yet; it will be required from Milestone 1 onward.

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

### Environment variables (optional for now)

The server runs without a `.env` file and defaults to port `5050`. To override settings, copy the template and edit it:

```bash
cd server
cp .env.example .env
```

`.env` files are ignored by Git. Never commit real secrets.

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

The health check returns `200 OK` with `{"status":"ok"}`. The landing page shows **API online** when it can reach this endpoint and **API unreachable** when it cannot.

In development, Vite forwards every request starting with `/api` to the backend on port 5050, so the browser only talks to one origin and no CORS configuration is needed.

> **macOS note:** the backend uses port 5050 rather than 5000 because macOS AirPlay Receiver occupies port 5000. If 5050 is taken, the server exits with a clear error; set a different `PORT` in `server/.env` and update the proxy target in `client/vite.config.ts` to match.

## Available scripts

**`server/`**

| Command | Description |
|---|---|
| `npm run dev` | Run the TypeScript source with `tsx`, restarting on changes |
| `npm run build` | Compile to JavaScript in `dist/` |
| `npm start` | Run the compiled build |
| `npm run typecheck` | Type-check without emitting files |
| `npm test` | Run the test suite once |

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

### Planned milestones

None of the following features exist yet.

1. **Database:** PostgreSQL and Prisma 7 schema for users, links and clicks.
2. **Authentication:** registration and login with hashed passwords, JWT in httpOnly cookies and Zod validation.
3. **Links:** create and manage short URLs, fast redirects and click tracking.
4. **Analytics:** click statistics and charts with Recharts.
5. **AI link analysis:** asynchronous analysis of destination pages with Google Gemini. Redirects never depend on the AI service.
6. **Public link profiles.**
7. **Deployment:** Vercel and Railway (subject to verification).

Other ideas from earlier planning, such as QR code generation and geo-location tracking, are not yet scheduled.
