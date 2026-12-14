import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { resetRateLimiters } from '@/lib/services/rate-limit';

const ROUTE_PATH = require.resolve('@/app/api/ai/forum-search/route');
const GUARD_PATH = require.resolve('@/lib/middleware/ai-guard-route');

const VALID_KEYS = {
  exa: '11111111-1111-1111-1111-111111111111',
  tavily: 'tvly-valid-key-for-test',
  gemini: 'AIza-test-key-not-real',
};

const SEARCH_BODY = {
  query: 'cache preflight query',
  config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
  keys: VALID_KEYS,
};

describe('POST /api/ai/forum-search — authentication and shared-cache containment', () => {
  let stubs: sinon.SinonStub[] = [];
  let restorePrisma: (() => void) | null = null;

  beforeEach(() => {
    resetRateLimiters();
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
    if (restorePrisma) {
      restorePrisma();
      restorePrisma = null;
    }
    if (require.cache[GUARD_PATH]) {
      const guardModule = require(GUARD_PATH) as { setGuardDepsForTests: (deps: null) => void };
      guardModule.setGuardDepsForTests(null);
    }
    delete require.cache[ROUTE_PATH];
    delete require.cache[GUARD_PATH];
  });

  it('requires the live guard without reading a legacy shared result', async () => {
    const cacheRead = sinon.stub().throws(new Error('Shared result lookup must stay disabled'));
    restorePrisma = installFakePrisma({
      'user.findUnique': async () => ({ preferences: { expertiseLevel: 'intermediate' } }),
      'aiSearchResult.findFirst': cacheRead,
    });

    const checkGuards = sinon.stub().resolves({
      ok: false,
      rejection: { code: 'RATE_LIMITED', message: 'Limit reached', status: 429 },
    });
    const guardModule = require(GUARD_PATH) as {
      setGuardDepsForTests: (deps: unknown) => void;
    };
    guardModule.setGuardDepsForTests({ checkGuards, checkAccess: async () => {} });
    delete require.cache[ROUTE_PATH];

    const { POST } = require(ROUTE_PATH) as { POST: (request: Request) => Promise<Response> };
    const res = await POST(mockRequest('/api/ai/forum-search', { method: 'POST', body: SEARCH_BODY }));

    expect(await res.text()).to.include('Limit reached');
    expect(res.headers.get('X-Cache')).to.equal(null);
    sinon.assert.calledOnce(checkGuards);
    sinon.assert.notCalled(cacheRead);
  });

  it('still requires a session before the preflight (401 SSE, no prisma reads)', async () => {
    restoreStubs(...stubs);
    stubs = [];
    stubs.push(stubHeaders());
    stubs.push(...stubAuth(null));

    let userReads = 0;
    restorePrisma = installFakePrisma({
      'user.findUnique': async () => {
        userReads += 1;
        return null;
      },
    });

    delete require.cache[ROUTE_PATH];
    const { POST } = require(ROUTE_PATH) as { POST: (request: Request) => Promise<Response> };
    const res = await POST(mockRequest('/api/ai/forum-search', { method: 'POST', body: SEARCH_BODY }));

    expect(res.status).to.equal(401);
    expect(await res.text()).to.contain('event: error');
    expect(userReads).to.equal(0);
  });
});
