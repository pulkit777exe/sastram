import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { POST } from '@/app/api/ai/deep-research/route';
import * as guardRouteModule from '@/lib/middleware/ai-guard-route';
import { stubEnqueueJob, resetEnqueueJobStub } from '@/test/support/mock-queue-state';

import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { AIJobType } from '@/lib/queue/config';



function installGuardDeps(checkGuards: Mock) {
  guardRouteModule.setGuardDepsForTests({
    checkGuards,
    checkAccess: async (threadId: string) => ({ threadId, createdBy: null, visibility: 'PUBLIC' }),
  });
  return guardRouteModule;
}

function installEnqueueJobStub() {
  return stubEnqueueJob();
}

describe('POST /api/ai/deep-research', () => {
  let stubs: Mock[] = [];

  beforeEach(() => {
    resetRateLimiters();
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
    resetEnqueueJobStub();
  });

  it('returns 401 when unauthenticated', async () => {
    restoreStubs(...stubs);
    stubs = [];
    stubs.push(stubHeaders());
    stubs.push(...stubAuth(null));

    const res = await POST(mockRequest('/api/ai/deep-research', {
      method: 'POST',
      body: { query: 'valid query' },
    }));
    const body = await res.json();

    expect(res.status).to.equal(401);
    expect(body.error?.code).to.equal('AUTH_REQUIRED');
  });

  it('rejects an invalid body without consuming quota/spend', async () => {
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);

    try {
      const res = await POST(mockRequest('/api/ai/deep-research', {
        method: 'POST',
        body: { query: 'x' },
      }));
      const body = await res.json();

      expect(res.status).to.equal(400);
      expect(body.error?.code).to.equal('VALIDATION_ERROR');
      expect(checkGuards).not.toHaveBeenCalled();
    } finally {
      guardRoute.setGuardDepsForTests(null);
    }
  });

  it('bills the DEEP_RESEARCH path and stamps alreadyBilled on the job', async () => {
    const restorePrisma = installFakePrisma({
      'user.findUnique': async () => null,
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub();

    try {
      const res = await POST(mockRequest('/api/ai/deep-research', {
        method: 'POST',
        body: { query: 'valid research question' },
      }));
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.success).to.equal(true);
      expect(checkGuards).toHaveBeenCalledOnce();
      expect(checkGuards.mock.calls[0]?.[0]).to.equal(AiCallPath.DEEP_RESEARCH);
      expect(enqueueJob).toHaveBeenCalledOnce();
      const firstEnqueueCall = enqueueJob.mock.calls[0];
      if (!firstEnqueueCall) throw new Error('expected enqueueJob call');
      const [jobType, payload] = firstEnqueueCall;
      expect(jobType).to.equal(AIJobType.GENERATE_DEEP_RESEARCH);
      expect(payload.query).to.equal('valid research question');
      expect(payload.userId).to.equal('test-user-id');
      expect(payload.alreadyBilled).to.be.a('string');
      expect(payload.alreadyBilled.length).to.be.greaterThan(0);
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });
});
