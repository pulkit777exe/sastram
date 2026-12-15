import { prisma } from '@/lib/infrastructure/prisma';
import type { Prisma } from '@prisma/client';
import crypto from 'crypto';
import { logger } from '@/lib/infrastructure/logger';
import type {
  Source,
  SynthesisResult,
  Citation,
  PhaseTimings,
  ResearchEvidence,
} from './types';
import { hashQuery } from './hash';
import {
  parseAiSearchCitations,
  parseAiSearchConflictData,
  parseAiSearchEvidence,
  parseAiSearchFollowUps,
  parseAiSearchSources,
} from './schemas';

export interface PersistedSession {
  id: string;
  query: string;
  resultId?: string;
  publicSourceOnly?: boolean;
  queryType: string | null;
  title: string | null;
  synthesis: string;
  citations: Citation[];
  sourceCount: number;
  sources: Source[];
  followUps: string[];
  evidence: ResearchEvidence[];
  conflictData: SynthesisResult['conflictData'] | null;
  parentSessionId: string | null;
  createdAt: Date;
}

export interface PersistOptions {
  id?: string;
  parentSessionId?: string;
  title?: string;
  timings?: PhaseTimings;
  publicSourceOnly?: boolean;
}

function searchSessionMetrics(synthesis: SynthesisResult, timings?: PhaseTimings) {
  return {
    queryType: synthesis.queryType,
    processingMs: synthesis.processingTimeMs,
    classifyMs: timings?.classifyMs ?? null,
    searchMs: timings?.searchMs ?? null,
    crossrefMs: timings?.crossrefMs ?? null,
    synthesizeMs: timings?.synthesizeMs ?? null,
    provider: timings?.provider ?? null,
    tokenCostUsd: timings?.tokenCostUsd ?? null,
  };
}

function searchResultData(
  queryHash: string,
  synthesis: SynthesisResult,
  sources: Source[],
  followUps: string[]
): Omit<Prisma.AiSearchResultUncheckedCreateInput, 'sessionId'> {
  return {
    queryHash,
    synthesis: synthesis.text,
    citations: (synthesis.citations ?? []) as unknown as Prisma.InputJsonValue,
    followUps: (followUps ?? []) as unknown as Prisma.InputJsonValue,
    evidence: (synthesis.evidence ?? []) as unknown as Prisma.InputJsonValue,
    confidence: Math.round(synthesis.confidence ?? 0),
    sourceCount: sources.length,
    conflictFound: synthesis.conflictData?.detected ?? false,
    conflictData: (synthesis.conflictData ?? null) as unknown as Prisma.InputJsonValue,
    sources: (sources ?? []) as unknown as Prisma.InputJsonValue,
    expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
  };
}

/** Best-effort persist — failures are logged, never thrown. */
export async function persistSearchSession(
  userId: string,
  query: string,
  synthesis: SynthesisResult,
  sources: Source[],
  followUps: string[],
  opts: PersistOptions = {}
): Promise<{ sessionId: string; resultId: string } | null> {
  try {
    const queryHash = hashQuery(query);
    const sessionId = opts.id ?? crypto.randomUUID();
    return await prisma.$transaction(async (tx) => {
      const s = await tx.aiSearchSession.create({
        data: {
          id: sessionId,
          userId,
          query,
          queryHash,
          title: opts.title ?? null,
          parentSessionId: opts.parentSessionId ?? null,
          cacheHit: Boolean(synthesis.cachedAt),
          ...searchSessionMetrics(synthesis, opts.timings),
        },
      });

      const result = await tx.aiSearchResult.create({
        data: { sessionId: s.id, ...searchResultData(queryHash, synthesis, sources, followUps), publicSourceOnly: opts.publicSourceOnly ?? false },
        select: { id: true },
      });

      return { sessionId: s.id, resultId: result.id };
    });
  } catch (err: unknown) {
    logger.error('[ai-search] Failed to persist search session', {
      error: err instanceof Error ? err.message : String(err),
      userId,
    });
    return null;
  }
}

/** Append a regenerated result to an existing owned session. Best-effort. */
export async function appendSearchResultToSession(
  userId: string,
  sessionId: string,
  query: string,
  synthesis: SynthesisResult,
  sources: Source[],
  followUps: string[],
  opts: Pick<PersistOptions, 'timings' | 'publicSourceOnly'> = {}
): Promise<string | null> {
  try {
    const queryHash = hashQuery(query);
    // Updating the owned session locks it until the new result and its lineage commit.
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.aiSearchSession.updateMany({
        where: { id: sessionId, userId, queryHash, deletedAt: null },
        data: searchSessionMetrics(synthesis, opts.timings),
      });
      if (updated.count === 0) return null;

      const created = await tx.aiSearchResult.create({
        data: { sessionId, ...searchResultData(queryHash, synthesis, sources, followUps), publicSourceOnly: opts.publicSourceOnly ?? false },
        select: { id: true },
      });

      await tx.aiSearchResult.updateMany({
        where: { sessionId, id: { not: created.id }, supersededAt: null },
        data: { supersededAt: new Date(), supersededByResultId: created.id },
      });

      return created.id;
    });
  } catch (err: unknown) {
    logger.error('[ai-search] Failed to append regenerated session result', {
      error: err instanceof Error ? err.message : String(err),
      userId,
      sessionId,
    });
    return null;
  }
}

