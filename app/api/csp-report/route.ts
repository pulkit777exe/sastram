import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/infrastructure/logger';
import { rateLimit } from '@/lib/services/rate-limit';
import { getRequestIp } from '@/lib/utils/request-ip';

const MAX_CSP_REPORT_BYTES = 4096;

// CSP report collector for Content-Security-Policy report-uri. Logs violations
// so policy issues can be diagnosed and tightened. Returns 204 (browsers expect
// an empty 200/204 for report-uri).
export async function POST(req: NextRequest) {
  try {
    const ip = getRequestIp(req);
    const rl = await rateLimit({ key: `csp-report:${ip}`, type: 'api' });
    if (!rl.success) return new NextResponse(null, { status: 204 });

    const contentType = req.headers.get('content-type')?.toLowerCase() ?? '';
    if (
      contentType &&
      !contentType.includes('application/csp-report') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/reports+json')
    ) {
      return new NextResponse(null, { status: 204 });
    }

    const lenHeader = req.headers.get('content-length');
    if (lenHeader) {
      const len = Number(lenHeader);
      if (!Number.isFinite(len) || len > MAX_CSP_REPORT_BYTES) {
        return new NextResponse(null, { status: 204 });
      }
    }

    const raw = await req.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_CSP_REPORT_BYTES) {
      return new NextResponse(null, { status: 204 });
    }

    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return new NextResponse(null, { status: 204 });
    }

    // CSP reports are wrapped in { "csp-report": { ... } } for report-uri.
    const report = body['csp-report'] ?? body;
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      return new NextResponse(null, { status: 204 });
    }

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
