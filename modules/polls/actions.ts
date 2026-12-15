'use server';

import { requireSession } from '@/modules/auth';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/infrastructure/prisma';
import {
  createPoll as createPollRepo,
  voteOnPoll as voteOnPollRepo,
  closePoll as closePollRepo,
  getPollResults as getPollResultsRepo,
  getUserVote as getUserVoteRepo,
  getPollById as getPollByIdRepo,
  getPollByThreadId as getPollByThreadIdRepo,
  resolveMarketPoll as resolveMarketPollRepo,
} from './repository';
import { createPollSchema, voteOnPollSchema } from './schemas';
import { z } from 'zod';
import { ROUTES } from '@/lib/config/routes';
import { logger } from '@/lib/infrastructure/logger';
import { createServerAction, withValidation } from '@/lib/utils/server-action';
import { AppError, isPrismaUniqueConstraintError } from '@/lib/utils/errors';
import { threadIdSchema } from '@/lib/utils/validation-common';
import { actionFailure, actionSuccess, toActionErrorCode } from '@/lib/utils/server-action';
import { requireManageOrThrow, requireReadOrThrow, requireWriteOrThrow } from '@/lib/thread-access';
import { validatePollExpiry } from './validate';
import { rateLimit } from '@/lib/services/rate-limit';
import type { Role } from '@prisma/client';

const pollIdSchema = z.object({ pollId: z.string().cuid() });

const resolveMarketPollSchema = z.object({
  pollId: z.string().cuid(),
  resolvedOptionIndex: z.number().int().min(0),
});

function isVotingClosed(poll: { isActive: boolean; expiresAt: Date | null }): boolean {
  return !poll.isActive || isPollExpired(poll.expiresAt);
}

function validatePollVoteAccess(
  poll: NonNullable<Awaited<ReturnType<typeof getPollByIdRepo>>>
): ReturnType<typeof actionFailure> | null {
  if (isVotingClosed(poll)) {
    return actionFailure('CONFLICT', 'Voting is closed for this poll');
  }
  return null;
}

function internalError() {
  return actionFailure('INTERNAL_ERROR', 'Something went wrong');
}

function pollNotFound() {
  return actionFailure('NOT_FOUND', 'Poll not found');
}

function notAMember() {
  return actionFailure('FORBIDDEN', 'You are not a member of this thread');
}

function revalidatePollThread(slugOrId: string) {
  revalidatePath(ROUTES.THREAD(slugOrId));
}

function toActionError(error: unknown) {
  if (AppError.isAppError(error)) {
    const code = toActionErrorCode(error.code);
    return actionFailure(code, error.message);
  }
  return null;
}

function isPollExpired(expiresAt: Date | null): boolean {
  if (expiresAt === null) {
    return false;
  }
  return expiresAt.getTime() < Date.now();
}

function validateOptionIndexBounds(
  poll: NonNullable<Awaited<ReturnType<typeof getPollByIdRepo>>>,
  optionIndex: number
): ReturnType<typeof actionFailure> | null {
  const rawOptions = (poll as unknown as { options: unknown }).options;
  const options = Array.isArray(rawOptions) ? rawOptions : [];
  if (optionIndex < 0 || optionIndex >= options.length) {
    return actionFailure('VALIDATION_ERROR', 'Invalid option index');
  }
  return null;
}

async function checkPollVoteRateLimit(userId: string): Promise<ReturnType<typeof actionFailure> | null> {
  try {
    const rl = await rateLimit({ key: `poll-vote:${userId}`, type: 'api' });
    if (!rl.success) return actionFailure('RATE_LIMITED', 'Too many vote attempts, try later');
    return null;
  } catch {
    return null;
  }
}

