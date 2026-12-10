import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';

/**
 * KnowledgePage auto-promotion.
 *
 * A thread is promotable only while it is public, live, verified, not stale,
 * above the resolution threshold, has a real aiSummary, and has no blocking
 * claims. Pages that stop meeting those criteria are soft-demoted on the next
 * run. Content is the AI summary only: the thread name/description is not a
 * knowledge page.
 */

export const KNOWLEDGE_PROMOTION_THRESHOLD = 85;

export type KnowledgePromotionResult = {
  candidates: number;
  created: number;
  updated: number;
  unchanged: number;
  demoted: number;
  skipped: number;
};

const EMPTY_RESULT: KnowledgePromotionResult = {
  candidates: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  demoted: 0,
  skipped: 0,
};

export const BLOCKING_CLAIM_STATUSES: Array<'DISPUTED' | 'CONTESTED'> = ['DISPUTED', 'CONTESTED'];

const ACTIVE_CLAIM_WHERE = {
  OR: [{ claimSet: { status: 'ACTIVE' as const } }, { claimSetId: null }],
};

const HAS_BLOCKING_CLAIMS = {
  messages: {
    some: {
      deletedAt: null,
      claims: { some: { status: { in: BLOCKING_CLAIM_STATUSES }, ...ACTIVE_CLAIM_WHERE } },
    },
  },
};

const INELIGIBLE_PAGE_THREAD = {
  OR: [
    { deletedAt: { not: null } },
    { visibility: { not: 'PUBLIC' as const } },
    { isOutdated: true },
    { verifiedAt: null },
    { resolutionScore: null },
    { resolutionScore: { lte: KNOWLEDGE_PROMOTION_THRESHOLD } },
    HAS_BLOCKING_CLAIMS,
  ],
};

/**
 * Soft-demote pages whose thread is no longer a public, verified, current answer.
 * Keeps history/audit trail instead of deleting rows.
 */
async function demoteIneligiblePages(): Promise<number> {
  const demotedAt = new Date();
  const demotedReason = 'Thread no longer meets knowledge promotion criteria';

  const result = await prisma.knowledgePage.updateMany({
    where: { status: 'ACTIVE', thread: INELIGIBLE_PAGE_THREAD },
    data: { status: 'DEMOTED', demotedAt, demotedReason },
  });

  // Blank/trimmed-empty aiSummary is a promotion blocker, but cannot be
  // expressed as a Prisma string filter. Check remaining active pages in JS.
  let blankSummaryCount = 0;
  try {
    const remainingActivePages = await prisma.knowledgePage.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, thread: { select: { aiSummary: true } } },
    });
    const blankSummaryPageIds = remainingActivePages
      .filter((page) => !page.thread.aiSummary?.trim())
      .map((page) => page.id);

    if (blankSummaryPageIds.length > 0) {
      const blankSummaryResult = await prisma.knowledgePage.updateMany({
        where: { id: { in: blankSummaryPageIds }, status: 'ACTIVE' },
        data: { status: 'DEMOTED', demotedAt, demotedReason },
      });
      blankSummaryCount = blankSummaryResult.count;
    }
  } catch (error) {
    logger.error('[knowledge-promotion] failed to demote blank-summary pages', error);
  }

  return result.count + blankSummaryCount;
}

/**
 * Best-effort targeted reconciliation for a single thread.
 * Reduces cron-convergence latency for claim/promotion-relevant changes.
 */
