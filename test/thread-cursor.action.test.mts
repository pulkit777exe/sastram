import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { stubAuth, stubHeaders, restoreStubs } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { loadThreadMessages, backfillThreadMessages } from '@/modules/threads/actions';


const THREAD_ID = 'ctestthreadid0001';
const MESSAGE_ID = 'ctestmessageid0001';

type PaginatedArgs = { where?: { OR?: unknown; updatedAt?: { gte: Date } } };

describe('loadThreadMessages cursor contract', () => {
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let restorePrisma: () => void;
  let findManyArgs: PaginatedArgs | undefined;
  let countCalls: number;

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    findManyArgs = undefined;
    countCalls = 0;
    restorePrisma = installFakePrisma({
      // PUBLIC thread: read gate passes with no invitation lookup.
      'thread.findUnique': async () => ({
        id: THREAD_ID,
        createdBy: 'someone-else',
        visibility: 'PUBLIC',
      }),
      // An active ban blocks writes but not reads — load/backfill are reads.
      'userBan.findFirst': async () => ({ id: 'ban-1' }),
      'message.findMany': async (args: PaginatedArgs) => {
        findManyArgs = args;
        return [];
      },
      'message.count': async () => {
        countCalls += 1;
        return 0;
      },
    });
  });

  afterEach(() => {
    restoreStubs(...sessionStubs);
    headersStub.mockRestore();
    restorePrisma();
  });

  it('accepts the server `${createdAt}|${id}` cursor and paginates on it', async () => {
    const cursor = `${new Date('2026-01-01T00:00:00.000Z').toISOString()}|${MESSAGE_ID}`;
    const result = await loadThreadMessages({ threadId: THREAD_ID, cursor });

    expect(result.error).to.be.null;
    expect(result.data!.messages).to.deep.equal([]);
    // Cursor survived validation and reached the read query as an OR filter.
    expect(findManyArgs?.where?.OR).to.deep.equal([
      { createdAt: { lt: new Date('2026-01-01T00:00:00.000Z') } },
      { createdAt: new Date('2026-01-01T00:00:00.000Z'), id: { lt: MESSAGE_ID } },
    ]);
  });

  it('rejects a malformed cursor', async () => {
    const result = await loadThreadMessages({ threadId: THREAD_ID, cursor: 'not-a-date|nope' });
    expect(result.errorCode).to.equal('VALIDATION_ERROR');
  });

  it('backfill is a read: a banned-but-can-read user can still sync', async () => {
    const result = await backfillThreadMessages({
      threadId: THREAD_ID,
      since: '2026-01-01T00:00:00.000Z',
    });
    expect(result.error).to.be.null;
    expect(result.data!.messages).to.deep.equal([]);
    // Since filter runs in SQL and the discarded count query is skipped.
    expect(findManyArgs?.where?.updatedAt).to.deep.equal({ gte: new Date('2026-01-01T00:00:00.000Z') });
    expect(countCalls).to.equal(0);
  });
});
