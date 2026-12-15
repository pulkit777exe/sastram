import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/infrastructure/prisma';
import { enqueueJob } from '@/lib/services/queue';
import { logger } from '@/lib/infrastructure/logger';

/**
 * Transactional outbox: domain writes call enqueueOutbox(tx, ...) inside the
 * same Prisma transaction as the domain row, so a committed row can never
 * lose its job to a crash between commit and publish (the dual-write hole
 * in direct enqueueJob-after-commit). relayPendingOutbox — driven by
 * GET /api/cron/relay-outbox every 5 minutes — publishes pending rows to
 * QStash and stamps publishedAt; failures increment attempts, record
 * lastError, and stay pending for the next relay. Dropped enqueues (daily
 * cap, Redis-counter fail-closed, prod-inline refusal) are deferred without
 * consuming attempts, exhausted rows are excluded in the query (counted for
 * ops visibility; no dead-letter column — inspect publishedAt=null AND
 * attempts>=maxAttempts), and the loop stops at its deadline.
 */

/** Minimal tx surface enqueueOutbox needs; a Prisma $transaction client satisfies it. */
export type OutboxTx = Pick<Prisma.TransactionClient, 'outboxEvent'>;

export interface OutboxEventToPublish {
  jobType: string;
  payload: Record<string, unknown>;
}

export type OutboxPublishOutcome = 'published' | 'deferred' | 'failed';

/** Injectable publisher for tests; the default adapter publishes via QStash (enqueueJob). */
export type OutboxPublishFn = (event: OutboxEventToPublish) => Promise<OutboxPublishOutcome>;

export interface RelayOutboxArgs {
  limit?: number;
  publish?: OutboxPublishFn;
  maxAttempts?: number;
  /** Stop starting new rows once elapsed exceeds this (default 45000ms). */
  deadlineMs?: number;
}

export interface RelayOutboxSummary {
  published: number;
  failed: number;
  /** Dropped by the queue (cap/counter/inline-refusal): left pending, attempts untouched. */
  deferred: number;
  /** Pending rows at/over maxAttempts (DB-wide count, excluded by the relay query). */
  exhausted: number;
  /** Selected rows not processed because the deadline was hit. */
  deferredRemaining: number;
  /** Legacy alias of exhausted (previously the in-window exhausted count). */
  skipped: number;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const DEFAULT_MAX_ATTEMPTS = 10;
const DEFAULT_DEADLINE_MS = 45000;
const LAST_ERROR_MAX_CHARS = 500;

export async function enqueueOutbox(
  tx: OutboxTx,
  jobType: string,
  payload: Record<string, unknown>
): Promise<void> {
  await tx.outboxEvent.create({
    data: { jobType, payload: payload as unknown as Prisma.InputJsonValue },
  });
}

async function publishViaQueue(event: OutboxEventToPublish): Promise<OutboxPublishOutcome> {
  let result: Awaited<ReturnType<typeof enqueueJob>>;
  try {
    result = await enqueueJob(event.jobType, event.payload);
  } catch (error) {
    // Network/timeout from QStash: a real publish failure (attempts++ in relay).
    logger.warn('[outbox] enqueueJob threw; counting as failed', error, { jobType: event.jobType });
    return 'failed';
  }
  if (!result.ok) {
    // Dropped (daily cap / Redis-counter fail-closed / prod-inline refusal):
    // transient for relay purposes — defer without consuming an attempt so a
    // ~50min outage cannot exhaust the budget and lose the row permanently.
    logger.warn('[outbox] enqueue dropped; deferring without consuming an attempt', {
      jobType: event.jobType,
      status: result.status,
    });
    return 'deferred';
  }
  return 'published';
}

function toPayload(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Outbox payload is not a JSON object');
  }
  return value as Record<string, unknown>;
}

function truncateLastError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, LAST_ERROR_MAX_CHARS);
}

function clampLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(0, Math.floor(requested)));
}

