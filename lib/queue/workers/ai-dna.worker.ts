import { logger } from '@/lib/infrastructure/logger';
import { prisma } from '@/lib/infrastructure/prisma';
import { aiService } from '@/lib/ai';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { assertThreadJob, readAlreadyBilled, runGuardedWorker } from './_shared';
import { fetchJobMessages, getForkedContext, payloadMessageIds } from './ai-jobs-shared';
import type { ThreadDnaJobData, JobMessageData } from '../types';

// ------------------------------------------------------------------
// thread-dna
// ------------------------------------------------------------------

async function generateThreadDNA(threadId: string, messages: JobMessageData[], alreadyBilled?: string) {
  logger.info(`Generating thread DNA for thread: ${threadId}`);
  const forkedExtra = await getForkedContext(threadId);
  const allMessages = [...forkedExtra, ...messages];
  const result = await runGuardedWorker('thread-dna', AiCallPath.THREAD_DNA, threadId, () => aiService.generateThreadDNA(allMessages), { alreadyBilled });
  if (!result.ok) return { threadDNA: null, skipped: true };
  await prisma.thread.update({ where: { id: threadId }, data: { threadDna: result.value } });
  return { threadDNA: result.value };
}

export async function handleThreadDnaJob(data: ThreadDnaJobData) {
  logger.info('[worker:ai] thread-dna job');
  assertThreadJob(data);
  const messages = await fetchJobMessages(data.threadId, payloadMessageIds(data));
  return generateThreadDNA(data.threadId, messages, readAlreadyBilled(data));
}
