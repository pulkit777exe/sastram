import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import type { Redis } from '@upstash/redis';
import { stubAuth, stubHeaders, restoreStubs } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { createUpstashSecondaryStorage } from '@/lib/services/auth';
import { hashPassword } from 'better-auth/crypto';

// Hoisted delegator slot for the fake Redis (replaces require.cache
// stubbing of redis-upstash, which cannot intercept Vitest's ESM graph).
const redisMocks = vi.hoisted(() => {
  // Faithful-enough timeout race, capped so hanging-fake tests stay fast.
  async function cappedWithRedisTimeout<T>(promise: Promise<T>, ms = 5000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis timeout')), Math.min(ms, 100));
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { fake: null as unknown, cappedWithRedisTimeout };
});

vi.mock('@/lib/infrastructure/redis-upstash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/redis-upstash')>();
  return {
    ...actual,
    getUpstashRedis: () => redisMocks.fake,
    withRedisTimeout: redisMocks.cappedWithRedisTimeout,
    getSecondsUntilUtcMidnight: () => 3600,
    resetUpstashRedis: () => undefined,
    ATOMIC_INCR_EXPIRE_LUA: 'return 1',
    CHECK_AND_INCR_EXPIRE_LUA: 'return 1',
    CHECK_AND_INCRBY_FLOAT_EXPIRE_LUA: 'return 1',
  };
});

import { prisma } from '@/lib/infrastructure/prisma';
import { revokeSessionAction as revokeSessionActionImpl } from '@/modules/users/account-actions';
import { requestAccountDeletion as requestAccountDeletionImpl, exportUserData as exportUserDataImpl } from '@/modules/users/actions';

type RedisCall = { method: string; key: string; value?: unknown };

class FakeRedis {
  readonly store = new Map<string, unknown>();
  readonly calls: RedisCall[] = [];
  fail = false;

  private guard() {
    if (this.fail) throw new Error('redis down');
  }

  async get(key: string): Promise<unknown> {
    this.calls.push({ method: 'get', key });
    this.guard();
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: unknown): Promise<string> {
    this.calls.push({ method: 'set', key, value });
    this.guard();
    this.store.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.calls.push({ method: 'del', key });
    this.guard();
    this.store.delete(key);
    return 1;
  }

  async getdel(key: string): Promise<unknown> {
    this.calls.push({ method: 'getdel', key });
    this.guard();
    const value = this.store.get(key) ?? null;
    this.store.delete(key);
    return value;
  }

  delKeys(): string[] {
    return this.calls.filter((c) => c.method === 'del').map((c) => c.key);
  }
}

function stubRedisModule(fake: FakeRedis | null) {
  redisMocks.fake = fake;
}

function cleanupModuleStubs(sessionStubs: Mock[]) {
  restoreStubs(...sessionStubs);
  redisMocks.fake = null;
}

// ---------------------------------------------------------------------------
// Secondary storage resilience (direct unit tests of the exported factory)
// ---------------------------------------------------------------------------

class MemoryRedis {
  readonly data = new Map<string, unknown>();
  readonly counts = new Map<string, number>();
  readonly setCalls: Array<{ key: string; value: unknown; opts?: unknown }> = [];

  async get(key: string): Promise<unknown> {
    return this.data.get(key) ?? null;
  }

  async getdel(key: string): Promise<unknown> {
    const value = this.data.get(key) ?? null;
    this.data.delete(key);
    return value;
  }

  async set(key: string, value: unknown, opts?: unknown): Promise<string> {
    this.setCalls.push({ key, value, opts });
    this.data.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.data.delete(key);
    return 1;
  }

  pipeline() {
    const counts = this.counts;
    let pendingKey = '';
    const pipe = {
      incr(key: string) {
        pendingKey = key;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return pipe;
      },
      expire() {
        return pipe;
      },
      exec: async () => [counts.get(pendingKey) ?? 0],
    };
    return pipe;
  }
}

class FailingRedis {
  async get(): Promise<never> {
    throw new Error('redis down');
  }
  async getdel(): Promise<never> {
    throw new Error('redis down');
  }
  async set(): Promise<never> {
    throw new Error('redis down');
  }
  async del(): Promise<never> {
    throw new Error('redis down');
  }
  pipeline() {
    const pipe = {
      incr: () => pipe,
      expire: () => pipe,
      exec: async (): Promise<never> => {
        throw new Error('redis down');
      },
    };
    return pipe;
  }
}

