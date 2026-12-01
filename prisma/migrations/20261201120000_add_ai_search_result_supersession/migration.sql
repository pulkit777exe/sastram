-- Additive lineage markers for AI search result regeneration (Option B: superseded marker).
-- Forward-only, idempotent. No existing data modified.

ALTER TABLE "ai_search_results"
  ADD COLUMN IF NOT EXISTS "supersededAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "supersededByResultId" TEXT;
