# Project State

This file is a lightweight entry point for humans/agents. Canonical detail lives in the linked docs; if this file conflicts with code or canonical docs, prefer code + `docs/DOC-MISMATCHES.md`.

## Canonical sources
- Product/status: [`../ROADMAP.md`](../ROADMAP.md)
- Architecture: [`../shared/ARCHITECTURE.md`](../shared/ARCHITECTURE.md)
- Domain terms: [`../UBIQUITOUS_LANGUAGE.md`](../UBIQUITOUS_LANGUAGE.md)
- Doc-vs-code log: [`./DOC-MISMATCHES.md`](./DOC-MISMATCHES.md)
- Migration safety/status: [`./MIGRATION-RUNBOOK.md`](./MIGRATION-RUNBOOK.md)
- Deployment: [`./DEPLOYMENT.md`](./DEPLOYMENT.md)

## Current working facts (verify before relying)
- Stack: Next.js 16 + React 19 + TypeScript + Bun + Prisma/Postgres (pgvector) + Better Auth + Upstash + Sentry.
- Package manager/runtime: Bun (`bun install`, `bun run ...`).
- Main gates: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, `bun run audit:gate`, `bun run check:prod` (config/release), `bun run test:e2e`.
- Migrations: forward-only/idempotent; never edit applied migrations; apply only to intended env (see migration runbook).
- Configured Neon dev DB migration apply status is tracked in `docs/MIGRATION-RUNBOOK.md` (do not assume other envs are applied).

## Known blocked/owner-owned areas
- Real abuse-contact env values, real abuse-simulation evidence, counsel/legal review, and production/staging migration apply are operator/owner/counsel responsibilities.
- Do not record fake evidence or legal guarantees.
