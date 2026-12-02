-- Add reporter outcome category and report appeal flow.

DO $$ BEGIN
  CREATE TYPE "ReportOutcomeCategory" AS ENUM ('NO_VIOLATION', 'ACTION_TAKEN', 'INSUFFICIENT_EVIDENCE', 'WRONG_CHANNEL', 'ALREADY_RESOLVED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ReportAppealStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "reports" ADD COLUMN IF NOT EXISTS "reporterOutcomeCategory" "ReportOutcomeCategory";

CREATE TABLE IF NOT EXISTS "report_appeals" (
  "id" TEXT NOT NULL,
  "reportId" TEXT NOT NULL,
  "reporterId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "ReportAppealStatus" NOT NULL DEFAULT 'PENDING',
  "reviewedBy" TEXT,
  "reviewNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "report_appeals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "report_appeals_reportId_key" ON "report_appeals"("reportId");
CREATE INDEX IF NOT EXISTS "report_appeals_reporterId_idx" ON "report_appeals"("reporterId");
CREATE INDEX IF NOT EXISTS "report_appeals_status_createdAt_idx" ON "report_appeals"("status", "createdAt");

DO $$ BEGIN
  ALTER TABLE "report_appeals"
    ADD CONSTRAINT "report_appeals_reportId_fkey"
    FOREIGN KEY ("reportId") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "report_appeals"
    ADD CONSTRAINT "report_appeals_reporterId_fkey"
    FOREIGN KEY ("reporterId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "report_appeals"
    ADD CONSTRAINT "report_appeals_reviewedBy_fkey"
    FOREIGN KEY ("reviewedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
