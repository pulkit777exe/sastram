-- Expand allowed UserActivity.type values to match application behavior.
-- The previous CHECK constraint only allowed MESSAGE_POSTED, THREAD_JOINED, AI_SEARCH,
-- which caused runtime failures (e.g. reaction/report/appeal/message-edit/delete activity writes).

ALTER TABLE "user_activities"
  DROP CONSTRAINT IF EXISTS "user_activities_type_check";

ALTER TABLE "user_activities"
  ADD CONSTRAINT "user_activities_type_check"
  CHECK ("type" IN (
    'AI_SEARCH',
    'APPEAL_JURY_ASSIGNED',
    'APPEAL_RESOLVED',
    'APPEAL_SUBMITTED',
    'APPEAL_VOTE_CAST',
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
