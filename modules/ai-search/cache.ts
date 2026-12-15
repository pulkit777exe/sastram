import { SEARCH_CACHE_OWNER_EMAIL } from './types';
import { prisma } from '@/lib/infrastructure/prisma';
import type { Prisma } from '@prisma/client';
import { logger } from '@/lib/infrastructure/logger';
import type { AISearchResponse } from './types';
import type { SearchStore } from './ports';
import type { AISearchPipelineResult } from './service';
import { hashQuery } from './hash';
import {
  parseAiSearchCitations,
  parseAiSearchConflictData,
  parseAiSearchEvidence,
  parseAiSearchFollowUps,
  parseAiSearchSources,
} from './schemas';

// Cache TTLs in seconds — tuned per query type.
const CACHE_TTL_SECONDS = {
  // Technical and factual queries change slowly; cache longer.
  LONG_TTL: 6 * 60 * 60, // 6 hours
  // Opinion/comparison queries are more volatile; cache shorter.
  SHORT_TTL: 60 * 60, // 1 hour
};



function sharedCacheHash(query: string, expertiseLevel?: string): string {
  return hashQuery(JSON.stringify(['public-search-v2', query, expertiseLevel ?? null]));
}

export async function getCachedResult(query: string, expertiseLevel?: string): Promise<AISearchResponse | null> {
  const hash = sharedCacheHash(query, expertiseLevel);

  try {
    const cached = await prisma.aiSearchResult.findFirst({
      where: { queryHash: hash, expiresAt: { gt: new Date() }, session: { user: { email: SEARCH_CACHE_OWNER_EMAIL } } },
      orderBy: { createdAt: 'desc' },
    });

    if (!cached) return null;

    prisma.aiSearchResult
      .update({
        where: { id: cached.id },
        data: { hitCount: { increment: 1 } },
      })
      .catch((err) => {
        logger.error('[getCachedResult] failed to increment hit count', {
          error: err instanceof Error ? err.message : String(err),
          cacheId: cached.id,
        });
      });

    // synthesis is stored as prose (string), not JSON — reconstruct without JSON.parse
    const synthesisText = cached.synthesis;
    if (!synthesisText || typeof synthesisText !== 'string' || synthesisText.trim().length === 0) {
      logger.debug('[getCachedResult] cached entry has empty/invalid synthesis, treating as miss', {
        cacheId: cached.id,
      });
      return null;
    }

    // Parse JSON fields robustly — handle both stringified and native object
    // storage, then element-filter through the boundary schemas so a stale
    // or corrupt entry degrades to fewer items instead of a shape lie.
    const readJsonField = (value: unknown): unknown => {
      if (typeof value !== 'string') return value;
      try {
        return JSON.parse(value || '[]');
      } catch {
        return undefined;
      }
    };

    const sources = parseAiSearchSources(readJsonField(cached.sources as unknown));
    const citations = parseAiSearchCitations(readJsonField((cached as unknown as { citations: unknown }).citations));
    const followUps = parseAiSearchFollowUps(readJsonField((cached as unknown as { followUps: unknown }).followUps));
    const evidence = parseAiSearchEvidence(readJsonField((cached as unknown as { evidence?: unknown }).evidence));

    const conflictFoundRaw = (cached as unknown as { conflictFound: unknown }).conflictFound;
    const conflictData =
      parseAiSearchConflictData(readJsonField((cached as unknown as { conflictData: unknown }).conflictData)) ?? {
        detected: typeof conflictFoundRaw === 'boolean' ? conflictFoundRaw : false,
        description: '',
        sideA: '',
        sideB: '',
      };

    const confidenceRaw = (cached as unknown as { confidence: unknown }).confidence;
    const sourceCountRaw = (cached as unknown as { sourceCount: unknown }).sourceCount;

    const result: AISearchResponse & { followUps: string[]; citations: typeof citations } = {
      synthesis: {
        text: synthesisText,
        citations,
        evidence,
        confidence: typeof confidenceRaw === 'number' ? confidenceRaw : 0,
        sourceCount: typeof sourceCountRaw === 'number' ? sourceCountRaw : sources.length,
        queryType: 'factual',
        conflictData,
        processingTimeMs: 0,
        cachedAt: cached.createdAt.toISOString(),
      },
      sources,
      citations,
      followUps,
      phase: 'done',
    };

    return result;
  } catch (err) {
    logger.error('[getCachedResult] cache lookup failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * KISS: single upsert for the system user, then single session lookup.
 * Seed creates id='anonymous', but upsert by email handles both cases.
 */
async function getOrCreateAnonymousSession() {
  let anonymousUserId = 'anonymous';
  try {
    const anonUser = await prisma.user.upsert({
      where: { email: SEARCH_CACHE_OWNER_EMAIL },
      update: {},
      create: { id: 'anonymous', email: SEARCH_CACHE_OWNER_EMAIL, name: 'System' },
    });
    anonymousUserId = anonUser.id;
  } catch {
    // fallback — session create will handle FK error
  }

  let anonymousSession = await prisma.aiSearchSession.findFirst({
    where: { userId: anonymousUserId },
  });

  if (anonymousSession) {
    return anonymousSession;
  }

  try {
    anonymousSession = await prisma.aiSearchSession.create({
      data: {
        userId: anonymousUserId,
        query: '',
        queryHash: hashQuery(''),
      },
    });
    return anonymousSession;
  } catch (createErr) {
    const retry = await prisma.aiSearchSession.findFirst({ where: { userId: anonymousUserId } });
    if (retry) {
      return retry;
    }
    throw createErr;
  }
}

export async function cacheResult(
  query: string,
  result: AISearchPipelineResult,
  queryType: string,
  expertiseLevel?: string
): Promise<void> {
  const hash = sharedCacheHash(query, expertiseLevel);
  const isLongLived = queryType === 'technical' || queryType === 'factual';
  const ttlSeconds = isLongLived ? CACHE_TTL_SECONDS.LONG_TTL : CACHE_TTL_SECONDS.SHORT_TTL;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

  try {
    const anonymousSession = await getOrCreateAnonymousSession();

    await prisma.aiSearchResult.create({
      data: {
        sessionId: anonymousSession.id,
        queryHash: hash,
        synthesis: result.synthesis.text,
        citations: (result.synthesis.citations ?? []) as unknown as Prisma.InputJsonValue,
        followUps: (result.followUps ?? []) as unknown as Prisma.InputJsonValue,
        evidence: (result.synthesis.evidence ?? []) as unknown as Prisma.InputJsonValue,
        expiresAt,
        sourceCount: result.sources?.length || 0,
        conflictFound: result.synthesis.conflictData?.detected ?? false,
        conflictData: (result.synthesis.conflictData ?? null) as unknown as Prisma.InputJsonValue,
        confidence: Math.round(result.synthesis.confidence ?? 0),
        sources: (result.sources ?? []) as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    logger.error('[cacheResult] cache write failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Prisma-backed SearchStore for the pipeline compat path and query warming. */
export function prismaSearchStore(): SearchStore {
  return {
    get: (query, expertiseLevel) => getCachedResult(query, expertiseLevel),
    put: (query, result, queryType, expertiseLevel) =>
      cacheResult(query, result, queryType, expertiseLevel),
  };
}
