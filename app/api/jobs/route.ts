import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { HTTP_STATUS } from '@/lib/utils/api-response';
import { Receiver } from '@upstash/qstash';
import { logger } from '@/lib/infrastructure/logger';
import { completeJobDedup, deduplicateJob, releaseJobDedup } from '@/lib/services/job-dedup';
import { jobHandlers, type JobHandlerMap } from '@/lib/queue/registry';
import { AIJobType } from '@/lib/queue/config';
import type { JobPayloadMap, JobType } from '@/lib/queue/types';
import { AppError } from '@/lib/utils/errors';

export const maxDuration = 60;

// Boundary validation aligned to lib/queue/types.ts (JobPayloadMap). Schemas
// are loose objects: the PARSED payload is handed to the handler, and loose
// parsing preserves producer fields the schema does not name (e.g.
// alreadyBilled stamps) instead of stripping them.
const jobEnvelopeSchema = z.object({
  jobType: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

const messageIdsSchema = z.array(z.string().cuid()).max(250);
const syntheticMessageSchema = z.looseObject({
  id: z.string().min(1),
  content: z.string(),
  senderId: z.string().nullish(),
});

const threadMessagesPayloadSchema = z
  .looseObject({
    threadId: z.string().min(1),
    messageIds: messageIdsSchema.optional(),
    messageId: z.string().cuid().optional(),
    extraMessages: z.array(syntheticMessageSchema).optional(),
  })
  .refine((data) => data.messageId !== undefined || data.messageIds !== undefined, {
    message: 'messageIds or messageId is required',
  });

const jobPayloadSchemas: Partial<Record<JobType, z.ZodType>> = {
  [AIJobType.GENERATE_THREAD_SUMMARY]: threadMessagesPayloadSchema,
  [AIJobType.GENERATE_THREAD_DNA]: threadMessagesPayloadSchema,
  [AIJobType.CALCULATE_RESOLUTION_SCORE]: threadMessagesPayloadSchema,
  [AIJobType.DETECT_CONFLICTS]: threadMessagesPayloadSchema,
  [AIJobType.GENERATE_DAILY_DIGEST]: z.looseObject({
    threadId: z.string().min(1),
    messageIds: messageIdsSchema,
    subscriberIds: z.array(z.string()),
  }),
  [AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS]: z.looseObject({
    subscriberIds: z.array(z.string()),
    threadId: z.string().min(1),
    threadName: z.string().min(1),
    oldScore: z.number().optional(),
    newScore: z.number().optional(),
    isOutdated: z.boolean().optional(),
    conflictResult: z
      .looseObject({
        hasConflict: z.boolean(),
        conflictingMessages: z.array(z.number()).optional(),
        reason: z.string().optional(),
      })
      .optional(),
  }),
  [AIJobType.GENERATE_AI_INLINE]: z.looseObject({
    messageId: z.string().cuid(),
    threadId: z.string().min(1),
    query: z.string().min(1),
    userId: z.string().min(1).optional(),
    alreadyBilled: z.string().optional(),
  }),
  [AIJobType.STALENESS_CHECK]: z
    .looseObject({ threadId: z.string().min(1).optional(), cronJob: z.boolean().optional() })
    .refine((data) => Boolean(data.threadId || data.cronJob), {
      message: 'threadId or cronJob is required',
    }),
  // Strict shape (cuid ids, query length) stays in the worker; the boundary
  // only requires the keys it needs to run at all.
  [AIJobType.GENERATE_DEEP_RESEARCH]: z.looseObject({
    query: z.string().min(1),
    userId: z.string().min(1),
    collectionId: z.string().optional(),
    sessionId: z.string().optional(),
    alreadyBilled: z.string().optional(),
  }),
  [AIJobType.GENERATE_EMBEDDINGS_BACKFILL]: z.looseObject({
    target: z.string().optional(),
    batchSize: z.number().optional(),
    cronJob: z.boolean().optional(),
    alreadyBilled: z.string().optional(),
  }),
  email: z.looseObject({
    to: z.union([z.string().min(1), z.array(z.string())]),
    subject: z.string().min(1),
    html: z.string().optional(),
    text: z.string().optional(),
    from: z.string().optional(),
    type: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    templateId: z.string().optional(),
    data: z.record(z.string(), z.string()).optional(),
  }),
};

/** In-flight legacy payloads (pre-slimming) carried full message rows under
 * `messages`. Derive messageIds from those rows so queued/outbox jobs still
 * run; ids that are not cuid-shaped (e.g. the old synthetic challenge row)
 * are dropped — new producers send those via extraMessages. */
function normalizeLegacyMessagesPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const legacy = payload.messages;
  if (!Array.isArray(legacy)) return payload;
  if (payload.messageIds !== undefined || payload.messageId !== undefined) return payload;
  const messageIds = legacy
    .map((m) => (typeof m === 'object' && m !== null ? (m as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string' && /^c[a-z0-9]{24}$/.test(id));
  const { messages: _legacy, ...rest } = payload;
  return { ...rest, messageIds };
}

async function handleJob(body: string, request: NextRequest) {
  const messageId = request.headers.get('upstash-message-id');
  if (messageId) {
    // deduplicateJob returns true when the job should run (first delivery).
    const shouldRun = await deduplicateJob(messageId);
    if (!shouldRun) {
      logger.info(`[jobs] Duplicate job ${messageId}, skipping`);
      return NextResponse.json({ ok: true, duplicate: true });
    }
  }

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(body);
  } catch {
    if (messageId) await completeJobDedup(messageId);
    return NextResponse.json({ error: 'Invalid JSON' }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const envelope = jobEnvelopeSchema.safeParse(rawParsed);
  if (!envelope.success) {
    logger.warn(`[jobs] Malformed job envelope: ${envelope.error.issues[0]?.message ?? 'invalid payload'}`);
    if (messageId) await completeJobDedup(messageId);
    return NextResponse.json({ error: 'Invalid job payload' }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  const { jobType } = envelope.data;
  const payload = normalizeLegacyMessagesPayload(envelope.data.payload);

  const handler = jobHandlers[jobType as keyof JobHandlerMap];
  if (!handler) {
    logger.warn(`[jobs] Unknown job type: ${jobType}`);
    if (messageId) await completeJobDedup(messageId);
    return NextResponse.json({ error: `Unknown job type: ${jobType}` }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  // Registered job types validate their payload shape; a handler without a
  // schema here (incl. test stubs) keeps the envelope-only check above. The
  // parsed payload (loose schemas preserve unnamed producer fields) is what
  // the handler receives.
  let parsedPayload: unknown = payload;
  const payloadSchema = jobPayloadSchemas[jobType as JobType];
  if (payloadSchema) {
    const payloadValidation = payloadSchema.safeParse(payload);
    if (!payloadValidation.success) {
      logger.warn(
        `[jobs] Invalid payload for ${jobType}: ${payloadValidation.error.issues[0]?.message ?? 'invalid payload'}`
      );
      if (messageId) await completeJobDedup(messageId);
      return NextResponse.json({ error: 'Invalid job payload' }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    parsedPayload = payloadValidation.data;
  }

  try {
    logger.info(`[jobs] Processing job: ${jobType}`);
    const runJob = handler as (data: JobPayloadMap[JobType]) => Promise<unknown>;
    await runJob(parsedPayload as JobPayloadMap[JobType]);
    // Upgrade the short processing lease to a full completed marker only now;
    // a crash before this point lets QStash redeliver after the lease expires.
    if (messageId) await completeJobDedup(messageId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (AppError.isAppError(error)) {
      // Terminal — mark completed so a redelivery is not re-run.
      logger.warn(`[jobs] Job ${jobType} failed (non-retryable): ${error.message}`);
      if (messageId) await completeJobDedup(messageId);
      return NextResponse.json({ ok: true, error: error.message });
    }
    // Retryable — release the claim before the 500 so QStash's retry
    // re-executes instead of being absorbed as a duplicate delivery.
    if (messageId) {
      await releaseJobDedup(messageId);
    }
    logger.error(`[jobs] Job ${jobType} failed:`, error);
    return NextResponse.json({ error: 'Job failed' }, { status: HTTP_STATUS.INTERNAL });
  }
}

// Verify the QStash signature at request time. The Receiver is constructed
// lazily so that the route can be imported (e.g. during `next build` page-data
// collection) even when QSTASH signing keys are not present in the environment.
async function verifyQstashSignature(
  request: NextRequest,
  rawBody: string
): Promise<boolean> {
  const currentKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const nextKey = process.env.QSTASH_NEXT_SIGNING_KEY;

  // No keys configured: fail-closed in production, skip only for explicit local QSTASH_DEV/build.
  if (!currentKey) {
    if (process.env.NODE_ENV === 'production') {
      logger.error('[jobs] QSTASH_CURRENT_SIGNING_KEY missing in production — rejecting');
      return false;
    }
    const qstashDev = process.env.QSTASH_DEV === 'true' || process.env.QSTASH_DEV === '1';
    const isBuild = process.env.NEXT_PHASE === 'phase-production-build';
    if (qstashDev || isBuild) {
      return true;
    }
    logger.warn('[jobs] QSTASH signing keys missing and QSTASH_DEV not enabled — rejecting');
    return false;
  }

  try {
    const receiver = new Receiver({
      currentSigningKey: currentKey,
      nextSigningKey: nextKey ?? currentKey,
    });

    const signature = request.headers.get('upstash-signature');
    if (!signature) {
      return false;
    }

    return await receiver.verify({
      signature,
      body: rawBody,
    });
  } catch (error) {
    logger.error('[jobs] Signature verification failed:', error);
    return false;
  }
}

export async function POST(request: NextRequest) {
  const body = await request.text();

  const isValid = await verifyQstashSignature(request, body);
  if (!isValid) {
    logger.warn('[jobs] Invalid or missing QStash signature');
    return NextResponse.json({ error: 'Invalid signature' }, { status: HTTP_STATUS.UNAUTHORIZED });
  }

  return handleJob(body, request);
}
