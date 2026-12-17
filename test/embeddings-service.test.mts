import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { EMBEDDING_DIMENSIONS, THREAD_EMBEDDING_CAP, KNOWLEDGE_EMBEDDING_CAP } from '@/lib/ai/embedding-config';

type EmbedResult = { embedding: number[]; model: string } | null;
type EmbedFn = (text: string) => Promise<EmbedResult>;
type QueryRawFn = (sql: string, values: unknown[]) => unknown;

const mockState = vi.hoisted(() => ({
  configured: true,
  embed: null as EmbedFn | null,
  queryRaw: null as QueryRawFn | null,
}));

vi.mock('@/lib/ai/embeddings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ai/embeddings')>();
  return {
    ...actual,
    isEmbeddingConfigured: () => mockState.configured,
    embedText: async (text: string) => (mockState.embed ? mockState.embed(text) : null),
  };
});

import {
  backfillKnowledgePageEmbeddings,
  backfillThreadEmbeddings,
  embedKnowledgePageById,
  embedThreadById,
  getEmbeddingCounts,
  runEmbeddingBackfill,
  updateThreadRelationsFromEmbeddings,
  upsertThreadRelationsFromEmbeddings,
} from '@/lib/services/embeddings';

const restores: Array<() => void> = [];
const rawCalls: Array<{ sql: string; values: unknown[] }> = [];
const executeCalls: Array<{ sql: string; values: unknown[] }> = [];
let executeError: unknown = null;

const goodVector = (): number[] => Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.1);
const okEmbed: EmbedFn = async () => ({ embedding: goodVector(), model: 'gemini-embedding-001:1' });

function installRawFakes(): void {
  const origQueryRaw = prisma.$queryRaw;
  const origExecuteRaw = prisma.$executeRaw;
  const origTransaction = prisma.$transaction;
  (prisma as unknown as Record<string, unknown>).$queryRaw = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    const sql = strings.join(' ? ');
    rawCalls.push({ sql, values });
    if (mockState.queryRaw) return mockState.queryRaw(sql, values);
    return [];
  };
  (prisma as unknown as Record<string, unknown>).$executeRaw = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    executeCalls.push({ sql: strings.join(' ? '), values });
    if (executeError) throw executeError;
    return 1;
  };
  (prisma as unknown as Record<string, unknown>).$transaction = async (arg: unknown) => {
    if (Array.isArray(arg)) return Promise.all(arg);
    throw new Error('unexpected non-array $transaction in embeddings test');
  };
  restores.push(() => {
    prisma.$queryRaw = origQueryRaw;
    prisma.$executeRaw = origExecuteRaw;
    prisma.$transaction = origTransaction;
  });
}

function fakeModel(path: string, impl: (...args: never[]) => unknown): void {
  restores.push(installFakePrisma({ [path]: impl }));
}

interface QueryRoutes {
  threadCount?: number | bigint;
  knowledgeCount?: number | bigint;
  threadCandidates?: Array<Record<string, unknown>>;
  knowledgeCandidates?: Array<Record<string, unknown>>;
  relationThreads?: Array<{ id: string }>;
  knnRows?: (threadId: string) => Array<{ id: string; similarity: number }>;
  throwOnList?: boolean;
}

function routeQueries(routes: QueryRoutes): void {
  mockState.queryRaw = (sql, values) => {
    if (sql.includes('WITH src AS')) {
      const threadId = String(values[0]);
      return routes.knnRows ? routes.knnRows(threadId) : [];
    }
    if (sql.includes('COUNT(*)') && sql.includes('"threads"')) {
      return routes.threadCount === undefined ? [{ count: 0 }] : [{ count: routes.threadCount }];
    }
    if (sql.includes('COUNT(*)') && sql.includes('"knowledge_pages"')) {
      return routes.knowledgeCount === undefined ? [{ count: 0 }] : [{ count: routes.knowledgeCount }];
    }
    if (sql.includes('FROM "knowledge_pages" kp')) {
      return routes.knowledgeCandidates ?? [];
    }
    if (sql.includes('SELECT "id" FROM "threads"')) {
      if (routes.throwOnList) throw new Error('list query failed');
      return routes.relationThreads ?? [];
    }
    if (sql.includes('FROM "threads"')) {
      return routes.threadCandidates ?? [];
    }
    return [];
  };
}