describe('createUpstashSecondaryStorage resilience', () => {
  it('happy path prefixes keys and round-trips values', async () => {
    const memory = new MemoryRedis();
    const storage = createUpstashSecondaryStorage(memory as unknown as Redis);

    await storage.set('tok-1', '{"session":{}}', 60);
    expect(memory.setCalls[0]).to.deep.include({ key: 'ba:tok-1', value: '{"session":{}}' });
    expect(memory.setCalls[0]?.opts).to.deep.equal({ ex: 60 });
    expect(await storage.get('tok-1')).to.equal('{"session":{}}');
    expect(await storage.increment('rate-key', 60)).to.equal(1);
    expect(await storage.increment('rate-key', 60)).to.equal(2);
    expect(memory.counts.get('ba:rate-key')).to.equal(2);
    expect(await storage.getAndDelete('tok-1')).to.equal('{"session":{}}');
    expect(await storage.get('tok-1')).to.equal(null);
    await storage.set('tok-2', 'v');
    await storage.delete('tok-2');
    expect(await storage.get('tok-2')).to.equal(null);
  });

  it('degrades instead of throwing when Redis is down', async () => {
    const storage = createUpstashSecondaryStorage(new FailingRedis() as unknown as Redis);

    expect(await storage.get('tok')).to.equal(null);
    expect(await storage.getAndDelete('tok')).to.equal(null);
    // Fail-open for rate limiting; other methods resolve void.
    expect(await storage.increment('rate-key', 60)).to.equal(0);
    await storage.set('tok', 'v', 60);
    await storage.delete('tok');
  });

  it('times out a hanging Redis read as a cache miss', { timeout: 15000 }, async () => {
    const hanging = {
      get: () => new Promise<never>(() => undefined),
    };
    const storage = createUpstashSecondaryStorage(hanging as unknown as Redis);
    expect(await storage.get('tok')).to.equal(null);
  });
});

// ---------------------------------------------------------------------------
// revokeSessionAction: DB delete + best-effort cache eviction
// ---------------------------------------------------------------------------

describe('revokeSessionAction cache eviction', () => {
  const SESSION_ID = 'c123456789012345678901234';
  const TOKEN = 'tok-secret-123';
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let restorePrisma: () => void;
  let fake: FakeRedis;
  let deletedDbIds: string[];

  const loadRevoke = () =>
    revokeSessionActionImpl as unknown as (args: {
      sessionId: string;
    }) => Promise<{ ok: boolean; data: unknown; error: string | null }>;

  beforeEach(() => {
    fake = new FakeRedis();
    fake.store.set(
      'ba:active-sessions-test-user-id',
      JSON.stringify([
        { token: TOKEN, expiresAt: Date.now() + 3600_000 },
        { token: 'other-token', expiresAt: Date.now() + 7200_000 },
      ])
    );
    stubRedisModule(fake);
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    deletedDbIds = [];
    restorePrisma = installFakePrisma({
      'session.findUnique': async () => ({ userId: 'test-user-id', token: TOKEN }),
      'session.delete': async (args: { where: { id: string } }) => {
        deletedDbIds.push(args.where.id);
        return {};
      },
    });
  });

  afterEach(() => {
    restorePrisma();
    headersStub.mockRestore();
    cleanupModuleStubs(sessionStubs);
  });

  it('deletes the DB row and evicts ba:<token> plus the active-sessions entry', async () => {
    const revokeSessionAction = loadRevoke();
    const result = await revokeSessionAction({ sessionId: SESSION_ID });

    expect(result.error).to.equal(null);
    expect(result.data).to.deep.equal({ ok: true });
    expect(deletedDbIds).to.deep.equal([SESSION_ID]);
    expect(fake.delKeys()).to.include(`ba:${TOKEN}`);
    const listRaw = fake.store.get('ba:active-sessions-test-user-id');
    expect(listRaw).to.be.a('string');
    const list = JSON.parse(listRaw as string) as Array<{ token: string }>;
    expect(list.map((s) => s.token)).to.deep.equal(['other-token']);
  });

  it('does not fail the revoke when Redis is down', async () => {
    fake.fail = true;
    const revokeSessionAction = loadRevoke();
    const result = await revokeSessionAction({ sessionId: SESSION_ID });

    expect(result.error).to.equal(null);
    expect(result.data).to.deep.equal({ ok: true });
    expect(deletedDbIds).to.deep.equal([SESSION_ID]);
  });

  it('does not fail the revoke when Redis is not configured', async () => {
    stubRedisModule(null);
    const revokeSessionAction = loadRevoke();
    const result = await revokeSessionAction({ sessionId: SESSION_ID });

    expect(result.error).to.equal(null);
    expect(result.data).to.deep.equal({ ok: true });
    expect(deletedDbIds).to.deep.equal([SESSION_ID]);
  });
});

