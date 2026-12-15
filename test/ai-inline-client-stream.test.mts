import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { extractAiInlineQuery, queueAiInlineIfRequested } from '@/modules/messages/ai-inline';
import { prisma } from '@/lib/infrastructure/prisma';
import { infraMessageSideEffects } from '@/modules/messages/infra-effects';

describe('@sai inline reply — client-streaming delivery', () => {
  describe('extractAiInlineQuery', () => {
    it('extracts the query after @sai', () => {
      expect(extractAiInlineQuery('@sai what is the plan?')).to.equal('what is the plan?');
    });

    it('is case-insensitive', () => {
      expect(extractAiInlineQuery('Hey @SAI summarize this thread')).to.equal('summarize this thread');
    });

    it('returns null when there is no query after @sai', () => {
      expect(extractAiInlineQuery('thanks @sai')).to.equal(null);
      expect(extractAiInlineQuery('@sai   ')).to.equal(null);
    });

    it('returns null when @sai is not mentioned', () => {
      expect(extractAiInlineQuery('regular message')).to.equal(null);
    });
  });

  // Primary atomic design: background @sai replies are queued by the
  // moderation processor tx and billed by the worker — this helper is now
  // the client-streaming quota gate only (see message-moderation-gate and
  // ai-inline-worker-quota tests for the background path).
  describe('queueAiInlineIfRequested (streaming gate)', () => {
    it('does nothing when the content has no @sai query', async () => {
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
      const result = await queueAiInlineIfRequested({
        content: 'a plain message',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        clientStreams: true,
        quotaCheck,
      });
      expect(result).to.deep.equal({
        aiInlineQueued: false,
        aiInlineLimited: false,
        aiInlineStreaming: false,
      });
      expect(quotaCheck).not.toHaveBeenCalled();
    });

    it('does not bill quota at post time for background (non-streaming) requests', async () => {
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        quotaCheck,
      });
      // Background enqueue+billing moved to processor tx + worker; post-time
      // helper must not consume quota, spend, or report queued/streaming.
      expect(result).to.deep.equal({
        aiInlineQueued: false,
        aiInlineLimited: false,
        aiInlineStreaming: false,
      });
      expect(quotaCheck).not.toHaveBeenCalled();
    });

    it('reports streaming when clientStreams is set and quota allows', async () => {
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
      const userId = randomUUID();
      const threadId = randomUUID();
      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId,
        threadId,
        messageId: randomUUID(),
        clientStreams: true,
        quotaCheck,
      });
      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: true });
      expect(quotaCheck).toHaveBeenCalledOnce();
      expect(quotaCheck).toHaveBeenCalledWith({ userId, threadId });
    });

    it('reports limited (no streaming) when clientStreams quota is denied', async () => {
      const quotaCheck = vi.fn().mockResolvedValue({ allowed: false, used: 3 });
      const result = await queueAiInlineIfRequested({
        content: '@sai what changed?',
        userId: randomUUID(),
        threadId: randomUUID(),
        messageId: randomUUID(),
        clientStreams: true,
        quotaCheck,
      });
      expect(result).to.deep.equal({ aiInlineQueued: false, aiInlineLimited: true, aiInlineStreaming: false });
      expect(quotaCheck).toHaveBeenCalledOnce();
    });
  });

  describe('infra adapter — enqueueAiInline port', () => {
    it('is a no-op (background row is written by the processor tx, not this port)', async () => {
      const prismaRecord = prisma as unknown as Record<string, unknown>;
      const origTransaction = prismaRecord.$transaction;
      let transactionCalls = 0;
      prismaRecord.$transaction = async () => {
        transactionCalls += 1;
        throw new Error('$transaction must not run from the no-op port');
      };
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
      expect(transactionCalls).to.equal(0);
    });
  });
});
