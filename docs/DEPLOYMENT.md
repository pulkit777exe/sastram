# Deployment runbook

Sastram is a stateless Next.js app. All durable state lives in PostgreSQL,
Vercel Blob, Upstash Redis, and QStash; the app process can be replaced at any
time. This runbook covers the release path, probes, scheduled jobs, backups,
and rollback.

## 1. Build configuration

Server-only values are read at runtime. `NEXT_PUBLIC_*` values are embedded in
the client bundle during `next build`, so they must be correct **before** the
image is built.

Vercel uses the same frozen Bun install as CI and Docker. The install skips
dependency lifecycle scripts, including the local QStash emulator download.
The build script runs `prisma generate` before `next build`.

Docker builds accept these build args (defaults are non-secret placeholders):

```bash
docker build \
  --build-arg NEXT_PUBLIC_APP_URL=https://sastram.example \
  --build-arg NEXT_PUBLIC_SENTRY_DSN=https://public@o0.ingest.sentry.io/0 \
  --build-arg SENTRY_ORG=your-org \
  --build-arg SENTRY_PROJECT=your-project \
  --secret id=sentry_auth_token,src="$SENTRY_AUTH_TOKEN_FILE" \
  --target runner \
  -t sastram .
```

`SENTRY_AUTH_TOKEN` is mounted as a BuildKit secret for source-map/release
upload; it never becomes an image layer or build arg. Sentry source-map upload
is enabled only when `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, and `SENTRY_PROJECT` are
all set (see `next.config.ts`). Omit the `--secret` line (or leave credentials
unset) to skip upload without breaking the build.

`NEXT_PUBLIC_SENTRY_DSN` is public and must be a build arg because Next inlines
it into the browser bundle. `SENTRY_DSN` is a runtime variable for server/edge
events. Keep release credentials in CI/build secrets, not runtime app config.

The build stage also needs placeholder values for required server env because
`prisma generate` and `next build` import the env schema. Never copy `.env` into
the image; the defaults in the Dockerfile are deliberately fake.

### Required runtime variables

See `.env.example`. The important production-only rules:

- `DATABASE_URL` should be the pooled Neon endpoint in production for app traffic.
- `DATABASE_URL_UNPOOLED` should point at the direct Neon endpoint for Prisma CLI
  migrations. `prisma.config.ts` can derive a direct URL from a pooled Neon URL,
  but setting `DATABASE_URL_UNPOOLED` explicitly is safer and keeps `check:prod`
  aligned.
- `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` must both be HTTPS and match.
- `CRON_SECRET` must be set (32+ chars) or cron endpoints return 503.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are **required** in
  production: rate limits, quotas, spend caps, and caches need shared state.
  Without Redis, production rate limiting degrades to per-instance memory and
  AI spend/quota gates fail closed. Readiness reports `503`.
- `QSTASH_DEV` must be `false` in production (enforced at runtime by `lib/config/env.ts`).
  `QSTASH_URL` and `QSTASH_TOKEN` must be set together, and QStash signing keys
  must also be present, or boot fails instead of accepting jobs that can never
  be verified. With **no** QStash credentials configured at all, boot succeeds
  but production jobs are **dropped** by default (loud `logger.error` per job,
  `{ status: 'dropped' }` in `lib/services/queue.ts`) unless
  `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true` explicitly restores the
  degraded inline run. `bun run check:prod` requires an explicit decision:
  QStash credentials configured, or the flag present as `true`/`false`. Treat
  repeated dropped/inline-fallback error logs in production as a
  missing-configuration incident, not normal operation.
- OAuth client IDs and secrets must be present in pairs.
- `RESEND_*` template IDs are required.
- Sentry runtime monitoring uses `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN`. Source-map
  upload needs build-time `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT`.
- Content moderation defaults to **on** in production and requires the provider
  key selected by `AI_PROVIDER`. Without it readiness returns `503` and
  `check:prod` fails, so a load balancer cannot silently send traffic to an
  instance that only runs regex moderation. Image moderation fails closed: an
  NSFW or unverifiable (`UNKNOWN`) image is deleted before the upload succeeds.
  Uploads are limited per user and provider spend counts against the global AI
  cap. Set `CONTENT_MODERATION_ENABLED=false` only if you have an external
  moderation equivalent.
- Query warming is **off** by default: it speculatively runs follow-up searches
  through Exa/Tavily/Gemini for recent queries. Set `QUERY_WARMING_ENABLED=true`
  only when that spend is deliberate. The cron still enforces the daily AI spend
  cap per warmed query.

`bun run check:prod` enforces these rules before a release.

## 2. Release order

Run migrations against the **direct** Neon endpoint before rolling out new app
code:

```bash
export DATABASE_URL_UNPOOLED=postgresql://...direct...
bun run db:deploy        # prisma migrate deploy
bun run db:extensions    # idempotent pg_trgm GIN indexes
```

On Vercel, run these from CI/a release job with `DATABASE_URL_UNPOOLED` set.
Prisma migrations are forward-only; never edit a migration that has already
run in production. In particular, apply `20261214180000_add_outbox_events`
**before** deploying code containing the thread-creation outbox transaction
(`modules/threads/write.ts`) or thread creation breaks — see
`docs/MIGRATION-RUNBOOK.md` for the full order of the four migrations (applied to the configured dev DB on 2026-12-15; other envs pending)
migrations (the fourth, `20261215101121_claimset_active_unique_and_pin_unique`,
must land before deploying code relying on the claim-set/pin invariants).

**Local/self-hosted PostgreSQL prerequisite:** migrations (including retrieval/vector foundation) require PostgreSQL extensions to be available, notably **`pgvector`** (`vector` type/HNSW indexes) and `pg_trgm`. A stock `postgres` image may not include `pgvector`; use a pgvector-capable image/build for local/test databases that run `prisma migrate deploy`, and ensure the DB role can `CREATE EXTENSION`. Both Compose files (`docker-compose.yml`, `docker-compose.e2e.yml`) use `pgvector/pgvector:pg17`. **Version skew:** CI services still run `pgvector/pgvector:pg16` — migrations must stay compatible with PG16 unless CI is bumped deliberately.

Docker Compose encodes the same order: the `migrate` service must complete
successfully before `app` starts.

```bash
docker compose up --build
```

### Database adapter selection (Docker and Neon)

`lib/infrastructure/prisma.ts` picks the driver adapter from the connection
string:

- URLs whose host contains `neon.tech` or `-pooler.` use `PrismaNeon`
  (`@prisma/adapter-neon`).
- Every other URL uses `PrismaPg` (`@prisma/adapter-pg`), including the local
  PostgreSQL service in `docker-compose.yml`.

The app logs the selected adapter at startup:

```text
[prisma] Using PrismaNeon adapter
[prisma] Using PrismaPg adapter
```

For Neon/pooler URLs, production also appends `pgbouncer=true` when the
parameter is missing. It never appends it to local or self-hosted Postgres URLs,
and it does not duplicate an existing parameter. The adapter log contains no
credentials or full URLs; it is the evidence for which path a container
actually took.

The default Compose stack exercises the `PrismaPg` path, not the Neon adapter.
Compose `environment:` values are literals: the `app` and `migrate` services
hard-code their local `DATABASE_URL`, so a shell assignment such as
`DATABASE_URL=... docker compose up` does **not** override them. Plain
`docker compose up` therefore migrates and runs against the local `db` service
only.

To exercise Docker + Neon, first make sure the Docker socket is usable by your
user (membership in the `docker` group for a rootful daemon, or a working
rootless setup). `docker info` must succeed; otherwise these commands fail with
a permission error instead of testing the app.

Export both Neon endpoints in the host shell, apply migrations to the direct
endpoint, then start the app with the pooled endpoint. `-e NAME` forwards the
host value into the container, overriding the literal Compose value:

```bash
export DATABASE_URL='postgresql://...-pooler...neon.tech/...'
export DATABASE_URL_UNPOOLED='postgresql://...direct...neon.tech/...'

