/**
 * AiJobs — thin re-export barrel.
 *
 * The 8 handlers formerly concentrated here now live in sibling
 * `ai-*.worker.ts` files (shared helpers in `ai-jobs-shared.ts`); the
 * registry imports them from there directly. This barrel is kept because
 * existing importers (`workers/index.ts`, tests) reference
 * `@/lib/queue/workers/ai-jobs`.
 */

export { handleThreadSummaryJob } from './ai-summary.worker';
export { handleThreadDnaJob } from './ai-dna.worker';
export { handleResolutionScoreJob } from './ai-resolution-score.worker';
export { handleConflictDetectionJob } from './ai-conflict-detection.worker';
export { handleDailyDigestJob } from './ai-daily-digest.worker';
export { handleStalenessCheckJob } from './ai-staleness.worker';
export { handleAIInsightNotificationsJob } from './ai-insight-notifications.worker';
export { handleDeepResearchJob } from './ai-deep-research.worker';
