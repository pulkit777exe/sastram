import { AIJobType } from './config';
import { handleThreadSummaryJob } from './workers/ai-summary.worker';
import { handleThreadDnaJob } from './workers/ai-dna.worker';
import { handleResolutionScoreJob } from './workers/ai-resolution-score.worker';
import { handleConflictDetectionJob } from './workers/ai-conflict-detection.worker';
import { handleDailyDigestJob } from './workers/ai-daily-digest.worker';
import { handleStalenessCheckJob } from './workers/ai-staleness.worker';
import { handleAIInsightNotificationsJob } from './workers/ai-insight-notifications.worker';
import { handleDeepResearchJob } from './workers/ai-deep-research.worker';
import { handleEmbeddingsBackfillJob } from './workers/embeddings.worker';
import { handleAIInlineJob } from './workers/ai-inline.worker';
import { handleEmailJob } from './workers/email.worker';
import type { JobPayloadMap, JobType } from './types';

export type JobHandlerMap = {
  [K in JobType]: (data: JobPayloadMap[K]) => Promise<unknown>;
};

export const jobHandlers: JobHandlerMap = {
  [AIJobType.GENERATE_THREAD_SUMMARY]: handleThreadSummaryJob,
  [AIJobType.GENERATE_THREAD_DNA]: handleThreadDnaJob,
  [AIJobType.CALCULATE_RESOLUTION_SCORE]: handleResolutionScoreJob,
  [AIJobType.DETECT_CONFLICTS]: handleConflictDetectionJob,
  [AIJobType.GENERATE_DAILY_DIGEST]: handleDailyDigestJob,
  [AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS]: handleAIInsightNotificationsJob,
  [AIJobType.GENERATE_AI_INLINE]: handleAIInlineJob,
  [AIJobType.STALENESS_CHECK]: handleStalenessCheckJob,
  [AIJobType.GENERATE_DEEP_RESEARCH]: handleDeepResearchJob,
  [AIJobType.GENERATE_EMBEDDINGS_BACKFILL]: handleEmbeddingsBackfillJob,
  email: handleEmailJob,
};
