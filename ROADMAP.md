# Roadmap

Sastram is built in small, reviewable phases. Each phase ships behind its own
branch/PR and stops for review. This is a product roadmap, not a promise of
dates; `shared/ARCHITECTURE.md` describes what exists today.

**Current focus:** close the remaining security/correctness gaps before opening
more public surfaces or adding new product mechanics.

## Status

| Area | Status | Notes |
|---|---|---|
| Truth repair and canonical docs | **Done** | `shared/ARCHITECTURE.md` is canonical; `docs/DOC-MISMATCHES.md` records verified drift. |
| Security and correctness hardening | **Done (one environment check blocked)** | Audit C1–C11 are closed; digest access is one bounded snapshot per page; knowledge promotion has one scheduled global trigger plus targeted per-thread reconciliation; password reset is documented and noindexed; Prisma adapter selection is explicit. Live Docker + Neon still needs a user with `docker` group access — see `docs/DEPLOYMENT.md`. |
| Public, indexable knowledge | **Shipped** | Server-rendered `/q/[slug]` and `/k/[slug]`, canonical URLs, sitemap, robots, OG images, QAPage JSON-LD, noindex rules. |
| Retrieval foundation | **Shipped** | pgvector embeddings, hybrid lexical/vector search, reciprocal-rank fusion, cached search, kNN-derived thread relations. |
| Multi-source search | **Shipped** | Source registry with Sastram, web, community, code, and academic sources; per-source timeouts; canonical dedupe; Quick/Pro/Deep modes. |
| Forking | **Shipped** | Unified `forkKind`, lineage, carry-over snapshots, external imports, supersede proposals, fork tree. |
| Legal, abuse protection, moderation | **In progress** | Draft legal pages for privacy/terms/cookies/AI-use/copyright-takedown (not legal advice), distinct-pending-reporter-threshold public noindex (`>=1`) and soft-hide/restricted rendering (`>=2`) on public surfaces with moderator review path (null reporterId excluded from distinct count), and basic in-app new-account write limits (no paid services/captcha; write checks fail closed when account-age evaluation is unavailable). Report resolution now supports templated reporter-facing outcome categories (no moderator identity/private note) and one rate-limited reporter appeal/reopen request reviewed by moderator/admin; approved appeal reopens report for re-review. Suppression thresholds unchanged pending abuse simulation/evidence. Legal/abuse ops ownership, private intake, retention/DSAR, DMCA/counter-notice workflow, and counsel review remain human-owned; no public legal/SLA guarantees. |
| Claim-level trust loop (minimal) | **In progress** | Persisted AI-search `evidence`, `Claim`/`ClaimVote` schema, structured verification threads from owned search sessions, confirm/dispute voting with status thresholds, dashboard/public `/q` claim rendering, and read-only resolution trust signals (dashboard + public `/q`/`/k`). Added minimal correction/regeneration: owner-triggered AI search regeneration (`forceRefresh`) bypasses cache read and appends fresh results to the same owned session (forced session regenerations do not populate shared query cache), with derived “needs correction/review” on disputed/contested claims (no propagation, no schema/migrations). Added minimal topic-scoped credibility: derived, read-only, on-demand/request-cached per-tag credibility on dashboard tag pages from existing visible thread/claim signals (heuristic, no schema/migrations, no user expertise). Added minimal claim-driven promotion: knowledge promotion/demotion and public `/k` eligibility block threads with disputed/contested claims on non-deleted messages, with read-time guards plus targeted best-effort per-thread reconciliation on claim-relevant changes and cron/global reconciliation, with claim-aware trust surfacing on `/k`/dashboard (no schema/migrations). 2026-12-02 decisions implemented: additive claim-set versioning/lineage (`ClaimSet`), ACTIVE claim-set read filtering, explicit authorized auditable rematerialization (owner/mod/admin) creating fresh claim sets with preserved history; admin-only “why not promoted” diagnostic UI; no automatic claim rewrites. Decision research/options: `docs/DECISION-RESEARCH.md`. |
| First-run experience and seeded content | **In progress** | Ask-first landing CTA/copy, Sai-search verify guidance and structured-verify prominence, idempotent base seed, and curated verification-starter seed script (`bun run db:seed:starters`). Still planned: richer onboarding, broader curated corpus, and deeper guided flows. |
| Cost control and fairness | **Planned** | BYOK path, per-user slice of the global AI cap, graceful degradation, conditional polling, backups. |
| UX polish | **In progress** | Notifications UI shipped (in-app notifications page, `modules/notifications/` dispatcher). Per-field inline validation shipped for the main forms (`fieldErrors` envelope; remaining toast-only forms inventoried in `docs/DOC-MISMATCHES.md`). Still planned: command palette, mobile bottom sheet, composer slash commands, naming cleanup, full WCAG AA (axe structural checks added; color-contrast pending a design-token audit), i18n-ready strings. |
| Observability and quality | **In progress** | Vercel Analytics is mounted in the root layout (`app/layout.tsx`). Playwright core-loop specs exist in `test/e2e/` (`smoke`, `collections`, `thread-edit`, `ux-fixes`, `public-launch`, run in CI's e2e job); `jsx-a11y` ESLint rules are enforced at error and axe (wcag2a/aa) checks are embedded in `smoke`/`public-launch` — first CI e2e run still pending. Vitest was spiked (temp only, conditional-GO pilot recommendation) and is **not adopted**. Still planned: AI quality dashboard, broader analytics. |
| Money | **Gated** | Do not start without explicit approval and a reviewed payments plan (`docs/PAYMENTS-PLAN.md`, to be created — no such doc exists yet). Payments are not allowed on the Vercel Hobby plan. |
| Simplify | **Ongoing** | Propose cuts/merges; wait for approval before deleting behavior or data. |

## Operator next steps & open decisions (2026-12-14)

Next steps (operator-owned, in order):

1. Apply the three unapplied migrations in order — `20261210123000_add_search_public_provenance` → `20261214162356_fix_schema_drift_indexes_and_activity_check` → `20261214180000_add_outbox_events` — **before** deploying code that reads `publicSourceOnly` or contains the thread-creation outbox transaction (see `docs/MIGRATION-RUNBOOK.md`).
2. Let the embedding backfill run in each target environment (model changed to `gemini-embedding-001`), and verify the new search COUNT totals on a staging/disposable DB with embeddings.
3. Run the first CI e2e job so the new axe checks actually execute; triage failures (color-contrast is excluded pending the token audit).

Open decisions:

- **Message `@sai` outbox billing point** — if enqueue moves into the outbox transaction, where do quota/spend bill? (Thread creation is already outbox-integrated; the message path is not.)
- **Vitest pilot** — gated on an owner AGENTS.md amendment and a CI runtime decision (spike verdict in `docs/DOC-MISMATCHES.md`).
- **Toast-forms sweep** — convert the remaining toast-only error forms to inline/`fieldErrors` errors (inventory in `docs/DOC-MISMATCHES.md`); RHF only after a shared-schema extraction.
- **Color-contrast audit** — design-token palette decision before axe `color-contrast` can be enforced.

## Constraints

- Free tiers only until the money phase explicitly starts.
- No paid services, no payment code, and no plan upgrades without approval.
- Respect API terms and attribution; do not scrape sites that forbid it.
- Legal text is a draft for lawyer review.
- Forward-only, idempotent migrations; never edit an applied migration.

## How to help

See [CONTRIBUTING.md](./CONTRIBUTING.md), especially “Good first issues”.