export const createPollAction = withValidation(
  createPollSchema,
  'createPoll',
  async ({ threadId, messageId, question, options, expiresAt }) => {
    try {
      const expiryError = validatePollExpiry(expiresAt ?? null);
      if (expiryError) {
        return actionFailure('VALIDATION_ERROR', expiryError);
      }
      const session = await requireSession();
      try {
        await requireManageOrThrow(threadId, session.user.id, session.user.role);
      } catch (error) {
        if (AppError.isAppError(error)) {
          if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
          return actionFailure('FORBIDDEN', 'Insufficient permissions to create poll');
        }
        throw error;
      }

      // Verify that if messageId is provided, it belongs to the given threadId.
      if (messageId) {
        const message = await prisma.message.findUnique({
          where: { id: messageId },
          select: { threadId: true, deletedAt: true },
        });
        if (!message || message.threadId !== threadId) {
          return actionFailure('FORBIDDEN', 'messageId must belong to the specified threadId');
        }
        if (message.deletedAt !== null) {
          return actionFailure('NOT_FOUND', 'Message not found');
        }
      }

      const poll = await createPollRepo(threadId, question, options, expiresAt ?? undefined, messageId);

      logger.info('[createPoll] Poll created', {
        pollId: poll.id,
        threadId,
        messageId,
        createdBy: session.user.id,
      });

      // Revalidate the real thread page — needs the slug, not the id.
      const thread = await prisma.thread.findUnique({ where: { id: threadId }, select: { slug: true } });
      if (thread) revalidatePollThread(thread.slug);
      return actionSuccess(poll);
    } catch (err) {
      logger.error('[createPoll]', { error: err });
      return internalError();
    }
  }
);

export const voteOnPollAction = withValidation(
  voteOnPollSchema,
  'voteOnPoll',
  async ({ pollId, optionIndex }) => {
    try {
      const session = await requireSession();

      const rateLimited = await checkPollVoteRateLimit(session.user.id);
      if (rateLimited) return rateLimited;

      const poll = await getPollByIdRepo(pollId);
      if (poll === null) {
        return pollNotFound();
      }

      const boundsError = validateOptionIndexBounds(poll, optionIndex);
      if (boundsError) return boundsError;

      // Write gate (voting mutates): distinguishes thread-not-found
      // (NOT_FOUND → pollNotFound) from no-access (FORBIDDEN → notAMember)
      // in one load.
      try {
        await requireWriteOrThrow(poll.threadId, session.user.id, session.user.role);
      } catch (error) {
        if (AppError.isAppError(error)) {
          if (error.code === 'NOT_FOUND') return pollNotFound();
          return notAMember();
        }
        throw error;
      }

      const accessError = validatePollVoteAccess(poll);
      if (accessError !== null) return accessError;

      await voteOnPollRepo(pollId, session.user.id, optionIndex);

      if (poll.thread?.slug) {
        revalidatePollThread(poll.thread.slug);
      }

      return actionSuccess(null);
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        return actionFailure('CONFLICT', 'You have already voted on this poll');
      }
      const mapped = toActionError(err);
      if (mapped !== null) return mapped;
      logger.error('[voteOnPoll]', { error: err });
      return internalError();
    }
  }
);

export const closePollAction = createServerAction(
  { schema: pollIdSchema, actionName: 'closePoll' },
  async ({ pollId }) => {
    try {
      const session = await requireSession();

      const poll = await getPollByIdRepo(pollId);
      if (poll === null) {
        return pollNotFound();
      }

      await requireManageOrThrow(poll.threadId, session.user.id, session.user.role);

      await closePollRepo(pollId);

      if (poll.thread?.slug) {
        revalidatePollThread(poll.thread.slug);
      }

      return actionSuccess(null);
    } catch (error) {
      if (AppError.isAppError(error)) {
        if (error.code === 'NOT_FOUND') return actionFailure('NOT_FOUND', 'Thread not found');
        if (error.code === 'FORBIDDEN') return actionFailure('FORBIDDEN', 'Insufficient permissions');
      }
      logger.error('[closePoll]', error);
      return internalError();
    }
  }
);

