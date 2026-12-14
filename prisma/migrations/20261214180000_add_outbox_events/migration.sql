-- Transactional outbox (2026-12-14): pending job rows written in the same
-- Prisma transaction as the domain write (lib/services/outbox.ts
-- enqueueOutbox), published to QStash by the /api/cron/relay-outbox relay
-- (lib/services/outbox.ts relayPendingOutbox). publishedAt IS NULL = pending.
--
-- NOT APPLIED by the author. Apply via `bun run db:deploy` against the
-- intended environment only. Forward-only and idempotent
-- (CREATE TABLE/INDEX IF NOT EXISTS).
--
-- Cross-checked against prisma/schema.prisma (model OutboxEvent,
-- @@map("outbox_events")) and house migration style
-- (20261202120000_add_claim_sets): TEXT cuid ids (Prisma-generated, no DB
-- default), JSONB payload, TIMESTAMP(3) timestamps, Prisma default index
-- name outbox_events_publishedAt_createdAt_idx.

CREATE TABLE IF NOT EXISTS "outbox_events" (
    "id" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "outbox_events_publishedAt_createdAt_idx" ON "outbox_events"("publishedAt", "createdAt");
