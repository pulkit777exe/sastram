import { Client } from '@upstash/qstash';
import { env } from '@/lib/config/env';
import { logger } from '@/lib/infrastructure/logger';
import { AIJobType } from '@/lib/queue/config';
import { getUpstashRedis, ATOMIC_INCR_EXPIRE_LUA, getSecondsUntilUtcMidnight, withRedisTimeout } from '@/lib/infrastructure/redis-upstash';
import type { AIInlineJobData, JobPayloadMap, JobType } from '@/lib/queue/types';

// QSTASH_DEV points the SDK at a local dev server (127.0.0.1:8080) that does
// not reliably deliver jobs to a local Next.js app. In dev mode, run jobs
// inline (degraded mode) so summaries and @sai replies complete synchronously
// and the client-side polling loops terminate.

function isDevMode(): boolean {
  return env.QSTASH_DEV;
}

function hasQstashCredentials(): boolean {
  const token = env.QSTASH_TOKEN;
  const url = env.QSTASH_URL;
  if (token && url) {
    return true;
  }
  return false;
}

function isQstashConfigured(): boolean {
  // Dev mode disables QStash even if credentials exist.
  if (isDevMode()) {
    return false;
  }
  if (hasQstashCredentials()) {
    return true;
  }
  return false;
}

let client: Client | null = null;

function getQstashClient(): Client | null {
  if (!isQstashConfigured()) return null;
  if (client) return client;
  try {
    const token = env.QSTASH_TOKEN as string;
    const baseUrl = env.QSTASH_URL as string;
    client = new Client({ token, baseUrl });
  } catch (error) {
    logger.error(
      '[queue] QSTASH_URL or QSTASH_TOKEN is invalid — Client initialization failed. Jobs are dropped in production unless ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true; see enqueueJob.',
      error,
    );
    return null;
  }
  return client;
}

function shouldRunInline(): boolean {
  if (!isQstashConfigured()) {
    return true;
  }
  if (!getQstashClient()) {
    return true;
  }
  return false;
}

// Default is well under QStash's 1,000/day free tier — the rest is headroom
// for retries. Paid deployments can raise QSTASH_DAILY_CAP.
const CRITICAL_JOBS = new Set<JobType>(['email']);

/**
 * How an enqueue attempt was handled:
 * - `inline`    — ran immediately (QStash not configured — degraded mode).
 * - `published` — handed to QStash.
 * - `dropped`   — never ran: daily cap reached (non-critical only) or no inline handler.
 */
export type EnqueueJobStatus = 'inline' | 'published' | 'dropped';

export interface EnqueueJobResult {
  status: EnqueueJobStatus;
  /** True when the job ran inline or was published; false when it was dropped. */
  ok: boolean;
}

function getRetries(jobType: string): number {
  if (CRITICAL_JOBS.has(jobType as JobType)) return 3;
  return 1;
}

function getDailyCounterKey(): string {
  const d = new Date();
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  // Explicit named parts instead of inline template with ternaries.
  const datePart = `${year}-${month}-${day}`;
  return `qstash:daily:${datePart}`;
}

export async function getDailyQstashCount(): Promise<number> {
  const redis = getUpstashRedis();
  if (!redis) {
    // Redis not configured (local dev) — there is no counter to read.
    return 0;
  }
  try {
    const count = await withRedisTimeout(redis.get<number>(getDailyCounterKey()), 4000);
    // Explicit branch instead of `?? 0` fallback.
    if (count !== null && count !== undefined) {
      return count;
    }
    return 0;
  } catch (error) {
    // Redis IS configured but failing: the count is unknown, not zero.
    // Throw so callers fail closed instead of silently disabling the cap.
    logger.error('[queue] Failed to read daily QStash counter (Redis configured but failing)', error);
    throw error;
  }
}

// Null = Redis configured but the increment failed (count unknown). Zero is
// reserved for "Redis not configured", preserving local dev mode.
async function incrementDailyCount(): Promise<number | null> {
  const redis = getUpstashRedis();
  if (!redis) return 0;
  try {
    const ttl = getSecondsUntilUtcMidnight();
    return (await withRedisTimeout(redis.eval(ATOMIC_INCR_EXPIRE_LUA, [getDailyCounterKey()], [ttl]) as Promise<number>, 4000)) as number;
  } catch (error) {
    logger.error('[queue] Failed to increment daily QStash counter (Redis configured but failing)', error);
    return null;
  }
}

export async function incrementDailyQstashCount(): Promise<number> {
  const count = await incrementDailyCount();
  if (count === null) {
    throw new Error('Daily QStash counter unavailable (Redis configured but failing)');
  }
  return count;
}

// Stable business key for QStash's 10-minute dedup window: the most specific
// id the payload carries. No stable id -> no dedup id at all (a random id
// dedupes nothing and only pretends to).
function getDeduplicationId(jobType: string, payload: object): string | undefined {
  const record = payload as Record<string, unknown>;
  for (const field of ['messageId', 'threadId', 'sessionId'] as const) {
    const value = record[field];
    if (typeof value === 'string' && value.length > 0) {
      return `${jobType}:${value}`;
    }
  }
  return undefined;
}

