# Migration Runbook

## Migration status (as of 2026-12-04)

Applied to the configured Neon development DB (`ep-gentle-king-aoowzin1.../neondb`, direct endpoint via Prisma config) on 2026-12-04 using `bunx prisma migrate deploy`. Smoke check confirmed new tables queryable (`claim_sets`, `report_appeals`, supersession columns). Other environments/staging/production must still be applied separately using their own direct URLs.

Migrations included in this runbook (not a complete per-environment ledger; use `bunx prisma migrate status` for authoritative applied/pending/failed status):

1. `20261201120000_add_ai_search_result_supersession`
2. `20261201120001_soft_demote_knowledge_pages`
3. `20261201120002_add_thread_verification_session_id`
4. `20261202120000_add_claim_sets`
5. `20261202120001_add_report_outcome_and_appeal`

All are forward-only and idempotent (`IF NOT EXISTS`/guarded where applicable). **Never edit applied migrations.**

The additive `20261210123000_add_search_public_provenance` migration must be applied before deploying the code that reads the provenance column. Existing results default to private discussion eligibility. Application of this migration has not been verified in any environment.

## Pre-flight

- [x] Configured Neon dev DB applied (2026-12-04). Remaining envs still need apply.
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
