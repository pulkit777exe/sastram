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
  failed: number;
};

const EMPTY_RESULT: KnowledgePromotionResult = {
  candidates: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  demoted: 0,
  skipped: 0,
  failed: 0,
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

export const knowledgeEligibleThreadWhere = {
  resolutionScore: { gt: KNOWLEDGE_PROMOTION_THRESHOLD },
  verifiedAt: { not: null },
  isOutdated: false,
  visibility: 'PUBLIC' as const,
  deletedAt: null,
  NOT: HAS_BLOCKING_CLAIMS,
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
async function demoteIneligiblePages(): Promise<Pick<KnowledgePromotionResult, 'demoted' | 'failed'>> {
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
    return { demoted: result.count, failed: 1 };
  }

  return { demoted: result.count + blankSummaryCount, failed: 0 };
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
  const result = { ...EMPTY_RESULT };
  try {
    const demotion = await demoteIneligiblePages();
    result.demoted = demotion.demoted;
    result.failed = demotion.failed;
  } catch (error) {
    logger.error('[knowledge-promotion] failed to demote ineligible pages', error);
    result.failed++;
  }

  const batchSize = 100;
  let cursor: string | undefined;
  try {
    while (true) {
      const batch: Array<{ id: string; aiSummary: string | null }> = await prisma.thread.findMany({
        where: { ...knowledgeEligibleThreadWhere, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, aiSummary: true },
        orderBy: { id: 'asc' },
        take: batchSize,
      });

      result.candidates += batch.length;
      for (const { id: threadId, aiSummary } of batch) {
        const synthesizedContent = aiSummary?.trim();
        if (!synthesizedContent) {
          result.skipped++;
          continue;
        }

        try {
          const existing = await prisma.knowledgePage.findUnique({
            where: { threadId },
            select: { id: true, synthesizedContent: true, version: true, status: true },
          });
          const contentChanged = existing?.synthesizedContent !== synthesizedContent;
          if (!contentChanged && existing?.status === 'ACTIVE') {
            result.unchanged++;
            continue;
          }

          await prisma.knowledgePage.upsert({
            where: { threadId },
            create: { threadId, synthesizedContent, version: 1, status: 'ACTIVE', demotedAt: null, demotedReason: null },
            update: {
              synthesizedContent,
              status: 'ACTIVE',
              demotedAt: null,
              demotedReason: null,
              ...(contentChanged ? { version: { increment: 1 } } : {}),
            },
          });

          if (existing) result.updated++;
          else result.created++;
        } catch (error) {
          result.failed++;
          logger.error('[knowledge-promotion] failed to reconcile page', error, { threadId });
        }
      }

      if (batch.length < batchSize) break;
      cursor = batch.at(-1)?.id;
    }
  } catch (error) {
    result.failed++;
    logger.error('[knowledge-promotion] failed to fetch candidates', error);
  }

  logger.info('[knowledge-promotion]', result);
  return result;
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
