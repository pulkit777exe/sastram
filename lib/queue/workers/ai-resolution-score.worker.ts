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
import type { ResolutionScoreJobData, JobMessageData } from '../types';

// ------------------------------------------------------------------
// resolution-score
// ------------------------------------------------------------------

async function calculateResolutionScore(threadId: string, messages: JobMessageData[], previous: { resolutionScore: number | null; lastVerifiedAt: Date | null }, alreadyBilled?: string) {
  logger.info(`Calculating resolution score for thread: ${threadId}`);
  const forkedExtra = await getForkedContext(threadId);
  const allMessages = [...forkedExtra, ...messages];
  const result = await runGuardedWorker('resolution-score', AiCallPath.RESOLUTION_SCORE, threadId, () =>
    aiService.calculateResolutionScore(allMessages), { alreadyBilled }
  );
  if (!result.ok) return null;
  const score = result.value;
  if (score === null) {
    logger.warn(`Resolution score unavailable (malformed AI response) for ${threadId}, skipping DB write`);
    return null;
  }
  const updated = await prisma.thread.updateMany({
    where: { id: threadId, deletedAt: null, lastVerifiedAt: previous.lastVerifiedAt },
    data: {
      resolutionScore: score,
      lastVerifiedAt: new Date(),
      ...(previous.resolutionScore !== score ? { verifiedAt: null, verifiedBy: null } : {}),
    },
  });
  if (updated.count === 0) return null;
  void reconcileKnowledgePageForThread(threadId).catch(() => undefined);
  return score;
}

export async function handleResolutionScoreJob(data: ResolutionScoreJobData) {
  logger.info('[worker:ai] resolution-score job');
  assertThreadJob(data);
  const { threadId, subscriberIds, threadName, isOutdated, cronJob } = data;
  const currentThread = await prisma.thread.findUnique({
    where: { id: threadId },
    select: { resolutionScore: true, lastVerifiedAt: true },
  });
  if (!currentThread) return { resolutionScore: null };
  const oldScore = currentThread.resolutionScore ?? data.oldScore ?? null;
  const messages = [
    ...(await fetchJobMessages(threadId, payloadMessageIds(data))),
    ...expandExtraMessages(threadId, data.extraMessages),
  ];
  const resolutionScore = await calculateResolutionScore(threadId, messages, currentThread, readAlreadyBilled(data));

  if (
    resolutionScore !== null &&
    Array.isArray(subscriberIds) &&
    subscriberIds.length > 0 &&
    typeof threadName === 'string' &&
    oldScore != null &&
    Math.abs(resolutionScore - oldScore) >= 20
  ) {
    await enqueueJob(AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS, {
      subscriberIds,
      threadId,
      threadName,
      oldScore: oldScore ?? undefined,
      newScore: resolutionScore,
      isOutdated,
      cronJob,
    });
  }

  return { resolutionScore };
}
