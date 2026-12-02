import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/infrastructure/prisma';
import { cache } from 'react';
import { BLOCKING_CLAIM_STATUSES } from '@/lib/services/knowledge-promotion';

export const PUBLIC_REVALIDATE_SECONDS = 300;

export type PublicThread = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  aiSummary: string | null;
  resolutionScore: number | null;
  isOutdated: boolean;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  lastVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  author: { id: string; name: string | null; image: string | null } | null;
  tags: Array<{ tag: { id: string; name: string; slug: string } }>;
  _count: { messages: number };
};

export type PublicThreadClaim = {
  id: string;
  messageId: string;
  position: number;
  text: string;
  status: 'OPEN' | 'CONFIRMED' | 'DISPUTED' | 'CONTESTED';
  sourceLabel: string | null;
  sourceUrl: string | null;
  excerpt: string | null;
  confidence: number | null;
  confirmCount: number;
  disputeCount: number;
};

export type PublicThreadMessage = {
  id: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
  isEdited: boolean;
  isPinned: boolean;
  isAI: boolean;
  senderId: string | null;
  author: { id: string; name: string | null; image: string | null } | null;
  claims?: PublicThreadClaim[];
};

export const getPublicThreadBySlug = cache(async (slug: string): Promise<PublicThread | null> => {
  const thread = await prisma.thread.findFirst({
    where: { slug, visibility: 'PUBLIC', deletedAt: null },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      aiSummary: true,
      resolutionScore: true,
      isOutdated: true,
      verifiedAt: true,
      verifiedBy: true,
      lastVerifiedAt: true,
      createdAt: true,
      updatedAt: true,
      creator: { select: { id: true, name: true, image: true } },
      tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
      _count: { select: { messages: { where: { deletedAt: null } } } },
    },
  });
  if (!thread) return null;
  const { creator, ...rest } = thread;
  return { ...rest, author: creator } as PublicThread;
});

export async function getPublicThreadMessages(threadId: string, limit = 50): Promise<PublicThreadMessage[]> {
  const rows = await prisma.message.findMany({
    where: { threadId, deletedAt: null },
    select: {
      id: true,
      content: true,
      createdAt: true,
      updatedAt: true,
      isEdited: true,
      isPinned: true,
      isAiResponse: true,
      senderId: true,
      sender: { select: { id: true, name: true, image: true } },
      claims: {
        where: { OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] },
        select: {
          id: true,
          messageId: true,
          position: true,
          text: true,
          status: true,
          sourceLabel: true,
          sourceUrl: true,
          excerpt: true,
          confidence: true,
          confirmCount: true,
          disputeCount: true,
        },
        orderBy: { position: 'asc' },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: Math.min(Math.max(limit, 1), 100),
  });
  return rows.map((m) => ({
    id: m.id,
    content: m.content,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    isEdited: m.isEdited,
    isPinned: m.isPinned,
    isAI: m.isAiResponse,
    senderId: m.senderId,
    author: m.sender ?? null,
    claims: (m.claims ?? []).map((c) => ({
      id: c.id,
      messageId: c.messageId,
      position: c.position,
      text: c.text,
      status: c.status,
      sourceLabel: c.sourceLabel,
      sourceUrl: c.sourceUrl,
      excerpt: c.excerpt,
      confidence: c.confidence,
      confirmCount: c.confirmCount,
      disputeCount: c.disputeCount,
    })),
  }));
}

export const getPublicKnowledgeBySlug = cache(async (slug: string) => {
  return prisma.knowledgePage.findFirst({
    where: {
      status: 'ACTIVE',
      thread: {
        slug,
        visibility: 'PUBLIC',
        deletedAt: null,
        isOutdated: false,
        verifiedAt: { not: null },
        messages: {
          none: {
            deletedAt: null,
            claims: { some: { status: { in: [...BLOCKING_CLAIM_STATUSES] }, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] } },
          },
        },
      },
    },
    select: {
      id: true,
      version: true,
      synthesizedContent: true,
      updatedAt: true,
      thread: {
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
          aiSummary: true,
          resolutionScore: true,
          isOutdated: true,
          verifiedAt: true,
          verifiedBy: true,
          lastVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { messages: { where: { deletedAt: null } } } },
        },
      },
    },
  });
});

