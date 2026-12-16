import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { POST } from '@/app/api/threads/[threadId]/challenge/route';
import * as guardRouteModule from '@/lib/middleware/ai-guard-route';
const guardRouteLoose = guardRouteModule as unknown as { setGuardDepsForTests: (deps: unknown) => void };
import { requireReadOrThrow, requireWriteOrThrow } from '@/lib/thread-access';
import { stubEnqueueJob, resetEnqueueJobStub } from '@/test/support/mock-queue-state';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { AIJobType } from '@/lib/queue/config';


const THREAD_ID = 'cklxy00000000000000000000';

function buildRequest() {
  return mockRequest(`/api/threads/${THREAD_ID}/challenge`, {
    method: 'POST',
    body: { counterSourceUrl: 'https://example.com/source' },
  });
}

function buildContext() {
  return { params: Promise.resolve({ threadId: THREAD_ID }) };
}

/** Guard seam: real thread access against fake prisma, stubbed quota/spend leg. */
function installGuardDeps(checkGuards: Mock, useRealAccess = true) {
  if (!useRealAccess) {
    guardRouteLoose.setGuardDepsForTests({
      checkGuards,
      checkAccess: async (threadId: string) => ({ threadId, createdBy: null, visibility: 'PUBLIC' }),
    });
    return guardRouteModule;
  }
  guardRouteLoose.setGuardDepsForTests({
    checkGuards,
    checkAccess: (tid: string, sess: { user: { id: string; role: never } }, access: 'read' | 'write') =>
      access === 'write'
        ? requireWriteOrThrow(tid, sess.user.id, sess.user.role)
        : requireReadOrThrow(tid, sess.user.id, sess.user.role),
  });
  return guardRouteModule;
}

function installEnqueueJobStub(result: { status: string; ok: boolean } | ((...args: any[]) => { status: string; ok: boolean }) = { status: 'published', ok: true }) {
  return stubEnqueueJob(result as never);
}

describe('POST /api/threads/[threadId]/challenge', () => {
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

  it('returns 429 from the guard without enqueuing any job', async () => {
    const checkGuards = vi.fn().mockResolvedValue({
      ok: false,
      rejection: { code: 'RATE_LIMITED', message: 'Daily AI limit reached.', status: 429 },
    });
    const guardRoute = installGuardDeps(checkGuards, false);
    const enqueueJob = installEnqueueJobStub();

    try {
      const res = await POST(buildRequest(), buildContext());
      const body = await res.json();

      expect(res.status).to.equal(429);
      expect(body.error?.code).to.equal('RATE_LIMITED');
      expect(enqueueJob).not.toHaveBeenCalled();
    } finally {
      guardRoute.setGuardDepsForTests(null);
    }
  });

  it('bills CONFLICT_DETECTION and stamps alreadyBilled only on that job', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'other-user',
        visibility: 'PUBLIC',
        name: 'Test thread',
        resolutionScore: 50,
        isOutdated: false,
      }),
      'user.findUnique': async () => null,
      'userBan.findFirst': async () => null,
      'message.findMany': async () => [],
      'threadSubscription.findMany': async () => [{ userId: 'subscriber-1' }],
    });
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub();

    try {
      const res = await POST(buildRequest(), buildContext());
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data).to.deep.equal({ queued: true, jobs: 2 });
      expect(checkGuards).toHaveBeenCalledOnce();
      expect(checkGuards.mock.calls[0]?.[0]).to.equal(AiCallPath.CONFLICT_DETECTION);

      expect(enqueueJob).toHaveBeenCalledTimes(2);
      const firstEnqueueCall = enqueueJob.mock.calls[0];
      if (!firstEnqueueCall) throw new Error('expected enqueueJob call');
      const [conflictJobType, conflictPayload] = firstEnqueueCall;
      expect(conflictJobType).to.equal(AIJobType.DETECT_CONFLICTS);
      expect(conflictPayload.alreadyBilled).to.be.a('string');
      expect(conflictPayload.alreadyBilled.length).to.be.greaterThan(0);
      expect(conflictPayload.messageIds).to.deep.equal([]);
      expect(conflictPayload.messages).to.equal(undefined);
      expect(conflictPayload.extraMessages).to.have.length(1);
      expect(conflictPayload.extraMessages[0].content).to.contain('https://example.com/source');

      const secondEnqueueCall = enqueueJob.mock.calls[1];
      if (!secondEnqueueCall) throw new Error('expected enqueueJob call');
      const [scoreJobType, scorePayload] = secondEnqueueCall;
      expect(scoreJobType).to.equal(AIJobType.CALCULATE_RESOLUTION_SCORE);
      expect(scorePayload.alreadyBilled).to.equal(undefined);
      expect(scorePayload.messageIds).to.deep.equal([]);
      expect(scorePayload.extraMessages).to.have.length(1);
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });

  function challengePrismaFake() {
    return installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'other-user',
        visibility: 'PUBLIC',
        name: 'Test thread',
        resolutionScore: 50,
        isOutdated: false,
      }),
      'user.findUnique': async () => null,
      'userBan.findFirst': async () => null,
      'message.findMany': async () => [],
      'threadSubscription.findMany': async () => [{ userId: 'subscriber-1' }],
    });
  }

  it('returns 503 and does not enqueue the score job when the conflict enqueue drops', async () => {
    const restorePrisma = challengePrismaFake();
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub({ status: 'dropped', ok: false });

    try {
      const res = await POST(buildRequest(), buildContext());
      const body = await res.json();

      expect(res.status).to.equal(503);
      expect(body.error?.code).to.equal('SERVICE_UNAVAILABLE');
      expect(enqueueJob).toHaveBeenCalledOnce();
      expect(enqueueJob.mock.calls[0]?.[0]).to.equal(AIJobType.DETECT_CONFLICTS);
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });

  it('returns 503 without claiming both jobs when only the score enqueue drops', async () => {
    const restorePrisma = challengePrismaFake();
    const checkGuards = vi.fn().mockResolvedValue({ ok: true });
    const guardRoute = installGuardDeps(checkGuards);
    const enqueueJob = installEnqueueJobStub((jobType: string) =>
      jobType === AIJobType.DETECT_CONFLICTS
        ? { status: 'published', ok: true }
        : { status: 'dropped', ok: false },
    );

    try {
      const res = await POST(buildRequest(), buildContext());
      const body = await res.json();

      expect(res.status).to.equal(503);
      expect(body.error?.code).to.equal('SERVICE_UNAVAILABLE');
      expect(enqueueJob).toHaveBeenCalledTimes(2);
    } finally {
      guardRoute.setGuardDepsForTests(null);
      restorePrisma();
    }
  });
});