async function recordFailure(row: { id: string }, error: unknown): Promise<void> {
  try {
    await prisma.outboxEvent.update({
      where: { id: row.id },
      data: { attempts: { increment: 1 }, lastError: truncateLastError(error) },
    });
  } catch (updateError) {
    logger.error('[outbox] failed to record failure', updateError, { id: row.id });
  }
}

export async function relayPendingOutbox(args: RelayOutboxArgs = {}): Promise<RelayOutboxSummary> {
  const publish = args.publish ?? publishViaQueue;
  const maxAttempts = args.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const deadlineMs =
    args.deadlineMs !== undefined && Number.isFinite(args.deadlineMs) ? args.deadlineMs : DEFAULT_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;
  const summary: RelayOutboxSummary = {
    published: 0,
    failed: 0,
    deferred: 0,
    exhausted: 0,
    deferredRemaining: 0,
    skipped: 0,
  };

  const limit = clampLimit(args.limit);
  if (limit <= 0) return summary;

  // Exhausted rows are excluded in the WHERE (below), so they can never fill
  // the window and wedge newer events. Count them separately for ops
  // visibility; they stay inspectable by this predicate (no dead-letter col).
  try {
    summary.exhausted = await prisma.outboxEvent.count({
      where: { publishedAt: null, attempts: { gte: maxAttempts } },
    });
  } catch (error) {
    // Visibility-only query: never let it block publishing.
    logger.warn('[outbox] exhausted count failed; continuing relay', error);
    summary.exhausted = 0;
  }
  summary.skipped = summary.exhausted;

  const rows = await prisma.outboxEvent.findMany({
    where: { publishedAt: null, attempts: { lt: maxAttempts } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  // Sequential on purpose: oldest-first order, and the deadline check bounds
  // the run well under the route's 60s maxDuration (a publish can take ~10s).
  // The cron route's Redis lock serializes relays best-effort; the conditional
  // stamp below absorbs any overlap that still slips through.
  for (let index = 0; index < rows.length; index += 1) {
    if (Date.now() >= deadlineAt) {
      summary.deferredRemaining = rows.length - index;
      break;
    }
    const row = rows[index]!;

    let outcome: OutboxPublishOutcome;
    try {
      // toPayload throws on non-object payloads: counted failed (attempts++)
      // without calling publish, as before.
      const rawOutcome: unknown = await publish({ jobType: row.jobType, payload: toPayload(row.payload) });
      // Legacy void publishers (undefined) count as published.
      outcome =
        rawOutcome === 'deferred' || rawOutcome === 'failed' || rawOutcome === 'published'
          ? rawOutcome
          : 'published';
    } catch (error) {
      summary.failed += 1;
      logger.warn('[outbox] publish failed; row kept pending for retry', error, {
        id: row.id,
        jobType: row.jobType,
        attempts: row.attempts + 1,
      });
      await recordFailure(row, error);
      continue;
    }

    if (outcome === 'deferred') {
      // Left untouched (attempts/lastError unchanged) for the next relay.
      summary.deferred += 1;
      continue;
    }

    if (outcome === 'failed') {
      summary.failed += 1;
      const error = new Error(`publish failed for job ${row.jobType}`);
      logger.warn('[outbox] publish failed; row kept pending for retry', error, {
        id: row.id,
        jobType: row.jobType,
        attempts: row.attempts + 1,
      });
      await recordFailure(row, error);
      continue;
    }

    try {
      // count===0: a concurrent relay already stamped it — still published.
      await prisma.outboxEvent.updateMany({
        where: { id: row.id, publishedAt: null },
        data: { publishedAt: new Date(), lastError: null },
      });
      summary.published += 1;
    } catch (error) {
      // Publish landed but stamping failed: consume an attempt (bounded
      // retries, dedup absorbs the republish) instead of looping forever.
      summary.failed += 1;
      logger.error('[outbox] published but failed to stamp publishedAt; will republish next relay', error, {
        id: row.id,
        jobType: row.jobType,
      });
      const message = error instanceof Error ? error.message : String(error);
      await recordFailure(row, new Error(`stamp-failed: ${message}`));
    }
  }

  return summary;
}
