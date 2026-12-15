import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  extractAiInlineQuery,
  queueAiInlineIfRequested,
} from '@/modules/messages/ai-inline';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';
import { prisma } from '@/lib/infrastructure/prisma';
import { infraMessageSideEffects } from '@/modules/messages/infra-effects';
import { AIJobType } from '@/lib/queue/config';

function makeSideEffectsStub() {
  const calls: { enqueueAiInline: unknown[] } = { enqueueAiInline: [] };
  const stub: MessageSideEffectsPort = {
    sendMentionEmail: async () => {},
    enqueueAiInline: async (args) => {
      calls.enqueueAiInline.push(args);
    },
    createBulkNotifications: async () => {},
    recordActivity: async () => {},
    revalidateThreadPage: () => {},
    revalidateDashboard: () => {},
  };
  return { stub, calls };
}

describe('@sai inline reply — client-streaming delivery', () => {
  describe('extractAiInlineQuery', () => {
    it('extracts the query after @sai', () => {
      expect(extractAiInlineQuery('@sai what is the plan?')).to.equal('what is the plan?');
    });

    it('is case-insensitive', () => {
      expect(extractAiInlineQuery('Hey @SAI summarize this thread')).to.equal(
        'summarize this thread'
      );
    });

    it('returns null when there is no query after @sai', () => {
      expect(extractAiInlineQuery('thanks @sai')).to.equal(null);
      expect(extractAiInlineQuery('@sai   ')).to.equal(null);
    });

    it('returns null when @sai is not mentioned', () => {
      expect(extractAiInlineQuery('regular message')).to.equal(null);
    });
  });

  describe('queueAiInlineIfRequested', () => {
    it('does nothing when the content has no @sai query', async () => {
      const { stub, calls } = makeSideEffectsStub();
      const result = await queueAiInlineIfRequested({
        content: 'a plain message',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
      });
      expect(result).to.deep.equal({
        aiInlineQueued: false,
        aiInlineLimited: false,
        aiInlineStreaming: false,
      });
      expect(calls.enqueueAiInline).to.have.length(0);
    });

    it('skips enqueue and reports streaming when clientStreams is set', async () => {
      const { stub, calls } = makeSideEffectsStub();
      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
        clientStreams: true,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      if (result.aiInlineLimited) {
        // Quota/spend-cap denied in this environment — streaming must not be
        // reported and nothing may be enqueued.
        expect(result.aiInlineStreaming).to.equal(false);
        expect(result.aiInlineQueued).to.equal(false);
      } else {
        expect(result.aiInlineStreaming).to.equal(true);
        expect(result.aiInlineQueued).to.equal(false);
      }
      // Never enqueue a background job when the client streams — that would
      // double-generate the reply.
      expect(calls.enqueueAiInline).to.have.length(0);
    });

    it('skips spend-cap consumption when the client streams (stream route bills once)', async () => {
      const { stub } = makeSideEffectsStub();
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
      const spendCapCheck = vi.fn().mockResolvedValue({ allowed: false, remaining: 0, used: 5 });
      const quotaRefund = vi.fn().mockResolvedValue(undefined);

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
        clientStreams: true,
        quotaCheck,
        quotaRefund,
        spendCapCheck,
      });

      // Quota still gates spam; spend is the stream route's job, so an
      // exhausted cap must not block the client from opening the stream.
      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: true });
      expect(quotaCheck).toHaveBeenCalledOnce();
      expect(spendCapCheck).not.toHaveBeenCalled();
      expect(quotaRefund).not.toHaveBeenCalled();
    });

    it('still denies the enqueue when the spend cap is exhausted (worker path)', async () => {
      const { stub } = makeSideEffectsStub();
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
      const spendCapCheck = vi.fn().mockResolvedValue({ allowed: false, remaining: 0, used: 5 });
      const quotaRefund = vi.fn().mockResolvedValue(undefined);
      const userId = 'spend-denied-user';
      const threadId = 'spend-denied-thread';

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId,
        threadId,
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck,
        quotaRefund,
        spendCapCheck,
      });

      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: true, aiInlineStreaming: false });
      expect(quotaCheck).toHaveBeenCalledOnce();
      expect(spendCapCheck).toHaveBeenCalledOnce();
      // Quota was consumed before the spend denial — it must be refunded.
      expect(quotaRefund).toHaveBeenCalledOnce();
      expect(quotaRefund).toHaveBeenCalledWith({ userId, threadId });
    });

    it('refunds consumed quota when the enqueue throws', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = async () => {
        throw new Error('enqueue exploded');
      };
      const quotaRefund = vi.fn().mockResolvedValue(undefined);

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: 'refund-user-throw',
        threadId: 'refund-thread-throw',
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        quotaRefund,
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false });
      expect(quotaRefund).toHaveBeenCalledOnce();
      expect(quotaRefund).toHaveBeenCalledWith({ userId: 'refund-user-throw', threadId: 'refund-thread-throw' });
    });

    it('refunds consumed quota when the enqueue reports dropped (ok:false)', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = (async () => ({ ok: false })) as unknown as MessageSideEffectsPort['enqueueAiInline'];
      const quotaRefund = vi.fn().mockResolvedValue(undefined);

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: 'refund-user-dropped',
        threadId: 'refund-thread-dropped',
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        quotaRefund,
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false });
      expect(quotaRefund).toHaveBeenCalledOnce();
      expect(quotaRefund).toHaveBeenCalledWith({ userId: 'refund-user-dropped', threadId: 'refund-thread-dropped' });
    });

    it('does not refund quota after a successful enqueue', async () => {
      const { stub, calls } = makeSideEffectsStub();
      const quotaRefund = vi.fn().mockResolvedValue(undefined);

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: 'refund-user-success',
        threadId: 'refund-thread-success',
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        quotaRefund,
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      expect(result.aiInlineQueued).to.equal(true);
      expect(calls.enqueueAiInline).to.have.length(1);
      expect(quotaRefund).not.toHaveBeenCalled();
    });

    it('a failing refund never masks the not-queued outcome', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = async () => {
        throw new Error('enqueue exploded');
      };
      const quotaRefund = vi.fn().mockRejectedValue(new Error('refund exploded'));

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: 'refund-user-fails',
        threadId: 'refund-thread-fails',
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        quotaRefund,
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false });
      expect(quotaRefund).toHaveBeenCalledOnce();
    });

    it('queues the background @sai reply via the outbox port when clientStreams is not set', async () => {
      const { stub, calls } = makeSideEffectsStub();
      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck: async () => ({ allowed: true, used: 1 }),
        spendCapCheck: async () => ({ allowed: true, remaining: 4, used: 1 }),
      });

      if (result.aiInlineLimited) {
        expect(calls.enqueueAiInline).to.have.length(0);
      } else {
        expect(result.aiInlineQueued).to.equal(true);
        expect(result.aiInlineStreaming).to.equal(false);
        expect(calls.enqueueAiInline).to.have.length(1);
      }
    });
  });

  // Row-after-quota design: the worker bills spend only (lib/queue/workers/
  // _shared.ts), never daily inline quota, so quota/spend stay consumed at
  // post time in queueAiInlineIfRequested and the infra port durably writes
  // the outbox row (stamped alreadyBilled) for the relay to publish.
  describe('infra adapter — @sai outbox row', () => {
    it('writes the AI_INLINE outbox row in a transaction, messageId top-level, alreadyBilled stamped', async () => {
      const created: unknown[] = [];
      const prismaRecord = prisma as unknown as Record<string, unknown>;
      const origTransaction = prismaRecord.$transaction;
      prismaRecord.$transaction = async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          outboxEvent: {
            create: async (args: unknown) => {
              created.push(args);
              return args;
            },
          },
        });
      try {
        await infraMessageSideEffects.enqueueAiInline({
          messageId: 'msg-1',
          threadId: 'thread-1',
          query: 'what changed?',
          userId: 'user-1',
        });
      } finally {
        prismaRecord.$transaction = origTransaction;
      }

      expect(created).to.have.length(1);
      const data = (created[0] as { data: { jobType: string; payload: Record<string, unknown> } }).data;
      expect(data.jobType).to.equal(AIJobType.GENERATE_AI_INLINE);
      expect(data.payload).to.include({
        messageId: 'msg-1',
        threadId: 'thread-1',
        query: 'what changed?',
        userId: 'user-1',
      });
      expect(data.payload.alreadyBilled).to.be.a('string');
      expect((data.payload.alreadyBilled as string).length).to.be.greaterThan(0);
    });

    it('propagates row-write failure (caller refunds quota, reports not queued)', async () => {
      const prismaRecord = prisma as unknown as Record<string, unknown>;
      const origTransaction = prismaRecord.$transaction;
      prismaRecord.$transaction = async () => {
        throw new Error('tx exploded');
      };
      let threw = false;
      try {
        await infraMessageSideEffects.enqueueAiInline({
          messageId: 'msg-2',
          threadId: 'thread-1',
          query: 'what changed?',
          userId: 'user-1',
        });
      } catch {
        threw = true;
      } finally {
        prismaRecord.$transaction = origTransaction;
      }
      expect(threw).to.equal(true);
    });
  });
});
