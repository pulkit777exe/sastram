import { describe, it, afterEach, expect, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { buildCsp, getCspForPath } from '@/proxy';

// Hoisted delegator slots for the proxy's runtime dependencies. The last
// two tests stub these (previously via require.cache); the factories fall
// back to the real implementations when no slot is installed.
const proxyMocks = vi.hoisted(() => ({
  getEnv: null as (() => Record<string, unknown>) | null,
  getSessionCookie: null as (() => string) | null,
  rateLimit: null as ((...args: unknown[]) => Promise<unknown>) | null,
  getRequestIp: null as (() => string) | null,
}));

vi.mock('@/lib/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config/env')>();
  return {
    ...actual,
    getEnv: () => proxyMocks.getEnv?.() ?? actual.getEnv(),
  };
});

vi.mock('better-auth/cookies', async (importOriginal) => {
  const actual = await importOriginal<typeof import('better-auth/cookies')>();
  return {
    ...actual,
    getSessionCookie: (req: unknown) =>
      proxyMocks.getSessionCookie ? proxyMocks.getSessionCookie() : actual.getSessionCookie(req as never),
  };
});

vi.mock('@/lib/services/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/rate-limit')>();
  return {
    ...actual,
    rateLimit: (...args: unknown[]) =>
      proxyMocks.rateLimit ? proxyMocks.rateLimit(...args) : (actual.rateLimit as (...a: unknown[]) => unknown)(...args),
  };
});

vi.mock('@/lib/utils/request-ip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils/request-ip')>();
  return {
    ...actual,
    getRequestIp: (req: unknown) =>
      proxyMocks.getRequestIp ? proxyMocks.getRequestIp() : actual.getRequestIp(req as never),
  };
});

function installProxyStubs() {
  proxyMocks.getEnv = () => ({
    NODE_ENV: 'development',
    RATE_LIMIT_ENABLED: false,
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  });
  proxyMocks.getSessionCookie = () => 'session-cookie';
  proxyMocks.rateLimit = async () => ({ success: true });
  proxyMocks.getRequestIp = () => '127.0.0.1';
}

function resetProxyStubs() {
  proxyMocks.getEnv = null;
  proxyMocks.getSessionCookie = null;
  proxyMocks.rateLimit = null;
  proxyMocks.getRequestIp = null;
}

// proxy.ts captures NODE_ENV/CSP_REPORT_ONLY in load-time constants, so
// env-dependent tests reload it via resetModules + dynamic import.
async function loadProxyFresh() {
  vi.resetModules();
  return import('@/proxy');
}

