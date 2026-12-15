import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { stubAuth, stubHeaders, restoreStubs } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { stubRevalidatePath } from '@/test/support/mock-cache-state';


const THREAD_ID = 'cklxy00000000000000000000';
import { subscribeToThreadAction as subscribeToThreadActionImpl } from '@/modules/newsletter/actions';

const subscribeToThreadAction = subscribeToThreadActionImpl as (
  args: { threadId: string; slug: string }
) => Promise<{ ok: boolean; errorCode: string | null }>;

describe('subscribeToThreadAction authorization', () => {
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let revalidateStub: Mock;
  let restorePrisma: (() => void) | null = null;
  let upsertCalls: number;

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    revalidateStub = stubRevalidatePath();
    upsertCalls = 0;
  });

  afterEach(() => {
    restoreStubs(...sessionStubs);
    headersStub.mockRestore();
    revalidateStub.mockRestore();
    restorePrisma?.();
  });

  function installThread(visibility: 'PUBLIC' | 'PRIVATE') {
    restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'another-user',
        visibility,
      }),
      'threadInvitation.findFirst': async () => null,
      'userBan.findFirst': async () => null,
      'user.findUnique': async () => ({
        email: 'test@example.com',
        role: 'USER',
      }),
      'threadSubscription.upsert': async () => {
        upsertCalls += 1;
        return { id: 'subscription-id' };
      },
    });
  }

  it('rejects a subscription to a private thread the user cannot read', async () => {
    installThread('PRIVATE');

    const result = await subscribeToThreadAction({ threadId: THREAD_ID, slug: 'private-thread' });

    expect(result.ok).to.equal(false);
    expect(result.errorCode).to.equal('FORBIDDEN');
    expect(upsertCalls).to.equal(0);
  });

  it('allows a subscription to a public thread', async () => {
    installThread('PUBLIC');

    const result = await subscribeToThreadAction({ threadId: THREAD_ID, slug: 'public-thread' });

    expect(result.ok).to.equal(true);
    expect(result.errorCode).to.equal(null);
    expect(upsertCalls).to.equal(1);
  });
});
