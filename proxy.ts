import { HTTP_STATUS } from '@/lib/utils/api-response';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSessionCookie } from 'better-auth/cookies';
import { getEnv } from '@/lib/config/env';
import { rateLimit } from '@/lib/services/rate-limit';
import { getRequestIp } from '@/lib/utils/request-ip';
import { normalizeRequestId } from '@/lib/infrastructure/logger';
import { CODE_SANDBOX_CSP, CODE_SANDBOX_PATH } from '@/lib/config/code-sandbox';

const PUBLIC_PATHS = [
  '/',
  '/pricing',
  '/privacy',
  '/terms',
  '/cookies',
  '/dmca',
  '/ai-use',
  '/login',
  '/forgot-password',
  '/manifest.webmanifest',
  '/light.svg',
  '/sastram-image-dark.png',
  '/sastram-image-light.png',
  '/sastram-video-dark.mp4',
  '/sastram-video-light.mp4',
  '/banned',
  '/q',
  '/k',
  '/sitemap',
  '/sitemap-index.xml',
  '/api/auth',
  '/api/email-otp',
  '/api/sign-in',
  '/api/forget-password',
  '/api/cron',
  '/api/health',
  '/api/csp-report',
  '/api/search',
  '/api/jobs',
  '/api/link-preview',
  '/api/upload',
  // Sandboxed code-runner document (no session required; opaque-origin iframe).
  CODE_SANDBOX_PATH,
  // Sentry tunnel (next.config.ts rewrites /monitoring -> Sentry ingest).
  '/monitoring',
];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => {
    if (path === '/') {
      return pathname === '/';
    }
    return pathname === path || pathname.startsWith(`${path}/`);
  });
}

function isPublicThreadPath(pathname: string): boolean {
  return /^\/dashboard\/threads\/[^/]+$/.test(pathname);
}

const isProd = process.env.NODE_ENV === 'production';
// Enforce in prod (isProd ? false : true), allow explicit override via CSP_REPORT_ONLY env
const CSP_REPORT_ONLY = isProd ? process.env.CSP_REPORT_ONLY === 'true' : process.env.CSP_REPORT_ONLY !== 'false';

/** Exported for tests — locks the sandbox-relevant directives. */
export function buildCsp(nonce: string): string {
  const scriptParts = ["'self'", `'nonce-${nonce}'`];
  if (!isProd) {
    // In dev, allow unsafe-inline/eval for HMR and Next.js chunks that don't carry nonce
    scriptParts.push("'unsafe-inline'", "'unsafe-eval'", 'http://localhost:3000', 'ws://localhost:3000');
  }
  scriptParts.push("https://va.vercel-scripts.com");
  const strictScript = scriptParts.join(' ');
  // In dev, keep unsafe-inline for Next.js; strict-dynamic is for prod trusted chain.
  const scriptSrcElem = isProd
    ? `script-src-elem ${strictScript} 'strict-dynamic'`
    : `script-src-elem ${strictScript}`;
  const scriptSrc = isProd
    ? `script-src ${strictScript} 'strict-dynamic'`
    : `script-src ${strictScript}`;
  return [
    "default-src 'self'",
    scriptSrcElem,
    scriptSrc,
    // Code-runner embeds the same-origin /code-sandbox document; that
    // document carries its own opaque-origin CSP (connect-src 'none').
    "frame-src 'self'",
    "object-src 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.blob.vercel-storage.com https://lh3.googleusercontent.com https://*.googleusercontent.com",
    `connect-src 'self'${isProd ? '' : ' http://localhost:3000 ws://localhost:3000'} https://*.better-auth.com https://api.gemini.google.com https://api.openai.com https://api.exa.ai https://api.tavily.com https://*.upstash.io`,
    "font-src 'self' data: https://fonts.gstatic.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(isProd ? ["upgrade-insecure-requests"] : []),
    'report-uri /api/csp-report',
  ].join('; ');
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-DNS-Prefetch-Control': 'off',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

const PRODUCTION_HEADERS = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
};

export function getCspForPath(pathname: string, nonce: string) {
  const isCodeSandbox = pathname === CODE_SANDBOX_PATH || pathname.startsWith(`${CODE_SANDBOX_PATH}/`);
  const csp = isCodeSandbox ? CODE_SANDBOX_CSP : buildCsp(nonce);
  // Sandbox CSP is security-critical; always enforce it even in report-only dev mode.
  const headerName = !isCodeSandbox && CSP_REPORT_ONLY ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
  return { csp, headerName, isCodeSandbox };
}

function applySecurityHeaders(response: NextResponse, nonce: string, pathname: string): NextResponse {
  const { csp, headerName, isCodeSandbox } = getCspForPath(pathname, nonce);
  const securityHeaders = isCodeSandbox
    ? { ...SECURITY_HEADERS, 'X-Frame-Options': 'SAMEORIGIN' }
    : SECURITY_HEADERS;
  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value);
  }
  response.headers.set(headerName, csp);
  const envValues = getEnv();
  if (envValues.NODE_ENV === 'production') {
    for (const [key, value] of Object.entries(PRODUCTION_HEADERS)) {
      response.headers.set(key, value);
    }
  }
  return response;
}