// ---------------------------------------------------------------------------
// Account deletion cache eviction + export bounding
// ---------------------------------------------------------------------------

describe('users/actions deletion cache eviction and export bounds', () => {
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let restorePrisma: () => void;
  let restoreTransaction: () => void;
  let fake: FakeRedis;
  let txCalls: number;
  let capturedTakes: Record<string, unknown>;

  const loadActions = () =>
    ({
      requestAccountDeletion: requestAccountDeletionImpl,
      exportUserData: exportUserDataImpl,
    }) as unknown as {
      requestAccountDeletion: (args: { password: string }) => Promise<{
        ok: boolean;
        error: string | null;
      }>;
      exportUserData: () => Promise<{ ok: boolean; data: Record<string, unknown> | null; error: string | null }>;
    };

  beforeEach(async () => {
    fake = new FakeRedis();
    fake.store.set('ba:active-sessions-test-user-id', '[{"token":"tok-a"}]');
    stubRedisModule(fake);
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    txCalls = 0;
    capturedTakes = {};
    const passwordHash = await hashPassword('correct-password');
    restorePrisma = installFakePrisma({
      'user.findUnique': async () => ({
        id: 'test-user-id',
        email: 'test@example.com',
        name: 'Test User',
        bio: null,
        location: null,
        website: null,
        github: null,
        twitter: null,
        createdAt: new Date(),
        lastSeenAt: null,
      }),
      'account.findFirst': async () => ({ password: passwordHash }),
      'session.findMany': async () => [{ token: 'tok-a' }, { token: 'tok-b' }],
      'message.findMany': async (args: { take?: unknown }) => {
        capturedTakes.messages = args.take;
        return [];
      },
      'thread.findMany': async (args: { take?: unknown }) => {
        capturedTakes.threads = args.take;
        return [];
      },
      'threadInvitation.findMany': async (args: { take?: unknown }) => {
        capturedTakes.invitations = args.take;
        return [];
      },
      'report.findMany': async (args: { take?: unknown }) => {
        capturedTakes.reports = args.take;
        return [];
      },
      'userActivity.findMany': async (args: { take?: unknown }) => {
        capturedTakes.activities = args.take;
        return [];
      },
    });
    // buildSoftDeleteTransaction only constructs lazy Prisma promises; the
    // stubbed $transaction never executes them against a DB.
    const prismaTx = prisma as unknown as {
      $transaction: (...args: unknown[]) => Promise<unknown>;
    };
    const original = prismaTx.$transaction;
    prismaTx.$transaction = async () => {
      txCalls += 1;
      return [];
    };
    restoreTransaction = () => {
      prismaTx.$transaction = original;
    };
  });

  afterEach(() => {
    restoreTransaction();
    restorePrisma();
    headersStub.mockRestore();
    cleanupModuleStubs(sessionStubs);
  });

  it('evicts every cached session token and the active-sessions list after deletion', async () => {
    const { requestAccountDeletion } = loadActions();
    const result = await requestAccountDeletion({ password: 'correct-password' });

    expect(result.error).to.equal(null);
    expect(txCalls).to.equal(1);
    expect(fake.delKeys()).to.include('ba:tok-a');
    expect(fake.delKeys()).to.include('ba:tok-b');
    expect(fake.delKeys()).to.include('ba:active-sessions-test-user-id');
  });

  it('bounds every export collection with take', async () => {
    const { exportUserData } = loadActions();
    const result = await exportUserData();

    expect(result.error).to.equal(null);
    expect(result.data).to.not.equal(null);
    expect(capturedTakes).to.deep.equal({
      messages: 5000,
      threads: 5000,
      invitations: 5000,
      reports: 5000,
      activities: 500,
    });
  });
});
