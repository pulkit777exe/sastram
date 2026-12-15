'use server';

import { prisma } from '@/lib/infrastructure/prisma';
import { requireSession } from '@/modules/auth';
import { logger } from '@/lib/infrastructure/logger';
import { sanitizeContent } from '@/lib/services/content-safety';
import { evaluateIncomingMessage } from './moderation-hooks';
import { createServerAction } from '@/lib/utils/server-action';
import { recordActivity } from '@/modules/activity/repository';
import {
  requireManageOrThrow,
  requireReadOrThrow,
  requireWriteOrThrow,
} from '@/lib/thread-access';
import { actionSuccess, actionFailure, type ActionResult } from '@/lib/utils/server-action';
import { AppError, isPrismaUniqueConstraintError } from '@/lib/utils/errors';
import {
  editMessageSchema,
  pinMessageSchema,
  getMessageEditHistorySchema,
} from '@/modules/messages/schemas';

// Generic copy only: never surface internal verdicts/reason codes to users;
// server logs keep the codes.
const BLOCKED_MESSAGE = 'Message blocked by content filter';

function buildBlockedResult(message: string): ActionResult<{ ok: false }> {
  return {
    data: { ok: false },
    error: message,
    errorCode: 'FORBIDDEN',
    ok: false,
  };
}

export const editMessage = createServerAction(
  { schema: editMessageSchema, actionName: 'editMessage' },
  async ({ messageId, content }) => {
    const session = await requireSession();

    try {
      const message = await prisma.message.findUnique({
        where: { id: messageId, deletedAt: null },
        select: { senderId: true, content: true, threadId: true },
      });

      if (!message) {
        return actionFailure('NOT_FOUND', 'Message not found');
      }

      if (message.senderId !== session.user.id) {
        return actionFailure('FORBIDDEN', 'You can only edit your own messages');
      }

      try {
        await requireWriteOrThrow(message.threadId, session.user.id, session.user.role);
      } catch (error) {
        if (AppError.isAppError(error)) {
          if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
          return actionFailure('FORBIDDEN', 'No access to this thread');
        }
        throw error;
      }

      // Moderate the new content through the same pipeline as a new post.
      // Pipeline-only (no message creation) so an edit cannot leave a
      // phantom duplicate; prevents editing benign content into prohibited
      // content after the gate has already passed.
      const safeContent = sanitizeContent(content);
      const moderationResult = await evaluateIncomingMessage({
        threadId: message.threadId,
        authorId: session.user.id,
        content: safeContent,
        parentId: null,
      });
      if (moderationResult.degradedMl === true) {
        logger.warn('moderation degraded', {
          reason: moderationResult.reason,
          threadId: message.threadId,
          authorId: session.user.id,
        });
      }
      if (!moderationResult.success) {
        return buildBlockedResult(BLOCKED_MESSAGE);
      }
      // Conditional write: a delete landing after the read/moderation above
      // must not resurrect content or leave an orphan edit-history row.
      let editApplied = false;
      await prisma.$transaction(async (tx) => {
        const updated = await tx.message.updateMany({
          where: { id: messageId, deletedAt: null },
          data: {
            content: safeContent,
            isEdited: true,
          },
        });
        if (updated.count === 0) return;
        editApplied = true;
        await tx.messageEdit.create({
          data: {
            messageId,
            content: message.content,
          },
        });
      });
      if (!editApplied) {
        return actionFailure('NOT_FOUND', 'Message not found');
      }

      // No path revalidation: the editing client applies the change in place
      // via onMessageUpdate, and other viewers get fresh data on navigation.
      return actionSuccess(null);
    } catch (error) {
      if (AppError.isAppError(error)) {
        if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
        if (error.code === 'FORBIDDEN') return actionFailure('FORBIDDEN', error.message);
      }
      logger.error('[editMessage]', error);
      return actionFailure('INTERNAL_ERROR', 'Something went wrong');
    }
  }
);

export const pinMessage = createServerAction(
  { schema: pinMessageSchema, actionName: 'pinMessage' },
  async ({ messageId }) => {
    const session = await requireSession();

    try {
      const message = await prisma.message.findUnique({
        where: { id: messageId, deletedAt: null },
        select: {
          isPinned: true,
          threadId: true,
        },
      });

      if (!message) {
        return actionFailure('NOT_FOUND', 'Message not found');
      }

      // Management gate resolves the thread ONCE (creator or global
      // MODERATOR/ADMIN — the same set the old OWNER/MODERATOR role check
      // admitted, since OWNER was the creator and MODERATOR was global).
      await requireManageOrThrow(message.threadId, session.user.id, session.user.role);

      const shouldPin = !message.isPinned;

      try {
        await prisma.$transaction(async (tx) => {
          // Only one pinned message per thread — unpin the incumbent first.
          if (shouldPin) {
            await tx.message.updateMany({
              where: { threadId: message.threadId, isPinned: true, deletedAt: null },
              data: { isPinned: false },
            });
          }

          const updated = await tx.message.updateMany({
            where: { id: messageId, deletedAt: null },
            data: { isPinned: shouldPin },
          });
          if (updated.count === 0) {
            // Roll back the unpin above via the transaction abort.
            throw new AppError('Message not found', 'MESSAGE_NOT_FOUND', 404);
          }
        });
      } catch (error) {
        if (AppError.isAppError(error) && error.code === 'MESSAGE_NOT_FOUND') {
          return actionFailure('NOT_FOUND', 'Message not found');
        }
        // Concurrent pin won the partial-unique race (migration
        // messages_pinned_thread_uidx) — the loser conflicts, never double-pins.
        if (isPrismaUniqueConstraintError(error)) {
          return actionFailure('CONFLICT', 'Another message is already pinned in this thread');
        }
        throw error;
      }

      await recordActivity({
        userId: session.user.id,
        type: 'MESSAGE_UPDATED',
        entityType: 'Message',
        entityId: messageId,
      });

      // No path revalidation: the pinning client updates the pinned state in
      // place optimistically (with rollback on failure).
      return actionSuccess(null);
    } catch (error) {
      if (AppError.isAppError(error)) {
        if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
        if (error.code === 'FORBIDDEN')
          return actionFailure('FORBIDDEN', 'Insufficient permissions. Only moderators and owners can pin messages.');
      }
      logger.error('[pinMessage]', error);
      return actionFailure('INTERNAL_ERROR', 'Something went wrong');
    }
  }
);

export const getMessageEditHistory = createServerAction(
  { schema: getMessageEditHistorySchema, actionName: 'getMessageEditHistory' },
  async ({ messageId }) => {
    const session = await requireSession();

    try {
      const message = await prisma.message.findUnique({
        where: { id: messageId, deletedAt: null },
        select: { threadId: true },
      });

      if (!message) {
        return actionFailure('NOT_FOUND', 'Message not found');
      }

      await requireReadOrThrow(message.threadId, session.user.id, session.user.role);

      const edits = await prisma.messageEdit.findMany({
        where: { messageId },
        orderBy: { editedAt: 'desc' },
      });

      return actionSuccess(edits);
    } catch (error) {
      if (AppError.isAppError(error)) {
        if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
        if (error.code === 'FORBIDDEN') return actionFailure('FORBIDDEN', 'No access to this thread');
      }
      logger.error('[getMessageEditHistory]', error);
      return actionFailure('INTERNAL_ERROR', 'Something went wrong');
    }
  }
);
