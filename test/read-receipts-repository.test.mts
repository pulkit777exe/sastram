import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { getThreadUnreadState, upsertThreadReadReceipt } from '@/modules/read-receipts/repository';

type Args = Record<string, unknown>;

interface FakeState {
  executeError: unknown;
  executeCalls: unknown[][];
  receipt: unknown;
  receiptError: unknown;
  marker: unknown;
  firstUnread: unknown;
  unreadCount: number;
  calls: { findUnique: Args[]; messageFindFirst: Args[]; messageCount: Args[] };
}

let state: FakeState;
let restores: Array<() => void>;

function installRaw(): void {
  const orig = prisma.$executeRaw;
  (prisma as unknown as Record<string, unknown>).$executeRaw = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    state.executeCalls.push([strings.join(' '), ...values]);
    if (state.executeError) throw state.executeError;
    return 1;
  };
  restores.push(() => {
    prisma.$executeRaw = orig;
  });
}

describe('modules/read-receipts/repository', () => {
  beforeEach(() => {
    state = {
      executeError: null,
      executeCalls: [],
      receipt: null,
      receiptError: null,
      marker: null,
      firstUnread: null,
      unreadCount: 0,
      calls: { findUnique: [], messageFindFirst: [], messageCount: [] },
    };
    restores = [];
    installRaw();
    restores.push(
      installFakePrisma({
        'readReceipt.findUnique': async (args: Args) => {
          state.calls.findUnique.push(args);
          if (state.receiptError) throw state.receiptError;
          return state.receipt;
        },
        'message.findFirst': async (args: Args) => {
          state.calls.messageFindFirst.push(args);
          return 'orderBy' in args ? state.firstUnread : state.marker;
        },
        'message.count': async (args: Args) => {
          state.calls.messageCount.push(args);
          return state.unreadCount;
        },
      })
    );
  });

  afterEach(() => {
    while (restores.length) restores.pop()!();
  });

  describe('upsertThreadReadReceipt', () => {
    it('inserts with a generated id and null marker by default', async () => {
      await upsertThreadReadReceipt({ threadId: 't1', userId: 'u1' });
      expect(state.executeCalls).toHaveLength(1);
      const [, id, threadId, userId, marker] = state.executeCalls[0] as unknown[];
      expect(typeof id).toBe('string');
      expect((id as string).length).toBeGreaterThan(0);
      expect(threadId).toBe('t1');
      expect(userId).toBe('u1');
      expect(marker).toBeNull();
      expect(String(state.executeCalls[0]![0])).toContain('ON CONFLICT ("threadId", "userId")');
    });

    it('passes an explicit lastReadMessageId through', async () => {
      await upsertThreadReadReceipt({ threadId: 't1', userId: 'u1', lastReadMessageId: 'm9' });
      expect(state.executeCalls[0]).toContain('m9');
    });

    it('swallows write failures (a lost receipt never fails the request)', async () => {
      state.executeError = new Error('db down');
      await expect(upsertThreadReadReceipt({ threadId: 't1', userId: 'u1' })).resolves.toBeUndefined();
    });
  });

  describe('getThreadUnreadState', () => {
    it('counts from the thread start when there is no receipt', async () => {
      state.receipt = null;
      state.unreadCount = 4;
      state.firstUnread = { id: 'm1' };

      const result = await getThreadUnreadState('t1', 'u1');

      expect(state.calls.findUnique[0]).toEqual({
        where: { threadId_userId: { threadId: 't1', userId: 'u1' } },
        select: { lastReadMessageId: true },
      });
      // No marker lookup was needed.
      expect(state.calls.messageFindFirst).toHaveLength(1);
      const where = state.calls.messageCount[0]!.where as Args;
      expect(where).toEqual({ threadId: 't1', deletedAt: null, senderId: { not: 'u1' } });
      expect(where).not.toHaveProperty('OR');
      expect(result).toEqual({ unreadCount: 4, firstUnreadMessageId: 'm1', lastReadMessageId: null });
    });

    it('builds the (createdAt, id) cursor from a resolved marker message', async () => {
      const markerDate = new Date('2026-01-01T00:00:00Z');
      state.receipt = { lastReadMessageId: 'm5' };
      state.marker = { id: 'm5', createdAt: markerDate };
      state.unreadCount = 2;
      state.firstUnread = { id: 'm6' };

      const result = await getThreadUnreadState('t1', 'u1');

      expect(state.calls.messageFindFirst[0]).toEqual({
        where: { id: 'm5', threadId: 't1', deletedAt: null },
        select: { id: true, createdAt: true },
      });
      const where = state.calls.messageCount[0]!.where as Args;
      expect(where.OR).toEqual([
        { createdAt: { gt: markerDate } },
        { createdAt: markerDate, id: { gt: 'm5' } },
      ]);
      expect(result).toEqual({ unreadCount: 2, firstUnreadMessageId: 'm6', lastReadMessageId: 'm5' });
    });

    it('falls back to the raw receipt marker when the marker message is gone', async () => {
      state.receipt = { lastReadMessageId: 'deleted-m' };
      state.marker = null;
      state.unreadCount = 0;
      state.firstUnread = null;

      const result = await getThreadUnreadState('t1', 'u1');

      expect(result).toEqual({ unreadCount: 0, firstUnreadMessageId: null, lastReadMessageId: 'deleted-m' });
      const where = state.calls.messageCount[0]!.where as Args;
      expect(where).not.toHaveProperty('OR');
    });

    it('returns a safe zero state when the receipt lookup fails', async () => {
      state.receiptError = new Error('db down');
      await expect(getThreadUnreadState('t1', 'u1')).resolves.toEqual({
        unreadCount: 0,
        firstUnreadMessageId: null,
        lastReadMessageId: null,
      });
    });
  });
});
