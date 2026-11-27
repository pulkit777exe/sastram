import { afterEach, describe, it } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { NextRequest } from 'next/server';
import { buildCsp, getCspForPath } from '@/proxy';

function loadProxy() {
  return require('@/proxy') as typeof import('@/proxy');
}

function clearProxyCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.endsWith('/proxy.ts') || key.endsWith('\\proxy.ts')) {
      delete require.cache[key];
    }
  }
}

function stubModule(specifier: string, exports: Record<string, unknown>) {
  const resolved = require.resolve(specifier);
  const original = require.cache[resolved];
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports,
  } as NodeJS.Module;
  return () => {
    if (original) require.cache[resolved] = original;
    else delete require.cache[resolved];
  };
}

describe('proxy CSP', () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    sinon.restore();
    process.env = { ...envBackup };
    clearProxyCache();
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

  it('selects report-only for normal paths in dev by default', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    delete process.env.CSP_REPORT_ONLY;
    clearProxyCache();
    const { getCspForPath: getCsp } = loadProxy();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy-Report-Only');
  });

  it('enforces CSP for normal paths when CSP_REPORT_ONLY=false in dev', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'false';
    clearProxyCache();
    const { getCspForPath: getCsp } = loadProxy();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy');
  });

  it('enforces CSP for normal paths in production by default', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.CSP_REPORT_ONLY;
    clearProxyCache();
    const { getCspForPath: getCsp } = loadProxy();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy');
  });

  it('allows report-only in production only when explicitly opted in', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.CSP_REPORT_ONLY = 'true';
    clearProxyCache();
    const { getCspForPath: getCsp } = loadProxy();
    const app = getCsp('/dashboard', 'nonce123');
    expect(app.headerName).to.equal('Content-Security-Policy-Report-Only');
  });

  it('always enforces sandbox CSP even when report-only is enabled', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'true';
    clearProxyCache();
    const { getCspForPath: getCsp } = loadProxy();
    const sandbox = getCsp('/code-sandbox', 'nonce123');
    expect(sandbox.headerName).to.equal('Content-Security-Policy');
    expect(sandbox.isCodeSandbox).to.equal(true);
  });

  it('propagates nonce and CSP to forwarded request and response headers', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.CSP_REPORT_ONLY = 'false';
    clearProxyCache();

    const restoreEnv = stubModule('@/lib/config/env', {
      getEnv: () => ({
        NODE_ENV: 'development',
        RATE_LIMIT_ENABLED: false,
        NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      }),
    });
    const restoreAuth = stubModule('better-auth/cookies', {
      getSessionCookie: () => 'session-cookie',
    });
    const restoreRl = stubModule('@/lib/services/rate-limit', {
      rateLimit: async () => ({ success: true }),
    });
    const restoreIp = stubModule('@/lib/utils/request-ip', {
      getRequestIp: () => '127.0.0.1',
    });

    // Capture headers passed to NextResponse.next
    const { NextResponse } = await import('next/server');
    let forwardedHeaders: Headers | undefined;
    const originalNext = NextResponse.next;
    (NextResponse as any).next = (init?: any) => {
      forwardedHeaders = init?.request?.headers;
      return originalNext(init);
    };

    try {
      clearProxyCache();
      const mod = loadProxy();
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
      (NextResponse as any).next = originalNext;
      restoreEnv();
      restoreAuth();
      restoreRl();
      restoreIp();
    }
  });

  it('propagates report-only CSP header name when report-only is selected', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    delete process.env.CSP_REPORT_ONLY;
    clearProxyCache();

    const restoreEnv = stubModule('@/lib/config/env', {
      getEnv: () => ({
        NODE_ENV: 'development',
        RATE_LIMIT_ENABLED: false,
        NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      }),
    });
    const restoreAuth = stubModule('better-auth/cookies', {
      getSessionCookie: () => 'session-cookie',
    });
    const restoreRl = stubModule('@/lib/services/rate-limit', {
      rateLimit: async () => ({ success: true }),
    });
    const restoreIp = stubModule('@/lib/utils/request-ip', {
      getRequestIp: () => '127.0.0.1',
    });

    const { NextResponse } = await import('next/server');
    let forwardedHeaders: Headers | undefined;
    const originalNext = NextResponse.next;
    (NextResponse as any).next = (init?: any) => {
      forwardedHeaders = init?.request?.headers;
      return originalNext(init);
    };

    try {
      clearProxyCache();
      const mod = loadProxy();
      const req = new NextRequest('http://localhost:3000/dashboard');
      const res = await mod.default(req);

      const csp = res.headers.get('Content-Security-Policy-Report-Only');
      expect(csp).to.be.a('string');
      expect(res.headers.get('Content-Security-Policy')).to.equal(null);
      expect(forwardedHeaders?.get('Content-Security-Policy-Report-Only')).to.equal(csp);
      expect(forwardedHeaders?.get('x-nonce')).to.be.a('string');
    } finally {
      (NextResponse as any).next = originalNext;
      restoreEnv();
      restoreAuth();
      restoreRl();
      restoreIp();
    }
  });
});
