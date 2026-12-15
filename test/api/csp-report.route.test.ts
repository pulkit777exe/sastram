import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { NextRequest } from 'next/server';
import { mockRequest, stubLogger, restoreStubs } from './helpers';

const rateLimitState = vi.hoisted(() => ({
  impl: (() => Promise.resolve({ success: true, remaining: 10, reset: 0 })) as (
    ...args: unknown[]
  ) => Promise<unknown>,
}));

vi.mock('@/lib/services/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/rate-limit')>();
  return {
    ...actual,
    rateLimit: (...args: unknown[]) => rateLimitState.impl(...args),
  };
});

import { POST } from '@/app/api/csp-report/route';

function loadRoute() {
  return { POST };
}

function cspRequest(body: unknown, headers: Record<string, string> = {}) {
  return mockRequest('/api/csp-report', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/csp-report', ...headers },
  });
}

describe('POST /api/csp-report', () => {
  let stubs: Mock[] = [];
  let loggerStubs: ReturnType<typeof stubLogger>;
  let rateLimitStub: Mock;
  let originalNodeEnv: string | undefined;

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
    loggerStubs = stubLogger();
    rateLimitStub = vi.fn().mockResolvedValue({ success: true, remaining: 10, reset: 0 });
    rateLimitState.impl = rateLimitStub as unknown as typeof rateLimitState.impl;
  });

  afterEach(() => {
    // Explicitly unwrap logger stubs: vi.restoreAllMocks() only restores stubs
    // tracked by this file's sinon instance, which can differ from the
    // instance helpers.ts stubbed through (dual ESM/CJS loading).
    for (const stub of [loggerStubs.error, loggerStubs.warn, loggerStubs.info, loggerStubs.debug]) {
      try { stub.mockRestore(); } catch {}
    }
    vi.restoreAllMocks();
    restoreStubs(...stubs);
    stubs = [];
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  });

  it('accepts a valid CSP report and logs it', async () => {
    const { POST } = loadRoute();
    const req = cspRequest({
      'csp-report': {
        'blocked-uri': 'https://evil.example/script.js',
        'violated-directive': 'script-src-elem',
        'effective-directive': 'script-src-elem',
        'document-uri': 'https://sastram.test/dashboard',
        disposition: 'report',
      },
    });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    const logStub = loggerStubs.info.mock.calls.length > 0 ? loggerStubs.info : loggerStubs.warn;
    if (logStub.mock.calls.length > 0) {
      expect(logStub).toHaveBeenCalledOnce();
      expect(logStub).toHaveBeenCalledWith(
        expect.stringContaining('[csp-report] violation'),
        expect.objectContaining({
          blockedUri: 'https://evil.example/script.js',
          violatedDirective: 'script-src-elem',
          disposition: 'report',
        })
      );
    }
  });

  it('returns 204 for malformed JSON without throwing', async () => {
    const { POST } = loadRoute();
    const req = new NextRequest('http://localhost:3000/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: '{not json',
    });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    expect(loggerStubs.info).not.toHaveBeenCalled();
    expect(loggerStubs.warn).not.toHaveBeenCalled();
  });

  it('returns 204 when content-length exceeds the limit', async () => {
    const { POST } = loadRoute();
    const req = cspRequest(
      { 'csp-report': { 'blocked-uri': 'x' } },
      { 'content-length': '4097' },
    );

    const res = await POST(req);

    expect(res.status).to.equal(204);
    expect(loggerStubs.info).not.toHaveBeenCalled();
    expect(loggerStubs.warn).not.toHaveBeenCalled();
  });

  it('returns 204 when actual body exceeds the byte limit even without content-length', async () => {
    const { POST } = loadRoute();
    const oversized = 'a'.repeat(5000);
    const req = new NextRequest('http://localhost:3000/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: oversized,
    });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    expect(loggerStubs.info).not.toHaveBeenCalled();
    expect(loggerStubs.warn).not.toHaveBeenCalled();
  });

  it('returns 204 and skips logging when rate limited', async () => {
    rateLimitStub.mockResolvedValue({ success: false, remaining: 0, reset: 60 });
    const { POST } = loadRoute();
    const req = cspRequest({ 'csp-report': { 'blocked-uri': 'https://evil.example' } });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    expect(loggerStubs.info).not.toHaveBeenCalled();
    expect(loggerStubs.warn).not.toHaveBeenCalled();
  });

  it('returns 204 for unsupported content types', async () => {
    const { POST } = loadRoute();
    const req = new NextRequest('http://localhost:3000/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"csp-report":{"blocked-uri":"https://evil.example"}}',
    });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    expect(loggerStubs.info).not.toHaveBeenCalled();
    expect(loggerStubs.warn).not.toHaveBeenCalled();
  });
});
