import { NextRequest, NextResponse } from 'next/server';
import { ok, fail, withErrorHandling, HTTP_STATUS } from '@/lib/utils/api-response';
import { prisma } from '@/lib/infrastructure/prisma';
import { aiService } from '@/lib/ai';
import { logger } from '@/lib/infrastructure/logger';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { guardAiRoute } from '@/lib/middleware/ai-guard-route';
import { requireSessionOrThrow } from '@/modules/auth';
import { requireReadOrThrow } from '@/lib/thread-access';
import { z } from 'zod';

const scoreRequestSchema = z.object({
  threadId: z.string().cuid(),
});

async function parseAndValidateBody(req: NextRequest): Promise<{ threadId: string } | NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid JSON body'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const parsed = scoreRequestSchema.safeParse(body);
  if (!parsed.success) {
    let message: string;
    const firstIssue = parsed.error.issues[0];
    if (firstIssue && firstIssue.message) {
      message = firstIssue.message;
    } else {
      message = 'Invalid input';
    }
    return NextResponse.json(fail('VALIDATION_ERROR', message), { status: HTTP_STATUS.BAD_REQUEST });
  }
  return { threadId: parsed.data.threadId };
}

async function fetchThreadForScore(threadId: string) {
  return prisma.thread.findFirst({
    where: { id: threadId, deletedAt: null },
    select: {
      id: true,
      updatedAt: true,
      lastVerifiedAt: true,
      resolutionScore: true,
      messages: {
        where: { deletedAt: null },
        take: Math.min(parseInt(process.env.AI_ANALYSIS_MESSAGE_LIMIT || '50', 10) || 50, 100),
        orderBy: { createdAt: 'desc' },
        include: { sender: true },
      },
    },
  });
}

const handler = withErrorHandling(async (req: NextRequest) => {
  const validated = await parseAndValidateBody(req);
  if (validated instanceof NextResponse) return validated;
  const threadId = validated.threadId;

  const guard = await guardAiRoute(req, {
    path: AiCallPath.RESOLUTION_SCORE,
    quota: { kind: 'analysis' },
    threadId,
    access: 'write',
    rateLimitScope: 'ai-resolution-score',
    sse: false,
  });
  if (!guard.ok) return guard.response;

  const thread = await fetchThreadForScore(threadId);
  if (!thread) {
    return NextResponse.json(fail('NOT_FOUND', 'Thread not found'), { status: HTTP_STATUS.NOT_FOUND });
  }

  const previousLastVerifiedAt = thread.lastVerifiedAt;
  const messages = thread.messages.reverse();

  if (messages.length === 0) {
    return NextResponse.json(ok({ score: 0 }));
  }

  const score = await aiService.calculateResolutionScore(messages);

  if (score === null) {
    return NextResponse.json(ok({ score: null }));
  }

  const updated = await prisma.thread.updateMany({
    where: {
      id: threadId,
      lastVerifiedAt: previousLastVerifiedAt,
    },
    data: {
      resolutionScore: score,
      lastVerifiedAt: new Date(),
      ...(thread.resolutionScore !== score ? { verifiedAt: null, verifiedBy: null } : {}),
    },
  });

  if (updated.count === 0) {
    logger.info(`[resolution-score] Skipped write for ${threadId} — score was updated concurrently`);
  } else {
    void (await import('@/lib/services/knowledge-promotion')).reconcileKnowledgePageForThread(threadId).catch(() => undefined);
  }

  return NextResponse.json(ok({ score }));
});

/**
 * Lightweight status poll — returns just the score columns so the client can
 * pick up a completed AI job without a full RSC page refresh.
 */
export const GET = withErrorHandling(async (req: NextRequest) => {
  const session = await requireSessionOrThrow();
  const parsed = scoreRequestSchema.safeParse({ threadId: req.nextUrl.searchParams.get('threadId') });
  if (!parsed.success) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid threadId'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  await requireReadOrThrow(parsed.data.threadId, session.user.id, session.user.role as never);

  const thread = await prisma.thread.findUnique({
    where: { id: parsed.data.threadId, deletedAt: null },
    select: { resolutionScore: true, verifiedAt: true, verifiedBy: true, lastVerifiedAt: true },
  });
  if (!thread) {
    return NextResponse.json(fail('NOT_FOUND', 'Thread not found'), { status: HTTP_STATUS.NOT_FOUND });
  }
  return NextResponse.json(ok({
    score: thread.resolutionScore,
    verifiedAt: thread.verifiedAt,
    verifiedBy: thread.verifiedBy,
    lastVerifiedAt: thread.lastVerifiedAt,
  }));
});

export { handler as POST };
