# Migration Runbook

## Migration status (as of 2026-12-15)

Applied to the configured Neon development DB (`ep-gentle-king-aoowzin1.../neondb`, direct endpoint via Prisma config) on 2026-12-04 using `bunx prisma migrate deploy`. Smoke check confirmed new tables queryable (`claim_sets`, `report_appeals`, supersession columns). Other environments/staging/production must still be applied separately using their own direct URLs. The four December migrations below were applied to this dev DB on 2026-12-15 (`bun run db:deploy` + `bun run db:extensions`; dedupe pre-checks all zero groups; post-verified: `migrate status` up to date, column/table/CHECK/indexes present).

Migrations included in this runbook (not a complete per-environment ledger; use `bunx prisma migrate status` for authoritative applied/pending/failed status):

1. `20261201120000_add_ai_search_result_supersession`
2. `20261201120001_soft_demote_knowledge_pages`
3. `20261201120002_add_thread_verification_session_id`
4. `20261202120000_add_claim_sets`
5. `20261202120001_add_report_outcome_and_appeal`

All are forward-only and idempotent (`IF NOT EXISTS`/guarded where applicable). **Never edit applied migrations.**

The additive `20261210123000_add_search_public_provenance` migration must be applied before deploying the code that reads the provenance column. Existing results default to private discussion eligibility. Applied to the configured dev DB on 2026-12-15 (see status above); other environments still need it.

**2026-12-14 — `20261214162356_fix_schema_drift_indexes_and_activity_check`: APPLIED to the configured dev DB on 2026-12-15; other environments pending.** Hand-written schema-drift fix (cross-checked against an offline schema-to-schema diff): adds 7 indexes (`sessions[expiresAt]`, `verifications[expiresAt]`, `thread_invitations[expiresAt]`, `thread_relations[targetThreadId]`, `poll_votes[userId]`, `reactions[userId]`, `report_appeals[reviewedBy]`), drops 3 redundant leftmost-prefix singles (`threads[visibility]`, `claims[messageId]`, `claim_votes[claimId]`), and expands the DB-only `user_activities_type_check` CHECK to 15 values (adds `CLAIM_SET_REMATERIALIZED`; legacy values retained). Apply with `bun run db:deploy` against the intended environment only (direct/unpooled endpoint; see Pre-flight). Backward-compatible: adding indexes and widening a CHECK are safe with old or new code, and the dropped singles are covered by surviving composites/uniques with the same leading column, so this migration may land before or after the app code that pairs with it. It deliberately does not repeat the `publicSourceOnly` column owned by `20261210123000`.

**2026-12-14 — `20261214180000_add_outbox_events`: APPLIED to the configured dev DB on 2026-12-15; other environments pending.** Creates the additive `outbox_events` table (`@@map "outbox_events"`; `publishedAt IS NULL` = pending) backing the transactional outbox in `lib/services/outbox.ts` (thread-creation DNA/score jobs; relayed by `/api/cron/relay-outbox`). **Deploy-order warning: apply this migration BEFORE deploying any commit containing the thread-creation transaction in `modules/threads/write.ts`** — that code writes outbox rows inside the create transaction, so deploying it against a DB without the table breaks thread creation. Conversely, applying the migration first is safe with old code (additive table; old code never touches it). Until the migration is applied, the every-5-minutes relay cron returns 500 — harmless but noisy. Forward-only/idempotent (`CREATE TABLE/INDEX IF NOT EXISTS`).

