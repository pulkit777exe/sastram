import { describe, it, afterEach, expect, vi, type Mock } from 'vitest';
import { AiCallPath } from '@/lib/services/ai-cost-classification';

// Hoisted delegator slots for the modules guard/spend-cap import. The
// vi.mock factories read these on every call, replacing the old
// require.cache stubbing (which cannot intercept Vitest's ESM graph).
const spendMocks = vi.hoisted(() => ({
  readTodayAiSpend: null as Mock | null,
  enforceAiSpendCap: null as Mock | null,
  consumeSpendCap: null as Mock | null,
  consumeQuota: null as Mock | null,
  getAiSpendDailyLimit: (() => 5) as () => number,
  redisClient: null as unknown,
}));

vi.mock('@/lib/services/ai-spend-cap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/ai-spend-cap')>();
  return {
    ...actual,
    readTodayAiSpend: (...args: unknown[]) => spendMocks.readTodayAiSpend!(...args),
    enforceAiSpendCap: (...args: unknown[]) => spendMocks.enforceAiSpendCap!(...args),
    consumeSpendCap: (...args: unknown[]) => spendMocks.consumeSpendCap!(...args),
    getAiSpendDailyLimit: () => spendMocks.getAiSpendDailyLimit(),
  };
});

vi.mock('@/lib/services/daily-quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/daily-quota')>();
  return {
    ...actual,
    consumeQuota: (...args: unknown[]) => spendMocks.consumeQuota!(...args),
  };
});

vi.mock('@/lib/infrastructure/redis-upstash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/redis-upstash')>();
  return {
    ...actual,
    getUpstashRedis: () => spendMocks.redisClient,
    getSecondsUntilUtcMidnight: () => 3600,
    CHECK_AND_INCRBY_FLOAT_EXPIRE_LUA: 'return 1',
    withRedisTimeout: (promise: Promise<unknown>) => promise,
  };
});

vi.mock('@/lib/infrastructure/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/logger')>();
  return {
    ...actual,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
  };
});

import { checkCronSpendCaps } from '@/lib/ai/guard';
import * as spendCapModule from '@/lib/services/ai-spend-cap';

function resetSpendMocks() {
  spendMocks.readTodayAiSpend = null;
  spendMocks.enforceAiSpendCap = null;
  spendMocks.consumeSpendCap = null;
  spendMocks.consumeQuota = null;
  spendMocks.redisClient = null;
}

describe('checkCronSpendCaps (read-only)', () => {
  afterEach(() => {
    resetSpendMocks();
  });

  function stubSpendCap(readTodayAiSpend: Mock, limit = 5) {
    spendMocks.readTodayAiSpend = readTodayAiSpend;
    spendMocks.enforceAiSpendCap = vi.fn();
    spendMocks.consumeSpendCap = vi.fn();
    spendMocks.consumeQuota = vi.fn();
    spendMocks.getAiSpendDailyLimit = () => limit;
  }

  it('shares one read across every expensive path and never calls the consuming seam', async () => {
    const readStub = vi.fn().mockResolvedValue(5);

    stubSpendCap(readStub);
    const caps = await checkCronSpendCaps([AiCallPath.DAILY_DIGEST, AiCallPath.QUERY_WARMING]);

    expect(caps[AiCallPath.DAILY_DIGEST]).to.deep.equal({ allowed: false, remaining: 0 });
    expect(caps[AiCallPath.QUERY_WARMING]).to.deep.equal({ allowed: false, remaining: 0 });
    expect(readStub).toHaveBeenCalledOnce();
  });

  it('does not read Redis when every path is cheap', async () => {
    const readStub = vi.fn().mockResolvedValue(5);

    stubSpendCap(readStub);
    const caps = await checkCronSpendCaps([AiCallPath.THREAD_DNA]);

    expect(caps[AiCallPath.THREAD_DNA]).to.deep.equal({ allowed: true, remaining: -1 });
    expect(readStub).not.toHaveBeenCalled();
  });

  it('fails open for expensive paths when the read throws outside production', async () => {
    const readStub = vi.fn().mockRejectedValue(new Error('redis down'));

    stubSpendCap(readStub);
    const caps = await checkCronSpendCaps([AiCallPath.DAILY_DIGEST]);

    expect(caps[AiCallPath.DAILY_DIGEST]).to.deep.equal({ allowed: true, remaining: -1 });
  });

  it('fails closed for expensive paths when the read throws in production', async () => {
    const mutableEnv = process.env as Record<string, string | undefined>;
    const savedNodeEnv = mutableEnv.NODE_ENV;
    mutableEnv.NODE_ENV = 'production';

    try {
      stubSpendCap(vi.fn().mockRejectedValue(new Error('redis down')));
      const caps = await checkCronSpendCaps([AiCallPath.DAILY_DIGEST]);

      expect(caps[AiCallPath.DAILY_DIGEST]).to.deep.equal({ allowed: false, remaining: 0 });
    } finally {
      if (savedNodeEnv === undefined) delete mutableEnv.NODE_ENV;
      else mutableEnv.NODE_ENV = savedNodeEnv;
    }
  });
});

