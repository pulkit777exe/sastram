import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/infrastructure/logger';
import { rateLimit } from '@/lib/services/rate-limit';
import { getRequestIp } from '@/lib/utils/request-ip';

// CSP report collector for Content-Security-Policy report-uri. Logs violations
// so policy issues can be diagnosed and tightened. Returns 204 (browsers expect
// an empty 200/204 for report-uri).
export async function POST(req: NextRequest) {
  try {
    const ip = getRequestIp(req);
    const rl = await rateLimit({ key: `csp-report:${ip}`, type: 'api' });
    if (!rl.success) return new NextResponse(null, { status: 204 });

    const len = req.headers.get('content-length');
    if (len && Number(len) > 4096) return new NextResponse(null, { status: 204 });

    const body = await req.json();
    // CSP reports are wrapped in { "csp-report": { ... } } for report-uri.
    const report = body['csp-report'] ?? body;
    const isProd = process.env.NODE_ENV === 'production';

    const payload = {
      blockedUri: report['blocked-uri'],
      violatedDirective: report['violated-directive'],
      effectiveDirective: report['effective-directive'],
      documentUri: report['document-uri'],
      sourceFile: report['source-file'],
      lineNumber: report['line-number'],
      columnNumber: report['column-number'],
      scriptSample: report['script-sample'],
      disposition: report.disposition,
      statusCode: report['status-code'],
    };

    if (isProd) {
      logger.warn('[csp-report] violation', payload);
    } else {
      logger.info('[csp-report] violation', payload);
    }
  } catch {
    // Never fail loudly on a report; it's observational only.
  }

  return new NextResponse(null, { status: 204 });
}
