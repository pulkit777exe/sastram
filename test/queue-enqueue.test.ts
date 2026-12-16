import { describe, it, beforeEach, expect, vi, type Mock } from 'vitest';

type QueueModule = typeof import('@/lib/services/queue');

// Hoisted mutable slots: the vi.mock factories below delegate to these on
// every call, so per-test changes (dailyCount, publish stub) take effect
// without reloading the queue module.
const queueMocks = vi.hoisted(() => ({
  dailyCount: 10,
  publishImpl: ((_args: unknown[]) => Promise.resolve({ messageId: 'msg-1' })) as (
    ...args: unknown[]
  ) => Promise<unknown>,
  env: {
    QSTASH_DEV: false,
    QSTASH_TOKEN: 'test-token',
    QSTASH_URL: 'https://qstash.example.com',
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  },
}));

vi.mock('@/lib/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config/env')>();
  return { ...actual, env: queueMocks.env };
});

vi.mock('@/lib/infrastructure/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/logger')>();
  return {
    ...actual,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
  };
});

vi.mock('@/lib/infrastructure/redis-upstash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/redis-upstash')>();
  return {
    ...actual,
    getUpstashRedis: () => ({ eval: async () => queueMocks.dailyCount }),
    ATOMIC_INCR_EXPIRE_LUA: 'return 1',
    getSecondsUntilUtcMidnight: () => 3600,
    withRedisTimeout: (promise: Promise<unknown>) => promise,
  };
});

vi.mock('@upstash/qstash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@upstash/qstash')>();
  return {
    ...actual,
    Client: class {
      publishJSON(...args: unknown[]) {
        return queueMocks.publishImpl(...args);
      }
    },
  };
});

describe('lib/services/queue enqueue result', () => {
  let publishStub: Mock;

  beforeEach(() => {
    publishStub = vi.fn().mockResolvedValue({ messageId: 'msg-1' });
    queueMocks.publishImpl = publishStub as unknown as typeof queueMocks.publishImpl;
  });

  async function loadQueue(dailyCount: number): Promise<QueueModule> {
    queueMocks.dailyCount = dailyCount;
    return import('@/lib/services/queue');
  }

  it('returns published and calls QStash for a non-critical job under the cap', async () => {
    const { enqueueJob } = await loadQueue(10);

    const result = await enqueueJob('generate-thread-dna', { threadId: 'thread-1', messageIds: ['msg-1'] });

    expect(result).to.deep.equal({ status: 'published', ok: true });
    expect(publishStub).toHaveBeenCalledOnce();
    const publishArgs = publishStub.mock.calls[0]?.[0] as { url: string; retries: number };
    expect(publishArgs.url).to.equal('http://localhost:3000/api/jobs');
    expect(publishArgs.retries).to.equal(1);
  });

  it('returns dropped and does not publish a non-critical job over the cap', async () => {
    const { enqueueJob } = await loadQueue(451);

    const result = await enqueueJob('generate-thread-dna', { threadId: 'thread-1', messageIds: ['msg-1'] });

    expect(result).to.deep.equal({ status: 'dropped', ok: false });
    expect(publishStub).not.toHaveBeenCalled();
  });

  it('never drops email jobs at the cap — publishes instead (counted but exempt)', async () => {
    const { enqueueJob } = await loadQueue(500);

    const result = await enqueueJob('email', { to: 'user@example.com', subject: 'Your code', text: '123456' });

    expect(result).to.deep.equal({ status: 'published', ok: true });
    expect(publishStub).toHaveBeenCalledOnce();
  });
});
