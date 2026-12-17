import { logger } from '@/lib/infrastructure/logger';
import { reconcileKnowledgePageForThread } from '@/lib/services/knowledge-promotion';
import { prisma } from '@/lib/infrastructure/prisma';
import { aiService } from '@/lib/ai';
import { enqueueJob } from '@/lib/services/queue';
import { AIJobType } from '../config';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { assertThreadJob, readAlreadyBilled, runGuardedWorker } from './_shared';
import {
  expandExtraMessages,
  fetchJobMessages,
  getForkedContext,
  payloadMessageIds,
} from './ai-jobs-shared';
import type { ConflictDetectionJobData, JobMessageData } from '../types';

// ------------------------------------------------------------------
// conflict-detection
// ------------------------------------------------------------------

async function detectConflicts(threadId: string, messages: JobMessageData[], alreadyBilled?: string) {
  logger.info(`Detecting conflicts for thread: ${threadId}`);
  const forkedExtra = await getForkedContext(threadId);
  const allMessages = [...forkedExtra, ...messages];
  const result = await runGuardedWorker('conflict-detection', AiCallPath.CONFLICT_DETECTION, threadId, () =>
    aiService.detectConflicts(allMessages), { alreadyBilled }
  );
  if (!result.ok) return { conflictResult: null, skipped: true };
  const conflictResult = result.value;
  if (conflictResult.hasConflict) {
    // Marking a conflict must not fake score provenance: lastVerifiedAt is
    // written only when the resolution score is actually (re)computed.
    await prisma.thread.update({
      where: { id: threadId },
      data: { isOutdated: true },
    });
    void reconcileKnowledgePageForThread(threadId).catch(() => undefined);
  }
  return { conflictResult };
}

export async function handleConflictDetectionJob(data: ConflictDetectionJobData) {
  logger.info('[worker:ai] conflict-detection job');
  assertThreadJob(data);
  const { threadId, subscriberIds, threadName, oldScore, cronJob } = data;
  const messages = [
    ...(await fetchJobMessages(threadId, payloadMessageIds(data))),
    ...expandExtraMessages(threadId, data.extraMessages),
  ];
  const { conflictResult } = await detectConflicts(threadId, messages, readAlreadyBilled(data));
  if (
    conflictResult?.hasConflict &&
    Array.isArray(subscriberIds) &&
    subscriberIds.length > 0 &&
    typeof threadName === 'string'
  ) {
    await enqueueJob(AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS, {
      subscriberIds,
      threadId,
      threadName,
      oldScore: oldScore ?? undefined,
      isOutdated: true,
      conflictResult,
      cronJob,
    });
  }
  return { conflictResult };
}
