import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { POST } from '@/app/api/ai/forum-search/route';
import * as guardRouteModule from '@/lib/middleware/ai-guard-route';
const guardRouteLoose = guardRouteModule as unknown as { setGuardDepsForTests: (deps: unknown) => void };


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
  let stubs: Mock[] = [];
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
    guardRouteModule.setGuardDepsForTests(null);
  });

  it('requires the live guard without reading a legacy shared result', async () => {
    const cacheRead = vi.fn().mockImplementation(() => { throw new Error('Shared result lookup must stay disabled'); });
    restorePrisma = installFakePrisma({
      'user.findUnique': async () => ({ preferences: { expertiseLevel: 'intermediate' } }),
      'aiSearchResult.findFirst': cacheRead,
    });

    const checkGuards = vi.fn().mockResolvedValue({
      ok: false,
      rejection: { code: 'RATE_LIMITED', message: 'Limit reached', status: 429 },
    });
    guardRouteLoose.setGuardDepsForTests({ checkGuards, checkAccess: async () => {} });

    const res = await POST(mockRequest('/api/ai/forum-search', { method: 'POST', body: SEARCH_BODY }));

    expect(await res.text()).to.include('Limit reached');
    expect(res.headers.get('X-Cache')).to.equal(null);
    expect(checkGuards).toHaveBeenCalledOnce();
    expect(cacheRead).not.toHaveBeenCalled();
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

    const res = await POST(mockRequest('/api/ai/forum-search', { method: 'POST', body: SEARCH_BODY }));

    expect(res.status).to.equal(401);
    expect(await res.text()).to.contain('event: error');
    expect(userReads).to.equal(0);
  });
});
