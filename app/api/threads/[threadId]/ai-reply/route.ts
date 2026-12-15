import { prisma } from '@/lib/infrastructure/prisma';
import { enqueueInlineJob } from '@/lib/services/queue';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/infrastructure/logger';
import { ok, fail, withErrorHandling, HTTP_STATUS } from '@/lib/utils/api-response';
import { guardAiRoute } from '@/lib/middleware/ai-guard-route';
import { refundDailyQuota } from '@/lib/services/daily-quota';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { extractAiInlineQuery } from '@/modules/messages/ai-inline';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const aiReplyParamsSchema = z.object({
  threadId: z.string().cuid(),
});

async function extractThreadId(context?: { params: Promise<Record<string, string>> }): Promise<string> {
  if (context && context.params) {
    const params = await context.params;
    return params.threadId ?? '';
  }
  return '';
}

function validateThreadId(threadId: string): NextResponse | null {
  const parsedParams = aiReplyParamsSchema.safeParse({ threadId });
  if (!parsedParams.success) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid thread ID'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  return null;
}

async function resolveParentMessage(threadId: string) {
  return prisma.message.findFirst({
    where: {
      threadId,
      OR: [
        { content: { contains: '@sai', mode: 'insensitive' } },
        { content: { contains: '@ai', mode: 'insensitive' } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 1,
  });
}

function resolveQuery(parentMessage: { content: string }): string | null {
  const parsedQuery = extractAiInlineQuery(parentMessage.content);
  if (parsedQuery) {
    return parsedQuery;
  }
  const legacy = parentMessage.content.replace(/(?:^|\s)@ai\s+/i, '').trim();
  return legacy;
}

async function handleAiEnqueue(parentMessage: { id: string; threadId: string }, query: string, sessionUserId: string, threadId: string) {
  logger.info('[ai-reply] Queuing job:', { threadId, messageId: parentMessage.id, query });
  return enqueueInlineJob({
    messageId: parentMessage.id,
    threadId: parentMessage.threadId,
    query,
    userId: sessionUserId,
    // Route already consumed spend via guardAiRoute — stamp the
    // request-scoped idempotency key so the worker skips re-consumption.
    alreadyBilled: randomUUID(),
  });
}

const handler = withErrorHandling(async (
  request: NextRequest,
  context?: { params: Promise<Record<string, string>> }
) => {
  const threadId = await extractThreadId(context);
  const paramError = validateThreadId(threadId);
  if (paramError) return paramError;

  // Write access inside the guard: enqueuing an AI reply creates a message,
  // so banned users are rejected before quota/spend is consumed (the guard
  // runs access before its quota/spend leg).
  const guard = await guardAiRoute(request, {
    path: AiCallPath.AI_REPLY_STREAM,
    quota: { kind: 'analysis' },
    threadId,
    access: 'write',
    rateLimitScope: 'ai-reply',
    sse: false,
  });
  if (!guard.ok) return guard.response;
  const session = guard.session;

  const parentMessage = await resolveParentMessage(threadId);
  if (!parentMessage) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'No @sai mention found'), { status: HTTP_STATUS.BAD_REQUEST });
  }

  const query = resolveQuery(parentMessage);
  if (!query) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'No question found after @sai'), { status: HTTP_STATUS.BAD_REQUEST });
  }

  // Honour the enqueue result: a dropped job must refund the guard's quota
  // (kind 'analysis', consumed as { userId } — the analysis key ignores
  // threadId) and must not tell the client a reply is coming. enqueueJob
  // throws on QStash publish failure, which is a drop by another name.
  let enqueueResult: Awaited<ReturnType<typeof handleAiEnqueue>>;
  try {
    enqueueResult = await handleAiEnqueue(parentMessage, query, session.user.id, threadId);
  } catch (error) {
    logger.warn('[ai-reply] enqueue failed — refunding guard quota (best-effort)', { error, threadId });
    await refundDailyQuota('analysis', { userId: session.user.id, threadId });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'AI reply temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }
  if (!enqueueResult.ok) {
    logger.warn('[ai-reply] enqueue dropped — refunding guard quota (best-effort)', { threadId, status: enqueueResult.status });
    await refundDailyQuota('analysis', { userId: session.user.id, threadId });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'AI reply temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }

  return NextResponse.json(ok({ queued: true }));
});

export { handler as POST };
