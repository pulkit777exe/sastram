import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';

/**
 * Reconciling denormalized counters at write time would multiply Neon query
 * load on every post, so it runs as a nightly batch inside `update-threads`.
 *
 * Report-only for now: logging drift surfaces the write-path bug causing it,
 * whereas auto-correcting would quietly paper over the same bug every night.
 * Flip once the write paths have been audited.
 */
export const COUNTER_RECONCILIATION_AUTO_CORRECT = false;

/** `delta = actualValue - storedValue`, so positive means we're undercounting. */
type CounterDrift = {
  table: string;
  rowId: string;
  counterName: string;
  storedValue: number;
  actualValue: number;
  delta: number;
};

type AnyRow = { id: string } & Record<string, unknown>;

type FamilyResult = {
  /** Rows checked (users count twice: once per counter, as before). */
  scanned: number;
  drifts: CounterDrift[];
};

const BATCH_SIZE = 1000;
const MAX_DRIFTS_LOGGED = 25; // avoid flooding logs with unbounded drift arrays

// --- Streaming helpers ---
// Each family loads its actual-count map (one groupBy, keyed by row id; ids
// missing from the map have an actual count of zero), then cursor-scans the
// stored rows in batches and compares batch-by-batch. Rows are never retained
// beyond their batch, so peak memory is one family's count map plus the
// drifts output itself.

type GroupedCount = { _count: { _all: number } } & Record<string, unknown>;

// Simple helper: turns a groupBy result into a map of id -> count.
function toCountMap(
  groupedCounts: GroupedCount[],
  extractKey: (group: GroupedCount) => unknown,
): Map<string, number> {
  const countById = new Map<string, number>();
  for (const row of groupedCounts) {
    const rawId = extractKey(row);
    if (typeof rawId !== 'string' || rawId === null) continue;
    countById.set(rawId, row._count._all);
  }
  return countById;
}

/** Cursor-scan batches by id, invoking `onBatch` per batch. Returns rows seen. */
async function scanInBatches<T extends { id: string }>(
  fetchBatch: (cursor: string | undefined) => Promise<T[]>,
  onBatch: (batch: T[]) => void,
): Promise<number> {
  let scanned = 0;
  let cursor: string | undefined;
  while (true) {
    const batch = await fetchBatch(cursor);
    if (batch.length === 0) break;
    scanned += batch.length;
    onBatch(batch);
    if (batch.length < BATCH_SIZE) break;
    const lastBatchItem = batch[batch.length - 1];
    if (lastBatchItem) cursor = lastBatchItem.id;
  }
  return scanned;
}

function compareBatch(
  tableName: string,
  counterName: string,
  storedRows: AnyRow[],
  actualCountById: Map<string, number>,
  drifts: CounterDrift[],
): void {
  for (const storedRow of storedRows) {
    const actualCount = actualCountById.get(storedRow.id) ?? 0;
    const rawStoredValue = storedRow[counterName];
    let storedCount = 0;
    if (typeof rawStoredValue === 'number') {
      storedCount = rawStoredValue;
    } else if (typeof rawStoredValue === 'string') {
      storedCount = Number(rawStoredValue);
    }
    if (storedCount === actualCount) continue;
    drifts.push({
      table: tableName,
      rowId: storedRow.id,
      counterName,
      storedValue: storedCount,
      actualValue: actualCount,
      delta: actualCount - storedCount,
    });
  }
}

// --- Explicit per-family checks ---

