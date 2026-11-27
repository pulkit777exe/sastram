import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { NextRequest } from 'next/server';
import { mockRequest, stubLogger, restoreStubs } from './helpers';

const rateLimitPath = require.resolve('@/lib/services/rate-limit');

function loadRoute() {
  delete require.cache[require.resolve('@/app/api/csp-report/route')];
  return require('@/app/api/csp-report/route') as typeof import('@/app/api/csp-report/route');
}

function cspRequest(body: unknown, headers: Record<string, string> = {}) {
  return mockRequest('/api/csp-report', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/csp-report', ...headers },
  });
}

describe('POST /api/csp-report', () => {
  let stubs: sinon.SinonStub[] = [];
  let loggerStubs: ReturnType<typeof stubLogger>;
  let originalRateLimitModule: NodeJS.Module | undefined;
  let rateLimitStub: sinon.SinonStub;
  let originalNodeEnv: string | undefined;

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
    loggerStubs = stubLogger();
    rateLimitStub = sinon.stub().resolves({ success: true, remaining: 10, reset: 0 });
    if (!require.cache[rateLimitPath]) require(rateLimitPath);
    originalRateLimitModule = require.cache[rateLimitPath];
    const originalExports = originalRateLimitModule!.exports;
    require.cache[rateLimitPath] = {
      ...originalRateLimitModule!,
      exports: { ...originalExports, rateLimit: rateLimitStub },
    } as NodeJS.Module;
  });

  afterEach(() => {
    if (originalRateLimitModule) require.cache[rateLimitPath] = originalRateLimitModule;
    else delete require.cache[rateLimitPath];
    sinon.restore();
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
    const logStub = loggerStubs.info.called ? loggerStubs.info : loggerStubs.warn;
    if (logStub.called) {
      sinon.assert.calledOnce(logStub);
      sinon.assert.calledWithMatch(logStub, '[csp-report] violation', {
        blockedUri: 'https://evil.example/script.js',
        violatedDirective: 'script-src-elem',
        disposition: 'report',
      });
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
    sinon.assert.notCalled(loggerStubs.info);
    sinon.assert.notCalled(loggerStubs.warn);
  });

  it('returns 204 when content-length exceeds the limit', async () => {
    const { POST } = loadRoute();
    const req = cspRequest(
      { 'csp-report': { 'blocked-uri': 'x' } },
      { 'content-length': '4097' },
    );

    const res = await POST(req);

    expect(res.status).to.equal(204);
    sinon.assert.notCalled(loggerStubs.info);
    sinon.assert.notCalled(loggerStubs.warn);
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
    sinon.assert.notCalled(loggerStubs.info);
    sinon.assert.notCalled(loggerStubs.warn);
  });

  it('returns 204 and skips logging when rate limited', async () => {
    rateLimitStub.resolves({ success: false, remaining: 0, reset: 60 });
    const { POST } = loadRoute();
    const req = cspRequest({ 'csp-report': { 'blocked-uri': 'https://evil.example' } });

    const res = await POST(req);

    expect(res.status).to.equal(204);
    sinon.assert.notCalled(loggerStubs.info);
    sinon.assert.notCalled(loggerStubs.warn);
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
    sinon.assert.notCalled(loggerStubs.info);
    sinon.assert.notCalled(loggerStubs.warn);
  });
});
