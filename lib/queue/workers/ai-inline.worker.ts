import { logger } from '@/lib/infrastructure/logger';
import { prisma } from '@/lib/infrastructure/prisma';
import { AI_REPLY_LIMIT_CONTENT, buildAiReplyFailureContent } from '@/modules/ai-reply/failure';
import { consumeQuota, refundDailyQuota } from '@/lib/services/daily-quota';
import { runGuardedWorker, readAlreadyBilled } from './_shared';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import {
  fetchThreadContext,
  createAiReplyMessageTx,
  getOrCreateAiUser,
  streamAiReplyToMessage,
} from '@/modules/ai-reply/service';
import type { AIInlineJobData } from '../types';

interface ParentMessage {
  id: string;
  depth: number;
  threadId: string;
  deletedAt: Date | null;
}

/** Persisted limit reply for worker-billed quota denial (terminal). */
async function persistLimitReply(parent: ParentMessage): Promise<string> {
  const aiUser = await getOrCreateAiUser();
  const aiMessage = await createAiReplyMessageTx({
    threadId: parent.threadId,
    parentId: parent.id,
    parentDepth: parent.depth,
    aiUserId: aiUser.id,
  });
  await prisma.message.update({
    where: { id: aiMessage.id },
    data: { content: AI_REPLY_LIMIT_CONTENT },
  });
  return aiMessage.id;
}

async function generateAIInlineResponse(args: {
  parent: ParentMessage;
  existingAiMessage: { id: string } | null;
  query: string;
}) {
  const { parent, query } = args;
  let aiMessage: { id: string } | null = args.existingAiMessage;

  try {
    const context = await fetchThreadContext(parent.threadId);

    if (aiMessage) {
      logger.info(`[worker:ai] Reusing existing AI message ${aiMessage.id} for parent ${parent.id} (retry)`);
    } else {
      const aiUser = await getOrCreateAiUser();
      aiMessage = await createAiReplyMessageTx({
        threadId: parent.threadId,
        parentId: parent.id,
        parentDepth: parent.depth,
        aiUserId: aiUser.id,
      });
    }

    // Deep module handles throttled streaming + final sanitize in one place
    await streamAiReplyToMessage({
      query,
      context,
      aiMessageId: aiMessage.id,
    });
  } catch (error) {
    logger.error('[worker:ai] AI inline generation failed:', error);

    const failureMessage = buildAiReplyFailureContent(error);

    if (aiMessage) {
      await prisma.message.update({
        where: { id: aiMessage.id },
        data: { content: failureMessage },
      });
    }
  }

  logger.info('[worker:ai] AI inline job complete');
  return { queued: true, handled: true, aiMessageId: aiMessage?.id };
}

export async function handleAIInlineJob(data: AIInlineJobData) {
  logger.info('[worker:ai] ai-inline job');
  const { messageId, threadId, query } = data;
  if (!messageId || !threadId || !query) {
    throw new Error('Missing required fields: messageId, threadId, query');
  }
  // Legacy in-flight jobs stamped at post time: skip quota+spend as before.
  const alreadyBilled = readAlreadyBilled(data);

  const parent = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, depth: true, threadId: true, deletedAt: true },
  });

  if (!parent) {
    logger.error('[worker:ai] Parent message not found', { messageId });
    return { queued: false, handled: false, error: 'Parent message not found' };
  }

  if (parent.deletedAt !== null) {
    // Terminal skip: never create/stream a reply under a deleted parent.
    logger.info('[worker:ai] Skipping AI reply for deleted parent message', { messageId });
    return { queued: false, handled: false, skipped: true, error: 'Parent message deleted' };
  }

  // Existing-reply check FIRST: idempotent redelivery must not re-bill.
  const existingAiMessage = await prisma.message.findFirst({
    where: { threadId, parentId: parent.id, isAiResponse: true },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });
  const reuseExisting = existingAiMessage !== null;

  // Billing order quota -> spend (mirrors lib/ai/guard.ts), both before
  // generation. Unstamped jobs (primary atomic design) bill here; legacy
  // alreadyBilled jobs and reuse redeliveries skip both.
  const skipBilling = Boolean(alreadyBilled) || reuseExisting;
  let quotaConsumed = false;
  if (!skipBilling) {
    if (data.userId) {
      const quota = await consumeQuota('inline', { userId: data.userId, threadId });
      if (!quota.allowed) {
        const aiMessageId = await persistLimitReply(parent);
        logger.info('[worker:ai] daily @sai limit reached — persisted limit reply', {
          messageId,
          userId: data.userId,
        });
        return { queued: true, handled: true, aiMessageId, limited: true };
      }
      quotaConsumed = true;
    } else {
      // Legacy unstamped payload without userId: quota cannot be attributed
      // — skip it (spend still gated below) instead of charging a shared
      // empty-user bucket.
      logger.warn('[worker:ai] unstamped ai-inline job without userId — skipping daily quota (legacy payload)');
    }
  }

  const result = await runGuardedWorker(
    'ai-inline',
    AiCallPath.AI_INLINE_REPLY,
    threadId,
    () => generateAIInlineResponse({ parent, existingAiMessage, query }),
    { alreadyBilled, skipBilling }
  );
  if (!result.ok) {
    // Spend/gate denied before generation ran: refund quota consumed above
    // (mirrors the old post-time spend-denial refund). Generation failures
    // do NOT reach here — generateAIInlineResponse persists a failure reply
    // and returns handled, so quota intentionally stays consumed there.
    if (quotaConsumed && data.userId) {
      await refundDailyQuota('inline', { userId: data.userId, threadId });
    }
    return { queued: false, handled: false, skipped: true };
  }
  return result.value;
}
