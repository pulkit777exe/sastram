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
 * lastError, and stay pending for the next relay.
 */

/** Minimal tx surface enqueueOutbox needs; a Prisma $transaction client satisfies it. */
export type OutboxTx = Pick<Prisma.TransactionClient, 'outboxEvent'>;

export interface OutboxEventToPublish {
  jobType: string;
  payload: Record<string, unknown>;
}

/** Injectable publisher for tests; the default adapter publishes via QStash (enqueueJob). */
export type OutboxPublishFn = (event: OutboxEventToPublish) => Promise<void>;

export interface RelayOutboxArgs {
  limit?: number;
  publish?: OutboxPublishFn;
  maxAttempts?: number;
}

export interface RelayOutboxSummary {
  published: number;
  failed: number;
  skipped: number;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const DEFAULT_MAX_ATTEMPTS = 10;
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

async function publishViaQueue(event: OutboxEventToPublish): Promise<void> {
  const result = await enqueueJob(event.jobType, event.payload);
  if (!result.ok) {
    // Dropped (daily cap reached / no inline handler): not published — throw
    // so the row stays pending for a later relay instead of being stamped
    // published and lost.
    throw new Error(`enqueueJob did not publish job ${event.jobType} (status=${result.status})`);
  }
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

export async function relayPendingOutbox(args: RelayOutboxArgs = {}): Promise<RelayOutboxSummary> {
  const publish = args.publish ?? publishViaQueue;
  const maxAttempts = args.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const summary: RelayOutboxSummary = { published: 0, failed: 0, skipped: 0 };

  const limit = clampLimit(args.limit);
  if (limit <= 0) return summary;

  const rows = await prisma.outboxEvent.findMany({
    where: { publishedAt: null },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  // Sequential on purpose: the batch is small, and oldest-first order keeps
  // retries ahead of newer rows instead of starving them behind failures.
  // Overlapping relay runs may double-publish a row; enqueueJob's stable
  // deduplicationId (from payload messageId/threadId/sessionId) absorbs
  // duplicates inside its 10-minute window.
  for (const row of rows) {
    if (row.attempts >= maxAttempts) {
      summary.skipped += 1;
      continue;
    }

    try {
      await publish({ jobType: row.jobType, payload: toPayload(row.payload) });
    } catch (error) {
      summary.failed += 1;
      logger.warn('[outbox] publish failed; row kept pending for retry', error, {
        id: row.id,
        jobType: row.jobType,
        attempts: row.attempts + 1,
      });
      try {
        await prisma.outboxEvent.update({
          where: { id: row.id },
          data: { attempts: { increment: 1 }, lastError: truncateLastError(error) },
        });
      } catch (updateError) {
        logger.error('[outbox] failed to record publish failure', updateError, { id: row.id });
      }
      continue;
    }

    try {
      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: { publishedAt: new Date(), lastError: null },
      });
      summary.published += 1;
    } catch (error) {
      // Publish landed but stamping failed: next relay republishes (dedup
      // absorbs it) — count as failed so the cron response stays honest.
      summary.failed += 1;
      logger.error('[outbox] published but failed to stamp publishedAt; will republish next relay', error, {
        id: row.id,
        jobType: row.jobType,
      });
    }
  }

  return summary;
}