export function enqueueJob<T extends JobType>(jobType: T, payload: JobPayloadMap[T]): Promise<EnqueueJobResult>;
/** Dynamic-string callers (outbox relay) publish untyped payloads; the jobs
 * route re-validates them against the per-job schemas before handling. */
export function enqueueJob(jobType: string, payload: object): Promise<EnqueueJobResult>;
export async function enqueueJob(jobType: string, payload: object): Promise<EnqueueJobResult> {
  // Early return: run inline when QStash isn't configured.
  if (shouldRunInline()) {
    // In production, inline execution runs synchronously in-request and is
    // timeout-prone. Unless the operator explicitly opts in via
    // ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true, drop the job instead.
    if (env.NODE_ENV === 'production' && env.ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION !== true) {
      logger.error(
        `[queue] DROPPED job — QStash not configured in production and ` +
          `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION is not true, refusing inline fallback in request: ${jobType}. ` +
          'Set QSTASH_URL/QSTASH_TOKEN (plus signing keys), or set ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true to restore inline.'
      );
      return { status: 'dropped', ok: false };
    }
    if (env.NODE_ENV === 'production') {
      logger.error(
        `[queue] QStash not configured in production — running job inline in request: ${jobType}. ` +
          'Set QSTASH_URL/QSTASH_TOKEN (plus signing keys); inline fallback is enabled via ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION.'
      );
    } else {
      logger.info(`[queue] QStash not configured, running job inline: ${jobType}`);
    }
    const ran = await runJobInline(jobType, payload);
    return { status: ran ? 'inline' : 'dropped', ok: ran };
  }

  const count = await incrementDailyCount();
  const dailyCap = env.QSTASH_DAILY_CAP ?? 450;

  // Redis configured but failing: the count is unknown, so non-critical jobs
  // fail closed (dropped, like a reached cap) instead of publishing uncapped.
  if (count === null && !CRITICAL_JOBS.has(jobType as JobType)) {
    logger.error(
      `[queue] DROPPED job — daily QStash counter unavailable (Redis failing), cannot verify cap: ${jobType}`
    );
    return { status: 'dropped', ok: false };
  }

  // CRITICAL_JOBS (email — carries OTP sign-in codes) are never dropped by the
  // daily cap: failing to deliver a sign-in code is a user-facing outage, while
  // the cap only protects QStash's free allowance. They are still counted above
  // so the daily guard threshold sees them.
  const effectiveCount = count ?? 0;
  if (effectiveCount > dailyCap && !CRITICAL_JOBS.has(jobType as JobType)) {
    logger.error(
      `[queue] DROPPED job — daily QStash cap (${dailyCap}) reached, skipping: ${jobType} (count=${effectiveCount})`
    );
    return { status: 'dropped', ok: false };
  }

  logger.info(`[queue] Enqueuing job: ${jobType} (daily count: ${count === null ? 'unknown' : count})`);
  try {
    const retries = getRetries(jobType);
    const url = `${env.NEXT_PUBLIC_APP_URL}/api/jobs`;
    const body = { jobType, payload };
    const qstashClient = getQstashClient();
    const deduplicationId = getDeduplicationId(jobType, payload);
    const publish = qstashClient!.publishJSON({
      url,
      body,
      retries,
      ...(deduplicationId ? { deduplicationId } : {}),
    });
    // The SDK exposes no abort signal or publish timeout (ClientConfig has
    // only retry/backoff; PublishRequest.timeout is the *destination* call
    // timeout), so this race bounds only how long the caller waits — a
    // timed-out publish may still land. The stable dedup id above makes a
    // caller retry of the same business job safe within the 10-min window.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        publish,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('QStash publish timeout')), 10000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return { status: 'published', ok: true };
  } catch (error) {
    logger.error(`[queue] QStash publish failed for ${jobType}`, error);
    throw error;
  }
}

async function runJobInline<T extends object>(jobType: string, payload: T): Promise<boolean> {
  try {
    // Deferred import to break circular: registry -> workers -> enqueueJob -> registry
    const { jobHandlers } = await import('@/lib/queue/registry');

    const handler = jobHandlers[jobType as JobType] as
      | ((data: JobPayloadMap[JobType]) => Promise<unknown>)
      | undefined;
    if (!handler) {
      const payloadWithId = payload as { id?: unknown };
      const loggedId = String(payloadWithId?.id ?? 'unknown');
      logger.error(`[queue] DROPPED job — no inline handler for job type: ${jobType}, payload id: ${loggedId}`);
      return false;
    }

    await handler(payload as JobPayloadMap[JobType]);
    return true;
  } catch (error) {
    logger.error(`[queue] Inline job execution failed: ${jobType}`, error);
    return false;
  }
}

export async function enqueueInlineJob(data: AIInlineJobData): Promise<EnqueueJobResult> {
  return enqueueJob(AIJobType.GENERATE_AI_INLINE, data);
}
