ALTER TABLE "ai_search_results" ADD COLUMN IF NOT EXISTS "publicSourceOnly" BOOLEAN NOT NULL DEFAULT false;
