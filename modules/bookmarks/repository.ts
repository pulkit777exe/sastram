import { prisma } from '@/lib/infrastructure/prisma';
import { cache } from 'react';
import { logger } from '@/lib/infrastructure/logger';
import { computeHasMore } from '@/lib/db/pagination';
import { visibilityFilter } from '@/lib/thread-access';
import type { Role } from '@prisma/client';

const BOOKMARK_THREAD_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
  messageCount: true,
  createdAt: true,
  updatedAt: true,
  creator: { select: { id: true, name: true, image: true } },
} as const;

export async function bookmarkThread(userId: string, threadId: string) {
  return prisma.userBookmark.upsert({
    where: { userId_threadId: { userId, threadId } },
    update: {},
    create: { userId, threadId },
  });
}

export async function unbookmarkThread(userId: string, threadId: string) {
  try {
    await prisma.userBookmark.delete({
      where: { userId_threadId: { userId, threadId } },
    });
    return { id: '' };
  } catch (err) {
    // Missing bookmark is idempotent success; real DB errors must surface
    // so the action reports failure instead of a false success.
    if ((err as { code?: string })?.code === 'P2025') {
      return { id: '' };
    }
    logger.error('[bookmarks] unbookmarkThread failed', { userId, threadId, error: err });
    throw err;
  }
}

export const getUserBookmarks = cache(
  async (userId: string, limit: number = 20, offset: number = 0, viewerId?: string, viewerRole?: Role | null, search?: string) => {
    try {
      const vf = await visibilityFilter(viewerId, viewerRole);
      const trimmedSearch = search?.trim() ?? '';
      const threadWhere = {
        deletedAt: null,
        ...vf,
        ...(trimmedSearch
          ? {
              OR: [
                { name: { contains: trimmedSearch, mode: 'insensitive' as const } },
                { description: { contains: trimmedSearch, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      };
      const where = { userId, thread: threadWhere };
      const [bookmarks, total] = await Promise.all([
        prisma.userBookmark.findMany({
          where,
          include: {
            thread: {
              select: BOOKMARK_THREAD_SELECT,
            },
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        prisma.userBookmark.count({ where }),
      ]);

      return {
        bookmarks: bookmarks.map((bookmark) => bookmark.thread),
        total,
        hasMore: computeHasMore(offset, limit, total),
      };
    } catch (error) {
      logger.error('[getUserBookmarks]', error);
      return { bookmarks: [], total: 0, hasMore: false };
    }
  }
);

export const isBookmarked = cache(async (userId: string, threadId: string): Promise<boolean> => {
  try {
    const bookmark = await prisma.userBookmark.findUnique({
      where: { userId_threadId: { userId, threadId } },
      select: { id: true },
    });

    return bookmark !== null;
  } catch {
    return false;
  }
});