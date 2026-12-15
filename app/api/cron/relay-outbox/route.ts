import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/infrastructure/logger';
import { getUpstashRedis, withRedisTimeout } from '@/lib/infrastructure/redis-upstash';
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronAuth } from '@/lib/middleware/cron-auth';
import { ok, fail, HTTP_STATUS } from '@/lib/utils/api-response';
import { relayPendingOutbox } from '@/lib/services/outbox';

export const maxDuration = 60;

const RELAY_LIMIT = 25;
const LOCK_KEY = 'outbox:relay:lock';
const LOCK_PX = 55000;

export async function GET(req: NextRequest) {
  // Cron auth — best-effort with logging (KISS), same pattern as update-threads.
  try {
    const authError = verifyCronAuth(req);
    if (authError) {
      logger.warn('[cron/relay-outbox] unauthorized', { path: req.nextUrl.pathname });
      return authError;
    }
  } catch (error) {
    logger.error('[cron/relay-outbox] auth check failed', error);
    return NextResponse.json(fail('INTERNAL_ERROR', 'Auth check failed'), {
      status: HTTP_STATUS.INTERNAL,
    });
  }

  // Best-effort Redis lock: serializes overlapping cron invocations so they
  // cannot double-publish. No Redis (null client) or a failing acquire
  // proceeds unlocked; the conditional stamp in relayPendingOutbox dedupes.
  const redis = getUpstashRedis();
  let lockToken: string | null = null;
  if (redis) {
    const candidate = randomUUID();
    try {
      const setResult = await withRedisTimeout(redis.set(LOCK_KEY, candidate, { nx: true, px: LOCK_PX }), 4000);
      if (setResult !== 'OK') {
        logger.warn('[cron/relay-outbox] another relay holds the lock; skipping');
        return NextResponse.json(
          ok({ published: 0, failed: 0, deferred: 0, exhausted: 0, deferredRemaining: 0, skipped: 'locked' }),
        );
      }
      lockToken = candidate;
    } catch (error) {
      logger.warn('[cron/relay-outbox] lock acquire failed; proceeding without lock', error);
      lockToken = null;
    }
  }

  try {
    const summary = await relayPendingOutbox({ limit: RELAY_LIMIT });
    if (summary.failed > 0 || summary.deferred > 0 || summary.exhausted > 0 || summary.deferredRemaining > 0) {
      logger.warn('[cron/relay-outbox] relay completed with failures/deferrals/exhausted', summary);
    }
    return NextResponse.json(ok(summary));
  } catch (error) {
    logger.error('[cron/relay-outbox] relay failed', error);
    return NextResponse.json(fail('INTERNAL_ERROR', 'Outbox relay failed'), {
      status: HTTP_STATUS.INTERNAL,
    });
  } finally {
    if (redis && lockToken) {
      try {
        // Get-compare-then-del is not atomic: if our TTL already expired and a
        // successor holds the lock, this could delete theirs. The window is
        // tiny, TTL bounds the harm, and the conditional stamp dedupes.
        const current = await withRedisTimeout(redis.get<string>(LOCK_KEY), 4000);
        if (current === lockToken) {
          await withRedisTimeout(redis.del(LOCK_KEY), 4000);
        }
      } catch (error) {
        logger.warn('[cron/relay-outbox] lock release failed; lock expires by TTL', error);
      }
    }
  }
}
