import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { AI_REPLY_LIMIT_CONTENT } from '@/modules/ai-reply/failure';

// Hoisted delegators (repo pattern): vi.mock factories read these on every
// call so each test installs fresh billing/service seams.
const billingMocks = vi.hoisted(() => ({
  consumeQuota: null as Mock | null,
  refundDailyQuota: null as Mock | null,
  enforceAiSpendCap: null as Mock | null,
}));

vi.mock('@/lib/services/daily-quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/daily-quota')>();
  return {
    ...actual,
    consumeQuota: (...args: unknown[]) => billingMocks.consumeQuota!(...args),
    refundDailyQuota: (...args: unknown[]) => billingMocks.refundDailyQuota!(...args),
  };
});

vi.mock('@/lib/services/ai-spend-cap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/ai-spend-cap')>();
  return {
    ...actual,
    enforceAiSpendCap: (...args: unknown[]) => billingMocks.enforceAiSpendCap!(...args),
  };
});

const serviceMocks = vi.hoisted(() => ({
  fetchThreadContext: null as Mock | null,
  getOrCreateAiUser: null as Mock | null,
  createAiReplyMessageTx: null as Mock | null,
  streamAiReplyToMessage: null as Mock | null,
}));

vi.mock('@/modules/ai-reply/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/ai-reply/service')>();
  return {
    ...actual,
    fetchThreadContext: (...args: unknown[]) => serviceMocks.fetchThreadContext!(...args),
    getOrCreateAiUser: (...args: unknown[]) => serviceMocks.getOrCreateAiUser!(...args),
    createAiReplyMessageTx: (...args: unknown[]) => serviceMocks.createAiReplyMessageTx!(...args),
    streamAiReplyToMessage: (...args: unknown[]) => serviceMocks.streamAiReplyToMessage!(...args),
  };
});

import { handleAIInlineJob } from '@/lib/queue/workers/ai-inline.worker';

const JOB = { messageId: 'msg-1', threadId: 'thread-1', query: 'what changed?', userId: 'user-1' };

interface Fakes {
  updates: Array<{ where: { id: string }; data: { content: string } }>;
}

