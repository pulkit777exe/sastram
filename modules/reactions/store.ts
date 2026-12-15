export interface ReactionRecord {
  messageId: string;
  userId: string;
  emoji: string;
}

export interface ReactionSideEffectsPort {
  recordActivity: (args: {
    userId: string;
    type: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
}

/**
 * Data seam behind reaction writes. The default implementation delegates to
 * the repository; tests inject an in-memory fake. Lets `toggleReactionCore`
 * run DB-free (auth resolution + toggle + count all behind the seam).
 */
export interface ReactionStore {
  /** Thread id, or null when the message is missing or soft-deleted. */
  resolveThreadId(messageId: string): Promise<string | null>;
  getReaction(messageId: string, userId: string, emoji: string): Promise<ReactionRecord | null>;
  addReaction(messageId: string, userId: string, emoji: string): Promise<void>;
  removeReaction(messageId: string, userId: string, emoji: string): Promise<void>;
  countByEmoji(messageId: string, emoji: string): Promise<number>;
}

export interface ReactionDeps {
  sideEffects?: ReactionSideEffectsPort;
  store?: ReactionStore;
}

import { prisma } from '@/lib/infrastructure/prisma';
import {
  addReaction as repoAddReaction,
  removeReaction as repoRemoveReaction,
  getUserReaction as repoGetUserReaction,
} from './repository';

/** Prisma-backed store — the production adapter for `ReactionStore`. */
export const prismaReactionStore: ReactionStore = {
  async resolveThreadId(messageId) {
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: { threadId: true, deletedAt: true },
    });
    if (!message || message.deletedAt !== null) return null;
    return message.threadId;
  },
  async getReaction(messageId, userId, emoji) {
    const found = await repoGetUserReaction(messageId, userId, emoji);
    return found ? { messageId, userId, emoji } : null;
  },
  async addReaction(messageId, userId, emoji) {
    await repoAddReaction(messageId, userId, emoji);
  },
  async removeReaction(messageId, userId, emoji) {
    await repoRemoveReaction(messageId, userId, emoji);
  },
  async countByEmoji(messageId, emoji) {
    return prisma.reaction.count({ where: { messageId, emoji } });
  },
};

/** In-memory store for tests — no DB required. */
export function createFakeReactionStore(seed: { messageThreads?: Record<string, string>; deletedMessageIds?: string[]; reactions?: { messageId: string; userId: string; emoji: string }[] } = {}): ReactionStore & {
  reactions: { messageId: string; userId: string; emoji: string }[];
} {
  const threads = new Map(Object.entries(seed.messageThreads ?? {}));
  const deleted = new Set(seed.deletedMessageIds ?? []);
  const reactions = [...(seed.reactions ?? [])];
  return {
    reactions,
    async resolveThreadId(messageId) {
      if (deleted.has(messageId)) return null;
      return threads.get(messageId) ?? null;
    },
    async getReaction(messageId, userId, emoji) {
      return reactions.find((r) => r.messageId === messageId && r.userId === userId && r.emoji === emoji) ?? null;
    },
    async addReaction(messageId, userId, emoji) {
      if (!(await this.getReaction(messageId, userId, emoji))) reactions.push({ messageId, userId, emoji });
    },
    async removeReaction(messageId, userId, emoji) {
      const index = reactions.findIndex((r) => r.messageId === messageId && r.userId === userId && r.emoji === emoji);
      if (index >= 0) reactions.splice(index, 1);
    },
    async countByEmoji(messageId, emoji) {
      return reactions.filter((r) => r.messageId === messageId && r.emoji === emoji).length;
    },
  };
}
