# SnapURL-AI client

React + Vite + TypeScript frontend, styled with Tailwind CSS v4.

Needs Node.js 22.22.2 or later in 22, 24.15 or later in 24, or 26 and newer
(see `engines` in `package.json`).

## Scripts

- `npm run dev` — start the Vite dev server on http://localhost:5173
- `npm run typecheck` — run TypeScript checks without emitting files
- `npm run build` — type-check and build to `dist/`
- `npm run lint` — run Oxlint
- `npm test` — run the Vitest tests once (no server needed)
- `npm run preview` — serve the production build locally

## Pages

Routes are defined in `src/App.tsx`.

| Route | Page | Access |
|---|---|---|
| `/` | Landing page with live API status | Anyone |
| `/login` | Log in | Logged out; otherwise goes to the dashboard |
| `/register` | Create an account | Logged out; otherwise goes to the dashboard |
| `/dashboard` | Analytics for the whole account | Logged in |
| `/links` | My Links: create, copy and list links | Logged in |
| `/links/:id/analytics` | Analytics for one link | Logged in |
| anything else | Page not found | Anyone |

`RequireSession` protects the logged-in pages in the browser. The server still
checks the session and link ownership on every request. The two analytics pages
are downloaded only when opened, because Recharts is large.

## Structure

```
src/
├── main.tsx          React entry point
├── App.tsx           Routes
├── Layout.tsx        Shared page layout and skip link
├── PageHeading.tsx   Page headings that receive focus after navigation
├── Field.tsx         Labelled form field
├── api.ts            Every call to the server
├── form-errors.ts    Form error messages
├── index.css         Tailwind CSS entry
├── test-setup.ts     Setup shared by all tests
├── analytics/        Report, chart, breakdown lists and data loading
├── auth/             Session state, page protection and the login/register form
├── links/            Create-link form and copy button
└── pages/            One component per page
```

## Tests

`npm test` runs Vitest with Testing Library in a simulated browser (jsdom). API
responses are simulated, so no server or database is needed. Test files sit next
to the code they test.

Dates depend on the time zone, so also run the tests in a second one:

```bash
TZ=America/Los_Angeles npm test
```

A page-loading test can occasionally time out when the computer is busy. This
and the other accepted limitations and unverified checks are listed under
"Milestone 4B" in [STATE.md](../STATE.md).

## Talking to the API

In development, Vite proxies every request starting with `/api` to the Express
server at http://localhost:5050 (see `vite.config.ts`). Start the server with
`npm run dev` inside `server/` before starting the client.
