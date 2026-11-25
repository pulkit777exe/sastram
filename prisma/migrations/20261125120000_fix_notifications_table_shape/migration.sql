-- Repair notifications table drift.
-- The live table was observed with a legacy shape (auth0_id/body/read/created_at, uuid id, no FK)
-- while Prisma schema/migrations expect the canonical shape. The table was empty when detected.
-- This migration is idempotent and only rebuilds when the legacy auth0_id column is present.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'notifications'
      AND column_name = 'auth0_id'
  ) THEN
    DROP TABLE IF EXISTS "notifications";

    CREATE TABLE "notifications" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "type" "NotificationType" NOT NULL,
      "title" TEXT NOT NULL,
      "message" TEXT,
      "data" JSONB,
      "isRead" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
    );

    CREATE INDEX "notifications_userId_isRead_idx" ON "notifications"("userId", "isRead");
    CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");
    CREATE INDEX "notifications_userId_isRead_type_idx" ON "notifications"("userId", "isRead", "type");
    CREATE INDEX "notifications_createdAt_idx" ON "notifications"("createdAt");

    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