describe('lib/services/embeddings', () => {
  beforeEach(() => {
    mockState.configured = true;
    mockState.embed = okEmbed;
    mockState.queryRaw = null;
    executeError = null;
    rawCalls.length = 0;
    executeCalls.length = 0;
    installRawFakes();
  });

  afterEach(() => {
    while (restores.length) restores.pop()!();
    mockState.queryRaw = null;
    mockState.embed = null;
  });

  describe('getEmbeddingCounts', () => {
    it('sums thread and knowledge-page counts', async () => {
      routeQueries({ threadCount: 12, knowledgeCount: BigInt(3) });
      await expect(getEmbeddingCounts()).resolves.toEqual({ threads: 12, knowledgePages: 3, total: 15 });
    });

    it('treats empty count rows as zero', async () => {
      mockState.queryRaw = async () => [];
      await expect(getEmbeddingCounts()).resolves.toEqual({ threads: 0, knowledgePages: 0, total: 0 });
    });
  });

  describe('embedThreadById', () => {
    it('returns false without touching the DB when embeddings are not configured', async () => {
      mockState.configured = false;
      let findCalled = false;
      fakeModel('thread.findUnique', async () => {
        findCalled = true;
        return null;
      });
      await expect(embedThreadById('t1')).resolves.toBe(false);
      expect(findCalled).toBe(false);
    });

    it('returns false for a missing or deleted thread', async () => {
      fakeModel('thread.findUnique', async () => null);
      await expect(embedThreadById('gone')).resolves.toBe(false);

      fakeModel('thread.findUnique', async () => ({
        id: 't1', name: 'N', description: null, aiSummary: 'S', deletedAt: new Date(),
      }));
      await expect(embedThreadById('t1')).resolves.toBe(false);
      expect(executeCalls).toHaveLength(0);
    });

    it('returns false when the thread has no embeddable source text', async () => {
      fakeModel('thread.findUnique', async () => ({
        id: 't1', name: '   ', description: null, aiSummary: null, deletedAt: null,
      }));
      await expect(embedThreadById('t1')).resolves.toBe(false);
    });

    it('returns false when embedText yields null', async () => {
      mockState.embed = async () => null;
      fakeModel('thread.findUnique', async () => ({
        id: 't1', name: 'N', description: null, aiSummary: 'S', deletedAt: null,
      }));
      await expect(embedThreadById('t1')).resolves.toBe(false);
      expect(executeCalls).toHaveLength(0);
    });

    it('returns false (no write) when the provider vector is invalid', async () => {
      mockState.embed = async () => ({ embedding: [1, 2, 3], model: 'm' });
      fakeModel('thread.findUnique', async () => ({
        id: 't1', name: 'N', description: null, aiSummary: 'S', deletedAt: null,
      }));
      await expect(embedThreadById('t1')).resolves.toBe(false);
      expect(executeCalls).toHaveLength(0);
    });

    it('writes the vector and returns true on success', async () => {
      const seen: unknown[] = [];
      mockState.embed = async (text) => {
        seen.push(text);
        return okEmbed(text);
      };
      fakeModel('thread.findUnique', async () => ({
        id: 't1', name: 'Title', description: 'Desc', aiSummary: 'Sum', deletedAt: null,
      }));
      await expect(embedThreadById('t1')).resolves.toBe(true);
      expect(seen).toEqual(['Title\nSum\nDesc']);
      expect(executeCalls).toHaveLength(1);
      expect(executeCalls[0]!.sql).toContain('UPDATE "threads"');
      expect(executeCalls[0]!.values).toContain('t1');
    });
  });

  describe('embedKnowledgePageById', () => {
    const page = (overrides: Record<string, unknown> = {}) => ({
      id: 'p1',
      status: 'ACTIVE',
      synthesizedContent: 'Content',
      thread: { name: 'ThreadName' },
      ...overrides,
    });

    it('returns false when unconfigured, missing, or not ACTIVE', async () => {
      mockState.configured = false;
      fakeModel('knowledgePage.findUnique', async () => page());
      await expect(embedKnowledgePageById('p1')).resolves.toBe(false);

      mockState.configured = true;
      fakeModel('knowledgePage.findUnique', async () => null);
      await expect(embedKnowledgePageById('gone')).resolves.toBe(false);

      fakeModel('knowledgePage.findUnique', async () => page({ status: 'ARCHIVED' }));
      await expect(embedKnowledgePageById('p1')).resolves.toBe(false);
      expect(executeCalls).toHaveLength(0);
    });

    it('returns false for empty source, null result, and invalid vector', async () => {
      fakeModel('knowledgePage.findUnique', async () =>
        page({ synthesizedContent: '', thread: { name: '' } })
      );
      await expect(embedKnowledgePageById('p1')).resolves.toBe(false);

      fakeModel('knowledgePage.findUnique', async () => page());
      mockState.embed = async () => null;
      await expect(embedKnowledgePageById('p1')).resolves.toBe(false);

      mockState.embed = async () => ({ embedding: [Number.NaN], model: 'm' });
      await expect(embedKnowledgePageById('p1')).resolves.toBe(false);
      expect(executeCalls).toHaveLength(0);
    });

    it('writes the vector and returns true on success', async () => {
      const seen: string[] = [];
      mockState.embed = async (text) => {
        seen.push(text);
        return okEmbed(text);
      };
      fakeModel('knowledgePage.findUnique', async () => page());
      await expect(embedKnowledgePageById('p1')).resolves.toBe(true);
      expect(seen).toEqual(['ThreadName\nContent']);
      expect(executeCalls[0]!.sql).toContain('UPDATE "knowledge_pages"');
    });
  });

  describe('backfillThreadEmbeddings', () => {
    it('short-circuits when unconfigured or limit <= 0', async () => {
      mockState.configured = false;
      await expect(backfillThreadEmbeddings(10)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: false });
      mockState.configured = true;
      await expect(backfillThreadEmbeddings(0)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: false });
      expect(rawCalls).toHaveLength(0);
    });

    it('reports skippedCap when the thread cap is reached', async () => {
      routeQueries({ threadCount: THREAD_EMBEDDING_CAP });
      await expect(backfillThreadEmbeddings(10)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: true });
    });

    it('embeds candidates, skipping empty sources, null results, and invalid vectors', async () => {
      routeQueries({
        threadCount: 0,
        threadCandidates: [
          { id: 'good', name: 'Good', description: null, aiSummary: 'S' },
          { id: 'empty', name: '  ', description: null, aiSummary: null },
          { id: 'nullresult', name: 'NullRes', description: null, aiSummary: 'S' },
          { id: 'badvec', name: 'BadVec', description: null, aiSummary: 'S' },
        ],
      });
      mockState.embed = async (text) => {
        if (text.includes('NullRes')) return null;
        if (text.includes('BadVec')) return { embedding: [1], model: 'm' };
        return okEmbed(text);
      };
      await expect(backfillThreadEmbeddings(10)).resolves.toEqual({ processed: 4, embedded: 1, skippedCap: false });
      expect(executeCalls).toHaveLength(1);
    });
  });

  describe('backfillKnowledgePageEmbeddings', () => {
    it('short-circuits when unconfigured or limit <= 0', async () => {
      mockState.configured = false;
      await expect(backfillKnowledgePageEmbeddings(5)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: false });
      mockState.configured = true;
      await expect(backfillKnowledgePageEmbeddings(-1)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: false });
    });

    it('reports skippedCap when the knowledge cap is reached', async () => {
      routeQueries({ knowledgeCount: KNOWLEDGE_EMBEDDING_CAP + 5 });
      await expect(backfillKnowledgePageEmbeddings(5)).resolves.toEqual({ processed: 0, embedded: 0, skippedCap: true });
    });

    it('embeds candidates and skips empty/null/invalid rows', async () => {
      routeQueries({
        knowledgeCount: 0,
        knowledgeCandidates: [
          { id: 'k-good', synthesizedContent: 'C', name: 'T' },
          { id: 'k-empty', synthesizedContent: '', name: '' },
          { id: 'k-null', synthesizedContent: 'CN', name: 'TN' },
          { id: 'k-bad', synthesizedContent: 'CB', name: 'TB' },
        ],
      });
      mockState.embed = async (text) => {
        if (text.includes('CN')) return null;
        if (text.includes('CB')) return { embedding: [Number.POSITIVE_INFINITY], model: 'm' };
        return okEmbed(text);
      };
      await expect(backfillKnowledgePageEmbeddings(10)).resolves.toEqual({ processed: 4, embedded: 1, skippedCap: false });
      expect(executeCalls).toHaveLength(1);
    });
  });

  describe('runEmbeddingBackfill', () => {
    it('runs only the requested target', async () => {
      routeQueries({ threadCount: 0, threadCandidates: [{ id: 't', name: 'N', description: null, aiSummary: 'S' }] });
      const summary = await runEmbeddingBackfill('threads', 10);
      expect(summary.threads).toEqual({ processed: 1, embedded: 1, skippedCap: false });
      expect(summary.knowledgePages).toEqual({ processed: 0, embedded: 0, skippedCap: false });
    });

    it('runs both targets for "all"', async () => {
      routeQueries({
        threadCount: 0,
        knowledgeCount: 0,
        threadCandidates: [{ id: 't', name: 'N', description: null, aiSummary: 'S' }],
        knowledgeCandidates: [{ id: 'k', synthesizedContent: 'C', name: 'T' }],
      });
      const summary = await runEmbeddingBackfill('all', 10);
      expect(summary.threads.processed).toBe(1);
      expect(summary.knowledgePages.processed).toBe(1);
    });

    it('runs only knowledge pages for "knowledge_pages"', async () => {
      routeQueries({ knowledgeCount: 0, knowledgeCandidates: [{ id: 'k', synthesizedContent: 'C', name: 'T' }] });
      const summary = await runEmbeddingBackfill('knowledge_pages', 10);
      expect(summary.threads).toEqual({ processed: 0, embedded: 0, skippedCap: false });
      expect(summary.knowledgePages.processed).toBe(1);
    });
  });

  describe('upsertThreadRelationsFromEmbeddings', () => {
    it('deletes stale relations and inserts none when no neighbours pass the threshold', async () => {
      routeQueries({ knnRows: () => [] });
      const deletes: unknown[] = [];
      const creates: unknown[] = [];
      fakeModel('threadRelation.deleteMany', async (args: unknown) => {
        deletes.push(args);
        return { count: 2 };
      });
      fakeModel('threadRelation.createMany', async (args: unknown) => {
        creates.push(args);
        return { count: 0 };
      });
      await expect(upsertThreadRelationsFromEmbeddings('t1')).resolves.toBe(0);
      expect(deletes).toEqual([{ where: { sourceThreadId: 't1' } }]);
      expect(creates).toHaveLength(0);
    });

    it('replaces relations with createMany rows mapped from kNN results', async () => {
      routeQueries({
        knnRows: () => [
          { id: 't2', similarity: 0.91 },
          { id: 't3', similarity: 0.72 },
        ],
      });
      const creates: unknown[] = [];
      fakeModel('threadRelation.deleteMany', async () => ({ count: 1 }));
      fakeModel('threadRelation.createMany', async (args: unknown) => {
        creates.push(args);
        return { count: 2 };
      });
      await expect(upsertThreadRelationsFromEmbeddings('t1', 2)).resolves.toBe(2);
      expect(creates).toEqual([
        {
          data: [
            { sourceThreadId: 't1', targetThreadId: 't2', similarity: 0.91 },
            { sourceThreadId: 't1', targetThreadId: 't3', similarity: 0.72 },
          ],
        },
      ]);
    });
  });

  describe('updateThreadRelationsFromEmbeddings', () => {
    it('counts processed/updated across threads', async () => {
      routeQueries({
        relationThreads: [{ id: 't1' }, { id: 't2' }],
        knnRows: (id) => (id === 't1' ? [{ id: 'x', similarity: 0.9 }] : []),
      });
      fakeModel('threadRelation.deleteMany', async () => ({ count: 0 }));
      fakeModel('threadRelation.createMany', async () => ({ count: 1 }));
      await expect(updateThreadRelationsFromEmbeddings()).resolves.toEqual({
        processed: 2, updated: 1, errors: 0, skipped: 0,
      });
    });

    it('counts a per-thread failure as an error and continues', async () => {
      routeQueries({ relationThreads: [{ id: 'bad' }, { id: 't2' }], knnRows: () => [] });
      fakeModel('threadRelation.deleteMany', async (args: unknown) => {
        const where = (args as { where: { sourceThreadId: string } }).where;
        if (where.sourceThreadId === 'bad') throw new Error('delete failed');
        return { count: 0 };
      });
      await expect(updateThreadRelationsFromEmbeddings()).resolves.toEqual({
        processed: 2, updated: 0, errors: 1, skipped: 0,
      });
    });

    it('stops at the deadline and reports the remainder as skipped', async () => {
      routeQueries({ relationThreads: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] });
      await expect(updateThreadRelationsFromEmbeddings(200, 1)).resolves.toEqual({
        processed: 0, updated: 0, errors: 0, skipped: 3,
      });
    });

    it('swallows a failing thread-list query into a single error', async () => {
      routeQueries({ throwOnList: true });
      await expect(updateThreadRelationsFromEmbeddings()).resolves.toEqual({
        processed: 0, updated: 0, errors: 1, skipped: 0,
      });
    });
  });
});
