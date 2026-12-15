<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Sastram Agent Guide

## What this repo is

Sastram is a community-verified AI answer engine (Next.js 16, React 19, TypeScript, Bun, Prisma + Postgres/pgvector, Better Auth, Upstash Redis/QStash, Sentry).

## Read first (canonical)

- `README.md` — setup and quick commands
- `ROADMAP.md` — shipped/next/gated work
- `shared/ARCHITECTURE.md` — architecture, data model, routes, jobs
- `UBIQUITOUS_LANGUAGE.md` — domain vocabulary
- `docs/PROJECT-STATE.md` — current-state entry point for humans/agents
- `docs/DOC-MISMATCHES.md` — doc-vs-code mismatch log (do not hide mismatches)
- `docs/MIGRATION-RUNBOOK.md` — migration safety/apply status
- `docs/DEPLOYMENT.md` — release/probes/crons/rollback

## Working rules

- Use Bun (`bun`/`bun run ...`), not npm/yarn/pnpm.
- Prefer small, reviewable changes; keep docs truthful when behavior changes.
- Do not claim security/legal/compliance guarantees. No fake evidence.
- Free-tier constraints apply unless explicitly changed by owner: no paid services/captcha/Turnstile/payments.
- Investigate unfamiliar files before deleting/overwriting; do not revert user work.

## Verification gates

Run the smallest relevant gate first, then broader gates before claiming done:

- `bun typecheck`
- `bun run lint`
- `bun run test` (Vitest suite; use `bun run test`, not `bun test`)
- `bun run build`
- `bun run audit:gate` (when relevant)
- `bun run check:docs` (canonical harness docs present/not ignored)
- `bun run check:prod` (release/prod-config readiness check; CI supplies prod-like env; no dotenv auto-load — use `LOAD_DOTENV=1` to opt in locally)
- `bun run test:e2e` (Playwright; needs a working DB/env/app and seeded test data — CI e2e job is the reference setup)

Local convenience only (not CI-equivalent): `bun run verify:fast` (check:docs+typecheck+lint) and `bun run verify` (check:docs+typecheck+lint+build+test). They skip secrets scan, audit, DB deploy+extensions, prod-readiness, Docker boot smoke, and e2e, and assume local env/prereqs where applicable. CI is the source of truth.

## Database / migrations (safety critical)

- No schema/migration changes for feature work unless necessary.
- Migrations must be forward-only and idempotent.
- Never edit applied migrations.
- Apply with `bun run db:deploy` (or documented data-api path) only against the intended env; never reset/wipe a non-disposable DB.
- Check `docs/MIGRATION-RUNBOOK.md` before applying.

## Code map (high level)

- `app/` — Next.js routes (public/protected/api)
- `components/` — UI components
- `modules/` — domain modules/actions/services
- `lib/` — shared services/config/utils
- `prisma/` — schema, migrations, seed
- `test/` — Vitest tests (`vitest.config.mts`); `test/e2e/` — Playwright
- `scripts/` — operational/dev scripts

## Change discipline

- For UI changes: consider mobile + keyboard/a11y + inline error states (not toast-only). Run Playwright e2e when the flow/env allows.
- For server actions/APIs: validate inputs, preserve auth/rate-limit/abuse controls, return safe errors.
- For docs: update canonical docs or log mismatch in `docs/DOC-MISMATCHES.md`.
- For migrations/jobs/infra: follow runbooks; coordinate env/operator-owned steps; never fake apply/verification evidence.