describe('checkAiSpendCap (no consumption)', () => {
  afterEach(() => {
    resetSpendMocks();
  });

  function loadSpendCap(spend: number | null): { mod: typeof spendCapModule; getStub: Mock; consumeStub: Mock } {
    const getStub = vi.fn().mockResolvedValue(spend);
    const consumeStub = vi.fn();

    spendMocks.redisClient = { get: getStub, eval: consumeStub };

    return { mod: spendCapModule, getStub, consumeStub };
  }

  it('allows when spend is under the cap and reports remaining without incrementing', async () => {
    const { mod, getStub, consumeStub } = loadSpendCap(1.5);

    const result = await mod.checkAiSpendCap(AiCallPath.DAILY_DIGEST);

    expect(result.allowed).to.equal(true);
    expect(result.remaining).to.be.closeTo(3.5, 1e-9);
    expect(getStub).toHaveBeenCalledOnce();
    expect(consumeStub).not.toHaveBeenCalled();
  });

  it('denies when spend is at the cap without incrementing (fail-closed over-cap verdict)', async () => {
    const { mod, consumeStub } = loadSpendCap(5);

    const result = await mod.checkAiSpendCap(AiCallPath.DAILY_DIGEST);

    expect(result).to.deep.equal({ allowed: false, remaining: 0 });
    expect(consumeStub).not.toHaveBeenCalled();
  });

  it('fails open when Redis is unavailable', async () => {
    spendMocks.redisClient = null;

    const result = await spendCapModule.checkAiSpendCap(AiCallPath.DAILY_DIGEST);

    expect(result).to.deep.equal({ allowed: true, remaining: -1 });
  });

  it('fails closed when Redis is unavailable in production', async () => {
    const mutableEnv = process.env as Record<string, string | undefined>;
    const savedNodeEnv = mutableEnv.NODE_ENV;
    mutableEnv.NODE_ENV = 'production';

    try {
      spendMocks.redisClient = null;

      const result = await spendCapModule.checkAiSpendCap(AiCallPath.DAILY_DIGEST);

      expect(result).to.deep.equal({ allowed: false, remaining: 0 });
    } finally {
      if (savedNodeEnv === undefined) delete mutableEnv.NODE_ENV;
      else mutableEnv.NODE_ENV = savedNodeEnv;
    }
  });

  it('cheap paths are always allowed without touching Redis', async () => {
    const { mod, getStub } = loadSpendCap(5);

    const result = await mod.checkAiSpendCap(AiCallPath.THREAD_DNA);

    expect(result).to.deep.equal({ allowed: true, remaining: -1 });
    expect(getStub).not.toHaveBeenCalled();
  });
});
