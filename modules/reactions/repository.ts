import { prisma } from '@/lib/infrastructure/prisma';

const userPreview = { select: { id: true, name: true, image: true } };

export async function addReaction(messageId: string, userId: string, emoji: string) {
  // Idempotent under concurrent double-adds (mirrors removeReaction's
  // count guard): skipDuplicates inserts at most one row, and only the
  // transaction that inserted may increment the denormalized counter.
  return prisma.$transaction(async (tx) => {
    const created = await tx.reaction.createMany({
      data: [{ messageId, userId, emoji }],
      skipDuplicates: true,
    });

    if (created.count > 0) {
      await tx.message.update({
        where: { id: messageId },
        data: { likeCount: { increment: 1 } },
      });
    }

    return tx.reaction.findUnique({
      where: { messageId_userId_emoji: { messageId, userId, emoji } },
      include: { user: userPreview },
    });
  });
}

export async function removeReaction(messageId: string, userId: string, emoji: string) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.reaction.deleteMany({
      where: { messageId, userId, emoji },
    });

    // Two concurrent "remove" calls can both observe the same reaction before
    // either deletes it. Only the transaction that actually removed a row may
    // decrement the denormalized counter, otherwise likeCount goes negative.
    if (result.count === 0) return result;

    await tx.message.update({
      where: { id: messageId },
      data: { likeCount: { decrement: 1 } },
    });

    return result;
  });
}

export async function getUserReaction(messageId: string, userId: string, emoji: string) {
  return prisma.reaction.findFirst({
    where: { messageId, userId, emoji },
  });
}
