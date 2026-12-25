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

## Talking to the API

In development, Vite proxies every request starting with `/api` to the Express
server at http://localhost:5050 (see `vite.config.ts`). Start the server with
`npm run dev` inside `server/` before starting the client.
