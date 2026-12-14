import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { HTTP_STATUS } from '@/lib/utils/api-response';
import { Receiver } from '@upstash/qstash';
import { logger } from '@/lib/infrastructure/logger';
import { completeJobDedup, deduplicateJob, releaseJobDedup } from '@/lib/services/job-dedup';
import { jobHandlers, type JobHandlerMap } from '@/lib/queue/registry';
import { AIJobType } from '@/lib/queue/config';
import { AppError } from '@/lib/utils/errors';

export const maxDuration = 60;

// Boundary validation only: reject non-object envelopes and payloads missing
// the ids/fields every producer sends (mirrors lib/queue/types.ts). Schemas
// stay permissive on everything else, and the ORIGINAL payload object is
// handed to the handler — never the parsed copy — so fields the schemas do
// not name (e.g. alreadyBilled) survive validation untouched.
const jobEnvelopeSchema = z.object({
  jobType: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

const jobMessageSchema = z.record(z.string(), z.unknown());
const threadMessagesPayloadSchema = z.object({
  threadId: z.string().min(1),
  messages: z.array(jobMessageSchema),
});

const jobPayloadSchemas: Partial<Record<keyof JobHandlerMap, z.ZodType>> = {
  [AIJobType.GENERATE_THREAD_SUMMARY]: threadMessagesPayloadSchema,
  [AIJobType.GENERATE_THREAD_DNA]: threadMessagesPayloadSchema,
  [AIJobType.CALCULATE_RESOLUTION_SCORE]: threadMessagesPayloadSchema,
  [AIJobType.DETECT_CONFLICTS]: threadMessagesPayloadSchema,
  [AIJobType.GENERATE_DAILY_DIGEST]: z.object({
    threadId: z.string().min(1),
    messages: z.array(jobMessageSchema),
    subscriberIds: z.array(z.string()),
  }),
  [AIJobType.SEND_AI_INSIGHT_NOTIFICATIONS]: z.object({
    subscriberIds: z.array(z.string()),
    threadId: z.string().min(1),
    threadName: z.string().min(1),
  }),
  [AIJobType.GENERATE_AI_INLINE]: z.object({
    messageId: z.string().min(1),
    threadId: z.string().min(1),
    query: z.string().min(1),
  }),
  [AIJobType.STALENESS_CHECK]: z
    .object({ threadId: z.string().min(1).optional(), cronJob: z.boolean().optional() })
    .refine((data) => Boolean(data.threadId || data.cronJob), {
      message: 'threadId or cronJob is required',
    }),
  // Strict shape (cuid ids, query length) stays in the worker; the boundary
  // only requires the keys it needs to run at all.
  [AIJobType.GENERATE_DEEP_RESEARCH]: z.object({
    query: z.string().min(1),
    userId: z.string().min(1),
  }),
  [AIJobType.GENERATE_EMBEDDINGS_BACKFILL]: z.object({
    target: z.string().optional(),
    cronJob: z.boolean().optional(),
  }),
  email: z.object({
    to: z.union([z.string().min(1), z.array(z.string())]),
    subject: z.string().min(1),
  }),
};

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

  const { jobType, payload } = envelope.data;

  const handler = jobHandlers[jobType as keyof JobHandlerMap];
  if (!handler) {
    logger.warn(`[jobs] Unknown job type: ${jobType}`);
    if (messageId) await completeJobDedup(messageId);
    return NextResponse.json({ error: `Unknown job type: ${jobType}` }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  // Registered job types validate their payload shape; a handler without a
  // schema here (incl. test stubs) keeps the envelope-only check above.
  const payloadSchema = jobPayloadSchemas[jobType as keyof JobHandlerMap];
  if (payloadSchema) {
    const payloadValidation = payloadSchema.safeParse(payload);
    if (!payloadValidation.success) {
      logger.warn(
        `[jobs] Invalid payload for ${jobType}: ${payloadValidation.error.issues[0]?.message ?? 'invalid payload'}`
      );
      if (messageId) await completeJobDedup(messageId);
      return NextResponse.json({ error: 'Invalid job payload' }, { status: HTTP_STATUS.BAD_REQUEST });
    }
  }

  try {
    logger.info(`[jobs] Processing job: ${jobType}`);
    await handler(payload as never);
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
