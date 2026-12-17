import { NextRequest, NextResponse } from 'next/server';
import { fail, HTTP_STATUS } from '@/lib/utils/api-response';
import { InMemoryRateLimiter } from '@/lib/services/rate-limit';
import { getRequestIp } from '@/lib/utils/request-ip';
import { APP_VERSION } from '@/lib/config/app-version';
import { checkServices } from '@/lib/services/health';

// Per-instance limiter for probes: a load balancer's health check must not
// consume shared Redis budget (one Redis op per probe). 120 req/min/IP is
// far above any sane probe cadence.
const healthProbeLimiter = new InMemoryRateLimiter(120, 60);

export async function GET(request: NextRequest) {
  // Public path (proxy skips it), so the edge limiter never runs — bound the
  // DB/Redis probes here instead.
  const ip = getRequestIp(request);
  const rateLimitResult = await healthProbeLimiter.check(ip);
  if (!rateLimitResult.success) {
    return NextResponse.json(fail('RATE_LIMITED', 'Too many requests'), { status: HTTP_STATUS.RATE_LIMITED });
  }

  const checks = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: APP_VERSION,
    uptime: process.uptime(),
    services: {
      database: 'unknown',
      redis: 'unknown',
      ai: 'unknown',
    },
  };

  checks.services = await checkServices();

  const allHealthy = Object.values(checks.services).every((s) => s === 'ok' || s === 'not_configured');
  checks.status = allHealthy ? 'ok' : 'degraded';

  return NextResponse.json(checks, {
    status: allHealthy ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE,
    headers: {
      // A load balancer must never act on a cached "ready" after the database
      // goes away, so readiness is always uncached.
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
