import { prisma } from '@/lib/infrastructure/prisma';
import { enqueueJob } from '@/lib/services/queue';
import { AIJobType } from '@/lib/queue/config';
import { NextRequest, NextResponse } from 'next/server';
import { ok, fail, withErrorHandling, HTTP_STATUS } from '@/lib/utils/api-response';
import { parseUserPreferences } from '@/lib/schemas/user-preferences';
import { isSafePublicUrl, sanitizeUserContent } from '@/lib/services/content-safety';
import { guardAiRoute } from '@/lib/middleware/ai-guard-route';
import { refundDailyQuota } from '@/lib/services/daily-quota';
import { logger } from '@/lib/infrastructure/logger';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const paramsSchema = z.object({ threadId: z.string().cuid() });
const bodySchema = z.object({
  counterSourceUrl: z.string().url(),
  note: z.string().max(500).optional(),
});

export const POST = withErrorHandling(async (request: NextRequest, context?: { params: Promise<Record<string, string>> }) => {
  const parsedParams = paramsSchema.safeParse(await context!.params);
  if (!parsedParams.success) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid thread ID'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const { threadId } = parsedParams.data;

  const parsedBody = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsedBody.success) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid request body'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const body = parsedBody.data;

  if (!isSafePublicUrl(body.counterSourceUrl)) {
    return NextResponse.json(fail('VALIDATION_ERROR', 'counterSourceUrl must be a public http/https URL'), { status: HTTP_STATUS.BAD_REQUEST });
  }
  const safeNote = body.note ? sanitizeUserContent(body.note).sanitized.slice(0, 500) : '';

  // Access + quota + rate limit in one seam; the guard bills the conflict
  // detection path, which is this route's primary enqueued job.
  const guard = await guardAiRoute(request, {
    path: AiCallPath.CONFLICT_DETECTION,
    quota: { kind: 'analysis' },
    threadId,
    access: 'write',
    rateLimitScope: 'challenge',
    sse: false,
  });
  if (!guard.ok) return guard.response;
  const session = guard.session;

  try {
    const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { preferences: true } });
    const prefs = parseUserPreferences((user?.preferences as unknown) ?? {});
    if ((prefs as unknown as { challengeModeEnabled?: boolean }).challengeModeEnabled === false) {
      return NextResponse.json(fail('FORBIDDEN', 'Challenge mode disabled in settings'), { status: HTTP_STATUS.FORBIDDEN });
    }
  } catch {
    // best-effort: if prefs read fails, allow challenge
  }

  const thread = await prisma.thread.findUnique({ where: { id: threadId, deletedAt: null }, select: { name: true, resolutionScore: true, isOutdated: true } });
  if (!thread) return NextResponse.json(fail('NOT_FOUND', 'Thread not found'), { status: HTTP_STATUS.NOT_FOUND });

  const messages = await prisma.message.findMany({
    where: { threadId, deletedAt: null },
    select: { id: true, content: true, senderId: true },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });

  const subscribers = await prisma.threadSubscription.findMany({
    where: { threadId, isActive: true, userId: { not: null } },
    select: { userId: true },
  });

  // Inject challenge source as synthetic message for conflict detection
  const challengeMessages = [
    ...messages.map((m: { id: string; content: string; senderId: string | null }) => ({ id: m.id, content: m.content, senderId: m.senderId })),
    { id: 'challenge', content: `Counter-source: ${body.counterSourceUrl}\nNote: ${safeNote}`, senderId: session.user.id },
  ];

  // Honour both enqueue results. The guard billed CONFLICT_DETECTION once
  // (stamped only on the conflict job below), so its 'analysis' quota is
  // refunded only when that stamped job drops — then the score job is not
  // enqueued either. If the conflict job queues but the score job drops,
  // the user received partial service: return 503 without a quota refund
  // (the score worker bills itself when it does run, so no double-bill).
  let conflictResult: Awaited<ReturnType<typeof enqueueJob>>;
  try {
    conflictResult = await enqueueJob(AIJobType.DETECT_CONFLICTS, {
      threadId,
      messages: challengeMessages as never,
      subscriberIds: subscribers.map((s: { userId: string | null }) => s.userId!),
      threadName: thread.name,
      cronJob: false,
      // The guard above consumed the CONFLICT_DETECTION estimate — stamp the
      // request-scoped key so the worker skips re-consumption (ADR-0001).
      alreadyBilled: randomUUID(),
    });
  } catch (error) {
    logger.warn('[challenge] conflict enqueue failed — refunding guard quota (best-effort)', { error, threadId });
    await refundDailyQuota('analysis', { userId: session.user.id, threadId });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'Challenge temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }
  if (!conflictResult.ok) {
    logger.warn('[challenge] conflict enqueue dropped — refunding guard quota (best-effort)', { threadId, status: conflictResult.status });
    await refundDailyQuota('analysis', { userId: session.user.id, threadId });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'Challenge temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }

  // Resolution score has its own path; its worker bills itself unchanged.
  let scoreResult: Awaited<ReturnType<typeof enqueueJob>>;
  try {
    scoreResult = await enqueueJob(AIJobType.CALCULATE_RESOLUTION_SCORE, {
      threadId,
      messages: challengeMessages as never,
      subscriberIds: subscribers.map((s: { userId: string | null }) => s.userId!),
      threadName: thread.name,
      oldScore: thread.resolutionScore,
      isOutdated: thread.isOutdated,
      cronJob: false,
    });
  } catch (error) {
    logger.warn('[challenge] score enqueue failed after conflict job queued — partial service, no quota refund', { error, threadId });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'Challenge temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }
  if (!scoreResult.ok) {
    logger.warn('[challenge] score enqueue dropped after conflict job queued — partial service, no quota refund', { threadId, status: scoreResult.status });
    return NextResponse.json(fail('SERVICE_UNAVAILABLE', 'Challenge temporarily unavailable. Please try again later.'), { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }

  return NextResponse.json(ok({ queued: true, jobs: 2 }));
});
