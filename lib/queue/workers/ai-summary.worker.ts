import { logger } from '@/lib/infrastructure/logger';
import { reconcileKnowledgePageForThread } from '@/lib/services/knowledge-promotion';
import { prisma } from '@/lib/infrastructure/prisma';
import { aiService } from '@/lib/ai';
import { sanitizeUserContent } from '@/lib/services/content-safety';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { assertThreadJob, readAlreadyBilled, runGuardedWorker } from './_shared';
import { fetchJobMessages, getForkedContext, payloadMessageIds } from './ai-jobs-shared';
import type { ThreadSummaryJobData, JobMessageData } from '../types';

// ------------------------------------------------------------------
// thread-summary
// ------------------------------------------------------------------

async function generateThreadSummary(threadId: string, messages: JobMessageData[], alreadyBilled?: string) {
  logger.info(`Generating thread summary for thread: ${threadId}`);
  const forkedExtra = await getForkedContext(threadId);
  const allMessages = [...forkedExtra, ...messages];
  const result = await runGuardedWorker('thread-summary', AiCallPath.THREAD_SUMMARY, threadId, () =>
    aiService.generateThreadSummary(allMessages), { alreadyBilled }
  );
  if (!result.ok) return { summary: null, skipped: true };
  const { sanitized: summary } = sanitizeUserContent(result.value);
  await prisma.thread.updateMany({
    where: { id: threadId, deletedAt: null, OR: [{ aiSummary: null }, { aiSummary: { not: summary } }] },
    data: { aiSummary: summary, verifiedAt: null, verifiedBy: null },
  });
  void reconcileKnowledgePageForThread(threadId).catch(() => undefined);
  return { summary };
}

export async function handleThreadSummaryJob(data: ThreadSummaryJobData) {
  logger.info('[worker:ai] thread-summary job');
  assertThreadJob(data);
  const messages = await fetchJobMessages(data.threadId, payloadMessageIds(data));
  return generateThreadSummary(data.threadId, messages, readAlreadyBilled(data));
}
