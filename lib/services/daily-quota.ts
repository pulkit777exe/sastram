import { logger } from '@/lib/infrastructure/logger';
import { getUpstashRedis, getSecondsUntilUtcMidnight, CHECK_AND_INCR_EXPIRE_LUA, withRedisTimeout } from '@/lib/infrastructure/redis-upstash';

export interface QuotaResult {
  allowed: boolean;
  remaining: number;
}

export type QuotaErrorPolicy = 'failOpen' | 'failClosed' | 'inMemory';

interface InMemoryQuotaEntry {
  count: number;
  expiresAt: number;
}

// Per-instance only, so on serverless this is much weaker than the Redis path.
const inMemoryQuota = new Map<string, InMemoryQuotaEntry>();

function consumeInMemoryQuota(key: string, limit: number): QuotaResult {
  const now = Date.now();
  const existing = inMemoryQuota.get(key);

  let entry: InMemoryQuotaEntry;
  const hasValidExisting = existing !== undefined && existing.expiresAt > now;
  if (hasValidExisting) {
    entry = existing;
  } else {
    const ttlMs = getSecondsUntilUtcMidnight() * 1000;
    entry = { count: 0, expiresAt: now + ttlMs };
  }

  const isAtLimit = entry.count >= limit;
  if (isAtLimit) {
    inMemoryQuota.set(key, entry);
    return { allowed: false, remaining: 0 };
  }

  entry.count += 1;
  inMemoryQuota.set(key, entry);
  const remaining = Math.max(0, limit - entry.count);
  return { allowed: true, remaining };
}

function refundInMemoryQuota(key: string, amount: number): void {
  const existing = inMemoryQuota.get(key);
  if (existing === undefined) return;
  if (existing.expiresAt <= Date.now()) {
    inMemoryQuota.delete(key);
    return;
  }
  // Preserve the original expiry (the in-memory TTL) — only the count moves.
  existing.count = Math.max(0, existing.count - amount);
  inMemoryQuota.set(key, existing);
}

// Inverse of CHECK_AND_INCR_EXPIRE_LUA (redis-upstash.ts): DECRBY preserves
// the key's TTL, and if the decrement would go below zero we INCRBY back to
// exactly 0 (also TTL-preserving) rather than SETting, which would drop TTL
// without KEEPTTL. A missing/already-zero key is left untouched (no key is
// created by a refund at zero).
const REFUND_DECR_FLOOR_LUA = [
  "local current = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if current <= 0 then',
  '  return 0',
  'end',
  "local count = redis.call('DECRBY', KEYS[1], tonumber(ARGV[1]))",
  'if count < 0 then',
  "  redis.call('INCRBY', KEYS[1], -count)",
  '  return 0',
  'end',
  'return count',
].join('\n');

function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

function handlePolicy(policy: QuotaErrorPolicy, key: string, limit: number): QuotaResult {
  switch (policy) {
    case 'failOpen':
      return { allowed: true, remaining: -1 };
    case 'failClosed':
      return { allowed: false, remaining: 0 };
    case 'inMemory':
      return consumeInMemoryQuota(key, limit);
  }
}

/**
 * Production must never let a Redis outage remove per-user/global AI quotas.
 * Development keeps the configured policy so offline work and tests remain
 * usable without Upstash.
 */
function effectivePolicy(policy: QuotaErrorPolicy): QuotaErrorPolicy {
  return process.env.NODE_ENV === 'production' ? 'failClosed' : policy;
}

async function checkQuota(
  key: string,
  limit: number,
  onRedisUnavailable: QuotaErrorPolicy,
  onRedisError: QuotaErrorPolicy,
  logPrefix: string
): Promise<QuotaResult> {
  const r = getUpstashRedis();
  if (!r) {
    const policy = effectivePolicy(onRedisUnavailable);
    logger.error(`[${logPrefix}] Redis unavailable, applying "${policy}" policy`);
    return handlePolicy(policy, key, limit);
  }
  try {
    const ttlSeconds = getSecondsUntilUtcMidnight();
    const result = (await withRedisTimeout(r.eval(CHECK_AND_INCR_EXPIRE_LUA, [key], [limit, ttlSeconds]) as Promise<number>, 4000)) as number;
    if (result === -1) {
      return { allowed: false, remaining: 0 };
    }
    const remaining = Math.max(0, limit - result);
    return { allowed: true, remaining };
  } catch (error) {
    const policy = effectivePolicy(onRedisError);
    logger.error(`[${logPrefix}] Redis error, applying "${policy}" policy`, error);
    return handlePolicy(policy, key, limit);
  }
}