**2026-12-15 — `20261215101121_claimset_active_unique_and_pin_unique`: APPLIED to the configured dev DB on 2026-12-15 (dedupe pre-checks all zero groups); other environments pending.** Creates three partial/exact unique indexes: `claim_sets_active_message_uidx` (one ACTIVE `ClaimSet` per message, `WHERE status='ACTIVE'`), `claim_sets_message_version_uidx` (one claim set per `(messageId, version)` — this one is also declared in `prisma/schema.prisma` as `@@unique([messageId, version], map: "claim_sets_message_version_uidx")`), and `messages_pinned_thread_uidx` (one live pinned message per thread, `WHERE "isPinned" AND "deletedAt" IS NULL`). The ACTIVE-per-message and pinned-per-thread partial uniques are **DB-only** (not expressible in the Prisma schema; see Known DB-only objects below). **Apply BEFORE deploying code that relies on these invariants** (conditional pin writes in `modules/messages/edit.ts` map the pin-index `P2002` to `CONFLICT`; claim-set rematerialization losers surface `P2002`). **Pre-apply dedupe checks are in the migration header** — run all three duplicate-finding queries first and resolve hits (supersede extra ACTIVE sets, unpin extras keeping the intended pin) or index creation fails. Forward-only/idempotent (`CREATE UNIQUE INDEX IF NOT EXISTS`); additive-safe with old code once duplicates are resolved.

**Apply order for the four migrations (all applied to the configured dev DB on 2026-12-15; other environments still pending):** `20261210123000_add_search_public_provenance` → `20261214162356_fix_schema_drift_indexes_and_activity_check` → `20261214180000_add_outbox_events` → `20261215101121_claimset_active_unique_and_pin_unique` (all via `bun run db:deploy`; `20261210123000` before any code reading `publicSourceOnly`, `20261214180000` before any code containing the `write.ts` transaction, `20261215101121` before any code relying on the claim-set/pin invariants).

## Known DB-only objects (naive `migrate diff` will always flag these)

These objects exist in migrated databases but are not expressible (or not fully expressible) in `prisma/schema.prisma`. A diff-based drift check must expect them; do not generate a "fix" migration that tries to remove them:

- **HNSW vector indexes** (migration `20261111000000_phase3_retrieval_foundation`): `threads_embedding_hnsw_idx`, `knowledge_pages_embedding_hnsw_idx` (`USING hnsw ... vector_cosine_ops`).
- **Partial indexes** (migration `20260712000200_phase_1_3_4_hardening_baseline`): `threads_deletedAt_idx`, `communities_deletedAt_idx` (`WHERE "deletedAt" IS NOT NULL`).
- **Partial unique indexes** (migration `20261215101121_claimset_active_unique_and_pin_unique`, applied to the configured dev DB 2026-12-15; other envs pending): `claim_sets_active_message_uidx` (`messageId` where `status='ACTIVE'`) and `messages_pinned_thread_uidx` (`threadId` where `"isPinned" AND "deletedAt" IS NULL`) are DB-only — Prisma cannot express partial uniques, so a naive diff will flag them. (`claim_sets_message_version_uidx` on `(messageId, version)` is **not** DB-only: it is declared in schema as `@@unique([messageId, version], map: "claim_sets_message_version_uidx")`.)
- **pg_trgm GIN indexes** (`prisma/extensions/pg-trgm.sql`, applied by `bun run db:extensions` outside Prisma migration history; Prisma cannot express GIN opclasses): `threads_name/description/aiSummary_trgm_idx`, `messages_content_trgm_idx`, `users_name/bio_trgm_idx`.
- **`embeddingModel` indexes are NOT DB-only unknowns (2026-12-15):** `@@index([embeddingModel])` on `Thread` and `KnowledgePage` is now declared in `prisma/schema.prisma`, aligning the schema with the existing DB indexes (`threads_embeddingModel_idx`, `knowledge_pages_embeddingModel_idx` from `20261111000000_phase3_retrieval_foundation`). No new migration is needed or should be generated for this alignment.
- **CHECK constraints** (DB-only in Prisma 7 schema): `moderation_rules_action/severity/category_check` (`20260712000200`), and `user_activities_type_check` — 14 values after `20261119000000_expand_user_activity_types`, **15 values** (`AI_SEARCH`, `APPEAL_JURY_ASSIGNED`, `APPEAL_RESOLVED`, `APPEAL_SUBMITTED`, `APPEAL_VOTE_CAST`, `CLAIM_SET_REMATERIALIZED`, `MESSAGE_DELETED`, `MESSAGE_POSTED`, `MESSAGE_UPDATED`, `REACTION_ADDED`, `REACTION_REMOVED`, `REPORT_CREATED`, `REPORT_RESOLVED`, `REPORT_STATUS_UPDATED`, `THREAD_JOINED`) since `20261214162356` was applied to the configured dev DB on 2026-12-15 (other envs pending).

