-- Schema drift fixes (2026-12-14): retention/FK indexes, redundant-single
-- cleanup, and UserActivity.type CHECK expansion.
--
-- Hand-written: `migrate diff --from-migrations` requires a shadow DB, so
-- this was cross-checked against an offline schema-to-schema diff
-- (--from-schema <HEAD schema> --to-schema prisma/schema.prisma), which
-- produced exactly the index adds/drops below. The diff's publicSourceOnly
-- column hunk is owned by 20261210123000_add_search_public_provenance and is
-- deliberately not repeated here.
--
-- Not applied by the author. Apply via `bun run db:deploy` against the
-- intended environment only. Forward-only and idempotent: CREATE/DROP INDEX
-- IF EXISTS (not CONCURRENTLY — Prisma runs migrations in a transaction, per
-- 20261019 convention) and the CHECK replacement drops before re-adding.
--
-- Added (7):
--   sessions[expiresAt], verifications[expiresAt],
--   thread_invitations[expiresAt] — nightly retention
--   (lib/services/data-retention.ts purgeExpiredData) filters expiresAt < cutoff.
--   thread_relations[targetThreadId], poll_votes[userId], reactions[userId],
--   report_appeals[reviewedBy] — previously unindexed FK / reviewer lookups.
--
-- Dropped (3) — leftmost-prefix singles, each covered by a surviving
-- composite/unique with the same leading column, so equality lookups keep an
-- index (no code orders by visibility alone; thread lists order by
-- updatedAt/createdAt/messageCount in modules/threads/list.ts, and claims
-- load via message ordered by position):
--   threads_visibility_idx   -> threads[visibility, updatedAt]
--   claims_messageId_idx     -> claims[messageId, position]
--   claim_votes_claimId_idx  -> unique claim_votes[claimId, userId]
--
-- UserActivity.type CHECK ("user_activities_type_check", DB-only — not
-- expressible in the Prisma 7 schema; Prisma 8 RC is expected to add CHECK
-- support): expands the 20261119000000 list with 'CLAIM_SET_REMATERIALIZED',
-- written by modules/threads/actions.ts recordActivity. On migrated DBs that
-- insert failed the CHECK and was silently swallowed by its best-effort
-- catch. Every other type written in code (grep of all recordActivity call
-- sites) is already in the prior list, which is retained verbatim so legacy
-- values (AI_SEARCH, THREAD_JOINED, REPORT_STATUS_UPDATED) stay valid.
-- ModerationRule action/severity/category CHECKs were verified against the
-- Zod enums in app/api/v1/moderation/rules/route.ts (the only writer) — no
-- drift, unchanged here.

CREATE INDEX IF NOT EXISTS "sessions_expiresAt_idx" ON "sessions"("expiresAt");
CREATE INDEX IF NOT EXISTS "verifications_expiresAt_idx" ON "verifications"("expiresAt");
CREATE INDEX IF NOT EXISTS "reactions_userId_idx" ON "reactions"("userId");
CREATE INDEX IF NOT EXISTS "report_appeals_reviewedBy_idx" ON "report_appeals"("reviewedBy");
CREATE INDEX IF NOT EXISTS "poll_votes_userId_idx" ON "poll_votes"("userId");
CREATE INDEX IF NOT EXISTS "thread_invitations_expiresAt_idx" ON "thread_invitations"("expiresAt");
CREATE INDEX IF NOT EXISTS "thread_relations_targetThreadId_idx" ON "thread_relations"("targetThreadId");

DROP INDEX IF EXISTS "threads_visibility_idx";
DROP INDEX IF EXISTS "claims_messageId_idx";
DROP INDEX IF EXISTS "claim_votes_claimId_idx";

DO $$
BEGIN
  ALTER TABLE "user_activities" DROP CONSTRAINT IF EXISTS "user_activities_type_check";
  ALTER TABLE "user_activities"
    ADD CONSTRAINT "user_activities_type_check"
    CHECK ("type" IN (
      'AI_SEARCH',
      'APPEAL_JURY_ASSIGNED',
      'APPEAL_RESOLVED',
      'APPEAL_SUBMITTED',
      'APPEAL_VOTE_CAST',
      'CLAIM_SET_REMATERIALIZED',
      'MESSAGE_DELETED',
      'MESSAGE_POSTED',
      'MESSAGE_UPDATED',
      'REACTION_ADDED',
      'REACTION_REMOVED',
      'REPORT_CREATED',
      'REPORT_RESOLVED',
      'REPORT_STATUS_UPDATED',
      'THREAD_JOINED'
    ));
END $$;
