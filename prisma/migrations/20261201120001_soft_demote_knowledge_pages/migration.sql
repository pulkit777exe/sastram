-- Soft-demote knowledge pages for auditability (additive, forward-only).
DO $$ BEGIN
  CREATE TYPE "KnowledgePageStatus" AS ENUM ('ACTIVE', 'DEMOTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "knowledge_pages"
  ADD COLUMN IF NOT EXISTS "status" "KnowledgePageStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "demotedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "demotedReason" TEXT;

CREATE INDEX IF NOT EXISTS "knowledge_pages_status_idx" ON "knowledge_pages"("status");
