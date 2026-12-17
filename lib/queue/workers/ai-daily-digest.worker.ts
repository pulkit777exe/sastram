import { logger } from '@/lib/infrastructure/logger';
import { sanitizeHtmlContent } from '@/lib/services/content-safety';
import { dispatch } from '@/modules/notifications/dispatcher';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { generateDigestSummary } from '@/lib/services/digest';
import { readAlreadyBilled, runGuardedWorker } from './_shared';
import { fetchJobMessages, filterThreadSubscribers } from './ai-jobs-shared';
import type { DailyDigestJobData, JobMessageData } from '../types';

// ------------------------------------------------------------------
// daily-digest
// ------------------------------------------------------------------

async function generateDailyDigest(
  messages: JobMessageData[],
  subscriberIds: string[],
  threadId: string,
  alreadyBilled?: string
) {
  // Resolve recipients before spending AI budget or dispatching content.
  const recipients = await filterThreadSubscribers(threadId, subscriberIds);
  logger.info(`Generating daily digest for ${recipients.length} subscribers`);
  if (recipients.length === 0) return { digestLength: 0, skipped: true };

  const result = await runGuardedWorker('daily-digest', AiCallPath.DAILY_DIGEST, 'global', () => generateDigestSummary(messages), { alreadyBilled });
  // No provider configured (or malformed result) — nothing worth notifying about.
  if (!result.ok || !result.value) return { digestLength: 0, skipped: true };
  const digest = sanitizeHtmlContent(result.value);
  await dispatch({
    recipients: { userIds: recipients },
    category: 'AI_INSIGHT',
    title: 'Daily Digest',
    message: digest,
    data: { type: 'daily_digest' },
  });
  return { digestLength: digest.length };
}

export async function handleDailyDigestJob(data: DailyDigestJobData) {
  logger.info('[worker:ai] daily-digest job');
  const { messageIds, subscriberIds, threadId } = data;
  if (!messageIds || !subscriberIds || !threadId) {
    throw new Error('Missing required fields: messageIds, subscriberIds, and threadId');
  }
  const messages = await fetchJobMessages(threadId, messageIds);
  return generateDailyDigest(messages, subscriberIds, threadId, readAlreadyBilled(data));
}
