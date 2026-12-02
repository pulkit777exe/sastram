-- Additive lineage link: verification thread -> AI search session.
ALTER TABLE "threads"
  ADD COLUMN IF NOT EXISTS "verificationSessionId" TEXT;

CREATE INDEX IF NOT EXISTS "threads_verificationSessionId_idx" ON "threads"("verificationSessionId");
