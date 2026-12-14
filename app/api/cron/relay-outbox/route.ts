import { logger } from '@/lib/infrastructure/logger';
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronAuth } from '@/lib/middleware/cron-auth';
import { ok, fail, HTTP_STATUS } from '@/lib/utils/api-response';
import { relayPendingOutbox } from '@/lib/services/outbox';

export const maxDuration = 60;

const RELAY_LIMIT = 25;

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

  try {
    const summary = await relayPendingOutbox({ limit: RELAY_LIMIT });
    if (summary.failed > 0 || summary.skipped > 0) {
      logger.warn('[cron/relay-outbox] relay completed with failures/skips', summary);
    }
    return NextResponse.json(ok(summary));
  } catch (error) {
    logger.error('[cron/relay-outbox] relay failed', error);
    return NextResponse.json(fail('INTERNAL_ERROR', 'Outbox relay failed'), {
      status: HTTP_STATUS.INTERNAL,
    });
  }
}