export type QuotaKind = 'inline' | 'analysis' | 'image' | 'search';

export type QuotaParams = Record<string, string> | string;

interface QuotaSpec {
  buildKey: (params: { userId: string; threadId: string }, date: string) => string;
  limit: number;
  onRedisUnavailable: QuotaErrorPolicy;
  onRedisError: QuotaErrorPolicy;
  logPrefix: string;
}

const QUOTAS: Record<QuotaKind, QuotaSpec> = {
  inline: {
    buildKey: ({ userId, threadId }, date) => `ai_inline:${userId}:${threadId}:${date}`,
    limit: 3,
    onRedisUnavailable: 'failOpen',
    onRedisError: 'failClosed',
    logPrefix: 'ai_inline',
  },
  analysis: {
    buildKey: ({ userId }, date) => `ai_analysis:${userId}:${date}`,
    limit: 30,
    onRedisUnavailable: 'failOpen',
    onRedisError: 'failClosed',
    logPrefix: 'ai_analysis',
  },
  image: {
    // Per-user so one account cannot exhaust a shared global budget. Provider
    // spend is separately bounded by the global AI spend cap.
    buildKey: ({ userId }, date) => `img_moderation:${userId || 'anonymous'}:${date}`,
    limit: 20,
    onRedisUnavailable: 'inMemory',
    onRedisError: 'inMemory',
    logPrefix: 'img_moderation',
  },
  search: {
    buildKey: ({ userId }, date) => `ai_search:${userId}:${date}`,
    limit: 20,
    onRedisUnavailable: 'failOpen',
    onRedisError: 'inMemory',
    logPrefix: 'ai_search',
  },
};

function buildQuotaKey(kind: QuotaKind, params: QuotaParams): string {
  const spec = QUOTAS[kind];
  let paramsObj: Record<string, string>;
  if (typeof params === 'string') {
    paramsObj = { userId: params };
  } else {
    paramsObj = params;
  }
  const userId = paramsObj.userId ?? '';
  const threadId = paramsObj.threadId ?? '';
  return spec.buildKey({ userId, threadId }, getTodayDateString());
}

export async function consumeQuota(kind: QuotaKind, params: QuotaParams): Promise<QuotaResult> {
  const spec = QUOTAS[kind];
  const key = buildQuotaKey(kind, params);
  return checkQuota(key, spec.limit, spec.onRedisUnavailable, spec.onRedisError, spec.logPrefix);
}

/**
 * Best-effort inverse of `consumeQuota`: decrement the daily counter,
 * floored at 0, preserving the key's TTL (DECRBY/INCRBY keep TTL in Redis;
 * the in-memory fallback keeps its original expiry). Call with the same
 * kind + params used to consume — for `inline` that includes `threadId`,
 * since the key is `ai_inline:<userId>:<threadId>:<date>`.
 *
 * Never throws to the caller. Error philosophy mirrors `consumeQuota`
 * inversely: where consume falls back to the in-memory limiter (image
 * quotas), refund decrements that same in-memory counter; where consume
 * fails open (nothing was counted in Redis) or fails closed in production
 * (nothing was counted — the request was denied), a Redis-unavailable
 * refund is a logged no-op instead of inventing a counter. The known loss
 * case is Redis going down between a successful consume and this refund:
 * the refund is dropped (logged) so the caller never fails because of it.
 */
export async function refundDailyQuota(kind: QuotaKind, params: QuotaParams, amount = 1): Promise<void> {
  const decrement = Math.floor(amount);
  if (!Number.isFinite(decrement) || decrement <= 0) {
    return;
  }
  const spec = QUOTAS[kind];
  const key = buildQuotaKey(kind, params);
  const r = getUpstashRedis();
  if (!r) {
    const policy = effectivePolicy(spec.onRedisUnavailable);
    if (policy === 'inMemory') {
      refundInMemoryQuota(key, decrement);
    } else {
      logger.error(`[${spec.logPrefix}] Redis unavailable, quota refund skipped (best-effort, "${policy}" policy)`);
    }
    return;
  }
  try {
    await withRedisTimeout(r.eval(REFUND_DECR_FLOOR_LUA, [key], [decrement]) as Promise<number>, 4000);
  } catch (error) {
    const policy = effectivePolicy(spec.onRedisError);
    if (policy === 'inMemory') {
      refundInMemoryQuota(key, decrement);
    } else {
      logger.error(`[${spec.logPrefix}] Redis error, quota refund skipped (best-effort, "${policy}" policy)`, error);
    }
  }
}