describe('handleAIInlineJob — worker billing (primary atomic design)', () => {
  let restorePrisma: (() => void) | null = null;
  let fakes: Fakes;

  function installFakes(opts: {
    existing?: { id: string } | null;
    deleted?: boolean;
    quotaAllowed?: boolean;
    spendAllowed?: boolean;
  } = {}): Fakes {
    restorePrisma?.();
    restorePrisma = null;
    const updates: Fakes['updates'] = [];
    billingMocks.consumeQuota = vi
      .fn()
      .mockResolvedValue({ allowed: opts.quotaAllowed ?? true, remaining: (opts.quotaAllowed ?? true) ? 2 : 0 });
    billingMocks.refundDailyQuota = vi.fn().mockResolvedValue(undefined);
    billingMocks.enforceAiSpendCap = vi
      .fn()
      .mockResolvedValue({ allowed: opts.spendAllowed ?? true, remaining: (opts.spendAllowed ?? true) ? 4 : 0, used: 1 });

    serviceMocks.fetchThreadContext = vi.fn().mockResolvedValue('ctx');
    serviceMocks.getOrCreateAiUser = vi.fn().mockResolvedValue({ id: 'ai-user-1' });
    serviceMocks.createAiReplyMessageTx = vi.fn().mockResolvedValue({ id: 'ai-msg-new', depth: 1 });
    serviceMocks.streamAiReplyToMessage = vi.fn().mockResolvedValue({ content: 'answer', truncated: false, isFallback: false });

    restorePrisma = installFakePrisma({
      'message.findUnique': async () => ({
        id: 'msg-1',
        depth: 0,
        threadId: 'thread-1',
        deletedAt: opts.deleted ? new Date() : null,
      }),
      'message.findFirst': async () => opts.existing ?? null,
      'message.update': async (args: unknown) => {
        updates.push(args as Fakes['updates'][number]);
        return {};
      },
    });
    return { updates };
  }

  beforeEach(() => {
    fakes = installFakes();
  });

  afterEach(() => {
    restorePrisma?.();
    restorePrisma = null;
    billingMocks.consumeQuota = null;
    billingMocks.refundDailyQuota = null;
    billingMocks.enforceAiSpendCap = null;
    serviceMocks.fetchThreadContext = null;
    serviceMocks.getOrCreateAiUser = null;
    serviceMocks.createAiReplyMessageTx = null;
    serviceMocks.streamAiReplyToMessage = null;
  });

  it('unstamped job consumes inline quota before spend, then generates', async () => {
    const result = await handleAIInlineJob(JOB);

    expect(result).to.deep.equal({ queued: true, handled: true, aiMessageId: 'ai-msg-new' });
    expect(billingMocks.consumeQuota).toHaveBeenCalledOnce();
    expect(billingMocks.consumeQuota).toHaveBeenCalledWith('inline', { userId: 'user-1', threadId: 'thread-1' });
    expect(billingMocks.enforceAiSpendCap).toHaveBeenCalled();
    const quotaOrder = billingMocks.consumeQuota!.mock.invocationCallOrder[0] as number;
    const spendOrder = billingMocks.enforceAiSpendCap!.mock.invocationCallOrder[0] as number;
    expect(quotaOrder < spendOrder).to.equal(true);
    expect(serviceMocks.streamAiReplyToMessage).toHaveBeenCalledWith(
      expect.objectContaining({ aiMessageId: 'ai-msg-new', query: 'what changed?' })
    );
    expect(billingMocks.refundDailyQuota).not.toHaveBeenCalled();
  });

  it('quota denied persists the limit reply and never calls the provider or spend', async () => {
    fakes = installFakes({ quotaAllowed: false });

    const result = await handleAIInlineJob(JOB);

    expect(result).to.deep.equal({ queued: true, handled: true, aiMessageId: 'ai-msg-new', limited: true });
    expect(serviceMocks.createAiReplyMessageTx).toHaveBeenCalledOnce();
    expect(fakes.updates).to.have.length(1);
    expect(fakes.updates[0]?.where.id).to.equal('ai-msg-new');
    expect(fakes.updates[0]?.data.content).to.equal(AI_REPLY_LIMIT_CONTENT);
    expect(serviceMocks.streamAiReplyToMessage).not.toHaveBeenCalled();
    expect(billingMocks.enforceAiSpendCap).not.toHaveBeenCalled();
  });

  it('alreadyBilled (legacy) job skips quota and spend', async () => {
    const result = await handleAIInlineJob({ ...JOB, alreadyBilled: 'stamp-1' });

    expect(result).to.deep.equal({ queued: true, handled: true, aiMessageId: 'ai-msg-new' });
    expect(billingMocks.consumeQuota).not.toHaveBeenCalled();
    expect(billingMocks.enforceAiSpendCap).not.toHaveBeenCalled();
    expect(serviceMocks.streamAiReplyToMessage).toHaveBeenCalledOnce();
  });

  it('existing reply (redelivery) skips quota and spend, re-streams into it', async () => {
    fakes = installFakes({ existing: { id: 'ai-msg-existing' } });

    const result = await handleAIInlineJob(JOB);

    expect(result).to.deep.equal({ queued: true, handled: true, aiMessageId: 'ai-msg-existing' });
    expect(billingMocks.consumeQuota).not.toHaveBeenCalled();
    expect(billingMocks.enforceAiSpendCap).not.toHaveBeenCalled();
    expect(serviceMocks.createAiReplyMessageTx).not.toHaveBeenCalled();
    expect(serviceMocks.streamAiReplyToMessage).toHaveBeenCalledWith(
      expect.objectContaining({ aiMessageId: 'ai-msg-existing' })
    );
  });

  it('spend denial after quota consume refunds quota and skips generation', async () => {
    fakes = installFakes({ spendAllowed: false });

    const result = await handleAIInlineJob(JOB);

    expect(result).to.deep.equal({ queued: false, handled: false, skipped: true });
    expect(billingMocks.consumeQuota).toHaveBeenCalledOnce();
    expect(billingMocks.refundDailyQuota).toHaveBeenCalledOnce();
    expect(billingMocks.refundDailyQuota).toHaveBeenCalledWith('inline', { userId: 'user-1', threadId: 'thread-1' });
    expect(serviceMocks.streamAiReplyToMessage).not.toHaveBeenCalled();
    expect(fakes.updates).to.have.length(0);
  });

  it('deleted parent is a terminal skip with no billing', async () => {
    fakes = installFakes({ deleted: true });

    const result = await handleAIInlineJob(JOB);

    expect(result).to.deep.equal({ queued: false, handled: false, skipped: true, error: 'Parent message deleted' });
    expect(billingMocks.consumeQuota).not.toHaveBeenCalled();
    expect(billingMocks.enforceAiSpendCap).not.toHaveBeenCalled();
    expect(serviceMocks.streamAiReplyToMessage).not.toHaveBeenCalled();
  });
});