async function checkThreadMessageCounts(): Promise<FamilyResult> {
  const grouped = await prisma.message.groupBy({
    by: ['threadId'],
    where: { deletedAt: null },
    _count: { _all: true },
  });
  const actuals = toCountMap(grouped, (g) => g.threadId);
  const drifts: CounterDrift[] = [];
  const scanned = await scanInBatches(
    (cursor) =>
      prisma.thread.findMany({
        where: { deletedAt: null, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, messageCount: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      }),
    (batch) => compareBatch('threads', 'messageCount', batch, actuals, drifts),
  );
  return { scanned, drifts };
}

async function checkMessageLikeCounts(): Promise<FamilyResult> {
  // Reactions aren't pruned when a message is soft-deleted, so drift here is
  // expected to surface rather than be silently corrected.
  const grouped = await prisma.reaction.groupBy({
    by: ['messageId'],
    _count: { _all: true },
  });
  const actuals = toCountMap(grouped, (g) => g.messageId);
  const drifts: CounterDrift[] = [];
  const scanned = await scanInBatches(
    (cursor) =>
      prisma.message.findMany({
        where: { deletedAt: null, thread: { deletedAt: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, likeCount: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      }),
    (batch) => compareBatch('messages', 'likeCount', batch, actuals, drifts),
  );
  return { scanned, drifts };
}

async function checkMessageReplyCounts(): Promise<FamilyResult> {
  const grouped = await prisma.message.groupBy({
    by: ['parentId'],
    where: { deletedAt: null, parentId: { not: null } },
    _count: { _all: true },
  });
  const actuals = toCountMap(grouped, (g) => g.parentId);
  const drifts: CounterDrift[] = [];
  const scanned = await scanInBatches(
    (cursor) =>
      prisma.message.findMany({
        where: { deletedAt: null, thread: { deletedAt: null }, depth: 0, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, replyCount: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      }),
    (batch) => compareBatch('messages', 'replyCount', batch, actuals, drifts),
  );
  return { scanned, drifts };
}

/**
 * Both user counters in one pass: a single streaming walk over userFollow
 * rows accumulates follower and following maps, then one user scan checks
 * both counters. `scanned` still counts each user twice (once per counter)
 * and follower drifts still precede following drifts, exactly as the old
 * two-family version reported them.
 */
async function checkUserCounters(): Promise<FamilyResult> {
  const followerActuals = new Map<string, number>();
  const followingActuals = new Map<string, number>();
  await scanInBatches(
    (cursor) =>
      prisma.userFollow.findMany({
        where: { ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, followerId: true, followingId: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      }),
    (batch) => {
      for (const row of batch) {
        followerActuals.set(row.followingId, (followerActuals.get(row.followingId) ?? 0) + 1);
        followingActuals.set(row.followerId, (followingActuals.get(row.followerId) ?? 0) + 1);
      }
    },
  );

  const followerDrifts: CounterDrift[] = [];
  const followingDrifts: CounterDrift[] = [];
  const usersScanned = await scanInBatches(
    (cursor) =>
      prisma.user.findMany({
        where: { deletedAt: null, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, followerCount: true, followingCount: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      }),
    (batch) => {
      compareBatch('users', 'followerCount', batch, followerActuals, followerDrifts);
      compareBatch('users', 'followingCount', batch, followingActuals, followingDrifts);
    },
  );

  return { scanned: usersScanned * 2, drifts: [...followerDrifts, ...followingDrifts] };
}

// Declarative table kept for KISS: centralizes the counter list so
// reconcileCounters doesn't duplicate scanning/logging per family.
const COUNTERS: Array<{ check: () => Promise<FamilyResult> }> = [
  { check: checkThreadMessageCounts },
  { check: checkMessageLikeCounts },
  { check: checkMessageReplyCounts },
  { check: checkUserCounters },
];

export async function reconcileCounters(): Promise<{
  scanned: number;
  drifts: CounterDrift[];
}> {
  // Sequential on purpose: each family retains one actual-count map while it
  // scans, so running families concurrently would multiply peak memory (and
  // hammer Neon with five simultaneous full-table scans). This is a nightly
  // report-only batch; the drifts array is retained either way as output.
  const drifts: CounterDrift[] = [];
  let scanned = 0;
  for (const family of COUNTERS) {
    const result = await family.check();
    scanned += result.scanned;
    drifts.push(...result.drifts);
  }

  if (drifts.length > 0) {
    logger.warn(
      `[counter-reconcile] ${drifts.length} drift(s) across ${scanned} scanned rows`,
      { drifts: drifts.slice(0, MAX_DRIFTS_LOGGED), totalDrifts: drifts.length }
    );
  } else {
    logger.info(`[counter-reconcile] clean — ${scanned} rows scanned, no drift`);
  }

  if (COUNTER_RECONCILIATION_AUTO_CORRECT && drifts.length > 0) {
    logger.warn(
      '[counter-reconcile] auto-correct ENABLED but would mask underlying write-path bugs; ' +
        'recommended only after 30 days of clean report-only logs. No-op for now.'
    );
  }

  return { scanned, drifts };
}
