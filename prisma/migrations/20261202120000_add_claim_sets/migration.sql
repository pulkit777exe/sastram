-- Additive claim-set versioning for correction lineage (Option B/C).
-- Preserves historical claim rows/votes; new re-materialized sets are separate.

DO $$ BEGIN
  CREATE TYPE "ClaimSetStatus" AS ENUM ('ACTIVE', 'SUPERSEDED', 'NEEDS_REVIEW');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "claim_sets" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "status" "ClaimSetStatus" NOT NULL DEFAULT 'ACTIVE',
  "sourceSessionId" TEXT,
  "sourceResultId" TEXT,
  "createdById" TEXT,
  "supersededAt" TIMESTAMP(3),
  "supersedesClaimSetId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "claim_sets_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "claimSetId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "claim_sets_supersedesClaimSetId_key" ON "claim_sets"("supersedesClaimSetId");
CREATE INDEX IF NOT EXISTS "claim_sets_messageId_status_idx" ON "claim_sets"("messageId", "status");
CREATE INDEX IF NOT EXISTS "claim_sets_messageId_version_idx" ON "claim_sets"("messageId", "version");
CREATE INDEX IF NOT EXISTS "claim_sets_sourceSessionId_idx" ON "claim_sets"("sourceSessionId");
CREATE INDEX IF NOT EXISTS "claims_claimSetId_position_idx" ON "claims"("claimSetId", "position");

DO $$ BEGIN
  ALTER TABLE "claim_sets"
    ADD CONSTRAINT "claim_sets_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "claim_sets"
    ADD CONSTRAINT "claim_sets_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "claim_sets"
    ADD CONSTRAINT "claim_sets_supersedesClaimSetId_fkey"
    FOREIGN KEY ("supersedesClaimSetId") REFERENCES "claim_sets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "claims"
    ADD CONSTRAINT "claims_claimSetId_fkey"
    FOREIGN KEY ("claimSetId") REFERENCES "claim_sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Backfill: create one ACTIVE claim set per message that has claims but no claimSetId.
-- Uses deterministic ids to remain idempotent.
INSERT INTO "claim_sets" ("id", "messageId", "version", "status", "createdAt", "updatedAt")
SELECT
  'legacy_' || c."messageId",
  c."messageId",
  1,
  'ACTIVE',
  MIN(c."createdAt"),
  CURRENT_TIMESTAMP
FROM "claims" c
WHERE c."claimSetId" IS NULL
GROUP BY c."messageId"
ON CONFLICT ("id") DO NOTHING;

UPDATE "claims" c
SET "claimSetId" = 'legacy_' || c."messageId"
WHERE c."claimSetId" IS NULL
  AND EXISTS (
    SELECT 1 FROM "claim_sets" cs WHERE cs."id" = 'legacy_' || c."messageId"
  );
