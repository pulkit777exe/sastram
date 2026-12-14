import { prisma } from '@/lib/infrastructure/prisma';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { AppError } from '@/lib/utils/errors';

const optionsSchema = z.array(z.string());

// Throw loudly on a malformed Json column rather than letting `undefined`
// options leak into the UI.
function parsePollOptions(raw: Prisma.JsonValue): string[] {
  const result = optionsSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`[Poll] options field has unexpected shape: ${result.error.message}`);
  }
  return result.data;
}

function pct(votes: number, totalVotes: number): number {
  if (totalVotes > 0) {
    return (votes / totalVotes) * 100;
  }
  return 0;
}

export async function createPoll(
  threadId: string,
  question: string,
  options: string[],
  expiresAt?: Date,
  messageId?: string,
  isMarket = false
) {
  return prisma.poll.create({
    data: {
      threadId,
      messageId,
      question,
      options: options as Prisma.InputJsonValue,
      expiresAt,
      isActive: true,
      isMarket,
    },
  });
}

export async function resolveMarketPoll(pollId: string, resolvedOptionIndex: number) {
  const poll = await prisma.poll.findUnique({ where: { id: pollId }, select: { isMarket: true, isActive: true } });
  if (!poll) throw new Error('Poll not found');
  if (!poll.isMarket) throw new Error('Not a market poll');
  if (!poll.isActive) throw new Error('Poll already closed');
  // Atomic claim: only the first concurrent resolver flips isActive.
  const claimed = await prisma.poll.updateMany({
    where: { id: pollId, isActive: true, isMarket: true },
    data: { resolvedOptionIndex, marketResolvedAt: new Date(), isActive: false },
  });
  if (claimed.count === 0) throw new Error('Poll already closed');
  const updated = await prisma.poll.findUnique({ where: { id: pollId } });
  if (!updated) throw new Error('Poll not found');
  return updated;
}

// Lock the poll row, then re-check open-ness inside the transaction so a
// vote cannot land after the poll closes/resolves. The unique constraint
// on [pollId, userId] remains the one-vote-per-user check.
export async function voteOnPoll(pollId: string, userId: string, optionIndex: number) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "polls" WHERE id = ${pollId} FOR UPDATE`;

    const poll = await tx.poll.findUnique({
      where: { id: pollId },
      select: { isActive: true, expiresAt: true },
    });
    if (!poll) throw new AppError('Poll not found', 'NOT_FOUND', 404);
    if (!poll.isActive || (poll.expiresAt !== null && poll.expiresAt.getTime() < Date.now())) {
      throw new AppError('Voting is closed for this poll', 'CONFLICT', 409);
    }

    return tx.pollVote.create({
      data: { pollId, userId, optionIndex },
    });
  });
}

export async function closePoll(pollId: string) {
  return prisma.poll.update({
    where: { id: pollId },
    data: { isActive: false },
  });
}

export async function getPollById(pollId: string) {
  const poll = await prisma.poll.findUnique({
    where: { id: pollId },
    select: {
      id: true,
      threadId: true,
      isActive: true,
      isMarket: true,
      expiresAt: true,
      options: true,
      thread: { select: { id: true, slug: true, createdBy: true } },
    },
  });

  if (!poll) return null;

  return {
    ...poll,
    options: parsePollOptions(poll.options),
  };
}

export async function getPollResults(pollId: string) {
  // groupBy keeps the tally in the DB instead of pulling every vote row.
  const [poll, voteCounts] = await Promise.all([
    prisma.poll.findUnique({
      where: { id: pollId },
      select: {
        id: true,
        question: true,
        options: true,
        isActive: true,
        expiresAt: true,
        isMarket: true,
        resolvedOptionIndex: true,
        marketResolvedAt: true,
        _count: { select: { votes: true } },
      },
    }),
    prisma.pollVote.groupBy({
      by: ['optionIndex'],
      where: { pollId },
      _count: { optionIndex: true },
    }),
  ]);

  if (!poll) return null;

  const options = parsePollOptions(poll.options);
  const totalVotes = poll._count.votes;

  const countByIndex = new Map<number, number>();
  for (const row of voteCounts) {
    countByIndex.set(row.optionIndex, row._count.optionIndex);
  }

  return {
    poll: {
      id: poll.id,
      question: poll.question,
      options,
      isActive: poll.isActive,
      expiresAt: poll.expiresAt,
      isMarket: (poll as unknown as { isMarket?: boolean }).isMarket ?? false,
      resolvedOptionIndex: (poll as unknown as { resolvedOptionIndex?: number | null }).resolvedOptionIndex ?? null,
      marketResolvedAt: (poll as unknown as { marketResolvedAt?: Date | null }).marketResolvedAt ?? null,
      totalVotes,
    },
    results: options.map((option, index) => {
      const votes = countByIndex.get(index) ?? 0;
      return {
        option,
        index,
        votes,
        percentage: pct(votes, totalVotes),
      };
    }),
  };
}

export async function getUserVote(pollId: string, userId: string) {
  return prisma.pollVote.findUnique({
    where: { pollId_userId: { pollId, userId } },
  });
}

export async function getPollByThreadId(threadId: string) {
  const poll = await prisma.poll.findFirst({
    where: { threadId },
    include: { _count: { select: { votes: true } } },
  });

  if (!poll) return null;

  return {
    ...poll,
    options: parsePollOptions(poll.options),
  };
}