# Migrations use the direct endpoint.
docker compose run --rm --no-deps \
  -e DATABASE_URL -e DATABASE_URL_UNPOOLED \
  migrate

# The app uses the pooled endpoint; --service-ports publishes port 3001.
docker compose run --rm --service-ports --no-deps \
  -e DATABASE_URL -e DATABASE_URL_UNPOOLED \
  app
```

The first `/api/health` request may return `503` while Neon wakes up: the probe
has a 750 ms timeout and a cold database can exceed it. Retry for a few seconds
and require `"database":"ok"` in the response:

```bash
for i in $(seq 1 10); do
  body="$(curl -sS http://localhost:3001/api/health || true)"
  echo "$body"
  echo "$body" | grep -q '"database":"ok"' && break
  sleep 3
done
echo "$body" | grep -q '"database":"ok"'
```

Redis may still report an error in a local Compose run, so the overall `status`
can stay `degraded` even when the database path works. For adapter verification,
also confirm the startup log shows `[prisma] Using PrismaNeon adapter` (or
`PrismaPg` for the local stack).

The Docker daemon is not available in every development/CI environment; when it
is unavailable, adapter selection can still be checked by inspection against
the rules above and by the unit tests. A live container run against Neon is
still required before claiming Docker+Neon is verified.

## 3. Probes

| Endpoint               | Purpose                      | Expected                                                                                          |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /api/health/live` | Liveness / container restart | Always cheap, no DB or Redis calls, `200`, `no-store`                                             |
| `GET /api/health`      | Readiness / rotation         | `200` when all configured services respond, `503` with `status: "degraded"` otherwise, `no-store` |