const SESSION_CURSOR_SEPARATOR = '|';

/**
 * Cursor = `${createdAt.toISOString()}|${id}`. Rows can share a `createdAt`
 * (millisecond precision), so ordering is `(createdAt desc, id desc)` and the
 * predicate is the matching lexicographic continuation; a createdAt-only
 * predicate could skip or duplicate tied rows. Callers treat it as opaque.
 *
 * Bare ISO timestamps (the pre-2026-10-19 cursor shape) are still accepted for
 * in-flight clients and resume with a createdAt-only predicate.
 */
function parseSessionCursor(raw: string | null | undefined): { createdAt: Date; id: string | null } | null {
  if (!raw) return null;
  const separatorIndex = raw.lastIndexOf(SESSION_CURSOR_SEPARATOR);
  const datePart = separatorIndex === -1 ? raw : raw.slice(0, separatorIndex);
  const createdAt = new Date(datePart);
  if (Number.isNaN(createdAt.getTime())) return null;
  const id = separatorIndex === -1 ? null : raw.slice(separatorIndex + 1) || null;
  return { createdAt, id };
}

function formatSessionCursor(session: { id: string; createdAt: Date }): string {
  return `${session.createdAt.toISOString()}${SESSION_CURSOR_SEPARATOR}${session.id}`;
}

