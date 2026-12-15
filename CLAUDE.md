# Sastram

Canonical agent/coding-harness guide: [`AGENTS.md`](./AGENTS.md). Follow it for working rules, verification gates, and change discipline.

## Canonical docs

- [`README.md`](./README.md) — setup and quick commands
- [`ROADMAP.md`](./ROADMAP.md) — shipped/next/gated work
- [`shared/ARCHITECTURE.md`](./shared/ARCHITECTURE.md) — architecture, data model, routes, jobs
- [`UBIQUITOUS_LANGUAGE.md`](./UBIQUITOUS_LANGUAGE.md) — domain vocabulary
- [`docs/DOC-MISMATCHES.md`](./docs/DOC-MISMATCHES.md) — doc-vs-code mismatch log
- [`docs/MIGRATION-RUNBOOK.md`](./docs/MIGRATION-RUNBOOK.md) — migration safety/apply status
- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) — release/probes/crons/rollback
- [`docs/PROJECT-STATE.md`](./docs/PROJECT-STATE.md) — current-state entry point for humans/agents
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — contribution workflow

For current commands, conventions, and module/layout details, use `AGENTS.md` and the canonical docs above (do not treat this file as a second source of truth).
<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