export const PUBLIC_REPORT_NOINDEX_THRESHOLD = 1;
export const PUBLIC_REPORT_SOFT_HIDE_THRESHOLD = 2;

/**
 * Reporter emails excluded from distinct-reporter suppression counting.
 * Decision (2026-12-01): auto-mod system reports are system signals, not
 * distinct human reporters. Excluding them prevents a single automated flag
 * from contributing to public noindex/soft-hide thresholds while still keeping
 * the report visible in moderation queues. Revisit if auto-mod severity weighting
 * is introduced. See docs/DECISION-RESEARCH.md.
 */
export const SUPPRESSION_EXCLUDED_REPORTER_EMAILS: string[] = ['system@sastram.com'];

function suppressionReporterWhere() {
  if (SUPPRESSION_EXCLUDED_REPORTER_EMAILS.length === 0) return {};
  return { reporter: { email: { notIn: SUPPRESSION_EXCLUDED_REPORTER_EMAILS } } };
}

/**
 * Counts distinct pending reporters for a thread. Reports with a null
 * reporterId are excluded because they cannot be attributed to a distinct
 * user; this keeps anonymous/null-reporter records from escalating
 * suppression on their own.
 */
export const getPendingDistinctReporterCount = cache(async (threadId: string): Promise<number> => {
  const groups = await prisma.report.groupBy({
    by: ['reporterId'],
    where: {
      status: 'PENDING',
      reporterId: { not: null },
      message: { threadId },
      ...suppressionReporterWhere(),
    },
  });
  return groups.length;
});

export async function getPendingDistinctReporterCountsByThreadIds(
  threadIds: string[]
): Promise<Map<string, number>> {
  if (threadIds.length === 0) return new Map();

  const rows =
    SUPPRESSION_EXCLUDED_REPORTER_EMAILS.length === 0
      ? await prisma.$queryRaw<Array<{ threadId: string; count: number | bigint }>>`
          SELECT m."threadId" AS "threadId", COUNT(DISTINCT r."reporterId")::int AS "count"
          FROM "reports" r
          INNER JOIN "messages" m ON m."id" = r."messageId"
          WHERE r."status" = 'PENDING'
            AND r."reporterId" IS NOT NULL
            AND m."threadId" IN (${Prisma.join(threadIds)})
          GROUP BY m."threadId"
        `
      : await prisma.$queryRaw<Array<{ threadId: string; count: number | bigint }>>`
          SELECT m."threadId" AS "threadId", COUNT(DISTINCT r."reporterId")::int AS "count"
          FROM "reports" r
          INNER JOIN "messages" m ON m."id" = r."messageId"
          INNER JOIN "users" u ON u."id" = r."reporterId"
          WHERE r."status" = 'PENDING'
            AND r."reporterId" IS NOT NULL
            AND u."email" NOT IN (${Prisma.join(SUPPRESSION_EXCLUDED_REPORTER_EMAILS)})
            AND m."threadId" IN (${Prisma.join(threadIds)})
          GROUP BY m."threadId"
        `;

  return new Map(rows.map((row) => [row.threadId, Number(row.count)]));
}

export function shouldNoIndexThread(
  thread: Pick<PublicThread, 'verifiedAt' | 'resolutionScore' | 'aiSummary' | '_count'>,
  pendingDistinctReporters: number
): boolean {
  if (pendingDistinctReporters >= PUBLIC_REPORT_NOINDEX_THRESHOLD) return true;
  const hasQualityContent = Boolean(thread.aiSummary?.trim()) || thread._count.messages >= 2;
  if (!hasQualityContent) return true;
  const isResolved = thread.verifiedAt != null || (thread.resolutionScore ?? 0) > 70;
  if (!isResolved) return true;
  return false;
}

export function shouldSoftHidePublicThread(pendingDistinctReporters: number): boolean {
  return pendingDistinctReporters >= PUBLIC_REPORT_SOFT_HIDE_THRESHOLD;
}
