import { describe, it, afterEach, expect } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { reconcileCounters } from '@/lib/services/counter-reconciliation';

type Row = Record<string, unknown> & { id: string };

/** Cursor-aware-enough paged fake: filters by where.id.gt when present. */
function paged(rows: Row[]) {
  return async (args: { where?: { id?: { gt?: string } } }) => {
    const gt = args.where?.id?.gt;
    return gt ? rows.filter((r) => r.id > gt) : [...rows];
  };
}

describe('counter reconciliation (streaming)', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('reports the same drifts and scanned total as the accumulating loaders', async () => {
    let userScans = 0;
    let followScans = 0;

    restore = installFakePrisma({
      'thread.findMany': paged([
        { id: 't1', messageCount: 2 },
        { id: 't2', messageCount: 0 },
      ]),
      'message.groupBy': async (args: { by: string[] }) =>
        args.by[0] === 'threadId'
          ? [{ threadId: 't1', _count: { _all: 3 } }]
          : [{ parentId: 'm1', _count: { _all: 1 } }],
      'message.findMany': async (args: { where?: { depth?: number } }) => {
        const all = [
          { id: 'm1', likeCount: 4, replyCount: 1, depth: 0 },
          { id: 'm2', likeCount: 0, replyCount: 0, depth: 1 },
        ];
        return args.where?.depth === 0 ? all.filter((m) => m.depth === 0) : all;
      },
      'reaction.groupBy': async () => [],
      'user.findMany': async (args: { where?: { id?: { gt?: string } } }) => {
        userScans++;
        const rows = [
          { id: 'u1', followerCount: 5, followingCount: 0 },
          { id: 'u2', followerCount: 0, followingCount: 1 },
        ];
        const gt = args.where?.id?.gt;
        return gt ? rows.filter((r) => r.id > gt) : rows;
      },
      'userFollow.findMany': async (args: { where?: { id?: { gt?: string } } }) => {
        followScans++;
        const rows = [{ id: 'f1', followerId: 'u2', followingId: 'u1' }];
        const gt = args.where?.id?.gt;
        return gt ? rows.filter((r) => r.id > gt) : rows;
      },
    });

    const { scanned, drifts } = await reconcileCounters();

    // threads 2 + likes 2 + replies 1 + users 2x2 = 9 (users counted per counter, as before)
    expect(scanned).to.equal(9);
    expect(drifts).to.deep.include({
      table: 'threads', rowId: 't1', counterName: 'messageCount', storedValue: 2, actualValue: 3, delta: 1,
    });
    expect(drifts).to.deep.include({
      table: 'messages', rowId: 'm1', counterName: 'likeCount', storedValue: 4, actualValue: 0, delta: -4,
    });
    expect(drifts).to.deep.include({
      table: 'users', rowId: 'u1', counterName: 'followerCount', storedValue: 5, actualValue: 1, delta: -4,
    });
    // m1 replyCount 1 = actual 1; u2 following 1 = actual 1; u1 following 0; u2 follower 0 — no more drifts.
    expect(drifts).to.have.lengthOf(3);
    // Single user pass + single follow walk (old code scanned users twice).
    expect(userScans).to.equal(1);
    expect(followScans).to.equal(1);
  });

  it('reports a clean run when every counter matches', async () => {
    restore = installFakePrisma({
      'thread.findMany': paged([{ id: 't1', messageCount: 1 }]),
      'message.groupBy': async (args: { by: string[] }) =>
        args.by[0] === 'threadId'
          ? [{ threadId: 't1', _count: { _all: 1 } }]
          : [],
      'message.findMany': paged([{ id: 'm1', likeCount: 0, replyCount: 0 }]),
      'reaction.groupBy': async () => [],
      'user.findMany': paged([{ id: 'u1', followerCount: 0, followingCount: 0 }]),
      'userFollow.findMany': paged([]),
    });

    const { scanned, drifts } = await reconcileCounters();

    expect(drifts).to.deep.equal([]);
    expect(scanned).to.equal(1 + 1 + 1 + 2);
  });
});
