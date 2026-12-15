import crypto from 'crypto';
import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import { visibilityFilter } from '@/lib/thread-access';
import { Prisma, ProfilePrivacy, Role } from '@prisma/client';
import { getUpstashRedis, withRedisTimeout } from '@/lib/infrastructure/redis-upstash';
import { embedText, isEmbeddingConfigured, toVectorLiteral } from '@/lib/ai/embeddings';
import { EMBEDDING_MODEL_ID } from '@/lib/ai/embedding-config';

const insensitive = 'insensitive' as const;
const IS_NOT_DELETED_THREAD: Prisma.ThreadWhereInput = { deletedAt: null };
const SEARCH_CACHE_TTL_SECONDS = 5 * 60; // 5 minutes
const RRF_K = 60;
// pg_trgm default similarity threshold; the previous >0.1 flooded the lexical leg.
const TRGM_MIN_SIMILARITY = 0.3;
// Query<->doc cosine is typically well below doc<->doc similarity (0.7 in
// relations). No eval set exists yet — 0.3 is a conservative floor and this
// constant needs calibration against labelled queries.
const VECTOR_MIN_SIMILARITY = 0.3;
// Messages/users are scored in memory (tokenScore tiers plus matched/all-token
// bonuses and like/follower/recency terms in scoreMessage/scoreUser), so
// candidates are fetched by recency (messages) or followerCount (users),
// scored, then sliced. Totals are NOT scored.length: they come from a COUNT
// over the SAME Prisma where used for the candidate fetch (message.count /
// user.count in searchMessages/searchUsers), so the total stays honest past
// the candidate window. Every prefiltered candidate scores > 0 (a substring
// token match is >= 0.7 in tokenScore), so that COUNT is the scored total the
// window truncates.
//
// Residual truncation (honest limits of this design): ranking is computed
// only over the fetched window — a match older (messages) or with fewer
// followers (users) than the window cannot outrank window rows, and once
// offset passes the window's scored rows a page can be short/empty even
// though total (and hasMore) says more matches exist. The window grows with
// offset (searchCandidateTake) up to SEARCH_CANDIDATE_CAP_MAX; the route and
// action layers cap offset at 1000, so via those entry points the take is the
// 5000 floor and pages (limit <= 100) always fill from the window.
//
// SQL-side scoring (ORDER BY word_similarity/similarity in SQL) was rejected:
// it cannot replicate tokenScore's exact-word/substring/Levenshtein tiers
// (Postgres levenshtein() needs fuzzystrmatch, which no migration or
// extension enables), and widening the prefilter to fuzzy matches would
// change the candidate universe — a behavior change, not just an honesty fix.
const SEARCH_CANDIDATE_CAP = 5000;
const SEARCH_CANDIDATE_CAP_MAX = 20000;

/** Candidate window for in-memory scoring: at least the floor cap, enough to fill the requested page when possible, never above the max. */
function searchCandidateTake(offset: number, limit: number): number {
  if (!Number.isFinite(offset) || !Number.isFinite(limit)) return SEARCH_CANDIDATE_CAP;
  const needed = Math.floor(offset) + Math.floor(limit) + 1;
  return Math.min(SEARCH_CANDIDATE_CAP_MAX, Math.max(SEARCH_CANDIDATE_CAP, needed));
}

function normalizeQuery(query: string): string {
  return query.toLowerCase().trim().replace(/\s+/g, ' ');
}

