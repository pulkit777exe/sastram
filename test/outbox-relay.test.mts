import { describe, it, afterEach, expect } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { enqueueOutbox, relayPendingOutbox, type OutboxTx } from '@/lib/services/outbox';

interface FakeOutboxRow {
  id: string;
  jobType: string;
  payload: unknown;
  attempts: number;
  lastError: string | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeRow(overrides: Partial<FakeOutboxRow> & Pick<FakeOutboxRow, 'id' | 'jobType'>): FakeOutboxRow {
  return {
    payload: { threadId: 'thread-1' },
    attempts: 0,
    lastError: null,
    publishedAt: null,
    createdAt: new Date('2026-12-14T00:00:00.000Z'),
    updatedAt: new Date('2026-12-14T00:00:00.000Z'),
    ...overrides,
  };
}

interface OutboxFakeOptions {
  findManyCalls?: unknown[];
  failStampIds?: ReadonlySet<string>;
  stampZeroIds?: ReadonlySet<string>;
}

// Minimal in-memory outbox delegate: honors publishedAt/attempts filters,
// createdAt-asc order and take, the exhausted count, conditional updateMany
// stamp, and the update shapes relayPendingOutbox issues.
function installOutboxFakes(rows: FakeOutboxRow[], options: OutboxFakeOptions = {}): () => void {
  return installFakePrisma({
    'outboxEvent.findMany': async (args: unknown) => {
      options.findManyCalls?.push(args);
      const { take, where } = args as {
        take?: number;
        where?: { publishedAt?: Date | null; attempts?: { lt?: number } };
      };
      const pending = rows
        .filter((row) => (where?.publishedAt === null ? row.publishedAt === null : true))
        .filter((row) => (where?.attempts?.lt === undefined ? true : row.attempts < where.attempts.lt))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return take === undefined ? pending : pending.slice(0, take);
    },
    'outboxEvent.count': async (args: unknown) => {
      const { where } = args as { where?: { publishedAt?: Date | null; attempts?: { gte?: number } } };
      return rows.filter((row) => {
        if (where?.publishedAt === null && row.publishedAt !== null) return false;
        if (where?.attempts?.gte !== undefined && row.attempts < where.attempts.gte) return false;
        return true;
      }).length;
    },
    'outboxEvent.updateMany': async (args: unknown) => {
      const { where, data } = args as {
        where: { id: string; publishedAt?: Date | null };
        data: { publishedAt?: Date; lastError?: string | null };
      };
      const row = rows.find((candidate) => candidate.id === where.id);
      if (!row) throw new Error(`fake outbox row not found: ${where.id}`);
      if (options.failStampIds?.has(row.id)) {
        throw new Error(`stamp boom ${'x'.repeat(1000)}`);
      }
      if (options.stampZeroIds?.has(row.id)) {
        // Simulate a concurrent relay stamping first: row already published.
        if (row.publishedAt === null) row.publishedAt = new Date('2026-12-14T00:05:00.000Z');
        return { count: 0 };
      }
      if (where.publishedAt === null && row.publishedAt !== null) return { count: 0 };
      if (data.publishedAt instanceof Date) row.publishedAt = data.publishedAt;
      if ('lastError' in data) row.lastError = data.lastError ?? null;
      return { count: 1 };
    },
    'outboxEvent.update': async (args: unknown) => {
      const { where, data } = args as {
        where: { id: string };
        data: {
          publishedAt?: Date;
          lastError?: string | null;
          attempts?: { increment: number };
        };
      };
      const row = rows.find((candidate) => candidate.id === where.id);
      if (!row) throw new Error(`fake outbox row not found: ${where.id}`);
      if (data.publishedAt instanceof Date) row.publishedAt = data.publishedAt;
      if (data.attempts?.increment) row.attempts += data.attempts.increment;
      if ('lastError' in data) row.lastError = data.lastError ?? null;
      return row;
    },
  });
}

describe('relayPendingOutbox', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('publishes pending rows oldest-first up to limit and stamps publishedAt', async () => {
    const rows = [
      makeRow({ id: 'evt-3', jobType: 'third', createdAt: new Date('2026-12-14T00:02:00.000Z') }),
      makeRow({ id: 'evt-1', jobType: 'first', createdAt: new Date('2026-12-14T00:00:00.000Z') }),
      makeRow({ id: 'evt-2', jobType: 'second', createdAt: new Date('2026-12-14T00:01:00.000Z') }),
    ];
    restore = installOutboxFakes(rows);

    const seenJobTypes: string[] = [];
    const summary = await relayPendingOutbox({
      limit: 2,
      publish: async ({ jobType }) => {
        seenJobTypes.push(jobType);
        return 'published';
      },
    });

    expect(summary).to.deep.equal({
      published: 2,
      failed: 0,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(seenJobTypes).to.deep.equal(['first', 'second']);
    expect(rows.find((row) => row.id === 'evt-1')?.publishedAt).to.be.instanceOf(Date);
    expect(rows.find((row) => row.id === 'evt-2')?.publishedAt).to.be.instanceOf(Date);
    expect(rows.find((row) => row.id === 'evt-3')?.publishedAt).to.equal(null);
  });

  it('keeps a failed-outcome row pending with attempts incremented', async () => {
    const rows = [
      makeRow({ id: 'evt-ok', jobType: 'good-job' }),
      makeRow({ id: 'evt-bad', jobType: 'bad-job', createdAt: new Date('2026-12-14T00:01:00.000Z') }),
    ];
    restore = installOutboxFakes(rows);

    const summary = await relayPendingOutbox({
      publish: async ({ jobType }) => (jobType === 'bad-job' ? 'failed' : 'published'),
    });

    expect(summary).to.deep.equal({
      published: 1,
      failed: 1,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    const failedRow = rows.find((row) => row.id === 'evt-bad');
    expect(failedRow?.publishedAt).to.equal(null);
    expect(failedRow?.attempts).to.equal(1);
    expect(failedRow?.lastError).to.equal('publish failed for job bad-job');
    expect(rows.find((row) => row.id === 'evt-ok')?.publishedAt).to.be.instanceOf(Date);
  });

  it('keeps a throwing publish pending with truncated lastError', async () => {
    const rows = [makeRow({ id: 'evt-bad', jobType: 'bad-job' })];
    restore = installOutboxFakes(rows);

    const summary = await relayPendingOutbox({
      publish: async () => {
        throw new Error(`boom ${'x'.repeat(1000)}`);
      },
    });

    expect(summary).to.deep.equal({
      published: 0,
      failed: 1,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(rows[0]?.publishedAt).to.equal(null);
    expect(rows[0]?.attempts).to.equal(1);
    expect(rows[0]?.lastError).to.have.lengthOf(500);
    expect(rows[0]?.lastError?.startsWith('boom ')).to.equal(true);
  });

  it('defers a deferred-outcome row without incrementing attempts', async () => {
    const rows = [makeRow({ id: 'evt-def', jobType: 'deferred-job', attempts: 2, lastError: 'earlier failure' })];
    restore = installOutboxFakes(rows);

    const summary = await relayPendingOutbox({
      publish: async () => 'deferred',
    });

    expect(summary).to.deep.equal({
      published: 0,
      failed: 0,
      deferred: 1,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(rows[0]?.publishedAt).to.equal(null);
    expect(rows[0]?.attempts).to.equal(2);
    expect(rows[0]?.lastError).to.equal('earlier failure');
  });

  it('counts a non-object payload as failed without calling publish', async () => {
    const rows = [makeRow({ id: 'evt-raw', jobType: 'raw-job', payload: 'not-an-object' })];
    restore = installOutboxFakes(rows);

    let publishCalls = 0;
    const summary = await relayPendingOutbox({
      publish: async () => {
        publishCalls += 1;
        return 'published';
      },
    });

    expect(summary).to.deep.equal({
      published: 0,
      failed: 1,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(publishCalls).to.equal(0);
    expect(rows[0]?.attempts).to.equal(1);
    expect(rows[0]?.lastError).to.equal('Outbox payload is not a JSON object');
  });

  it('excludes exhausted rows in the query so they cannot wedge newer rows', async () => {
    const rows = [
      makeRow({
        id: 'evt-stuck',
        jobType: 'stuck-job',
        attempts: 3,
        lastError: 'earlier failure',
        createdAt: new Date('2026-12-14T00:00:00.000Z'),
      }),
      makeRow({ id: 'evt-fresh', jobType: 'fresh-job', createdAt: new Date('2026-12-14T00:01:00.000Z') }),
    ];
    const findManyCalls: unknown[] = [];
    restore = installOutboxFakes(rows, { findManyCalls });

    const seenJobTypes: string[] = [];
    const summary = await relayPendingOutbox({
      limit: 1,
      maxAttempts: 3,
      publish: async ({ jobType }) => {
        seenJobTypes.push(jobType);
        return 'published';
      },
    });

    expect(summary).to.deep.equal({
      published: 1,
      failed: 0,
      deferred: 0,
      exhausted: 1,
      deferredRemaining: 0,
      skipped: 1,
    });
    expect(seenJobTypes).to.deep.equal(['fresh-job']);
    const where = (findManyCalls[0] as { where?: { publishedAt?: Date | null; attempts?: { lt?: number } } }).where;
    expect(where?.publishedAt).to.equal(null);
    expect(where?.attempts).to.deep.equal({ lt: 3 });
    const stuck = rows.find((row) => row.id === 'evt-stuck');
    expect(stuck?.attempts).to.equal(3);
    expect(stuck?.lastError).to.equal('earlier failure');
    expect(stuck?.publishedAt).to.equal(null);
    expect(rows.find((row) => row.id === 'evt-fresh')?.publishedAt).to.be.instanceOf(Date);
  });

  it('increments attempts when the conditional stamp throws', async () => {
    const rows = [makeRow({ id: 'evt-stamp', jobType: 'stamp-job' })];
    restore = installOutboxFakes(rows, { failStampIds: new Set(['evt-stamp']) });

    const summary = await relayPendingOutbox({
      publish: async () => 'published',
    });

    expect(summary).to.deep.equal({
      published: 0,
      failed: 1,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(rows[0]?.publishedAt).to.equal(null);
    expect(rows[0]?.attempts).to.equal(1);
    expect(rows[0]?.lastError).to.have.lengthOf(500);
    expect(rows[0]?.lastError?.startsWith('stamp-failed: stamp boom ')).to.equal(true);
  });

  it('counts a concurrent stamp (updateMany count 0) as published', async () => {
    const rows = [makeRow({ id: 'evt-race', jobType: 'race-job' })];
    restore = installOutboxFakes(rows, { stampZeroIds: new Set(['evt-race']) });

    const summary = await relayPendingOutbox({
      publish: async () => 'published',
    });

    expect(summary).to.deep.equal({
      published: 1,
      failed: 0,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 0,
      skipped: 0,
    });
    expect(rows[0]?.attempts).to.equal(0);
    expect(rows[0]?.publishedAt).to.be.instanceOf(Date);
  });

  it('stops before the deadline and reports deferredRemaining', async () => {
    const rows = [
      makeRow({ id: 'evt-1', jobType: 'first', createdAt: new Date('2026-12-14T00:00:00.000Z') }),
      makeRow({ id: 'evt-2', jobType: 'second', createdAt: new Date('2026-12-14T00:01:00.000Z') }),
      makeRow({ id: 'evt-3', jobType: 'third', createdAt: new Date('2026-12-14T00:02:00.000Z') }),
    ];
    restore = installOutboxFakes(rows);

    const realNow = Date.now;
    let nowCalls = 0;
    // Call 1 = relay start, call 2 = before row 1 (in deadline), later = past it.
    Date.now = () => {
      nowCalls += 1;
      return nowCalls <= 2 ? 1000000 : 1000000 + 60000;
    };
    let summary: Awaited<ReturnType<typeof relayPendingOutbox>>;
    try {
      summary = await relayPendingOutbox({
        deadlineMs: 1000,
        publish: async () => 'published',
      });
    } finally {
      Date.now = realNow;
    }

    expect(summary).to.deep.equal({
      published: 1,
      failed: 0,
      deferred: 0,
      exhausted: 0,
      deferredRemaining: 2,
      skipped: 0,
    });
    expect(rows.find((row) => row.id === 'evt-1')?.publishedAt).to.be.instanceOf(Date);
    expect(rows.find((row) => row.id === 'evt-2')?.publishedAt).to.equal(null);
    expect(rows.find((row) => row.id === 'evt-2')?.attempts).to.equal(0);
    expect(rows.find((row) => row.id === 'evt-3')?.publishedAt).to.equal(null);
    expect(rows.find((row) => row.id === 'evt-3')?.attempts).to.equal(0);
  });
});

describe('enqueueOutbox', () => {
  it('creates an outbox row on the given transaction client', async () => {
    const created: unknown[] = [];
    const tx = {
      outboxEvent: {
        create: async (args: unknown) => {
          created.push(args);
          return args;
        },
      },
    } as unknown as OutboxTx;

    await enqueueOutbox(tx, 'generate-thread-dna', { threadId: 'thread-1', messages: [{ id: 'msg-1' }] });

    expect(created).to.deep.equal([
      {
        data: {
          jobType: 'generate-thread-dna',
          payload: { threadId: 'thread-1', messages: [{ id: 'msg-1' }] },
        },
      },
    ]);
  });
});
