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
- Phases 2–3 shipped (2026-12-14; details in `docs/DOC-MISMATCHES.md`): honest search totals/candidate cap (COUNT SQL DB-verification later done on disposable DB in wave-5; staging re-verification still recommended once), `fieldErrors` envelope on the main forms, quota refunds on `@sai` enqueue failure, `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION` prod-inline flag + explicit `check:prod` QStash decision, OpenAI strict structured output, logger Error serialization, transactional outbox for thread creation only at the time (message `@sai` fallback path added in wave-5), `jsx-a11y` lint at error + axe e2e checks (not yet CI-executed).
- Wave-4 shipped (2026-12-15; details in `docs/DOC-MISMATCHES.md` wave-4 section + `CHANGELOG.md`): outbox relay redesign (query-level exhausted exclusion, deferred≠attempt-burn, conditional stamp, 45s deadline, Redis lock), cache-aware session revocation + fail-soft secondary storage, `lib/**` zero `'use server'` (mentions internal split), moderation degraded policy (`classifyToxicity` throws — no 0.7 sentinel; degraded REVIEW fails open past regex; generic blocked copy), producer honesty (503 + quota refunds on dropped enqueue, challenge partial-service rule, write-gated fork/bounty/reactions, atomic supersede state machine, atomic external fork), contrast token darkening (measured ≥4.5:1; axe exclusion remains in specs pending first CI run) + more inline errors, cron budgets/deadlines, embedding pace 100/day (~25 days for a full re-embed), dummy-URL fallback removed, `embeddingModel` indexes now in schema (no new migration), tooling batch (seed guards, husky, gitleaks extend, Dockerfile pins).
- Wave-5 shipped (2026-12-15; details in `docs/DOC-MISMATCHES.md` wave-5 section + `CHANGELOG.md`): message `@sai` outbox **fallback** design (post-time quota/spend in `ai-inline.ts` → `infra-effects` writes `OutboxEvent{generate-ai-inline, top-level messageId + alreadyBilled}` in a small transaction → relay publishes, dedup by `messageId`; moderation-processor + worker unchanged; dev/inline replies wait ≤5 min for relay; residual quota→row crash window documented; worker-billing primary rejected with evidence, primary atomic design remains open), Vitest migration shipped (`bun run test` = `vitest run`, serial forks, `vitest.config.mts`; fresh count at reconciliation: 1028 passed | 12 skipped (1040), 135 files; `test:coverage` exists, no thresholds/CI gate yet), RHF pilot for create-thread-dialog only (shared `modules/threads/schemas.ts`), Pino shipped behind the preserved logger facade (JSON lines), toast sweep (recount: 78 error calls / 26 files; transient toggles acceptable), a11y completion (Sheet migration tried and rejected with jsdom evidence; `prefer-tag-over-role` 21 + `no-onchange` 1 warnings remain), Search Design A completion (COUNT totals over identical `where`, window clamp 5000–20000, cache v4; DB-verified on disposable Podman pgvector:pg17 2026-12-15 — staging re-verification still recommended once).

## Known blocked/owner-owned areas

- Real abuse-contact env values, real abuse-simulation evidence, counsel/legal review, and production/staging migration apply are operator/owner/counsel responsibilities.
- Operator next steps: apply the three migrations in order before deploy (the `embeddingModel` schema indexes need no new migration), let the embedding backfill run at the new 100/day pace (`gemini-embedding-001`; full re-embed ~25 days), re-verify search Design A totals once on staging (disposable-DB verification done 2026-12-15), and run the first CI e2e job (axe checks execute for the first time there; remove the `color-contrast` spec exclusion only after a green run).
- Open decisions: primary atomic message-outbox billing design (fallback shipped wave-5), Vitest coverage thresholds/CI gate (migration shipped; `AGENTS.md` amended), RHF adoption beyond create-thread-dialog (optional future), toast-forms sweep to inline/`fieldErrors` errors (78 calls / 26 files remain; transient toggles acceptable), `prefer-tag-over-role`/`no-onchange` lint warnings (21 + 1). Pino is shipped, not open.
- Do not record fake evidence or legal guarantees.
