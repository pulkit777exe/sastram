<p align="center">
  <samp>
    <b>Sastram</b> · community-verified AI answers<br>
    <sub>ask · verify · fork · know</sub>
  </samp>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License"></a>
  <a href="./ROADMAP.md"><img src="https://img.shields.io/badge/docs-roadmap-grey" alt="Roadmap"></a>
  <a href="./CONTRIBUTING.md"><img src="https://img.shields.io/badge/contributions-welcome-grey" alt="Contributing"></a>
</p>

---

Sastram is a **community-verified AI answer engine**: ask a question, get a
streamed, cited, multi-source answer, then let people confirm, challenge, or
fork it. Verified answers become public, indexable knowledge.

## The three pillars

1. **Answer → verify → knowledge** — AI searches multiple sources, writes a cited
   answer, and the community verifies or challenges it before it becomes durable
   knowledge.
2. **Forking** — branch a discussion with a changed premise, revive a stale thread,
   remix an AI answer, or import an external link while keeping lineage visible.
3. **Multi-source search** — Sastram threads, web search, community sources,
   code, and academic sources are fetched in parallel, deduped, and fused into one
   answer with numbered citations.

## Screenshots

> Placeholder: add a short GIF of **ask → cited answer → ask the community to
> verify**, plus one still of a public knowledge page. Keep assets under
> `public/readme/` and reference them here.

```html
<!-- Example: <img src="./public/readme/ask-flow.gif" alt="Ask, cite, verify flow" /> -->
```

## Quick start

```bash
bun install
cp .env.example .env      # fill in the required values
bun run db:migrate        # local dev only (prisma migrate dev); use db:deploy for existing envs
bun run db:extensions     # idempotent pg_trgm indexes
bun run db:seed           # optional demo content
bun dev
```

> Local PostgreSQL must have required extensions available (including **`pgvector`**) for migrations/retrieval features; use a pgvector-capable Postgres image/build if your local DB lacks `vector`.

Or run the Compose stack (PostgreSQL + migrations + app):

```bash
docker compose up
```

The app container waits for `/api/health/live` before reporting healthy. See
[CONTRIBUTING.md](./CONTRIBUTING.md) for the environment-variable checklist and
troubleshooting.

## Verify

```bash
bun run typecheck
bun run lint
bun run test
bun run build
bun run audit:gate
bun run check:prod        # release/prod-config check (CI supplies prod-like env; no dotenv auto-load; LOAD_DOTENV=1 to opt in)
bun run test:e2e         # Playwright; needs working DB/env/app + seeded test data (CI e2e job is reference)
```

CI also enforces gitleaks secrets scan, `bun run check:docs`, DB deploy+extensions checks, `bun run check:prod`, the coverage ratchet gate (`bun run --bun test:coverage`, Bun pinned `1.4.4`; thresholds in `vitest.config.mts`), Docker build + boot smoke probes, and Playwright e2e (axe wcag2a/aa with no exclusions). `bun test` is Bun's built-in runner — use `bun run test` for the Vitest suite. Local convenience only (not CI-equivalent): `bun run verify:fast` / `bun run verify` run local gates (check:docs+typecheck+lint, or check:docs+typecheck+lint+build+test) and skip secrets scan, audit, DB deploy+extensions, prod-readiness, Docker boot smoke, and e2e; they assume local env/prereqs where applicable.

## Documentation

- [shared/ARCHITECTURE.md](./shared/ARCHITECTURE.md) — canonical architecture, data model, routes, jobs.
- [UBIQUITOUS_LANGUAGE.md](./UBIQUITOUS_LANGUAGE.md) — domain vocabulary.
- [docs/PROJECT-STATE.md](./docs/PROJECT-STATE.md) — current-state entry point for humans/agents.
- [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) — release order, probes, crons, backups, rollback.
- [docs/MIGRATION-RUNBOOK.md](./docs/MIGRATION-RUNBOOK.md) — migration safety, apply status, and known DB-only objects.
- [ROADMAP.md](./ROADMAP.md) — what is shipped, next, and gated.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — setup and good first issues.
- [SECURITY.md](./SECURITY.md) — reporting and disclosure policy.
- [docs/DOC-MISMATCHES.md](./docs/DOC-MISMATCHES.md) — docs verified against code.
- [AGENTS.md](./AGENTS.md) — agent/coding-harness instructions for this repo.

## Safety, reporting, and policies

- Use in-app reporting where available for content or behavior concerns. Submitting a report does not guarantee removal, action, or a response timeframe.
- Public policy pages in the app: `/terms`, `/privacy`, `/cookies`, `/dmca`, `/ai-use`.
- Security vulnerabilities: follow [SECURITY.md](./SECURITY.md). Do not use the security channel for abuse, copyright, or privacy requests.

## License

MIT — see [LICENSE](./LICENSE).