function escapeLikePattern(term: string): string {
  return `%${term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
}

function hashNormalizedQuery(query: string): string {
  return crypto.createHash('sha256').update(normalizeQuery(query)).digest('hex');
}

function tokenize(query: string): string[] {
  if (!query || typeof query !== 'string') return [];
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9_-]/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 5);
}

function levenshtein(a: string, b: string): number {
  if (!a || !b) return Math.max((a ?? '').length, (b ?? '').length);
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0]!;
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const cur = dp[i]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i]! + 1, dp[i - 1]! + 1, prev + cost);
      prev = cur;
    }
  }
  return dp[a.length]!;
}

function tokenScore(token: string | null | undefined, text: string | null | undefined): number {
  if (!token || !text) return 0;
  const lower = text.toLowerCase();
  if (lower.includes(token)) {
    if (lower.split(/\W+/).includes(token)) return 1;
    return 0.7;
  }
  const words = lower.split(/\W+/).filter(Boolean);
  for (const w of words) {
    if (w.length < 3) continue;
    const dist = levenshtein(token, w);
    const maxLen = Math.max(token.length, w.length);
    if (dist === 1 && maxLen >= 4) return 0.4;
    if (dist === 2 && maxLen >= 6) return 0.2;
  }
  return 0;
}

function scoreMessage(message: { content: string; createdAt: Date; likeCount: number }, tokens: string[]): number {
  let score = 0;
  for (const tok of tokens) score += tokenScore(tok, message.content) * 10;
  const matched = tokens.filter((tok) => tokenScore(tok, message.content) > 0).length;
  score += matched * 3;
  if (tokens.length > 1 && matched === tokens.length) score += 4;
  score += Math.log1p(message.likeCount) * 0.3;
  const ageDays = (Date.now() - new Date(message.createdAt).getTime()) / (1000 * 60 * 60 * 24);
  score += Math.max(0, 1 - ageDays / 60);
  return score;
}

function scoreUser(user: { name: string | null; followerCount: number }, tokens: string[]): number {
  let score = 0;
  for (const tok of tokens) score += tokenScore(tok, user.name) * 10;
  const matched = tokens.filter((tok) => tokenScore(tok, user.name) > 0).length;
  score += matched * 3;
  if (tokens.length > 1 && matched === tokens.length) score += 4;
  score += Math.log1p(user.followerCount) * 0.4;
  return score;
}

function rrfFuse(rankedLists: Array<string[]>): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of rankedLists) {
    list.forEach((id, idx) => {
      const rank = idx + 1;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank));
    });
  }
  return scores;
}

function reviveThreadDates<T extends { createdAt?: Date | string; updatedAt?: Date | string }>(threads: T[]): T[] {
  return threads.map((t) => ({
    ...t,
    createdAt: t.createdAt ? new Date(t.createdAt) : t.createdAt,
    updatedAt: t.updatedAt ? new Date(t.updatedAt) : t.updatedAt,
  }));
}

function viewerScopeKey(viewerUserId?: string, viewerRole?: Role | null): string {
  if (!viewerUserId) return 'anon';
  // Moderator/admin see all; cache separately. Regular users have per-user visibility (invites/creator).
  if (viewerRole === 'ADMIN' || viewerRole === 'MODERATOR') return `mod:${viewerRole}`;
  return `user:${viewerUserId}`;
}

async function getSearchCache<T>(key: string): Promise<T | null> {
  const redis = getUpstashRedis();
  if (!redis) return null;
  try {
    const raw = await withRedisTimeout(redis.get<string>(key), 1500);
    if (!raw || typeof raw !== 'string') return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function setSearchCache(key: string, value: unknown): Promise<void> {
  const redis = getUpstashRedis();
  if (!redis) return;
  try {
    await withRedisTimeout(redis.set(key, JSON.stringify(value), { ex: SEARCH_CACHE_TTL_SECONDS }), 1500);
  } catch {
    // best-effort cache
  }
}

async function getViewerEmail(userId?: string): Promise<string | null> {
  if (!userId) return null;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return u?.email ?? null;
}

function buildThreadVisibilitySql(viewerUserId?: string, viewerRole?: Role | null, viewerEmail?: string | null): Prisma.Sql {
  if (viewerRole === 'ADMIN' || viewerRole === 'MODERATOR') {
    return Prisma.sql`TRUE`;
  }
  if (!viewerUserId) {
    return Prisma.sql`t."visibility" = 'PUBLIC'`;
  }
  const email = (viewerEmail ?? '').toLowerCase();
  return Prisma.sql`(
    t."visibility" = 'PUBLIC'
    OR t."createdBy" = ${viewerUserId}
    OR EXISTS (
      SELECT 1 FROM "thread_invitations" ti
      WHERE ti."threadId" = t."id"
        AND ti."status" = 'ACCEPTED'
        AND (ti."inviteeId" = ${viewerUserId} OR (${email} <> '' AND lower(ti."email") = ${email}))
    )
  )`;
}

type ThreadRow = {
  id: string; name: string; slug: string; description: string | null; visibility: string;
  resolutionScore: number | null; isOutdated: boolean; aiSummary: string | null; messageCount: number;
  createdAt: Date; updatedAt: Date; createdBy: string | null;
  creator: { id: string; name: string | null; image: string | null } | null;
};

async function searchThreadsHybrid(
  query: string,
  limit: number,
  offset: number,
  viewerUserId?: string,
  viewerRole?: Role | null
): Promise<{ threads: ThreadRow[]; total: number; hasMore: boolean }> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return { threads: [], total: 0, hasMore: false };
  const norm = normalizeQuery(trimmed);
  const cacheKey = `srch:threads:v3:${hashNormalizedQuery(norm)}:${viewerScopeKey(viewerUserId, viewerRole)}:${limit}:${offset}`;
  const cached = await getSearchCache<{ threads: ThreadRow[]; total: number; hasMore: boolean }>(cacheKey);
  if (cached) return { ...cached, threads: reviveThreadDates(cached.threads) as ThreadRow[] };

  const tokens = tokenize(trimmed);
  const effectiveTokens = tokens.length ? tokens : [norm];
  // ILIKE across ALL effective tokens (previously only the first token).
  const likeOr = Prisma.join(
    effectiveTokens.flatMap((term) => {
      const pattern = escapeLikePattern(term);
      return [
        Prisma.sql`t."name" ILIKE ${pattern}`,
        Prisma.sql`t."description" ILIKE ${pattern}`,
        Prisma.sql`t."aiSummary" ILIKE ${pattern}`,
      ];
    }),
    ' OR '
  );
  const viewerEmail = await getViewerEmail(viewerUserId);
  const vis = buildThreadVisibilitySql(viewerUserId, viewerRole, viewerEmail);
  const windowSize = Math.max(offset + limit + 1, 50);

  // Shared leg predicates: candidate and COUNT queries below must match exactly.
  const lexicalCondition = Prisma.sql`
    (
      (${likeOr})
      OR similarity(COALESCE(t."name", ''), ${trimmed}) >= ${TRGM_MIN_SIMILARITY}
      OR similarity(COALESCE(t."description", ''), ${trimmed}) >= ${TRGM_MIN_SIMILARITY}
      OR similarity(COALESCE(t."aiSummary", ''), ${trimmed}) >= ${TRGM_MIN_SIMILARITY}
    )
  `;
  const lexicalLikeOnlyCondition = Prisma.sql`((${likeOr}))`;
  let lexicalCountCondition = lexicalCondition;
  let vectorCondition: Prisma.Sql | null = null;

  // Lexical candidates via pg_trgm similarity/ILIKE (hybrid "full-text/trigram" leg)
  let lexical: Array<{ id: string }> = [];
  try {
    lexical = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT t."id"
      FROM "threads" t
      WHERE t."deletedAt" IS NULL
        AND ${vis}
        AND ${lexicalCondition}
      ORDER BY GREATEST(
        similarity(COALESCE(t."name", ''), ${trimmed}),
        similarity(COALESCE(t."description", ''), ${trimmed}) * 0.8,
        similarity(COALESCE(t."aiSummary", ''), ${trimmed}) * 0.6
      ) DESC, t."updatedAt" DESC
      LIMIT ${windowSize}
    `;
  } catch {
    lexical = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT t."id"
      FROM "threads" t
      WHERE t."deletedAt" IS NULL
        AND ${vis}
        AND ${lexicalLikeOnlyCondition}
      ORDER BY t."updatedAt" DESC
      LIMIT ${windowSize}
    `;
    lexicalCountCondition = lexicalLikeOnlyCondition;
  }

  let vectorIds: string[] = [];
  if (isEmbeddingConfigured()) {
    try {
      const emb = await embedText(trimmed, undefined, 'RETRIEVAL_QUERY');
      if (emb) {
        const vec = toVectorLiteral(emb.embedding);
        const condition = Prisma.sql`
          (
            t."embedding" IS NOT NULL
            AND t."embeddingModel" = ${EMBEDDING_MODEL_ID}
            AND (1 - (t."embedding" <=> ${vec}::vector)) >= ${VECTOR_MIN_SIMILARITY}
          )
        `;
        const vector = await prisma.$queryRaw<Array<{ id: string }>>`
          SELECT t."id"
          FROM "threads" t
          WHERE t."deletedAt" IS NULL
            AND ${condition}
            AND ${vis}
          ORDER BY t."embedding" <=> ${vec}::vector ASC
          LIMIT ${windowSize}
        `;
        vectorIds = vector.map((r) => r.id);
        vectorCondition = condition;
      }
    } catch (e) {
      logger.warn('[searchThreads] vector leg failed, falling back to lexical', { error: e });
    }
  }

  const lexicalIds = lexical.map((r) => r.id);
  const fused = rrfFuse([lexicalIds, vectorIds]);
  const rankedIds = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);

  // Honest total: lexical + vector - overlap, reusing the leg predicates above
  // (up to 3 extra COUNT queries per uncached search — acceptable).
  let total = rankedIds.length;
  try {
    type CountRow = { count: number | bigint };
    const toCount = (rows: CountRow[]): number => {
      const value = rows[0]?.count;
      if (typeof value !== 'number' && typeof value !== 'bigint') throw new Error('search count query returned no count');
      return Number(value);
    };
    const lexicalRows = await prisma.$queryRaw<CountRow[]>`
      SELECT COUNT(*)::int AS count
      FROM "threads" t
      WHERE t."deletedAt" IS NULL
        AND ${vis}
        AND ${lexicalCountCondition}
    `;
    const lexicalCount = toCount(lexicalRows);
    let vectorCount = 0;
    let overlapCount = 0;
    if (vectorCondition) {
      const [vectorRows, overlapRows] = await Promise.all([
        prisma.$queryRaw<CountRow[]>`
          SELECT COUNT(*)::int AS count
          FROM "threads" t
          WHERE t."deletedAt" IS NULL
            AND ${vis}
            AND ${vectorCondition}
        `,
        prisma.$queryRaw<CountRow[]>`
          SELECT COUNT(*)::int AS count
          FROM "threads" t
          WHERE t."deletedAt" IS NULL
            AND ${vis}
            AND ${lexicalCountCondition}
            AND ${vectorCondition}
        `,
      ]);
      vectorCount = toCount(vectorRows);
      overlapCount = toCount(overlapRows);
    }
    total = lexicalCount + vectorCount - overlapCount;
  } catch (e) {
    logger.warn('[searchThreads] count queries failed, falling back to window union total', { error: e });
  }

  let pageIds = rankedIds.slice(offset, offset + limit);
  // Fallback: if hybrid produced nothing (e.g. no trgm match edge cases), use previous token behavior window
  if (pageIds.length === 0 && lexicalIds.length === 0 && vectorIds.length === 0) {
    // preserve old behavior loosely by ILIKE token OR
    const ors: Prisma.ThreadWhereInput[] = [];
    for (const term of effectiveTokens) {
      ors.push({ name: { contains: term, mode: insensitive } });
      ors.push({ description: { contains: term, mode: insensitive } });
      ors.push({ aiSummary: { contains: term, mode: insensitive } });
    }
    const where: Prisma.ThreadWhereInput = { ...IS_NOT_DELETED_THREAD, AND: [{ OR: ors }, await visibilityFilter(viewerUserId, viewerRole)] };
    const candidates = await prisma.thread.findMany({ where, select: { id: true }, orderBy: { updatedAt: 'desc' }, take: windowSize });
    const ids = candidates.map((c) => c.id);
    const fused2 = rrfFuse([ids]);
    pageIds = [...fused2.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(offset, offset + limit);
  }

  if (pageIds.length === 0) {
    const empty = { threads: [] as ThreadRow[], total, hasMore: offset < total };
    await setSearchCache(cacheKey, empty);
    return empty;
  }

  const rows = await prisma.thread.findMany({
    where: { id: { in: pageIds }, deletedAt: null },
    include: { creator: { select: { id: true, name: true, image: true } } },
  });
  const byId = new Map(rows.map((r) => [r.id, r as unknown as ThreadRow]));
  const ordered = pageIds.map((id) => byId.get(id)).filter((r): r is ThreadRow => Boolean(r));
  const result = { threads: ordered, total, hasMore: offset + ordered.length < total };
  await setSearchCache(cacheKey, result);
  return result;
}

export async function searchThreads(
  query: string,
  limit: number = 20,
  offset: number = 0,
  threadIds?: string[],
  viewerUserId?: string,
  viewerRole?: Role | null
) {
  try {
    const trimmed = query.trim();
    if (trimmed.length < 2) return { threads: [], total: 0, hasMore: false };
    if (threadIds && threadIds.length > 0) {
      // Scoped search keeps previous behavior (no global hybrid index assumptions for arbitrary id sets).
      const tokens = tokenize(trimmed);
      const terms = tokens.length ? tokens : [trimmed];
      const or: Prisma.ThreadWhereInput[] = [];
      for (const term of terms) {
        or.push({ name: { contains: term, mode: insensitive } });
        or.push({ description: { contains: term, mode: insensitive } });
        or.push({ aiSummary: { contains: term, mode: insensitive } });
      }
      const where: Prisma.ThreadWhereInput = { ...IS_NOT_DELETED_THREAD, id: { in: threadIds }, AND: [{ OR: or }, await visibilityFilter(viewerUserId, viewerRole)] };
      const candidates = await prisma.thread.findMany({ where, include: { creator: { select: { id: true, name: true, image: true } } }, orderBy: { createdAt: 'desc' }, take: offset + limit + 1 });
      // lightweight score for ordering
      const eff = tokens.length ? tokens : [trimmed.toLowerCase()];
      const scored = candidates.map((t) => ({ t, s: eff.reduce((acc, tok) => acc + tokenScore(tok, t.name) * 10 + tokenScore(tok, t.description) * 3 + tokenScore(tok, t.aiSummary), 0) })).filter((x) => x.s > 0).sort((a,b)=>b.s-a.s);
      return { threads: scored.slice(offset, offset + limit).map((x) => x.t), total: scored.length, hasMore: scored.length > offset + limit };
    }
    return await searchThreadsHybrid(trimmed, limit, offset, viewerUserId, viewerRole);
  } catch (error) {
    logger.error('[searchThreads]', error);
    return { threads: [], total: 0, hasMore: false };
  }
}

const IS_NOT_DELETED_MESSAGE: Prisma.MessageWhereInput = { deletedAt: null };

async function buildMessageSearchWhere(
  query: string,
  threadId: string | undefined,
  viewerUserId: string | undefined,
  viewerRole: Role | null | undefined
): Promise<Prisma.MessageWhereInput> {
  const tokens = tokenize(query);
  const searchTerms = tokens.length ? tokens : [query];
  const or: Prisma.MessageWhereInput[] = searchTerms.map((term) => ({ content: { contains: term, mode: insensitive } }));
  const where: Prisma.MessageWhereInput = {
    ...IS_NOT_DELETED_MESSAGE,
    OR: or,
    thread: { deletedAt: null, AND: [await visibilityFilter(viewerUserId, viewerRole)] },
  };
  if (threadId) where.threadId = threadId;
  return where;
}

export async function searchMessages(
  query: string,
  threadId?: string,
  limit: number = 20,
  offset: number = 0,
  viewerUserId?: string,
  viewerRole?: Role | null
) {
  try {
    const trimmed = query.trim();
    if (trimmed.length < 2) return { messages: [], total: 0, hasMore: false };
    const tokens = tokenize(trimmed);
    const norm = normalizeQuery(trimmed);
    const cacheKey = `srch:messages:v4:${hashNormalizedQuery(norm)}:${viewerScopeKey(viewerUserId, viewerRole)}:${threadId ?? 'all'}:${limit}:${offset}`;
    const cached = await getSearchCache<{ messages: Awaited<ReturnType<typeof prisma.message.findMany>>; total: number; hasMore: boolean }>(cacheKey);
    if (cached) return cached;

    const where = await buildMessageSearchWhere(trimmed, threadId, viewerUserId, viewerRole);
    const candidates = await prisma.message.findMany({
      where,
      include: {
        sender: { select: { id: true, name: true, image: true } },
        thread: { select: { id: true, name: true, slug: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: searchCandidateTake(offset, limit),
    });
    const effectiveTokens = tokens.length ? tokens : [trimmed.toLowerCase()];
    const scored = candidates
      .map((m) => ({ message: m, score: scoreMessage(m, effectiveTokens) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    const page = scored.slice(offset, offset + limit).map((x) => x.message);
    // Honest total: COUNT over the exact same where as the candidate fetch
    // (content prefilter + thread visibility + optional thread scope), so
    // the total is not truncated at the candidate window like scored.length
    // was. Falls back to the window-scored length if the COUNT fails
    // (same pattern as the threads-hybrid count below).
    let total = scored.length;
    try {
      const count = await prisma.message.count({ where });
      if (Number.isFinite(count)) total = Math.max(count, scored.length);
    } catch (e) {
      logger.warn('[searchMessages] count query failed, falling back to window total', { error: e });
    }
    const hasMore = offset + page.length < total;
    const result = { messages: page, total, hasMore };
    await setSearchCache(cacheKey, result);
    return result;
  } catch (error) {
    logger.error('[searchMessages]', error);
    return { messages: [], total: 0, hasMore: false };
  }
}

const IS_ACTIVE_NOT_DELETED_USER: Prisma.UserWhereInput = { status: 'ACTIVE', deletedAt: null };

export async function searchUsers(query: string, limit: number = 20, offset: number = 0, viewerId?: string) {
  try {
    const trimmed = query.trim();
    if (trimmed.length < 2) return { users: [], total: 0, hasMore: false };
    const tokens = tokenize(trimmed);
    const norm = normalizeQuery(trimmed);
    const cacheKey = `srch:users:v4:${hashNormalizedQuery(norm)}:${viewerId ? `u:${viewerId}` : 'anon'}:${limit}:${offset}`;
    const cached = await getSearchCache<{ users: Array<{ id: string; name: string | null; image: string | null; bio?: string | null; followerCount: number; followingCount: number }>; total: number; hasMore: boolean }>(cacheKey);
    if (cached) return cached;

    const searchTerms = tokens.length ? tokens : [trimmed];
    const or: Prisma.UserWhereInput[] = [];
    for (const term of searchTerms) {
      or.push({ name: { contains: term, mode: insensitive } });
    }

    const privacyWhere: Prisma.UserWhereInput =
      viewerId && viewerId.length > 0
        ? {
            OR: [
              { id: viewerId },
              { profilePrivacy: ProfilePrivacy.PUBLIC },
              {
                profilePrivacy: ProfilePrivacy.FOLLOWERS_ONLY,
                following: { some: { followerId: viewerId } },
              },
            ],
          }
        : { profilePrivacy: ProfilePrivacy.PUBLIC };

    const where: Prisma.UserWhereInput = {
      ...IS_ACTIVE_NOT_DELETED_USER,
      AND: [{ OR: or }, privacyWhere],
    };

    const candidates = await prisma.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        image: true,
        bio: true,
        followerCount: true,
        followingCount: true,
      },
      orderBy: [{ followerCount: 'desc' }],
      take: searchCandidateTake(offset, limit),
    });
    const effectiveTokens = tokens.length ? tokens : [trimmed.toLowerCase()];
    const scored = candidates
      .map((u) => ({ user: u, score: scoreUser(u, effectiveTokens) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    const page = scored.slice(offset, offset + limit).map(({ user }) => {
      if (viewerId !== undefined && viewerId !== null && user.id === viewerId) return user;
      const { bio: _bio, ...rest } = user;
      return rest;
    });
    // Honest total: COUNT over the exact same where as the candidate fetch
    // (name prefilter + ACTIVE/not-deleted + profile-privacy predicate), so
    // the total is not truncated at the candidate window like scored.length
    // was — and private profiles stay out of the count exactly as they stay
    // out of candidates. Falls back to the window-scored length if the COUNT
    // fails (same pattern as the threads-hybrid count above).
    let total = scored.length;
    try {
      const count = await prisma.user.count({ where });
      if (Number.isFinite(count)) total = Math.max(count, scored.length);
    } catch (e) {
      logger.warn('[searchUsers] count query failed, falling back to window total', { error: e });
    }
    const hasMore = offset + page.length < total;
    const result = { users: page, total, hasMore };
    await setSearchCache(cacheKey, result);
    return result;
  } catch (error) {
    logger.error('[searchUsers]', error);
    return { users: [], total: 0, hasMore: false };
  }
}
