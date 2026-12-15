-- Claim-set + pin invariants (2026-12-15): one ACTIVE claim set per message,
-- one claim set per (messageId, version), one live pinned message per thread.
--
-- NOT APPLIED by the author. Apply via `bun run db:deploy` BEFORE deploying
-- code that relies on these invariants (conditional pin writes in
-- modules/messages/edit.ts map the pin-index P2002 to CONFLICT; claim-set
-- rematerialization losers surface P2002 from their transaction). The indexes
-- are additive-safe with old code once duplicates below are resolved.
-- Forward-only / idempotent (CREATE UNIQUE INDEX IF NOT EXISTS).
--
-- PRE-APPLY DEDUPE CHECKS (operator must run and resolve hits per
-- docs/MIGRATION-RUNBOOK.md; index creation fails on duplicates):
--   1) Duplicate ACTIVE sets per message:
--        SELECT "messageId", COUNT(*) AS n FROM claim_sets
--        WHERE status = 'ACTIVE' GROUP BY "messageId" HAVING COUNT(*) > 1;
--   2) Duplicate (messageId, version) sets:
--        SELECT "messageId", version, COUNT(*) AS n FROM claim_sets
--        GROUP BY "messageId", version HAVING COUNT(*) > 1;
--   3) Duplicate live pinned messages per thread:
--        SELECT "threadId", COUNT(*) AS n FROM messages
--        WHERE "isPinned" AND "deletedAt" IS NULL
--        GROUP BY "threadId" HAVING COUNT(*) > 1;
-- Resolve by superseding extra ACTIVE sets / unpinning extras (keep the
-- latest version / intended pin), then apply.

CREATE UNIQUE INDEX IF NOT EXISTS "claim_sets_active_message_uidx"
  ON "claim_sets" ("messageId") WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "claim_sets_message_version_uidx"
  ON "claim_sets" ("messageId", version);
CREATE UNIQUE INDEX IF NOT EXISTS "messages_pinned_thread_uidx"
  ON "messages" ("threadId") WHERE "isPinned" AND "deletedAt" IS NULL;
