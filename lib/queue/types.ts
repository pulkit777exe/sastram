import { AIJobType } from './config';

/**
 * Internal worker shape for a message row. Producers no longer ship message
 * bodies in job payloads (only ids); workers refetch rows by id into this
 * complete shape before calling the AI service seam.
 */
export interface JobMessageData {
  id: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
  senderId: string | null;
  threadId: string;
  parentId: string | null;
  depth: number;
  isAiResponse: boolean;
  sender: {
    id: string;
    name: string | null;
    image: string | null;
  } | null;
}

/** Non-persisted message a producer synthesizes for a job (e.g. challenge
 * counter-source). Workers expand these into complete JobMessageData rows. */
export interface SyntheticJobMessage {
  id: string;
  content: string;
  senderId?: string | null;
}

export interface AIConflictResult {
  hasConflict: boolean;
  conflictingMessages?: number[];
  reason?: string;
}

export interface ThreadSummaryJobData {
  threadId: string;
  messageIds: string[];
  userId?: string;
  cronJob?: boolean;
  alreadyBilled?: string;
}

export interface ThreadDnaJobData {
  threadId: string;
  /** Cron path: ids of the messages to analyze, chronological. */
  messageIds?: string[];
  /** Thread-create outbox path: the single initial message id. */
  messageId?: string;
  userId?: string;
  cronJob?: boolean;
  alreadyBilled?: string;
}

export interface ResolutionScoreJobData {
  threadId: string;
  messageIds?: string[];
  messageId?: string;
  extraMessages?: SyntheticJobMessage[];
  subscriberIds?: string[];
  threadName?: string;
  oldScore?: number | null;
  isOutdated?: boolean;
  userId?: string;
  cronJob?: boolean;
  alreadyBilled?: string;
}

export interface ConflictDetectionJobData {
  threadId: string;
  messageIds: string[];
  extraMessages?: SyntheticJobMessage[];
  subscriberIds?: string[];
  threadName?: string;
  oldScore?: number | null;
  userId?: string;
  cronJob?: boolean;
  alreadyBilled?: string;
}

export interface DailyDigestJobData {
  messageIds: string[];
  subscriberIds: string[];
  /** Required so delivery can re-check access instead of trusting subscribers. */
  threadId: string;
  userId?: string;
  cronJob?: boolean;
  alreadyBilled?: string;
}

export interface AIInsightNotificationJobData {
  subscriberIds: string[];
  threadId: string;
  threadName: string;
  oldScore?: number;
  newScore?: number;
  isOutdated?: boolean;
  conflictResult?: AIConflictResult;
  userId?: string;
  cronJob?: boolean;
}

export interface EmailJobData {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  type?: string;
  metadata?: Record<string, unknown>;
  templateId?: string;
  data?: Record<string, string>;
}

export interface AIInlineJobData {
  messageId: string;
  threadId: string;
  query: string;
  userId?: string;
  /**
   * Request-scoped idempotency key. The route consumes AI spend before
   * enqueueing; when present the worker skips re-consumption
   * (routes-consume/workers-skip per docs/adr/0001-grilling-decisions.md).
   */
  alreadyBilled?: string;
}

export interface StalenessCheckJobData {
  threadId?: string;
  cronJob?: boolean;
  triggeredBy?: string;
}

export interface DeepResearchJobData {
  query: string;
  userId: string;
  collectionId?: string;
  sessionId?: string;
  alreadyBilled?: string;
}


export interface EmbeddingBackfillJobData {
  /** Optional target: 'threads' | 'knowledge_pages' | 'all'. Defaults to 'all'. */
  target?: 'threads' | 'knowledge_pages' | 'all';
  batchSize?: number;
  /** Cursor/thread ids hint not required; worker selects next missing rows. */
  cronJob?: boolean;
  alreadyBilled?: string;
}

/** Keyed payload map — the single typing seam for enqueueJob and handlers. */
export interface JobPayloadMap {
  [AIJobType.GENERATE_THREAD_SUMMARY]: ThreadSummaryJobData;
  [AIJobType.GENERATE_THREAD_DNA]: ThreadDnaJobData;
  [AIJobType.CALCULATE_RESOLUTION_SCORE]: ResolutionScoreJobData;
  [AIJobType.DETECT_CONFLICTS]: ConflictDetectionJobData;
  [AIJobType.GENERATE_DAILY_DIGEST]: DailyDigestJobData;
  [AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS]: AIInsightNotificationJobData;
  [AIJobType.GENERATE_AI_INLINE]: AIInlineJobData;
  [AIJobType.STALENESS_CHECK]: StalenessCheckJobData;
  [AIJobType.GENERATE_DEEP_RESEARCH]: DeepResearchJobData;
  [AIJobType.GENERATE_EMBEDDINGS_BACKFILL]: EmbeddingBackfillJobData;
  email: EmailJobData;
}

export type JobType = keyof JobPayloadMap;
