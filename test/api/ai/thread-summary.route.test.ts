import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { POST } from '@/app/api/ai/thread-summary/route';
import * as guardRouteModule from '@/lib/middleware/ai-guard-route';
const guardRouteLoose = guardRouteModule as unknown as { setGuardDepsForTests: (deps: unknown) => void };
import { stubEnqueueJob, resetEnqueueJobStub } from '@/test/support/mock-queue-state';
import { requireReadOrThrow, requireWriteOrThrow } from '@/lib/thread-access';

import { AIJobType } from '@/lib/queue/config';


const THREAD_ID = 'cklxy00000000000000000000';

/** Guard seam: real thread access against fake prisma, stubbed quota/spend leg. */
function installGuardDeps(checkGuards: Mock) {
  guardRouteLoose.setGuardDepsForTests({
    checkGuards,
    checkAccess: (tid: string, sess: { user: { id: string; role: never } }, access: 'read' | 'write') =>
      access === 'write'
        ? requireWriteOrThrow(tid, sess.user.id, sess.user.role)
        : requireReadOrThrow(tid, sess.user.id, sess.user.role),
  });
  return guardRouteModule;
}

function installEnqueueJobStub(result: { status: string; ok: boolean } = { status: 'published', ok: true }) {
  return stubEnqueueJob(result);
}

describe('POST /api/ai/thread-summary', () => {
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

    const res = await POST(mockRequest('/api/ai/thread-summary', {
      method: 'POST',
      body: { threadId: 'cklxy00000000000000000000' },
    }));
    const body = await res.json();
    expect(res.status).to.equal(401);
    expect(body.error?.code).to.equal('AUTH_REQUIRED');
  });

  it('returns 400 when threadId is missing', async () => {
    const res = await POST(mockRequest('/api/ai/thread-summary', {
      method: 'POST',
      body: {},
    }));
    const body = await res.json();
    expect(res.status).to.equal(400);
    expect(body.error?.code).to.equal('VALIDATION_ERROR');
  });

  it('returns 404 (not 403) for a missing thread, before quota is consumed', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => null,
      'userBan.findFirst': async () => null,
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);

    try {
      const res = await POST(mockRequest('/api/ai/thread-summary', {
        method: 'POST',
        body: { threadId: THREAD_ID },
      }));
      const body = await res.json();

      expect(res.status).to.equal(404);
      expect(body.error?.code).to.equal('NOT_FOUND');
      expect(checkGuards).not.toHaveBeenCalled();
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });

  it('does not consume quota when the <20-message precheck rejects', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({ id: THREAD_ID, createdBy: 'other-user', visibility: 'PUBLIC' }),
      'userBan.findFirst': async () => null,
      'message.count': async () => 0,
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);

    try {
      const res = await POST(mockRequest('/api/ai/thread-summary', {
        method: 'POST',
        body: { threadId: THREAD_ID },
      }));
      const body = await res.json();

      expect(res.status).to.equal(400);
      expect(body.error?.code).to.equal('VALIDATION_ERROR');
      expect(body.error?.message).to.contain('at least 20 messages');
      expect(checkGuards).not.toHaveBeenCalled();
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });

  it('stamps alreadyBilled on the enqueued summary job (guard already consumed spend)', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({ id: THREAD_ID, createdBy: 'other-user', visibility: 'PUBLIC' }),
      'userBan.findFirst': async () => null,
      'message.count': async () => 25,
      'message.findMany': async () => [],
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub();

    try {
      const res = await POST(mockRequest('/api/ai/thread-summary', {
        method: 'POST',
        body: { threadId: THREAD_ID },
      }));
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.success).to.equal(true);
      expect(checkGuards).toHaveBeenCalledOnce();
      expect(enqueueJob).toHaveBeenCalledOnce();
      const firstCall = enqueueJob.mock.calls[0];
      if (!firstCall) throw new Error('expected enqueueJob to have been called');
      const [jobType, payload] = firstCall;
      expect(jobType).to.equal(AIJobType.GENERATE_THREAD_SUMMARY);
      expect(payload.threadId).to.equal(THREAD_ID);
      expect(payload.messageIds).to.deep.equal([]);
      expect(payload.messages).to.equal(undefined);
      expect(payload.userId).to.equal('test-user-id');
      expect(payload.alreadyBilled).to.be.a('string');
      expect(payload.alreadyBilled.length).to.be.greaterThan(0);
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });

  it('returns 503 (not pending) when the summary enqueue is dropped', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({ id: THREAD_ID, createdBy: 'other-user', visibility: 'PUBLIC' }),
      'userBan.findFirst': async () => null,
      'message.count': async () => 25,
      'message.findMany': async () => [],
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub({ status: 'dropped', ok: false });

    try {
      const res = await POST(mockRequest('/api/ai/thread-summary', {
        method: 'POST',
        body: { threadId: THREAD_ID },
      }));
      const body = await res.json();

      expect(res.status).to.equal(503);
      expect(body.success).to.equal(false);
      expect(body.error?.code).to.equal('SERVICE_UNAVAILABLE');
      expect(enqueueJob).toHaveBeenCalledOnce();
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });
});
