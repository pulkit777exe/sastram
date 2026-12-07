# Migration Runbook

## Migration status (as of 2026-12-04)

Applied to the configured Neon development DB (`ep-gentle-king-aoowzin1.../neondb`, direct endpoint via Prisma config) on 2026-12-04 using `bunx prisma migrate deploy`. Smoke check confirmed new tables queryable (`claim_sets`, `report_appeals`, supersession columns). Other environments/staging/production must still be applied separately using their own direct URLs.

Migrations:

1. `20261201120000_add_ai_search_result_supersession`
2. `20261201120001_soft_demote_knowledge_pages`
3. `20261201120002_add_thread_verification_session_id`
4. `20261202120000_add_claim_sets`
5. `20261202120001_add_report_outcome_and_appeal`

All are forward-only and idempotent (`IF NOT EXISTS`/guarded where applicable). **Never edit applied migrations.**

## Pre-flight

- [x] Configured Neon dev DB applied (2026-12-04). Remaining envs still need apply.
- [ ] Confirm target DB is correct (staging first, then production). Do not reset or target wrong/non-disposable DB.
- [ ] Backup/snapshot per environment policy.
- [ ] Use direct/unpooled connection for `prisma migrate deploy`; app uses pooled connection.
- [ ] Verify app is on compatible code (or deploy code that tolerates old/new schema as needed).
- [ ] Ensure `DATABASE_URL`/direct URL are set for target env.

## Apply

```bash
# Example - adjust env/connection per deployment (direct/unpooled DB)
bun run db:deploy   # canonical (runs prisma migrate deploy)
bun run db:extensions  # idempotent pg_trgm indexes (outside Prisma migration history)
```

If you cannot use package scripts in the target environment, equivalent direct command: `bunx prisma migrate deploy` (then run extensions SQL via `bun run db:extensions`).

## Post-apply smoke checks

- [ ] `prisma migrate status` shows all applied
- [ ] App boots and health/readiness endpoints pass
- [ ] Create/load verification thread (claim set created)
- [ ] Resolve report with outcome category; reporter sees templated outcome
- [ ] Submit report appeal as reporter; moderator approves/reopens
- [ ] Knowledge promotion diagnostic loads for admin
- [ ] Public `/q`, `/k`, sitemap, and search pages render

## Rollback strategy

No destructive down migrations. If issue occurs:
- Roll back app code to previous compatible version if needed.
- Do not drop columns/tables in panic; assess data impact.
- For claim sets, legacy claims have `claimSetId` backfilled to `legacy_<messageId>`; reads treat null as active for safety.
- Document incident and follow-up migration if repair needed.