describe('proxy CSP', () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...envBackup };
    resetProxyStubs();
    vi.resetModules();
  });

  it('allows only the same-origin code-runner frame', () => {
    const csp = buildCsp('test-nonce');
    expect(csp).to.contain("frame-src 'self'");
  });

  it('disallows plugins via object-src none', () => {
    expect(buildCsp('test-nonce')).to.contain("object-src 'none'");
  });

  it('keeps clickjacking + MIME-sniffing guards', () => {
    const csp = buildCsp('test-nonce');
    expect(csp).to.contain("frame-ancestors 'none'");
    expect(csp).to.contain("base-uri 'self'");
    expect(csp).to.contain("form-action 'self'");
  });

  it('carries the request nonce in script-src', () => {
    expect(buildCsp('abc123')).to.contain("'nonce-abc123'");
  });

  it('allows Better Auth Infra identify/API hosts', () => {
    expect(buildCsp('abc123')).to.contain('https://*.better-auth.com');
  });

  it('returns sandbox CSP and always enforces it for code sandbox paths', () => {
    const sandbox = getCspForPath('/code-sandbox', 'abc123');
    expect(sandbox.isCodeSandbox).to.equal(true);
    expect(sandbox.headerName).to.equal('Content-Security-Policy');
    expect(sandbox.csp).to.contain("connect-src 'none'");
    expect(sandbox.csp).to.contain("script-src 'unsafe-inline' 'unsafe-eval'");

    const nested = getCspForPath('/code-sandbox/', 'abc123');
    expect(nested.isCodeSandbox).to.equal(true);
    expect(nested.headerName).to.equal('Content-Security-Policy');
  });

  it('includes nonce in app CSP returned for normal paths', () => {
    const app = getCspForPath('/dashboard', 'nonce123');
    expect(app.isCodeSandbox).to.equal(false);
    expect(app.csp).to.contain("'nonce-nonce123'");
    expect(['Content-Security-Policy', 'Content-Security-Policy-Report-Only']).to.include(app.headerName);
  });

  it('selects report-only for normal paths in dev by default', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    delete process.env.CSP_REPORT_ONLY;
    const { getCspForPath: getCsp } = await loadProxyFresh();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy-Report-Only');
  });

  it('enforces CSP for normal paths when CSP_REPORT_ONLY=false in dev', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'false';
    const { getCspForPath: getCsp } = await loadProxyFresh();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy');
  });

  it('enforces CSP for normal paths in production by default', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.CSP_REPORT_ONLY;
    const { getCspForPath: getCsp } = await loadProxyFresh();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy');
  });

  it('allows report-only in production only when explicitly opted in', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.CSP_REPORT_ONLY = 'true';
    const { getCspForPath: getCsp } = await loadProxyFresh();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy-Report-Only');
  });

  it('always enforces sandbox CSP even when report-only is enabled', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'true';
    const { getCspForPath: getCsp } = await loadProxyFresh();
    const sandbox = getCsp('/code-sandbox', 'nonce123');
    expect(sandbox.headerName).to.equal('Content-Security-Policy');
    expect(sandbox.isCodeSandbox).to.equal(true);
  });

  it('propagates nonce and CSP to forwarded request and response headers', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'false';
    installProxyStubs();

    // Capture headers passed to NextResponse.next
    let forwardedHeaders: Headers | undefined;
    const originalNext = NextResponse.next;
    (NextResponse as unknown as { next: typeof originalNext }).next = (init?: Parameters<typeof originalNext>[0]) => {
      forwardedHeaders = init?.request?.headers;
      return originalNext(init);
    };

    try {
      const mod = await loadProxyFresh();
      const requestId = 'req_test_12345678';
      const req = new NextRequest('http://localhost:3000/dashboard', {
        headers: { 'x-request-id': requestId },
      });
      const res = await mod.default(req);

      expect(res.headers.get('x-request-id')).to.equal(requestId);
      const csp = res.headers.get('Content-Security-Policy');
      expect(csp).to.be.a('string');

      const nonceMatch = csp!.match(/'nonce-([a-f0-9]{32})'/);
      expect(nonceMatch).to.not.equal(null);
      const nonce = nonceMatch![1];

      expect(forwardedHeaders).to.not.equal(undefined);
      expect(forwardedHeaders!.get('x-request-id')).to.equal(requestId);
      expect(forwardedHeaders!.get('x-nonce')).to.equal(nonce);
      expect(forwardedHeaders!.get('Content-Security-Policy')).to.equal(csp);
    } finally {
      (NextResponse as unknown as { next: typeof originalNext }).next = originalNext;
      resetProxyStubs();
    }
  });

  it('propagates report-only CSP header name when report-only is selected', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    delete process.env.CSP_REPORT_ONLY;
    installProxyStubs();

    let forwardedHeaders: Headers | undefined;
    const originalNext = NextResponse.next;
    (NextResponse as unknown as { next: typeof originalNext }).next = (init?: Parameters<typeof originalNext>[0]) => {
      forwardedHeaders = init?.request?.headers;
      return originalNext(init);
    };

    try {
      const mod = await loadProxyFresh();
      const req = new NextRequest('http://localhost:3000/dashboard');
      const res = await mod.default(req);

      const csp = res.headers.get('Content-Security-Policy-Report-Only');
      expect(csp).to.be.a('string');
      expect(res.headers.get('Content-Security-Policy')).to.equal(null);
      expect(forwardedHeaders?.get('Content-Security-Policy-Report-Only')).to.equal(csp);
      expect(forwardedHeaders?.get('x-nonce')).to.be.a('string');
    } finally {
      (NextResponse as unknown as { next: typeof originalNext }).next = originalNext;
      resetProxyStubs();
    }
  });
});
