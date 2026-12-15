import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { stubAuth, stubHeaders, restoreStubs } from '@/test/api/helpers';
import { prisma } from '@/lib/infrastructure/prisma';
import { createFakeReactionStore } from '@/modules/reactions/store';
import { createFakeReactionSideEffects } from '@/modules/reactions/effects';

// Static import is safe under Vitest: the global auth mock reads its
// mutable session lazily on every call, so stubAuth() in beforeEach takes
// effect without reloading this module (the old lazy-require workaround
// for require.cache stubAuth is no longer needed).
import { toggleReactionCore } from '@/modules/reactions/actions';

describe('toggleReactionCore (DB-free via ReactionStore fake)', () => {
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let origThreadFindUnique: typeof prisma.thread.findUnique;
  let origUserBanFindFirst: typeof prisma.userBan.findFirst;

  const store = () => createFakeReactionStore({ messageThreads: { 'msg-1': 'thread-1' } });
  const effects = () => createFakeReactionSideEffects();

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    origThreadFindUnique = prisma.thread.findUnique;
    (prisma.thread as unknown as Record<string, unknown>).findUnique = (async () => ({
      id: 'thread-1',
      createdBy: 'someone-else',
      visibility: 'PUBLIC',
    })) as unknown as typeof prisma.thread.findUnique;
    origUserBanFindFirst = prisma.userBan.findFirst;
    // Write gate checks bans even for PUBLIC threads.
    (prisma.userBan as unknown as Record<string, unknown>).findFirst = (async () => null) as unknown as typeof prisma.userBan.findFirst;
  });

  afterEach(() => {
    restoreStubs(...sessionStubs);
    headersStub.mockRestore();
    (prisma.thread as unknown as Record<string, unknown>).findUnique = origThreadFindUnique;
    (prisma.userBan as unknown as Record<string, unknown>).findFirst = origUserBanFindFirst;
  });

  it('toggles on then off with reconciled counts', async () => {
    const deps = { store: store(), sideEffects: effects() };
    const on = await toggleReactionCore({ messageId: 'msg-1', emoji: '👍' }, deps);
    expect(on.error).to.be.null;
    expect(on.data).to.deep.equal({ hasReacted: true, likeCount: 1 });

    const off = await toggleReactionCore({ messageId: 'msg-1', emoji: '👍' }, deps);
    expect(off.error).to.be.null;
    expect(off.data).to.deep.equal({ hasReacted: false, likeCount: 0 });
  });

  it('returns NOT_FOUND for a soft-deleted message and writes no reaction', async () => {
    const deletedStore = createFakeReactionStore({
      messageThreads: { 'msg-deleted': 'thread-1' },
      deletedMessageIds: ['msg-deleted'],
    });
    const res = await toggleReactionCore({ messageId: 'msg-deleted', emoji: '👍' }, { store: deletedStore, sideEffects: effects() });
    expect(res.errorCode).to.equal('NOT_FOUND');
    expect(deletedStore.reactions).to.deep.equal([]);
  });

  it('returns NOT_FOUND for an unknown message', async () => {
    const res = await toggleReactionCore({ messageId: 'missing', emoji: '👍' }, { store: store(), sideEffects: effects() });
    expect(res.errorCode).to.equal('NOT_FOUND');
  });
});
