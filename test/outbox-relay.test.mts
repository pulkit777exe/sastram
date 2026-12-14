import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';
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

// Minimal in-memory outbox delegate: honors publishedAt filter, createdAt-asc
// order and take, and applies the update shapes relayPendingOutbox issues.
function installOutboxFakes(rows: FakeOutboxRow[]): () => void {
  return installFakePrisma({
    'outboxEvent.findMany': async (args: unknown) => {
      const { take } = args as { take?: number };
      const pending = rows
        .filter((row) => row.publishedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return take === undefined ? pending : pending.slice(0, take);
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
      },
    });

    expect(summary).to.deep.equal({ published: 2, failed: 0, skipped: 0 });
    expect(seenJobTypes).to.deep.equal(['first', 'second']);
    expect(rows.find((row) => row.id === 'evt-1')?.publishedAt).to.be.instanceOf(Date);
    expect(rows.find((row) => row.id === 'evt-2')?.publishedAt).to.be.instanceOf(Date);
    expect(rows.find((row) => row.id === 'evt-3')?.publishedAt).to.equal(null);
  });

  it('keeps a failed row pending with attempts incremented and truncated lastError', async () => {
    const rows = [
      makeRow({ id: 'evt-ok', jobType: 'good-job' }),
      makeRow({ id: 'evt-bad', jobType: 'bad-job', createdAt: new Date('2026-12-14T00:01:00.000Z') }),
    ];
    restore = installOutboxFakes(rows);

    const summary = await relayPendingOutbox({
      publish: async ({ jobType }) => {
        if (jobType === 'bad-job') throw new Error(`boom ${'x'.repeat(1000)}`);
      },
    });

    expect(summary).to.deep.equal({ published: 1, failed: 1, skipped: 0 });
    const failedRow = rows.find((row) => row.id === 'evt-bad');
    expect(failedRow?.publishedAt).to.equal(null);
    expect(failedRow?.attempts).to.equal(1);
    expect(failedRow?.lastError).to.have.lengthOf(500);
    expect(failedRow?.lastError?.startsWith('boom ')).to.equal(true);
    expect(rows.find((row) => row.id === 'evt-ok')?.publishedAt).to.be.instanceOf(Date);
  });

  it('counts a non-object payload as failed without calling publish', async () => {
    const rows = [makeRow({ id: 'evt-raw', jobType: 'raw-job', payload: 'not-an-object' })];
    restore = installOutboxFakes(rows);

    let publishCalls = 0;
    const summary = await relayPendingOutbox({
      publish: async () => {
        publishCalls += 1;
      },
    });

    expect(summary).to.deep.equal({ published: 0, failed: 1, skipped: 0 });
    expect(publishCalls).to.equal(0);
    expect(rows[0]?.attempts).to.equal(1);
    expect(rows[0]?.lastError).to.equal('Outbox payload is not a JSON object');
  });

  it('skips rows already at maxAttempts without publishing or incrementing', async () => {
    const rows = [makeRow({ id: 'evt-stuck', jobType: 'stuck-job', attempts: 3, lastError: 'earlier failure' })];
    restore = installOutboxFakes(rows);

    let publishCalls = 0;
    const summary = await relayPendingOutbox({
      maxAttempts: 3,
      publish: async () => {
        publishCalls += 1;
      },
    });

    expect(summary).to.deep.equal({ published: 0, failed: 0, skipped: 1 });
    expect(publishCalls).to.equal(0);
    expect(rows[0]?.attempts).to.equal(3);
    expect(rows[0]?.lastError).to.equal('earlier failure');
    expect(rows[0]?.publishedAt).to.equal(null);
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
