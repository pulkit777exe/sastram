import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import { infraMessageSideEffects } from '@/modules/messages/infra-effects';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';
import { enqueueOutbox } from '@/lib/services/outbox';
import { AIJobType } from '@/lib/queue/config';
import { extractAiInlineQuery } from '@/modules/messages/ai-inline';
import { AppError } from '@/lib/utils/errors';
import {
  MessageModerationPipeline,
  type MessageLike,
  type ConversationContext,
  type ModerationResult,
} from '@/lib/services/moderation';

export type { MessageLike, ConversationContext, ModerationResult };

/** Pipeline result plus persisted-message facts the post action needs. */
export type ProcessMessageResult = ModerationResult & {
  /** True when a background @sai outbox row committed with the message. */
  aiInlineQueued?: boolean;
};

const MAX_REPLY_DEPTH = 4;

function computeReplyDepth(parentDepth: number): number {
  const nextDepth = parentDepth + 1;
  if (nextDepth > MAX_REPLY_DEPTH) {
    return MAX_REPLY_DEPTH;
  }
  return nextDepth;
}

function toAttachmentType(raw: string | undefined): 'IMAGE' | 'GIF' | 'VIDEO' | 'FILE' | 'PDF' {
  if (raw === 'GIF' || raw === 'VIDEO' || raw === 'FILE' || raw === 'IMAGE' || raw === 'PDF') {
    return raw;
  }
  return 'IMAGE';
}

async function resolveReplyDepth(parentId: string | null, expectedThreadId?: string): Promise<number> {
  if (!parentId) return 0;
  const parent = await prisma.message.findUnique({
    where: { id: parentId },
    select: { depth: true, threadId: true },
  });
  if (!parent) return 0;
  if (expectedThreadId && parent.threadId !== expectedThreadId) {
    throw new AppError('Parent message belongs to a different thread', 'VALIDATION_ERROR', 400);
  }
  return computeReplyDepth(parent.depth);
}

function buildAttachmentCreate(
  attachments?: Array<{ url: string; type?: string; name?: string | null; size?: number | null }>
): { create: Array<{ url: string; type: 'IMAGE' | 'GIF' | 'VIDEO' | 'FILE' | 'PDF'; name: string | null; size: bigint | null }> } | undefined {
  if (!attachments?.length) return undefined;
  const creates = attachments.map((att) => {
    let size: bigint | null;
    if (att.size !== undefined && att.size !== null) {
      size = BigInt(att.size);
    } else {
      size = null;
    }
    return {
      url: att.url,
      type: toAttachmentType(att.type),
      name: att.name ?? null,
      size,
    };
  });
  return { create: creates };
}

export class MessageService {
  private pipeline = new MessageModerationPipeline();

  /** Pipeline verdict only — no message/poll/counter writes (edit path). */
  async evaluateMessage(
    message: MessageLike,
    context: ConversationContext
  ): Promise<ModerationResult> {
    return this.pipeline.process(message, context);
  }

  async processMessage(
    message: MessageLike,
    context: ConversationContext,
    // Kept for call-site compatibility; verdicts gate writes before any
    // side effect could run against a persisted message.
    _sideEffects: MessageSideEffectsPort = infraMessageSideEffects,
    options?: { clientStreams?: boolean }
  ): Promise<ProcessMessageResult> {
    const result = await this.evaluateMessage(message, context);

    // Degraded REVIEW (AI outage/spend/no-key, degradedMl) fail-opens past
    // regex; evidence REVIEW/FLAG/BLOCK still reject before any write.
    const degradedAllow = result.action === 'REVIEW' && result.degradedMl === true;
    if (degradedAllow) {
      logger.warn('moderation degraded', {
        reason: result.reason,
        threadId: message.threadId,
        authorId: message.authorId,
      });
    }

    if (result.action !== 'ALLOW' && !degradedAllow) {
      // No Report row: Report.messageId requires a persisted message, and
      // blocked content must never be persisted (reads filter only
      // deletedAt). The attempt is logged instead.
      logger.warn('[moderation-processor] message blocked before publish', {
        action: result.action,
        reason: result.reason,
        threadId: message.threadId,
        authorId: message.authorId,
      });
      return result;
    }

    try {
      const depth = await resolveReplyDepth(message.parentId ?? null, message.threadId);
      const attachmentCreate = buildAttachmentCreate(message.attachments);

      // Background @sai rows commit atomically with the message (also on
      // degraded-allow). Client-streamed replies skip the job entirely.
      // No alreadyBilled stamp: the worker bills quota+spend at generation.
      const aiQuery = options?.clientStreams ? null : extractAiInlineQuery(message.content);

      const created = await prisma.$transaction(async (tx) => {
        const msg = await tx.message.create({
          data: {
            content: message.content,
            threadId: message.threadId,
            senderId: message.authorId,
            parentId: message.parentId ?? null,
            depth,
            attachments: attachmentCreate,
          },
          include: {
            attachments: true
          }
        });

        if (aiQuery) {
          await enqueueOutbox(tx, AIJobType.GENERATE_AI_INLINE, {
            messageId: msg.id,
            threadId: message.threadId,
            userId: message.authorId,
            query: aiQuery,
          });
        }

        if (message.poll) {
          await tx.poll.create({
            data: {
              threadId: message.threadId,
              messageId: msg.id,
              question: message.poll.question,
              options: message.poll.options,
              expiresAt: message.poll.expiresAt ? new Date(message.poll.expiresAt) : null,
              isActive: true
            }
          });
        }

        if (message.parentId) {
          await tx.message.update({
            where: { id: message.parentId },
            data: { replyCount: { increment: 1 } },
          });
        }

        await tx.thread.update({
          where: { id: message.threadId },
          data: { messageCount: { increment: 1 } },
        });

        return msg;
      });

      return {
        ...result,
        messageId: created.id,
        aiInlineQueued: aiQuery !== null,
        message: {
          ...created,
          sender: null,
          thread: null,
          attachments: created.attachments ?? [],
        },
      };
    } catch (error) {
      if (AppError.isAppError(error)) throw error;
      logger.error('Message processing error:', error);
      throw new Error(
        `Failed to process message: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
