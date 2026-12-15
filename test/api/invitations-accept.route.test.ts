import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from './helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { POST } from '@/app/api/invitations/accept/route';

const INVITATION_ID = 'cklxy00000000000000000000';

function invitationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: INVITATION_ID,
    email: 'test@example.com',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 60_000),
    thread: { id: 'thread-1', slug: 'my-thread', name: 'My Thread', deletedAt: null },
    ...overrides,
  };
}

function buildRequest() {
  return mockRequest('/api/invitations/accept', {
    method: 'POST',
    body: { invitationId: INVITATION_ID },
  });
}

describe('POST /api/invitations/accept', () => {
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

  it('returns alreadyAccepted for an ACCEPTED invitation past its expiry without expiring it', async () => {
    const updates: unknown[] = [];
    const restorePrisma = installFakePrisma({
      'threadInvitation.findUnique': async () =>
        invitationRow({ status: 'ACCEPTED', expiresAt: new Date(Date.now() - 60_000) }),
      'threadInvitation.updateMany': async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data).to.deep.equal({ threadSlug: 'my-thread', alreadyAccepted: true });
      expect(updates).to.deep.equal([]);
    } finally {
      restorePrisma();
    }
  });

  it('expires a PENDING invitation past its expiry via a conditional PENDING-only write', async () => {
    const updates: unknown[] = [];
    const restorePrisma = installFakePrisma({
      'threadInvitation.findUnique': async () =>
        invitationRow({ status: 'PENDING', expiresAt: new Date(Date.now() - 60_000) }),
      'threadInvitation.updateMany': async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(410);
      expect(body.error?.code).to.equal('EXPIRED');
      expect(updates).to.deep.equal([
        { where: { id: INVITATION_ID, status: 'PENDING' }, data: { status: 'EXPIRED' } },
      ]);
    } finally {
      restorePrisma();
    }
  });

  it('accepts a live PENDING invitation via a conditional PENDING-only write', async () => {
    const updates: unknown[] = [];
    const restorePrisma = installFakePrisma({
      'threadInvitation.findUnique': async () => invitationRow(),
      'threadInvitation.updateMany': async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data).to.deep.equal({ threadSlug: 'my-thread' });
      expect(updates).to.deep.equal([
        {
          where: { id: INVITATION_ID, status: 'PENDING' },
          data: { status: 'ACCEPTED', inviteeId: 'test-user-id' },
        },
      ]);
    } finally {
      restorePrisma();
    }
  });

  it('race loser re-reads and returns alreadyAccepted when a concurrent accept won', async () => {
    let findCalls = 0;
    const restorePrisma = installFakePrisma({
      'threadInvitation.findUnique': async () => {
        findCalls++;
        // First read: PENDING. Re-read after losing the conditional write: ACCEPTED.
        return findCalls === 1
          ? invitationRow()
          : { status: 'ACCEPTED', thread: { slug: 'my-thread', deletedAt: null } };
      },
      'threadInvitation.updateMany': async () => ({ count: 0 }),
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data).to.deep.equal({ threadSlug: 'my-thread', alreadyAccepted: true });
      expect(findCalls).to.equal(2);
    } finally {
      restorePrisma();
    }
  });

  it('reports DECLINED status (410) instead of expiring a declined invitation', async () => {
    const updates: unknown[] = [];
    const restorePrisma = installFakePrisma({
      'threadInvitation.findUnique': async () =>
        invitationRow({ status: 'DECLINED', expiresAt: new Date(Date.now() - 60_000) }),
      'threadInvitation.updateMany': async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
    });

    try {
      const res = await POST(buildRequest());
      const body = await res.json();

      expect(res.status).to.equal(410);
      expect(body.error?.code).to.equal('DECLINED');
      expect(updates).to.deep.equal([]);
    } finally {
      restorePrisma();
    }
  });
});
