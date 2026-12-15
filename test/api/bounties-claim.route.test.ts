import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from './helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { POST } from '@/app/api/bounties/claim/route';


const THREAD_ID = 'cklxy00000000000000000000';

function buildRequest() {
  return mockRequest('/api/bounties/claim', {
    method: 'POST',
    body: { threadId: THREAD_ID },
  });
}

describe('POST /api/bounties/claim', () => {
  let stubs: Mock[] = [];

  beforeEach(() => {
    resetRateLimiters();
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
  });

  it('returns 404 when the thread is missing', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => null,
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(404);
      expect(body.error?.code).to.equal('NOT_FOUND');
    } finally {
      restorePrisma();
    }
  });

  it('returns 403 when the caller is not the thread creator', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'other-user',
        visibility: 'PUBLIC',
      }),
      // Write gate checks bans even for PUBLIC threads.
      'userBan.findFirst': async () => null,
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(403);
      expect(body.error?.code).to.equal('FORBIDDEN');
    } finally {
      restorePrisma();
    }
  });

  it('settles bounties for the thread creator', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'test-user-id',
        visibility: 'PUBLIC',
      }),
      // Write gate: creator passes via evaluateRead fallthrough when not banned.
      'userBan.findFirst': async () => null,
      'bounty.updateManyAndReturn': async () => [{ amount: 10 }, { amount: 5 }],
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data).to.deep.equal({ count: 2, amount: 15 });
    } finally {
      restorePrisma();
    }
  });

  it('returns 403 when the creator is banned (write gate)', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'test-user-id',
        visibility: 'PUBLIC',
      }),
      'userBan.findFirst': async () => ({ id: 'ban-1' }),
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(403);
      expect(body.error?.code).to.equal('FORBIDDEN');
    } finally {
      restorePrisma();
    }
  });
});
