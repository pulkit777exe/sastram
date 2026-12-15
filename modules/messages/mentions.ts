'use server';

import { requireSession } from '@/modules/auth';
import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import { createServerAction } from '@/lib/utils/server-action';
import { searchMentionUsersSchema } from '@/modules/messages/schemas';
import { filterReadableUserIds, requireReadOrThrow } from '@/lib/thread-access';
import { actionSuccess, actionFailure } from '@/lib/utils/server-action';

function buildHandle(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9.-]/g, '');
  return cleaned || 'user';
}

export const searchMentionUsers = createServerAction(
  { schema: searchMentionUsersSchema, actionName: 'searchMentionUsers' },
  async ({ threadId, query }) => {
    const session = await requireSession(false);

    try {
      const threadAccess = await requireReadOrThrow(threadId, session.user.id, session.user.role);

      // Name-only search: matching by email turns the picker into an account
      // enumeration oracle. Candidate IDs are then filtered by thread access so
      // the picker does not offer people who cannot read a private thread.
      const candidates = await prisma.user.findMany({
        where: {
          deletedAt: null,
          id: { not: session.user.id },
          name: { contains: query, mode: 'insensitive' },
        },
        select: {
          id: true,
          name: true,
          image: true,
        },
        orderBy: { followerCount: 'desc' },
        take: 20,
      });
      const readableIds = new Set(
        await filterReadableUserIds(threadAccess, candidates.map((user) => user.id))
      );
      const users = candidates.filter((user) => readableIds.has(user.id)).slice(0, 5);

      const mapped = users.flatMap((user) => {
        if (!user.name) return [];
        return [{
          id: user.id,
          name: user.name,
          image: user.image,
          handle: buildHandle(user.name),
        }];
      });

      return actionSuccess(mapped);
    } catch (error) {
      logger.error('[searchMentionUsers]', error);
      return actionFailure('INTERNAL_ERROR', 'Something went wrong');
    }
  }
);