export async function reconcileKnowledgePageForThread(threadId: string): Promise<void> {
  try {
    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: {
        id: true,
        aiSummary: true,
        visibility: true,
        deletedAt: true,
        isOutdated: true,
        verifiedAt: true,
        resolutionScore: true,
        messages: {
          where: { deletedAt: null, claims: { some: { status: { in: BLOCKING_CLAIM_STATUSES }, ...ACTIVE_CLAIM_WHERE } } },
          select: { id: true },
          take: 1,
        },
      },
    });

    const eligible =
      !!thread &&
      thread.visibility === 'PUBLIC' &&
      thread.deletedAt === null &&
      thread.isOutdated === false &&
      thread.verifiedAt !== null &&
      (thread.resolutionScore ?? 0) > KNOWLEDGE_PROMOTION_THRESHOLD &&
      thread.messages.length === 0;

    if (!eligible) {
      await prisma.knowledgePage.updateMany({
        where: { threadId, status: 'ACTIVE' },
        data: { status: 'DEMOTED', demotedAt: new Date(), demotedReason: 'Thread no longer meets knowledge promotion criteria' },
      });
      return;
    }

    const synthesizedContent = thread.aiSummary?.trim() ?? '';
    if (!synthesizedContent) {
      await prisma.knowledgePage.updateMany({
        where: { threadId, status: 'ACTIVE' },
        data: { status: 'DEMOTED', demotedAt: new Date(), demotedReason: 'AI summary missing' },
      });
      return;
    }

    const existing = await prisma.knowledgePage.findUnique({
      where: { threadId },
      select: { id: true, synthesizedContent: true, status: true },
    });
    if (existing?.synthesizedContent === synthesizedContent && existing.status === 'ACTIVE') return;

    await prisma.knowledgePage.upsert({
      where: { threadId },
      create: { threadId, synthesizedContent, version: 1, status: 'ACTIVE', demotedAt: null, demotedReason: null },
      update: {
        synthesizedContent,
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
        version: existing?.synthesizedContent === synthesizedContent ? undefined : { increment: 1 },
      },
    });
  } catch (error) {
    logger.error('[knowledge-promotion] targeted reconcile failed', error, { threadId });
  }
}

