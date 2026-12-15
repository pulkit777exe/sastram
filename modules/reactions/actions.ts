'use server';

import { z } from 'zod';
import { requireSession } from '@/modules/auth';
import { logger } from '@/lib/infrastructure/logger';
import { createServerAction } from '@/lib/utils/server-action';
import { requireWriteOrThrow } from '@/lib/thread-access';
import { infraReactionSideEffects } from '@/modules/reactions/effects';
import { prismaReactionStore } from '@/modules/reactions/store';
import type { ReactionDeps } from '@/modules/reactions/store';
import { actionSuccess, actionFailure } from '@/lib/utils/server-action';
import { isPrismaUniqueConstraintError } from '@/lib/utils/errors';

const toggleReactionSchema = z.object({
  messageId: z.string().cuid(),
  emoji: z.string().min(1).max(50),
});

type AuthorizedMessage = {
  session: Awaited<ReturnType<typeof requireSession>>;
  threadId: string;
};

async function requireMessageAccess(
  messageId: string,
  store: NonNullable<ReactionDeps['store']> = prismaReactionStore
): Promise<AuthorizedMessage | null> {
  const session = await requireSession();

  const threadId = await store.resolveThreadId(messageId);
  if (threadId === null) {
    return null;
  }

  // Toggle add/remove are writes — write gate (also rejects banned users).
  await requireWriteOrThrow(threadId, session.user.id, session.user.role);
  return { session, threadId };
}

export async function toggleReactionCore(
  input: { messageId: string; emoji: string },
  deps: ReactionDeps = {}
) {
  const { sideEffects = infraReactionSideEffects, store = prismaReactionStore } = deps;
  const authorized = await requireMessageAccess(input.messageId, store);
  if (authorized === null) {
    // Missing or soft-deleted (`resolveThreadId` returns null for both).
    return actionFailure('NOT_FOUND', 'Message not found');
  }

  const { messageId, emoji } = input;
  const userId = authorized.session.user.id;
  const existing = await store.getReaction(messageId, userId, emoji);

  if (existing) {
    await store.removeReaction(messageId, userId, emoji);
  } else {
    try {
      await store.addReaction(messageId, userId, emoji);
    } catch (error) {
      // A concurrent add won the unique race — already reacted.
      if (!isPrismaUniqueConstraintError(error)) throw error;
    }
  }

  // No revalidation: the client owns this state optimistically and we return
  // the authoritative post-toggle values so it can reconcile in place.
  const hasReacted = !existing;
  const likeCount = await store.countByEmoji(messageId, emoji);

  try {
    await sideEffects.recordActivity({
      userId,
      type: hasReacted ? 'REACTION_ADDED' : 'REACTION_REMOVED',
      entityType: 'Message',
      entityId: messageId,
      metadata: { emoji, threadId: authorized.threadId },
    });
  } catch (error) {
    // Best-effort: activity must not fail the toggle.
    logger.warn('[toggleReaction] recordActivity failed', error);
  }

  return actionSuccess({ hasReacted, likeCount });
}

export const toggleReaction = createServerAction(
  { schema: toggleReactionSchema, actionName: 'toggleReaction' },
  async ({ messageId, emoji }) => toggleReactionCore({ messageId, emoji })
);