export default async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const requestId = normalizeRequestId(request.headers.get('x-request-id'));
  const nonce = crypto.randomUUID().replace(/-/g, '');

  const isPublic = isPublicPath(pathname);
  // Better Auth prefixes cookies with __Secure- when useSecureCookies is on
  // (production). Hard-coding the unprefixed name locks every real deployment
  // out; this helper understands both forms.
  const sessionCookie = getSessionCookie(request);

  // Apply rate limiting before redirects to prevent abuse
  if (pathname === '/monitoring' && getEnv().RATE_LIMIT_ENABLED) {
    const ip = getRequestIp(request);
    const { success } = await rateLimit({ key: `monitoring:${ip}`, type: 'api' });
    if (!success) {
      const wantsHtml = !pathname.startsWith('/api') && (request.headers.get('accept') || '').includes('text/html');
      const response = wantsHtml
        ? new NextResponse('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Too Many Requests</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:40rem;margin:0 auto"><h1>Too many requests</h1><p>Please wait a moment and try again.</p></body></html>', { status: HTTP_STATUS.RATE_LIMITED, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '60' } })
        : NextResponse.json({ error: 'Too Many Requests' }, { status: HTTP_STATUS.RATE_LIMITED });
      response.headers.set('x-request-id', requestId);
      return applySecurityHeaders(response, nonce, pathname);
    }
  }

  if (!isPublic && getEnv().RATE_LIMIT_ENABLED) {
    const ip = getRequestIp(request);
    const key = `proxy:${ip}:${pathname}`;
    const { success } = await rateLimit({ key, type: 'api' });
    if (!success) {
      const wantsHtml = !pathname.startsWith('/api') && (request.headers.get('accept') || '').includes('text/html');
      const response = wantsHtml
        ? new NextResponse('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Too Many Requests</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:40rem;margin:0 auto"><h1>Too many requests</h1><p>Please wait a moment and try again.</p></body></html>', { status: HTTP_STATUS.RATE_LIMITED, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '60' } })
        : NextResponse.json({ error: 'Too Many Requests' }, { status: HTTP_STATUS.RATE_LIMITED });
      response.headers.set('x-request-id', requestId);
      return applySecurityHeaders(response, nonce, pathname);
    }
  }

  if (!sessionCookie && !isPublic && !isPublicThreadPath(pathname)) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('reason', 'unauthorized');
    loginUrl.searchParams.set('redirect', `${pathname}${search}`);
    const response = NextResponse.redirect(loginUrl);
    response.headers.set('x-request-id', requestId);
    return applySecurityHeaders(response, nonce, pathname);
  }

  // NOTE: The /login → /dashboard redirect was removed because proxy.ts
  // only checks cookie existence, not session validity. When a session
  // expires in the DB but the cookie persists, this caused an infinite
  // redirect loop: proxy sends /login → /dashboard, layout sends
  // /dashboard → /login. The login page now handles the redirect
  // server-side via getSession().

  const unsafeMethods = ['POST', 'PUT', 'DELETE', 'PATCH'];
  // Exempt machine-to-machine endpoints: QStash has its own timing-safe
  // signature check, and Sentry's tunnel is same-origin but may use sendBeacon
  // without an Origin header.
  const isQStashWebhook = pathname === '/api/jobs';
  const isSentryTunnel = pathname === '/monitoring';
  if (unsafeMethods.includes(request.method) && !isQStashWebhook && !isSentryTunnel) {
    const origin = request.headers.get('origin');
    const referer = request.headers.get('referer');
    const appUrl = new URL(getEnv().NEXT_PUBLIC_APP_URL);

    const checkOrigin = (headerValue: string | null): boolean => {
      if (!headerValue) return true;
      try {
        const headerUrl = new URL(headerValue);
        return headerUrl.host === appUrl.host;
      } catch {
        return false;
      }
    };

    if (origin && !checkOrigin(origin)) {
      return NextResponse.json(
        { error: 'CSRF validation failed: Origin mismatch' },
        { status: HTTP_STATUS.FORBIDDEN }
      );
    }

    if (!origin && referer && !checkOrigin(referer)) {
      return NextResponse.json(
        { error: 'CSRF validation failed: Referer mismatch' },
        { status: HTTP_STATUS.FORBIDDEN }
      );
    }

    if (!origin && !referer) {
      const host = request.headers.get('host');
      if (host && host === appUrl.host) {
        // Allow same-host requests without Origin/Referer (e.g. some server-side or same-origin calls)
      } else {
        return NextResponse.json(
          { error: 'CSRF validation failed: Missing Origin/Referer' },
          { status: HTTP_STATUS.FORBIDDEN }
        );
      }
    }
  }

  const { csp, headerName } = getCspForPath(pathname, nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);
  requestHeaders.set('x-pathname', `${pathname}${search}`);
  // Forward nonce and CSP on request so Next.js can extract the nonce and attach it to framework scripts.
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set(headerName, csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('x-request-id', requestId);
  response = applySecurityHeaders(response, nonce, pathname);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
};