export async function promoteThreadsToKnowledgePages(): Promise<KnowledgePromotionResult> {
  // Best-effort: outer catch ensures never throws unhandled (KISS).
  try {
    let demoted = 0;
    try {
      demoted = await demoteIneligiblePages();
      if (demoted > 0) {
        logger.info('[knowledge-promotion] demoted ineligible pages', { demoted });
      }
    } catch (error) {
      // Demotion is best-effort too; promotion can still run.
      logger.error('[knowledge-promotion] failed to demote ineligible pages', error);
    }

    let threads: Array<{ id: string; aiSummary: string | null }>;
    try {
      const batchSize = 100;
      threads = [];
      let cursor: string | undefined;
      while (true) {
        const batch = await prisma.thread.findMany({
          where: {
            resolutionScore: { gt: KNOWLEDGE_PROMOTION_THRESHOLD },
            verifiedAt: { not: null },
            isOutdated: false,
            visibility: 'PUBLIC',
            deletedAt: null,
            NOT: HAS_BLOCKING_CLAIMS,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          select: {
            id: true,
            aiSummary: true,
          },
          orderBy: { id: 'asc' },
          take: batchSize,
        });
        threads.push(...batch);
        if (batch.length < batchSize) break;
        cursor = batch[batch.length - 1].id;
      }
    } catch (error) {
      logger.error('[knowledge-promotion] failed to fetch candidates', error);
      return { ...EMPTY_RESULT, demoted };
    }

    if (threads.length === 0) {
      logger.info('[knowledge-promotion] no candidates', { ...EMPTY_RESULT, demoted });
      return { ...EMPTY_RESULT, demoted };
    }

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;

    for (const thread of threads) {
      try {
        if (!thread || !thread.id) {
          logger.warn('[knowledge-promotion] skipped thread with missing id', { thread });
          skipped++;
          continue;
        }

        // A real AI summary is required. Falling back to the thread name or
        // description produced thin, low-value pages; skip instead.
        const synthesizedContent = thread.aiSummary?.trim() ?? '';
        if (!synthesizedContent) {
          logger.info('[knowledge-promotion] skipped thread without aiSummary', {
            threadId: thread.id,
          });
          skipped++;
          continue;
        }

        // Read the current page so version only advances on a real content change.
        let existing: { id: string; synthesizedContent: string; version: number; status: string } | null = null;
        try {
          existing = await prisma.knowledgePage.findUnique({
            where: { threadId: thread.id },
            select: { id: true, synthesizedContent: true, version: true, status: true },
          });
        } catch (error) {
          logger.error('[knowledge-promotion] failed to check existing page', error, {
            threadId: thread.id,
          });
          skipped++;
          continue;
        }

        const contentChanged = !existing || existing.synthesizedContent !== synthesizedContent;
        const statusChanged = existing?.status !== 'ACTIVE';
        if (!contentChanged && !statusChanged) {
          unchanged++;
          continue;
        }

        try {
          await prisma.knowledgePage.upsert({
            where: { threadId: thread.id },
            create: {
              threadId: thread.id,
              synthesizedContent,
              version: 1,
              status: 'ACTIVE',
              demotedAt: null,
              demotedReason: null,
            },
            update: {
              synthesizedContent,
              status: 'ACTIVE',
              demotedAt: null,
              demotedReason: null,
              ...(contentChanged ? { version: { increment: 1 } } : {}),
            },
          });
        } catch (error) {
          logger.error('[knowledge-promotion] upsert failed for thread', error, {
            threadId: thread.id,
          });
          skipped++;
          continue;
        }

        if (existing) {
          updated++;
        } else {
          created++;
        }
      } catch (error) {
        // Catch-all per thread so one failed thread never blocks others
        logger.error('[knowledge-promotion] unexpected error for thread', error, {
          threadId: (thread as unknown as { id?: string })?.id ?? 'unknown',
        });
        skipped++;
        continue;
      }
    }

    const result = {
      candidates: threads.length,
      created,
      updated,
      unchanged,
      demoted,
      skipped,
    };
    logger.info('[knowledge-promotion]', result);
    return result;
  } catch (error) {
    // Absolute safety net — never throws unhandled
    logger.error('[knowledge-promotion] unexpected fatal error', error);
    return { ...EMPTY_RESULT };
  }
}

export type KnowledgePromotionDiagnostic = {
  threadId: string;
  eligible: boolean;
  reasons: string[];
  signals: {
    visibility: string | null;
    deleted: boolean;
    outdated: boolean;
    verified: boolean;
    resolutionScore: number | null;
    hasAiSummary: boolean;
    hasBlockingClaims: boolean;
  };
};

/**
 * Read-only diagnostic for why a thread is/isn't eligible for knowledge promotion.
 * Intended for admin/debug use; does not mutate state.
 */
export async function getKnowledgePromotionDiagnostic(threadId: string): Promise<KnowledgePromotionDiagnostic | null> {
  try {
    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: {
        id: true,
        aiSummary: true,
        visibility: true,
        deletedAt: true,
        isOutdated: true,
        verifiedAt: true,
        resolutionScore: true,
        messages: {
          where: { deletedAt: null, claims: { some: { status: { in: BLOCKING_CLAIM_STATUSES }, ...ACTIVE_CLAIM_WHERE } } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!thread) return null;

    const reasons: string[] = [];
    const hasBlockingClaims = thread.messages.length > 0;
    const hasAiSummary = Boolean(thread.aiSummary?.trim());
    const verified = thread.verifiedAt !== null;
    const deleted = thread.deletedAt !== null;
    const outdated = thread.isOutdated === true;

    if (thread.visibility !== 'PUBLIC') reasons.push('Thread is not public');
    if (deleted) reasons.push('Thread is deleted');
    if (outdated) reasons.push('Thread is marked outdated');
    if (!verified) reasons.push('Thread is not human-verified');
    if ((thread.resolutionScore ?? 0) <= KNOWLEDGE_PROMOTION_THRESHOLD) reasons.push(`Resolution score is not above ${KNOWLEDGE_PROMOTION_THRESHOLD}`);
    if (!hasAiSummary) reasons.push('AI summary is missing');
    if (hasBlockingClaims) reasons.push('Thread has disputed or contested claims');

    return {
      threadId: thread.id,
      eligible: reasons.length === 0,
      reasons,
      signals: {
        visibility: thread.visibility,
        deleted,
        outdated,
        verified,
        resolutionScore: thread.resolutionScore ?? null,
        hasAiSummary,
        hasBlockingClaims,
      },
    };
  } catch (error) {
    logger.error('[knowledge-promotion] diagnostic failed', error, { threadId });
    return null;
  }
}

// Alias for cron readability
export const autoPromoteKnowledgePages = promoteThreadsToKnowledgePages;
