import type { MetadataRoute } from 'next';
import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import {
  getPendingDistinctReporterCountsByThreadIds,
  shouldNoIndexThread,
  PUBLIC_REPORT_NOINDEX_THRESHOLD,
} from '@/lib/public-content/thread';

import { knowledgeEligibleThreadWhere } from '@/lib/services/knowledge-promotion';

const PAGE_SIZE = 1000;

type SitemapId = 'static' | `threads-${number}` | `knowledge-${number}`;

function siteUrl() {
  return process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
}

function logSitemapFallback(context: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(`[sitemap] ${context}; falling back to minimal sitemap`, { message });
}

export async function generateSitemaps() {
  try {
    const [threadCount, knowledgeCount] = await Promise.all([
      prisma.thread.count({ where: { visibility: 'PUBLIC', deletedAt: null } }),
      prisma.knowledgePage.count({
        where: { status: 'ACTIVE', thread: knowledgeEligibleThreadWhere },
      }),
    ]);
    const threadPages = Math.max(1, Math.ceil(threadCount / PAGE_SIZE));
    const knowledgePages = Math.max(1, Math.ceil(knowledgeCount / PAGE_SIZE));
    const ids: Array<{ id: string }> = [{ id: 'static' }];
    for (let i = 0; i < threadPages; i++) ids.push({ id: `threads-${i}` });
    for (let i = 0; i < knowledgePages; i++) ids.push({ id: `knowledge-${i}` });
    return ids;
  } catch (error) {
    logSitemapFallback('failed to enumerate sitemap pages', error);
    return [{ id: 'static' }, { id: 'threads-0' }, { id: 'knowledge-0' }];
  }
}

export default async function sitemap(props: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const id = (await props.id) as SitemapId;
  const base = siteUrl();
  const now = new Date();

  if (id === 'static') {
    return [
      { url: `${base}/`, lastModified: now, changeFrequency: 'daily', priority: 1 },
      { url: `${base}/pricing`, lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
      { url: `${base}/privacy`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
      { url: `${base}/terms`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
      { url: `${base}/cookies`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
      { url: `${base}/ai-use`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
      { url: `${base}/dmca`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
    ];
  }

  try {
    if (id.startsWith('threads-')) {
      const page = Number(id.split('-')[1] || 0);
      const threads = await prisma.thread.findMany({
        where: { visibility: 'PUBLIC', deletedAt: null },
        select: {
          id: true,
          slug: true,
          updatedAt: true,
          aiSummary: true,
          verifiedAt: true,
          resolutionScore: true,
          _count: {
            select: {
              messages: { where: { deletedAt: null } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: page * PAGE_SIZE,
        take: PAGE_SIZE,
      });
      const pendingDistinctReportersByThreadId = await getPendingDistinctReporterCountsByThreadIds(
        threads.map((t) => t.id)
      );
      return threads
        .filter(
          (t) =>
            !shouldNoIndexThread(
              {
                verifiedAt: t.verifiedAt,
                resolutionScore: t.resolutionScore,
                aiSummary: t.aiSummary,
                _count: { messages: t._count.messages },
              },
              pendingDistinctReportersByThreadId.get(t.id) ?? 0
            )
        )
        .map((t) => ({
          url: `${base}/q/${t.slug}`,
          lastModified: t.updatedAt,
          changeFrequency: 'weekly' as const,
          priority: t.verifiedAt ? 0.8 : 0.5,
        }));
    }

    if (id.startsWith('knowledge-')) {
      const page = Number(id.split('-')[1] || 0);
      const pages = await prisma.knowledgePage.findMany({
        where: { status: 'ACTIVE', thread: knowledgeEligibleThreadWhere },
        select: {
          updatedAt: true,
          synthesizedContent: true,
          thread: {
            select: {
              id: true,
              slug: true,
              aiSummary: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        skip: page * PAGE_SIZE,
        take: PAGE_SIZE,
      });
      const pendingDistinctReportersByThreadId = await getPendingDistinctReporterCountsByThreadIds(
        pages.map((p) => p.thread.id)
      );
      return pages
        .filter((p) => {
          const summary = p.thread.aiSummary?.trim();
          return summary && summary === p.synthesizedContent &&
            (pendingDistinctReportersByThreadId.get(p.thread.id) ?? 0) < PUBLIC_REPORT_NOINDEX_THRESHOLD;
        })
        .map((p) => ({
          url: `${base}/k/${p.thread.slug}`,
          lastModified: p.updatedAt,
          changeFrequency: 'weekly' as const,
          priority: 0.9,
        }));
    }
  } catch (error) {
    logSitemapFallback(`failed to build sitemap segment ${id}`, error);
  }

  return [];
}
