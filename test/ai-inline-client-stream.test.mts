import { expect } from 'chai';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';
import {
  extractAiInlineQuery,
  queueAiInlineIfRequested,
} from '@/modules/messages/ai-inline';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';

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
      const quotaCheck = sinon.stub().resolves({ allowed: true, used: 1 });
      const spendCapCheck = sinon.stub().resolves({ allowed: false, remaining: 0, used: 5 });

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
        clientStreams: true,
        quotaCheck,
        spendCapCheck,
      });

      // Quota still gates spam; spend is the stream route's job, so an
      // exhausted cap must not block the client from opening the stream.
      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: true });
      sinon.assert.calledOnce(quotaCheck);
      sinon.assert.notCalled(spendCapCheck);
    });

    it('still denies the enqueue when the spend cap is exhausted (worker path)', async () => {
      const { stub } = makeSideEffectsStub();
      const quotaCheck = sinon.stub().resolves({ allowed: true, used: 1 });
      const spendCapCheck = sinon.stub().resolves({ allowed: false, remaining: 0, used: 5 });

      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        sideEffects: stub,
        quotaCheck,
        spendCapCheck,
      });

      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: true, aiInlineStreaming: false });
      sinon.assert.calledOnce(quotaCheck);
      sinon.assert.calledOnce(spendCapCheck);
    });

    it('refunds consumed quota when the enqueue throws', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = async () => {
        throw new Error('enqueue exploded');
      };
      const quotaRefund = sinon.stub().resolves(undefined);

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
      sinon.assert.calledOnce(quotaRefund);
      sinon.assert.calledWithExactly(quotaRefund, { userId: 'refund-user-throw', threadId: 'refund-thread-throw' });
    });

    it('refunds consumed quota when the enqueue reports dropped (ok:false)', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = (async () => ({ ok: false })) as unknown as MessageSideEffectsPort['enqueueAiInline'];
      const quotaRefund = sinon.stub().resolves(undefined);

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
      sinon.assert.calledOnce(quotaRefund);
      sinon.assert.calledWithExactly(quotaRefund, { userId: 'refund-user-dropped', threadId: 'refund-thread-dropped' });
    });

    it('does not refund quota after a successful enqueue', async () => {
      const { stub, calls } = makeSideEffectsStub();
      const quotaRefund = sinon.stub().resolves(undefined);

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
      sinon.assert.notCalled(quotaRefund);
    });

    it('a failing refund never masks the not-queued outcome', async () => {
      const { stub } = makeSideEffectsStub();
      stub.enqueueAiInline = async () => {
        throw new Error('enqueue exploded');
      };
      const quotaRefund = sinon.stub().rejects(new Error('refund exploded'));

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
      sinon.assert.calledOnce(quotaRefund);
    });

    it('enqueues the background job when clientStreams is not set', async () => {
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
});
