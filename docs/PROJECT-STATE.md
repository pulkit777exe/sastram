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
- **Three migrations are unapplied** (apply in this order, before deploying the code that needs them): `20261210123000_add_search_public_provenance` → `20261214162356_fix_schema_drift_indexes_and_activity_check` → `20261214180000_add_outbox_events`. The outbox migration must land **before** any deploy containing the thread-creation outbox transaction (`modules/threads/write.ts`) or thread creation breaks.
- Phases 2–3 shipped (2026-12-14; details in `docs/DOC-MISMATCHES.md`): honest search totals/candidate cap (COUNT SQL not yet DB-verified), `fieldErrors` envelope on the main forms, quota refunds on `@sai` enqueue failure, `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION` prod-inline flag + explicit `check:prod` QStash decision, OpenAI strict structured output, logger Error serialization, transactional outbox for thread creation only (message path still direct), `jsx-a11y` lint at error + axe e2e checks (not yet CI-executed).

## Known blocked/owner-owned areas
- Real abuse-contact env values, real abuse-simulation evidence, counsel/legal review, and production/staging migration apply are operator/owner/counsel responsibilities.
- Operator next steps: apply the three migrations in order before deploy, let the embedding backfill run (`gemini-embedding-001`), verify search COUNT totals on a staging/disposable DB, and run the first CI e2e job (axe checks execute for the first time there).
- Open decisions: message-path outbox billing point, Vitest pilot (AGENTS amendment + CI runtime decision; spike not adopted), toast-forms sweep to inline/`fieldErrors` errors, color-contrast design-token audit.
- Do not record fake evidence or legal guarantees.
