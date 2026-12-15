# Coding Style & Size Constraints
- **Minimal diffs only:** Make the smallest possible change to solve the task. Never rewrite entire files or refactor untouched code.
- **Size guidance:** In new production modules, aim for functions under about 25 lines and files under about 150 lines. Exceed them when splitting would make the code harder to understand, and never split a coherent module just to meet a line count. Tests, configuration and generated files are exempt. Existing code is not refactored to meet these numbers.
- **No over-engineering (YAGNI):** Do not add unrequested abstractions, helper classes, custom error wrappers, or speculative features.
- **Ask before creating files:** Never create new files unless explicitly instructed.

# SnapURL-AI

## Project Overview

SnapURL-AI is a full-stack URL shortening and link intelligence platform.

It allows users to:

- Create and manage short URLs.
- Track link clicks and view analytics.
- Analyse destination pages using Google Gemini.
- View public link profiles.

The goal is to build a production-quality, portfolio-worthy application that can be confidently explained in technical interviews.

## Technology Stack

- Frontend: React, Vite, TypeScript, Tailwind CSS
- Backend: Node.js, Express, TypeScript
- Database: PostgreSQL
- ORM: Prisma 7
- Validation: Zod
- Authentication: JWT in httpOnly cookies
- AI: Google Gemini API
- Charts: Recharts
- Testing: Vitest and Supertest
- Deployment: Vercel and Railway (subject to verification)

## Architecture Rules

- Use a modular monolith. Do not introduce microservices.
- Keep frontend and backend separated into `client/` and `server/`.
- Keep business logic in backend services.
- Validate incoming requests using Zod.
- Use Prisma for normal database operations.
- Keep Gemini API keys exclusively on the backend.
- Never make redirects depend on AI services.
- Process AI analysis asynchronously.
- Never store passwords in plain text.
- Protect user-owned resources with authorization checks.

## Development Rules

1. Work on one milestone at a time.
2. Plan before implementing.
3. Explain unfamiliar concepts briefly before introducing them.
4. Inspect existing files before modifying them.
5. Never delete or overwrite existing project files without approval.
6. Never run destructive Git commands without explicit approval.
7. Avoid unnecessary dependencies and abstractions.
8. Do not generate the entire application in one operation.
9. Use small, logical commits with Conventional Commit messages.
10. Never invent test results or claim unverified functionality works.

## Git Workflow

- Use Conventional Commit messages (e.g. `feat:`, `fix:`, `docs:`, `chore:`, `test:`).
- Do not add a `Co-Authored-By` trailer to commit messages.
- Stage only files the developer has explicitly approved, by path. Never use `git add -A` or `git add .`.
- Before every commit, show the staged file list and the complete staged diff.
- Wait for the developer's explicit approval before committing.
- Never push without the developer's explicit approval.
- Never reset, force-push, rebase away, or otherwise rewrite or delete existing Git history.

## Code Quality

- Prefer readable, maintainable TypeScript.
- Avoid unnecessary complexity.
- Reuse existing helpers, components, and patterns in the codebase before writing new code.
- Never add a dependency for something a few lines of code or the standard library can do.
- Mark any known shortcut with a comment in the form `// shortcut: <the limit>, <when to upgrade>`.
- Handle errors explicitly.
- Validate user input.
- Keep secrets in environment variables.
- Keep `.env` files out of Git.
- Maintain `.env.example` with placeholder values.
- Test important functionality and edge cases.

## Definition of Done

A feature is complete only when:

1. Its implementation is finished.
2. TypeScript checks pass.
3. Relevant tests pass.
4. The feature has been manually tested.
5. Security and edge cases have been considered.
6. Its behavior is documented where necessary.
7. Changes are reviewed before merging.

## AI Collaboration

Act as a senior engineer guiding a student developer.

- Explain important architectural decisions.
- Do not assume the developer knows every technology.
- Prefer small implementation steps.
- State which files will be created or modified.
- Explain terminal commands before executing unfamiliar or consequential commands.
- Ask before making destructive changes.
- Do not silently change the approved architecture.

The developer wants to understand the code, not merely receive generated files.
