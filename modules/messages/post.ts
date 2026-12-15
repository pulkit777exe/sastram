'use server';

import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/infrastructure/prisma';
import { requireSession } from '@/modules/auth';
import { logger } from '@/lib/infrastructure/logger';
import { sanitizeContent } from '@/lib/services/content-safety';
import { createMessageWithAttachmentsSchema } from '@/modules/messages/schemas';
import { getMessageLimiter } from '@/lib/services/rate-limit';
import { enforceNewAccountWriteLimit } from '@/lib/services/new-account-limits';
import { parseMentions, resolveUserMentions } from '@/modules/messages/mention-parser';
import { infraMessageSideEffects } from '@/modules/messages/infra-effects';
import { moderateIncomingMessage } from './moderation-hooks';
import { createMentionsForMessage } from './mentions-internal';
import { queueAiInlineIfRequested } from './ai-inline';
import { filterReadableUserIds, requireWriteOrThrow } from '@/lib/thread-access';
import { validatePollExpiry } from '@/modules/polls/validate';
import { createServerAction, type ActionResult } from '@/lib/utils/server-action';
import { actionSuccess, actionFailure } from '@/lib/utils/server-action';
import { AppError } from '@/lib/utils/errors';

const MAX_MENTIONS = 10;

// The composer posts FormData, so every field arrives as a string. Shape is
// validated here; the domain rules live in createMessageWithAttachmentsSchema.
const postMessageSchema = z.object({
  content: z.string(),
  threadId: z.string(),
  parentId: z.string().optional(),
  mentions: z.string().optional(),
  attachments: z.string().optional(),
  poll: z.string().optional(),
  clientStreams: z.enum(['0', '1']).optional(),
});

const messageInclude = {
  thread: { select: { id: true, name: true, slug: true } },
  sender: { select: { id: true, name: true, image: true } },
  attachments: true,
  poll: { include: { votes: true } },
} satisfies Prisma.MessageInclude;

type PostedMessage = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

interface PostMessageData {
  message: PostedMessage | null;
  pendingModeration: boolean | null;
  aiInlineQueued: boolean;
  aiInlineLimited: boolean;
  aiInlineStreaming: boolean;
}

function parseJsonField(raw: string | undefined): unknown {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseMentionsJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch (error) {
    logger.debug('[postMessage] ignoring malformed mentions payload', error);
    return [];
  }
}

function mergeMentions(baseMentions: string[], extraJson: string | undefined): string[] {
  const extraIds = parseMentionsJson(extraJson);
  if (extraIds.length === 0) return baseMentions;
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const id of [...extraIds, ...baseMentions]) {
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(id);
  }
  return merged;
}

async function gatherMentionIds(content: string, mentionsJson: string | undefined): Promise<string[]> {
  const parsedHandles = parseMentions(content).usernames;
  const resolvedHandles = await resolveUserMentions(parsedHandles, prisma);
  return mergeMentions(resolvedHandles, mentionsJson);
}

async function filterValidMentionIds(mentionIds: string[]): Promise<string[]> {
  if (!mentionIds.length) return [];
  const existing = await prisma.user.findMany({
    where: { id: { in: mentionIds }, deletedAt: null },
    select: { id: true },
  });
  const validSet = new Set(existing.map((u) => u.id));
  return mentionIds.filter((id) => validSet.has(id));
}

// Generic copy only: never surface internal verdicts/reason codes to users;
// server logs (moderation processor) keep the codes.
const BLOCKED_MESSAGE = 'Message blocked by content filter';

function buildBlockedResult(
  message: string,
  pendingModeration: boolean | null
): ActionResult<PostMessageData> {
  return {
    data: {
      message: null,
      pendingModeration,
      aiInlineQueued: false,
      aiInlineLimited: false,
      aiInlineStreaming: false,
    },
    error: message,
    errorCode: 'FORBIDDEN',
    ok: false,
  };
}

async function checkRateLimit(userId: string): Promise<boolean> {
  try {
    const result = await getMessageLimiter().check(userId);
    return result.success;
  } catch (error) {
    logger.warn('[postMessage] rate limit check failed, allowing post', error);
    return true;
  }
}

async function persistModeratedMessage(args: {
  threadId: string;
  authorId: string;
  content: string;
  parentId: string | null;
  attachments?: { name?: string | null; url: string; type: string; size?: number | null }[];
  poll?: { question: string; options: string[]; expiresAt?: string | Date | null } | null;
  clientStreams?: boolean;
}) {
  return moderateIncomingMessage({ ...args, sideEffects: infraMessageSideEffects });
}