/** Cursor-paginated list; soft-deleted sessions excluded. */
export async function listUserSearchSessions(
  userId: string,
  opts: { limit?: number; cursor?: string | null } = {}
): Promise<{ sessions: PersistedSession[]; nextCursor: string | null }> {
  const limit = Math.min(opts.limit ?? 20, 50);
  const where = { userId, deletedAt: null } as const;

  const cursor = parseSessionCursor(opts.cursor);
  let whereClause: Prisma.AiSearchSessionWhereInput = where;
  if (cursor) {
    // Tie-break on id so equal timestamps can't skip/duplicate rows.
    whereClause = {
      ...where,
      OR: cursor.id
        ? [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ]
        : [{ createdAt: { lt: cursor.createdAt } }],
    };
  }

  const sessions = await prisma.aiSearchSession.findMany({
    where: whereClause,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    include: {
      results: {
        where: { supersededAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
      },
    },
  });

  const hasMore = sessions.length > limit;
  const page = sessions.slice(0, limit);

  // Explicit if/else instead of ternary with && for clarity.
  let nextCursor: string | null = null;
  const lastPageItem = page[page.length - 1];
  if (hasMore && page.length > 0 && lastPageItem) {
    nextCursor = formatSessionCursor(lastPageItem);
  }

  return {
    sessions: page.map((s) => mapSession(s)),
    nextCursor,
  };
}

/** Load one session, scoped to owner. */
export async function getSearchSession(
  userId: string,
  sessionId: string
): Promise<PersistedSession | null> {
  const s = await prisma.aiSearchSession.findFirst({
    where: { id: sessionId, userId, deletedAt: null },
    include: {
      results: {
        where: { supersededAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
      },
    },
  });

  if (!s) return null;
  return mapSession(s);
}

/** Top-level sessions with follow-up children nested. */
export async function listThreadedSessions(
  userId: string,
  opts: { limit?: number; cursor?: string | null } = {}
): Promise<{ sessions: Array<PersistedSession & { children: PersistedSession[] }>; nextCursor: string | null }> {
  const { sessions: parents, nextCursor } = await listUserSearchSessions(userId, opts);
  const parentIds = parents.map((p) => p.id);

  const childrenByParent = new Map<string, PersistedSession[]>();
  if (parentIds.length > 0) {
    const children = await prisma.aiSearchSession.findMany({
      where: { userId, parentSessionId: { in: parentIds }, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      include: {
        results: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });

    // Explicit loops instead of nested filter->map inside Map constructor.
    // Initialize empty arrays for each parentId to guarantee every parent has an entry.
    for (const parentId of parentIds) {
      childrenByParent.set(parentId, []);
    }
    for (const child of children) {
      const parentId = child.parentSessionId;
      if (parentId === null) {
        continue;
      }
      const bucket = childrenByParent.get(parentId);
      if (bucket) {
        bucket.push(mapSession(child));
      }
    }
  }

  return {
    sessions: parents.map((p) => ({ ...p, children: childrenByParent.get(p.id) ?? [] })),
    nextCursor,
  };
}

/**
 * Scalar-only session row for history lists: the sidebar needs titles,
 * counts, and timestamps, never synthesis text or stored Json bodies
 * (sources/evidence/citations). Selecting only scalar result columns also
 * keeps those Json blobs out of the query entirely.
 */
export interface PersistedSessionLite {
  id: string;
  query: string;
  queryType: string | null;
  title: string | null;
  resultId?: string;
  publicSourceOnly?: boolean;
  sourceCount: number;
  parentSessionId: string | null;
  createdAt: Date;
  expiresAt?: Date | null;
}

const SESSION_LITE_SELECT: Prisma.AiSearchSessionSelect = {
  id: true,
  query: true,
  queryType: true,
  title: true,
  parentSessionId: true,
  createdAt: true,
  results: {
    where: { supersededAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { id: true, sourceCount: true, publicSourceOnly: true, expiresAt: true },
  },
};

function mapLiteSession(s: {
  id: string;
  query: string;
  queryType: string | null;
  title: string | null;
  parentSessionId: string | null;
  createdAt: Date;
  results: Array<{ id: string; sourceCount: number; publicSourceOnly: boolean; expiresAt: Date }>;
}): PersistedSessionLite {
  const result = s.results[0];
  return {
    id: s.id,
    query: s.query,
    queryType: s.queryType,
    title: s.title,
    resultId: result?.id,
    publicSourceOnly: result?.publicSourceOnly ?? false,
    sourceCount: result?.sourceCount ?? 0,
    parentSessionId: s.parentSessionId,
    createdAt: s.createdAt,
    expiresAt: result?.expiresAt ?? null,
  };
}

/** Top-level lite sessions with lite follow-up children nested. Same cursor
 * contract as listThreadedSessions. */
export async function listThreadedSessionsLite(
  userId: string,
  opts: { limit?: number; cursor?: string | null } = {}
): Promise<{ sessions: Array<PersistedSessionLite & { children: PersistedSessionLite[] }>; nextCursor: string | null }> {
  const limit = Math.min(opts.limit ?? 20, 50);
  const where = { userId, deletedAt: null } as const;

  const cursor = parseSessionCursor(opts.cursor);
  let whereClause: Prisma.AiSearchSessionWhereInput = where;
  if (cursor) {
    whereClause = {
      ...where,
      OR: cursor.id
        ? [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ]
        : [{ createdAt: { lt: cursor.createdAt } }],
    };
  }

  const sessions = await prisma.aiSearchSession.findMany({
    where: whereClause,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: SESSION_LITE_SELECT,
  });

  const hasMore = sessions.length > limit;
  const page = sessions.slice(0, limit);

  let nextCursor: string | null = null;
  const lastPageItem = page[page.length - 1];
  if (hasMore && page.length > 0 && lastPageItem) {
    nextCursor = formatSessionCursor(lastPageItem);
  }

  const parents = page.map((s) => mapLiteSession(s));
  const parentIds = parents.map((p) => p.id);

  const childrenByParent = new Map<string, PersistedSessionLite[]>();
  if (parentIds.length > 0) {
    const children = await prisma.aiSearchSession.findMany({
      where: { userId, parentSessionId: { in: parentIds }, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: SESSION_LITE_SELECT,
    });
    for (const parentId of parentIds) {
      childrenByParent.set(parentId, []);
    }
    for (const child of children) {
      if (child.parentSessionId === null) continue;
      const bucket = childrenByParent.get(child.parentSessionId);
      if (bucket) bucket.push(mapLiteSession(child));
    }
  }

  return {
    sessions: parents.map((p) => ({ ...p, children: childrenByParent.get(p.id) ?? [] })),
    nextCursor,
  };
}

/** Soft-delete from history; hard-delete only on account deletion. */
export async function softDeleteSearchSession(
  userId: string,
  sessionId: string
): Promise<boolean> {
  const res = await prisma.aiSearchSession.updateMany({
    where: { id: sessionId, userId, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return res.count > 0;
}

function mapSession(s: {
  id: string;
  query: string;
  queryType: string | null;
  title: string | null;
  parentSessionId: string | null;
  createdAt: Date;
  results: Array<{
    id: string;
    publicSourceOnly: boolean;
    synthesis: string;
    sourceCount: number;
    citations?: unknown;
    followUps?: unknown;
    evidence?: unknown;
    conflictData?: unknown;
    sources?: unknown;
  }>;
}): PersistedSession {
  const result = s.results[0];
  return {
    id: s.id,
    query: s.query,
    queryType: s.queryType,
    title: s.title,
    resultId: result?.id,
    publicSourceOnly: result?.publicSourceOnly ?? false,
    synthesis: result?.synthesis ?? '',
    citations: parseAiSearchCitations(result?.citations),
    sourceCount: result?.sourceCount ?? 0,
    sources: parseAiSearchSources(result?.sources),
    followUps: parseAiSearchFollowUps(result?.followUps),
    evidence: parseAiSearchEvidence(result?.evidence),
    conflictData: parseAiSearchConflictData(result?.conflictData),
    parentSessionId: s.parentSessionId,
    createdAt: s.createdAt,
  };
}
