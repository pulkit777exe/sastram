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
  query: 'deadline query',
  config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
  keys: VALID_KEYS,
};

describe('POST /api/ai/forum-search — client abort stops paid work', () => {
  let stubs: Mock[] = [];
  let restorePrisma: (() => void) | null = null;
  let fetchStub: Mock | null = null;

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
    if (fetchStub) {
      fetchStub.mockRestore();
      fetchStub = null;
    }
    guardRouteModule.setGuardDepsForTests(null);
  });

  it('emits an error event without calling any provider when the client aborted before the pipeline', async () => {
    fetchStub = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    restorePrisma = installFakePrisma({
      'user.findUnique': async () => ({ preferences: {} }),
      // Cache miss: the pipeline should never start, hence never write results.
      'aiSearchResult.findFirst': async () => null,
    });

    guardRouteLoose.setGuardDepsForTests({ checkGuards: async () => ({ ok: true }), checkAccess: async () => {} });

    const controller = new AbortController();
    controller.abort();

    const res = await POST(
      mockRequest('/api/ai/forum-search', { method: 'POST', body: SEARCH_BODY, signal: controller.signal })
    );

    expect(res.status).to.equal(200);
    expect(await res.text()).to.contain('"phase":"error"');
    expect(fetchStub).not.toHaveBeenCalled();
  });
});