Use liveness for restart decisions. A transient database outage must remove an
instance from rotation, not restart it. Do not point a load balancer at
`/api/health` and then restart on failure.

The readiness endpoint probes PostgreSQL, Redis, and AI configuration with a
750 ms timeout and a small per-IP rate limit. In production a missing Upstash
pair is reported as an error, not `not_configured`, because traffic must not be
routed to an instance without shared limits. Readiness is always `no-store`; a
load balancer must never act on a cached healthy result.

## 4. Scheduled jobs

Vercel schedules four cron paths from `vercel.json`; the every-5-minutes outbox relay is scheduled on QStash instead (Vercel Hobby only allows daily crons):

| Job                 | UTC                                                     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update-threads`    | 03:00                                                   | AI refresh, retention/purge, counter reconciliation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `cleanup-blobs`     | 04:00                                                   | Delete orphaned uploads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `promote-knowledge` | 05:00                                                   | Promote verified high-confidence public threads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `daily-digest`      | 09:00                                                   | Newsletter/digest delivery, paged with per-subscription checkpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `relay-outbox`      | every 5 minutes (`*/5 * * * *`) via **QStash Schedule** | Publish pending transactional-outbox rows to QStash (thread-creation DNA/score jobs + background `@sai` `generate-ai-inline` rows written in-tx by the moderation processor; see `lib/services/outbox.ts`). Register it after the first deploy: `NEXT_PUBLIC_APP_URL=... CRON_SECRET=... QSTASH_TOKEN=... bun run jobs:schedule` (`--list`/`--delete` supported; idempotent replace). Returns 500 harmlessly-but-noisily until migration `20261214180000_add_outbox_events` is applied (applied to the configured dev DB 2026-12-15; other envs pending) |

> **Plan constraint:** the four daily jobs above suit Vercel Hobby's
> one-run-per-path-per-day limit. `relay-outbox` is deliberately NOT in
> `vercel.json` for that reason (a `*/5` entry fails Hobby deployments):
> register it on QStash with `bun run jobs:schedule`, or accept delayed job
> publication. `daily-digest` processes what fits in
> its 45-second budget and checkpoints each subscription; remaining pages resume
> on the next day's run. A second run on the same day skips subscriptions already
> attempted today.

Every route under `/api/cron` requires `Authorization: Bearer $CRON_SECRET`.
Vercel sends this automatically when `CRON_SECRET` is configured. For another
scheduler, make the same request yourself.

`update-threads` also runs bounded retention before AI fan-out: expired Better
Auth sessions/verifications, expired shared AI-search cache, AI-search sessions deleted over 30 days ago, old invitations,
and read notifications older than 90 days. Soft-deleted users/threads are
hard-purged after 30 days.

`daily-digest` processes 100 subscriptions per page with a 45-second budget and
writes `lastAttemptedAt`/`lastSentAt`. Before sending, it re-reads the current
thread rows and re-checks each recipient's read access, so a thread that turned
private or was deleted after the subscription was created is skipped. The
remaining pages resume on the next day's run; a crashed worker leaves the short
QStash processing lease to expire so the delivery can be retried.

### Self-hosted scheduler

Docker Compose starts the app but does not include a scheduler. Run the same
jobs from host cron (or your orchestrator) with the production secret:

```cron
0 3 * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://sastram.example/api/cron/update-threads
0 4 * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://sastram.example/api/cron/cleanup-blobs
0 5 * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://sastram.example/api/cron/promote-knowledge
0 9 * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://sastram.example/api/cron/daily-digest
*/5 * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://sastram.example/api/cron/relay-outbox
```

QStash delivers `/api/jobs` with an Upstash signature. `QSTASH_CURRENT_SIGNING_KEY`
and `QSTASH_NEXT_SIGNING_KEY` are required in production; the route fails closed
without them. Rotate the signing keys together with the publish credentials.

## 5. Backups and recovery

- Enable Neon point-in-time restore on the production project and record the
  retention window in the team runbook.
- Take a logical backup before a risky migration:
  `pg_dump "$DATABASE_URL_UNPOOLED" --format=custom --file=sastram-$(date +%F).dump`.
- Test a restore into a separate database at least quarterly.
- Blob storage is not covered by database backups. Treat uploads as
  reproducible/user-provided content, and verify Blob retention semantics
  before relying on it for anything durable.

### Rollback

1. Roll back the application to the previous image/deployment first.
2. Do **not** roll back the database schema by reverting migration files.
3. If a migration caused data corruption, restore the pre-migration snapshot
   or apply a forward fix migration. Prisma has no automatic down migrations.

## 6. Security and privacy operations

- Security headers, including the nonce-based CSP, are applied in `proxy.ts`.
  Keep that the single source of truth for CSP.
- Sentry runs with restrictive data collection: cookies, headers, request
  bodies, query strings, LLM payloads, database rows, and stack-frame variables
  are disabled. Error events still strip request PII as defence in depth.
- Logs pass through `lib/infrastructure/logger.ts`, which masks email addresses
  and redacts secret-looking keys. Never bypass it with raw `console.*` in app
  code.
- Soft-deleted users and threads are purged after 30 days by the
  `update-threads` cron. The same job removes expired sessions/verifications,
  expired shared AI-search cache, AI-search sessions deleted over 30 days ago, old invitations, and read notifications
  older than 90 days.
- Attachment rows use `ON DELETE SET NULL`, so hard-purging a thread leaves the
  blob cleanup record intact; `cleanup-blobs` then deletes the object.
- Rotate `BETTER_AUTH_SECRET`, `CRON_SECRET`, OAuth secrets, Resend, QStash, and
  Upstash credentials by deploying the new value first where the provider
  supports overlaps, then removing the old one.

## 7. Release checklist

- [ ] `bun run typecheck`
- [ ] `bun run lint`
- [ ] `bun run test`
- [ ] `bun run --bun test:coverage` (CI `check` job ratchet gate: thresholds 49/46/36/47 in `vitest.config.mts` from the measured Bun baseline — `--bun` + Bun pin `1.4.4` in all CI jobs are required because Node-on-PATH makes Pino's fd destination bypass the logger test's stdout spy; first CI run confirming the fix was pending at wave-8-docs time, durable fix = explicit logger stream destination or fd capture in tests)
- [ ] `bun run test:e2e` when UI flows changed
- [ ] `bun run build`
- [ ] `NODE_ENV=production bun run check:prod`
- [ ] `bun run audit:gate`
- [ ] Migrations applied to the direct database endpoint
- [ ] `/api/health/live` returns 200 on the new instance
- [ ] `/api/health` returns 200 (or an understood degraded state)
- [ ] Sentry release/source maps uploaded, if configured