/**
 * Single owner of the Poll Market resolve invariant: existence, market-ness,
 * still-active, option bounds, then manage rights. The
 * `/api/polls/[pollId]/resolve` route is a thin protocol adapter over this —
 * it owns session/rate-limit/transport only.
 */
export const resolveMarketPollAction = createServerAction(
  { schema: resolveMarketPollSchema, actionName: 'resolveMarketPoll' },
  async ({ pollId, resolvedOptionIndex }) => {
    try {
      const session = await requireSession();

      const poll = await getPollByIdRepo(pollId);
      if (poll === null) {
        return pollNotFound();
      }
      if (!poll.isMarket) {
        return actionFailure('VALIDATION_ERROR', 'Not a market poll');
      }
      if (!poll.isActive) {
        return actionFailure('CONFLICT', 'Poll already resolved');
      }

      const boundsError = validateOptionIndexBounds(poll, resolvedOptionIndex);
      if (boundsError !== null) {
        return boundsError;
      }

      try {
        await requireManageOrThrow(poll.threadId, session.user.id, session.user.role);
      } catch (error) {
        const actionError = toActionError(error);
        if (actionError !== null) return actionError;
        return actionFailure('FORBIDDEN', 'Insufficient permissions');
      }

      const updated = await resolveMarketPollRepo(pollId, resolvedOptionIndex);

      if (poll.thread?.slug) {
        revalidatePollThread(poll.thread.slug);
      }

      return actionSuccess({ pollId: updated.id, resolvedOptionIndex: updated.resolvedOptionIndex });
    } catch (error) {
      logger.error('[resolveMarketPoll]', error);
      return internalError();
    }
  }
);

export const getPollResultsAction = createServerAction(
  { schema: pollIdSchema, actionName: 'getPollResults' },
  async ({ pollId }) => {
    try {
      const session = await requireSession();
      // Resolve the thread BEFORE touching poll data so access is checked first.
      const fullPoll = await getPollByIdRepo(pollId);
      if (!fullPoll) {
        return pollNotFound();
      }
      if (fullPoll.threadId) {
        await requireReadOrThrow(fullPoll.threadId, session.user.id, session.user.role as Role);
      }
      const poll = await getPollResultsRepo(pollId);
      if (poll === null) {
        return pollNotFound();
      }
      return actionSuccess(poll);
    } catch (error) {
      if (AppError.isAppError(error)) {
        throw error;
      }
      logger.error('[getPollResults]', error);
      return internalError();
    }
  }
);

export const getUserVoteAction = createServerAction(
  { schema: pollIdSchema, actionName: 'getUserVote' },
  async ({ pollId }) => {
    try {
      const session = await requireSession();
      const fullPoll = await getPollByIdRepo(pollId);
      if (!fullPoll) {
        return pollNotFound();
      }
      if (fullPoll.threadId) {
        await requireReadOrThrow(fullPoll.threadId, session.user.id, session.user.role as Role);
      }
      const vote = await getUserVoteRepo(pollId, session.user.id);
      return actionSuccess(vote);
    } catch (error) {
      const mapped = toActionError(error);
      if (mapped !== null) {
        return mapped;
      }
      logger.error('[getUserVote]', error);
      return internalError();
    }
  }
);

export const getPollByThreadAction = createServerAction(
  { schema: threadIdSchema, actionName: 'getPollByThread' },
  async ({ threadId }) => {
    try {
      const session = await requireSession();
      await requireReadOrThrow(threadId, session.user.id, session.user.role as Role);
      const poll = await getPollByThreadIdRepo(threadId);
      if (poll === null) {
        return pollNotFound();
      }
      return actionSuccess(poll);
    } catch (error) {
      const mapped = toActionError(error);
      if (mapped !== null) {
        return mapped;
      }
      logger.error('[getPollByThread]', error);
      return internalError();
    }
  }
);
