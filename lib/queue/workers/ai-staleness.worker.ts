import { logger } from '@/lib/infrastructure/logger';
import { reconcileKnowledgePageForThread } from '@/lib/services/knowledge-promotion';
import { prisma } from '@/lib/infrastructure/prisma';
import { hasTrustedProvenance } from '@/modules/threads/confidence-decay';
import type { StalenessCheckJobData } from '../types';

// ------------------------------------------------------------------
// staleness-check
// ------------------------------------------------------------------

const STALE_BATCH_SIZE = 100;
// Bound the sweep so one job can't walk the whole (unbounded) thread table;
// the next scheduled run continues from a fresh scan.
const STALE_MAX_BATCHES = 50;

async function handleStalenessBatchCheck() {
  let checked = 0;
  let updated = 0;
  let cursor: string | undefined;
  let batches = 0;

  while (true) {
    const whereClause: Record<string, unknown> = {
      isOutdated: false,
      deletedAt: null,
    };
    if (cursor) {
      (whereClause as { id: { gt: string } }).id = { gt: cursor };
    }

    const batch = await prisma.thread.findMany({
      where: whereClause as never,
      select: { id: true, lastVerifiedAt: true, verifiedAt: true },
      orderBy: { id: 'asc' },
      take: STALE_BATCH_SIZE,
    });

    if (batch.length === 0) break;

    const staleIds = batch.filter((t) => !hasTrustedProvenance(t.verifiedAt, t.lastVerifiedAt)).map((t) => t.id);

    if (staleIds.length > 0) {
      // Only the staleness flag moves — lastVerifiedAt keeps meaning "last AI
      // score", so the cron trust gate re-enriches marked threads instead of
      // resetting their ~120-day window.
      await prisma.thread.updateMany({
        where: { id: { in: staleIds } },
        data: { isOutdated: true },
      });
      updated += staleIds.length;
    }
    checked += batch.length;
    const lastBatchItem = batch[batch.length - 1];
    if (lastBatchItem) cursor = lastBatchItem.id;
    batches++;

    if (batch.length < STALE_BATCH_SIZE) break;

    if (batches >= STALE_MAX_BATCHES) {
      logger.warn(
        `[worker:ai] staleness batch check hit its ${STALE_MAX_BATCHES}-batch bound — remaining threads left for the next run`
      );
      break;
    }
  }

  logger.info(`[worker:ai] staleness batch check complete — ${checked} checked, ${updated} updated`);
  return { handled: true, checked, updated };
}

export async function handleStalenessCheckJob(data: StalenessCheckJobData) {
  const { threadId, cronJob } = data;

  if (!cronJob && !threadId) {
    throw new Error('Missing required fields: threadId or cronJob must be provided');
  }

  if (cronJob && !threadId) {
    logger.info(`[worker:ai] staleness-check batch job`);
    return handleStalenessBatchCheck();
  }

  logger.info(`[worker:ai] staleness-check for thread ${threadId}`);

  const thread = await prisma.thread.findFirst({
    where: { id: threadId!, deletedAt: null },
    select: { id: true, lastVerifiedAt: true, verifiedAt: true, isOutdated: true },
  });

  if (!thread) {
    logger.warn(`[worker:ai] Thread ${threadId} not found for staleness check`);
    return { handled: true, checked: 1, updated: 0 };
  }

  if (thread.isOutdated) {
    return { handled: true, checked: 1, updated: 0 };
  }

  if (!hasTrustedProvenance(thread.verifiedAt, thread.lastVerifiedAt)) {
    await prisma.thread.update({
      where: { id: threadId! },
      data: { isOutdated: true },
    });
    void reconcileKnowledgePageForThread(threadId!).catch(() => undefined);
    logger.info(`[worker:ai] Thread ${threadId} marked as outdated`);
    return { handled: true, checked: 1, updated: 1 };
  }

  return { handled: true, checked: 1, updated: 0 };
}
