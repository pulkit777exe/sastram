import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { resetRateLimiters } from '@/lib/services/rate-limit';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { stubRevalidatePath } from '@/test/support/mock-cache-state';
import { POST } from '@/app/api/threads/fork-external/route';


const PARENT_ID = 'cklxy00000000000000000001';

function buildRequest(body: Record<string, unknown>) {
  return mockRequest('/api/threads/fork-external', {
    method: 'POST',
    body: { url: 'https://example.com/article', title: 'External title', excerpt: 'excerpt text', ...body },
  });
}

function baseFakes(captured: { data: any }) {
  return {
    // Old account (>30min) with an email for invitation lookups.
    'user.findUnique': async () => ({ createdAt: new Date(Date.now() - 60 * 60 * 1000), email: 'test@example.com' }),
    'thread.count': async () => 0,
    'moderationRule.findMany': async () => [],
    'thread.findUnique': async ({ where }: any) => {
      if (where.slug) return null;
      if (where.id === PARENT_ID) return { id: PARENT_ID, visibility: 'PUBLIC', createdBy: 'test-user-id' };
      return null;
    },
    'thread.create': async ({ data }: any) => {
      captured.data = data;
      return { id: 'external-fork-1', slug: data.slug, name: data.name };
    },
    'threadInvitation.findFirst': async () => null,
    'userBan.findFirst': async () => null,
  };
}

describe('POST /api/threads/fork-external', () => {
  let stubs: Mock[] = [];
  let revalidateStub: Mock;

  beforeEach(() => {
    resetRateLimiters();
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
    revalidateStub = stubRevalidatePath();
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
    revalidateStub.mockRestore();
  });

  it('creates the external fork with its initial message atomically (nested create)', async () => {
    const captured: { data: any } = { data: null };
    const restorePrisma = installFakePrisma(baseFakes(captured));
    try {
      const res = await POST(buildRequest({ parentThreadId: PARENT_ID }));
      const body = await res.json();

      expect(res.status).to.equal(200);
      expect(body.data?.id).to.equal('external-fork-1');
      expect(captured.data.forkKind).to.equal('EXTERNAL');
      expect(captured.data.externalSourceUrl).to.equal('https://example.com/article');
      expect(captured.data.messageCount).to.equal(1);
      expect(captured.data.messages.create.content).to.contain('External source: https://example.com/article');
      expect(captured.data.messages.create.senderId).to.equal('test-user-id');
    } finally {
      restorePrisma();
    }
  });

  it('returns 403 when the parent thread is private and unreadable', async () => {
    const captured: { data: any } = { data: null };
    const fakes = baseFakes(captured);
    (fakes as any)['thread.findUnique'] = async ({ where }: any) => {
      if (where.slug) return null;
      if (where.id === PARENT_ID) return { id: PARENT_ID, visibility: 'PRIVATE', createdBy: 'other-user' };
      return null;
    };
    const restorePrisma = installFakePrisma(fakes);
    try {
      const res = await POST(buildRequest({ parentThreadId: PARENT_ID }));
      const body = await res.json();

      expect(res.status).to.equal(403);
      expect(body.error?.code).to.equal('FORBIDDEN');
      expect(captured.data).to.equal(null);
    } finally {
      restorePrisma();
    }
  });

  it('returns 403 when moderation blocks the title', async () => {
    const captured: { data: any } = { data: null };
    const fakes = baseFakes(captured);
    (fakes as any)['moderationRule.findMany'] = async () => [
      { pattern: 'blockedword', action: 'BLOCK', severity: 'HIGH', category: 'test-rule' },
    ];
    const restorePrisma = installFakePrisma(fakes);
    try {
      const res = await POST(buildRequest({ title: 'blockedword title' }));
      const body = await res.json();

      expect(res.status).to.equal(403);
      expect(body.error?.code).to.equal('FORBIDDEN');
      expect(captured.data).to.equal(null);
    } finally {
      restorePrisma();
    }
  });

  it('returns 429 when a new account exceeds the thread write limit', async () => {
    const captured: { data: any } = { data: null };
    const fakes = baseFakes(captured);
    (fakes as any)['user.findUnique'] = async () => ({ createdAt: new Date(), email: 'test@example.com' });
    (fakes as any)['thread.count'] = async () => 2;
    const restorePrisma = installFakePrisma(fakes);
    try {
      const res = await POST(buildRequest({}));
      const body = await res.json();

      expect(res.status).to.equal(429);
      expect(body.error?.code).to.equal('RATE_LIMITED');
      expect(captured.data).to.equal(null);
    } finally {
      restorePrisma();
    }
  });
});