async function finalizePostSuccess(args: {
  messageId: string;
  threadId: string;
  mentions: string[];
  safeContent: string;
  session: { user: { id: string; name: string | null; email: string } };
  clientStreams?: string;
  moderationResult: { pendingModeration?: boolean | null; aiInlineQueued?: boolean };
}): Promise<ActionResult<PostMessageData>> {
  const message = await prisma.message.findUnique({
    where: { id: args.messageId },
    include: messageInclude,
  });
  if (!message) return actionFailure('NOT_FOUND', 'Message not found after creation');

  await createMentionsForMessage({
    messageId: message.id,
    threadId: args.threadId,
    mentions: args.mentions,
    mentionedBy: { id: args.session.user.id, name: args.session.user.name },
    content: message.content,
    threadSlug: message.thread?.slug ?? null,
    sideEffects: infraMessageSideEffects,
    // Validated above via filterValidMentionIds — same request, same ids.
    mentionsValidated: true,
  });

  // Streaming: ai-inline only gates quota (stream route bills spend once).
  // Background: the processor tx already wrote the outbox row — no post-time
  // quota/spend/enqueue here; the worker bills at generation time.
  const aiResult =
    args.clientStreams === '1'
      ? await queueAiInlineIfRequested({
          content: args.safeContent,
          userId: args.session.user.id,
          threadId: args.threadId,
          messageId: message.id,
          clientStreams: true,
        })
      : args.moderationResult.aiInlineQueued
        ? { aiInlineQueued: true, aiInlineLimited: false, aiInlineStreaming: false }
        : { aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false };

  infraMessageSideEffects.revalidateThreadPage(message.thread?.slug ?? null);
  infraMessageSideEffects.revalidateDashboard();
  await infraMessageSideEffects.recordActivity({
    userId: args.session.user.id,
    type: 'MESSAGE_POSTED',
    entityType: 'Message',
    entityId: message.id,
    metadata: { threadId: args.threadId, threadName: message.thread?.slug },
  });

  return actionSuccess({
    message,
    pendingModeration: args.moderationResult.pendingModeration ?? null,
    aiInlineQueued: aiResult.aiInlineQueued,
    aiInlineLimited: aiResult.aiInlineLimited,
    aiInlineStreaming: aiResult.aiInlineStreaming,
  });
}

export const postMessage = createServerAction(
  { schema: postMessageSchema, actionName: 'postMessage' },
  async (input): Promise<ActionResult<PostMessageData>> => {
    const { content, threadId, parentId, clientStreams } = input;

    // Authorize before doing any mention resolution. Otherwise an unauthenticated
    // caller can force user lookups and, worse, have arbitrary IDs emailed a
    // private thread's name/preview. Rate limit first so authorization DB work
    // is not an unbounded spam target.
    const session = await requireSession();

    const newAccount = await enforceNewAccountWriteLimit({
      userId: session.user.id,
      role: session.user.role,
      action: 'message',
    });
    if (!newAccount.ok) return actionFailure(newAccount.code, newAccount.message);

    const withinRateLimit = await checkRateLimit(session.user.id);
    if (!withinRateLimit) return actionFailure('RATE_LIMITED', 'Rate limit exceeded. Please slow down.');

    const threadAccess = await requireWriteOrThrow(threadId, session.user.id, session.user.role);

    const rawMentions = await gatherMentionIds(content, input.mentions);
    const validMentions = await filterValidMentionIds(rawMentions);
    // Subscription/invitation state can change, so re-check every mentioned
    // user against the thread's current access set before persisting/emailing.
    const mentions = await filterReadableUserIds(threadAccess, validMentions);
    const parentIdValue = parentId ?? undefined;

    const validation = createMessageWithAttachmentsSchema.safeParse({
      content,
      threadId,
      parentId: parentIdValue,
      mentions,
      attachments: parseJsonField(input.attachments),
      poll: parseJsonField(input.poll),
    });
    if (!validation.success) return actionFailure('VALIDATION_ERROR', 'Invalid input');

    // Unified poll-expiry guard (see modules/polls/validate.ts validatePollExpiry).
    const expiryError = validatePollExpiry(
      (validation.data.poll as { expiresAt?: string | Date | null } | null | undefined)?.expiresAt
    );
    if (expiryError) {
      return actionFailure('VALIDATION_ERROR', expiryError);
    }

    if (mentions.length > MAX_MENTIONS) {
      return actionFailure('VALIDATION_ERROR', `A message can include at most ${MAX_MENTIONS} mentions.`);
    }

    const safeContent = sanitizeContent(content);

    try {
      const moderationResult = await persistModeratedMessage({
        threadId,
        authorId: session.user.id,
        content: safeContent,
        parentId: parentId ?? null,
        attachments: validation.data.attachments as { name?: string | null; url: string; type: string; size?: number | null }[] | undefined,
        poll: validation.data.poll as { question: string; options: string[]; expiresAt?: string | Date | null } | null | undefined,
        clientStreams: clientStreams === '1',
      });
      if (!moderationResult.success) {
        const pending = moderationResult.pendingModeration ?? null;
        return buildBlockedResult(BLOCKED_MESSAGE, pending);
      }
      return finalizePostSuccess({
        messageId: moderationResult.messageId!,
        threadId,
        mentions,
        safeContent,
        session,
        clientStreams,
        moderationResult,
      });
    } catch (error) {
      if (AppError.isAppError(error)) {
        const code = (error.code as 'VALIDATION_ERROR' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'RATE_LIMITED') ?? 'VALIDATION_ERROR';
        const mapped = ['VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'RATE_LIMITED'].includes(code)
          ? code
          : 'VALIDATION_ERROR';
        return actionFailure(mapped as never, error.message);
      }
      logger.error('[postMessage]', error);
      return actionFailure('INTERNAL_ERROR', 'Something went wrong');
    }
  }
);
