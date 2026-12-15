import { AIJobType } from './config';
import {
  handleThreadSummaryJob,
  handleThreadDnaJob,
  handleResolutionScoreJob,
  handleConflictDetectionJob,
  handleDailyDigestJob,
  handleStalenessCheckJob,
  handleAIInsightNotificationsJob,
  handleDeepResearchJob,
  handleEmbeddingsBackfillJob,
} from './workers';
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
