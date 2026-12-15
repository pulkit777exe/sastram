import { describe, it, afterEach, expect, vi, type Mock } from 'vitest';
import { AiCallPath } from '@/lib/services/ai-cost-classification';

// Hoisted delegator slots replacing the old require.cache stubbing of
// daily-quota / ai-spend-cap (which cannot intercept Vitest's ESM graph).
const guardMocks = vi.hoisted(() => ({
  consumeQuota: null as Mock | null,
  enforceAiSpendCap: null as Mock | null,
  consumeSpendCap: null as Mock | null,
}));

vi.mock('@/lib/services/daily-quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/daily-quota')>();
  return {
    ...actual,
    consumeQuota: (...args: unknown[]) => guardMocks.consumeQuota!(...args),
  };
});

vi.mock('@/lib/services/ai-spend-cap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/ai-spend-cap')>();
  return {
    ...actual,
    enforceAiSpendCap: (...args: unknown[]) => guardMocks.enforceAiSpendCap!(...args),
    consumeSpendCap: (...args: unknown[]) => guardMocks.consumeSpendCap!(...args),
    getAiSpendDailyLimit: () => 5,
  };
});

import { checkAiGuards, runGuardedAi } from '@/lib/ai/guard';
import { runGuardedWorker } from '@/lib/queue/workers/_shared';

function loadGuard(quotaImpl: unknown, spendImpl: unknown) {
  guardMocks.consumeQuota = quotaImpl as Mock;
  guardMocks.enforceAiSpendCap = spendImpl as Mock;
  return { checkAiGuards, runGuardedAi };
}

function loadShared(spendImpl: unknown) {
  guardMocks.enforceAiSpendCap = spendImpl as Mock;
  guardMocks.consumeSpendCap = (async () => ({ allowed: true, remaining: -1 })) as unknown as Mock;
  return { runGuardedWorker };
}

const allowQuota = async () => ({ allowed: true, remaining: 5 });
const allowSpend = async () => ({ allowed: true, remaining: 1 });

describe('lib/ai/guard + runGuardedWorker', () => {
  afterEach(() => {
    guardMocks.consumeQuota = null;
    guardMocks.enforceAiSpendCap = null;
    guardMocks.consumeSpendCap = null;
  });

  it('quota-deny maps to 429 without consuming spend', async () => {
    const spendStub = vi.fn().mockResolvedValue({ allowed: true, remaining: 1 });
    const { checkAiGuards } = loadGuard(async () => ({ allowed: false, remaining: 0 }), spendStub);

    const result = await checkAiGuards(AiCallPath.AI_REPLY_STREAM, 'user-1', { quota: { kind: 'analysis' } });

    expect(result.ok).to.equal(false);
    if (result.ok !== false) expect.fail('expected guard denial');
    expect(result.rejection.code).to.equal('RATE_LIMITED');
    expect(result.rejection.status).to.equal(429);
    expect(spendStub).not.toHaveBeenCalled();
  });

  it('spend-deny maps to 503', async () => {
    const { checkAiGuards } = loadGuard(allowQuota, async () => ({ allowed: false, remaining: 0 }));

    const result = await checkAiGuards(AiCallPath.THREAD_SUMMARY, 'user-1', { quota: { kind: 'analysis' } });

    expect(result.ok).to.equal(false);
    if (result.ok !== false) expect.fail('expected guard denial');
    expect(result.rejection.code).to.equal('SERVICE_UNAVAILABLE');
    expect(result.rejection.status).to.equal(503);
  });

  it('checks guards in quota → spend → gate order', async () => {
    const quotaStub = vi.fn().mockResolvedValue({ allowed: true, remaining: 5 });
    const spendStub = vi.fn().mockResolvedValue({ allowed: true, remaining: 1 });
    const { checkAiGuards } = loadGuard(quotaStub, spendStub);

    const result = await checkAiGuards(AiCallPath.AI_REPLY_STREAM, 'user-1', { quota: { kind: 'analysis' } });

    expect(result.ok).to.equal(true);
    expect(quotaStub.mock.invocationCallOrder[0]!).to.be.below(spendStub.mock.invocationCallOrder[0]!);
  });

  it('runGuardedAi maps provider quota errors to 429', async () => {
    const { runGuardedAi } = loadGuard(allowQuota, allowSpend);

    const result = await runGuardedAi(AiCallPath.AI_REPLY_STREAM, 'user-1', async () => {
      throw new Error('429 quota exceeded');
    });

    expect(result.ok).to.equal(false);
    if (result.ok !== false) expect.fail('expected guarded rejection');
    expect(result.rejection.code).to.equal('RATE_LIMITED');
    expect(result.rejection.status).to.equal(429);
  });

  it('runGuardedWorker skips spend consumption when alreadyBilled is set', async () => {
    const spendStub = vi.fn().mockResolvedValue({ allowed: false, remaining: 0 });
    const { runGuardedWorker } = loadShared(spendStub);
    const task = vi.fn().mockResolvedValue('done');

    const result = await runGuardedWorker('thread-summary', AiCallPath.THREAD_SUMMARY, 'thread-1', task, {
      alreadyBilled: 'req-123',
    });

    expect(result).to.deep.equal({ ok: true, value: 'done' });
    expect(spendStub).not.toHaveBeenCalled();
    expect(task).toHaveBeenCalledOnce();
  });

  it('runGuardedWorker skips without running the task on spend denial', async () => {
    const spendStub = vi.fn().mockResolvedValue({ allowed: false, remaining: 0 });
    const { runGuardedWorker } = loadShared(spendStub);
    const task = vi.fn().mockResolvedValue('done');

    const result = await runGuardedWorker('thread-summary', AiCallPath.THREAD_SUMMARY, 'thread-1', task);

    expect(result).to.deep.equal({ ok: false, skipped: true });
    expect(task).not.toHaveBeenCalled();
  });
});