## Pre-flight

- [x] Configured Neon dev DB applied (2026-12-04; all 46 migrations applied as of 2026-12-15). Remaining envs still need apply.
- [ ] Confirm target DB is correct (staging first, then production). Do not reset or target wrong/non-disposable DB.
- [ ] Backup/snapshot per environment policy.
- [ ] Use direct/unpooled connection for `bun run db:deploy`; app uses pooled connection.
- [ ] Set `DATABASE_URL_UNPOOLED` to the target direct/unpooled DB. `DATABASE_URL` may be pooled app traffic. If `DATABASE_URL_UNPOOLED` is unset, Prisma derives direct from `DATABASE_URL`, but explicit `DATABASE_URL_UNPOOLED` is safer. For `db:deploy:data-api`, `db:extensions:data-api`, or `db:deploy:data-api --extensions`, `DATABASE_URL` must point at the intended DB; `DATABASE_URL_UNPOOLED` alone is insufficient. Pooled/direct doesn't matter over Neon HTTPS Data API; target DB does.
- [ ] Verify app is on compatible code (or deploy code that tolerates old/new schema as needed).

## Apply

```bash
# Example - adjust env/connection per deployment (direct/unpooled DB)
bun run db:generate   # if schema.prisma changed; db:deploy applies SQL
bun run db:deploy   # canonical (runs prisma migrate deploy; db:deploy itself does not regenerate Prisma Client)
bun run db:extensions  # idempotent pg_trgm indexes (outside Prisma migration history)
```

If `bun run db:deploy` / `bun run db:extensions` are unavailable, run `bunx prisma migrate deploy`, then `bunx tsx scripts/apply-extensions.ts`. On Neon networks where port 5432/TLS is blocked, use `bun run db:deploy:data-api --extensions`; `bun run db:extensions:data-api` applies extension SQL only. Release builds may rely on `bun run build` or `postinstall` running `prisma generate`, but don't cite `db:extensions` as regeneration.

## Post-apply smoke checks

- [ ] `bunx prisma migrate status` exits 0, finds every local migration, and reports `Database schema is up to date!` / no pending or failed migrations. (This checks Prisma migration history, not `prisma/extensions/*.sql`.)
- [ ] `bun run db:extensions` completed successfully for the target DB; pg_trgm GIN indexes are outside Prisma migration history.
- [ ] `NODE_ENV=production bun run check:prod` passes in the production release environment. This checks configuration, not pending migrations. Review `WARN` output; only `FAIL`/`severity:'error'` checks block. Local `.env` requires explicit `LOAD_DOTENV=1`; nothing is read from `.env` otherwise.
- [ ] App boots and health/readiness endpoints pass
- [ ] Create/load verification thread (claim set created)
- [ ] Resolve report with outcome category; reporter sees templated outcome
- [ ] Submit report appeal as reporter; moderator approves/reopens
- [ ] Knowledge promotion diagnostic loads for admin
- [ ] Public `/q/<slug>`, `/k/<slug>`, render (use seeded slugs); `/q`, `/k` roots are not pages. Public sitemap generated segments render at `/sitemap/<id>.xml`; smoke `/sitemap/static.xml`, `/sitemap/threads-0.xml`, `/sitemap/knowledge-0.xml`; `/robots.txt` advertises `/sitemap-index.xml`, which lists the generated segments. Search renders for an authenticated session at `/dashboard/search` and `/dashboard/sai-search`.

## Rollback strategy

No destructive down migrations. If issue occurs:

- Roll back app code to previous compatible version if needed.
- Do not drop columns/tables in panic; assess data impact.
- For claim sets, legacy claims have `claimSetId` backfilled to `legacy_<messageId>`; reads treat null as active for safety.
- Document incident and follow-up migration if repair needed.
