import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';

type DailyQuotaModule = typeof import('@/lib/services/daily-quota');

// Same require.cache stubbing pattern as test/queue-enqueue.test.ts and
// test/cron-spend-caps.test.ts: swap the redis-upstash + logger modules for
// fakes, then load daily-quota fresh so it binds to the fake Redis.
const redisModulePath = require.resolve('@/lib/infrastructure/redis-upstash');
const loggerModulePath = require.resolve('@/lib/infrastructure/logger');
const quotaModulePath = require.resolve('@/lib/services/daily-quota');

function stubModule(path: string, exports: Record<string, unknown>) {
  require.cache[path] = {
    id: path,
    filename: path,
    loaded: true,
    exports,
  } as NodeModule;
}

// Minimal stateful fake Redis: eval emulates the two quota Lua scripts by
// shape. The consume script (CHECK_AND_INCR_EXPIRE_LUA, stubbed below as a
// placeholder string) takes [limit, ttl]; the refund script defined inside
// daily-quota contains DECRBY and takes [amount]. TTLs are recorded on
// consume and never touched by refund, mirroring DECRBY TTL preservation.
class FakeRedis {
  readonly store = new Map<string, number>();
  readonly ttls = new Map<string, number>();
  failRefund = false;

  async eval(script: string, keys: string[], args: Array<number | string>): Promise<number> {
    const key = keys[0] as string;
    if (script.includes('DECRBY')) {
      if (this.failRefund) throw new Error('redis down');
      const amount = Number(args[0]);
      const current = this.store.get(key) ?? 0;
      if (current <= 0) return 0;
      const next = Math.max(0, current - amount);
      this.store.set(key, next);
      return next;
    }
    const limit = Number(args[0]);
    const ttl = Number(args[1]);
    const current = this.store.get(key) ?? 0;
    if (current >= limit) return -1;
    const next = current + 1;
    this.store.set(key, next);
    this.ttls.set(key, ttl);
    return next;
  }
}

function loadQuota(fake: FakeRedis): DailyQuotaModule {
  stubModule(loggerModulePath, {
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
  });
  stubModule(redisModulePath, {
    getUpstashRedis: () => fake,
    getSecondsUntilUtcMidnight: () => 3600,
    CHECK_AND_INCR_EXPIRE_LUA: 'check-and-incr-placeholder',
    withRedisTimeout: (promise: Promise<unknown>) => promise,
  });
  delete require.cache[quotaModulePath];
  return require(quotaModulePath) as DailyQuotaModule;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

describe('refundDailyQuota (fake redis)', () => {
  afterEach(() => {
    delete require.cache[quotaModulePath];
    delete require.cache[redisModulePath];
    delete require.cache[loggerModulePath];
  });

  it('consume then refund brings the inline count back down', async () => {
    const fake = new FakeRedis();
    const { consumeQuota, refundDailyQuota } = loadQuota(fake);
    const params = { userId: 'refund-user-1', threadId: 'refund-thread-1' };
    const key = `ai_inline:refund-user-1:refund-thread-1:${today()}`;

    const first = await consumeQuota('inline', params);
    expect(first).to.deep.equal({ allowed: true, remaining: 2 });
    const second = await consumeQuota('inline', params);
    expect(second).to.deep.equal({ allowed: true, remaining: 1 });
    expect(fake.store.get(key)).to.equal(2);

    await refundDailyQuota('inline', params);

    expect(fake.store.get(key)).to.equal(1);
    // The key's TTL survives the refund (DECRBY preserves TTL in real Redis).
    expect(fake.ttls.get(key)).to.equal(3600);
  });

  it('refund at zero stays zero and does not create a negative offset', async () => {
    const fake = new FakeRedis();
    const { consumeQuota, refundDailyQuota } = loadQuota(fake);
    const params = { userId: 'refund-user-2', threadId: 'refund-thread-2' };
    const key = `ai_inline:refund-user-2:refund-thread-2:${today()}`;

    await refundDailyQuota('inline', params);
    expect(fake.store.get(key) ?? 0).to.equal(0);

    const after = await consumeQuota('inline', params);
    expect(after).to.deep.equal({ allowed: true, remaining: 2 });
    expect(fake.store.get(key)).to.equal(1);
  });

  it('floors at zero when amount exceeds the count', async () => {
    const fake = new FakeRedis();
    const { consumeQuota, refundDailyQuota } = loadQuota(fake);
    const params = { userId: 'refund-user-3', threadId: 'refund-thread-3' };
    const key = `ai_inline:refund-user-3:refund-thread-3:${today()}`;

    await consumeQuota('inline', params);
    await refundDailyQuota('inline', params, 5);

    expect(fake.store.get(key)).to.equal(0);
    expect(fake.ttls.get(key)).to.equal(3600);
  });

  it('supports the string-params form used by non-thread quotas', async () => {
    const fake = new FakeRedis();
    const { consumeQuota, refundDailyQuota } = loadQuota(fake);
    const key = `ai_search:refund-user-4:${today()}`;

    await consumeQuota('search', 'refund-user-4');
    expect(fake.store.get(key)).to.equal(1);

    await refundDailyQuota('search', 'refund-user-4');

    expect(fake.store.get(key)).to.equal(0);
  });

  it('never throws when Redis fails during the refund (best-effort)', async () => {
    const fake = new FakeRedis();
    fake.failRefund = true;
    const { consumeQuota, refundDailyQuota } = loadQuota(fake);
    const params = { userId: 'refund-user-5', threadId: 'refund-thread-5' };

    await consumeQuota('inline', params);
    await refundDailyQuota('inline', params);
  });
});
