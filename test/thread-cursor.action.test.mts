import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { stubAuth } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';

const nextHeaders = require('next/headers');
const getLoadThreadMessages = () => require('@/modules/threads/actions').loadThreadMessages;
const getBackfillThreadMessages = () => require('@/modules/threads/actions').backfillThreadMessages;

const THREAD_ID = 'ctestthreadid0001';
const MESSAGE_ID = 'ctestmessageid0001';

type PaginatedArgs = { where?: { OR?: unknown } };

describe('loadThreadMessages cursor contract', () => {
  let sessionStubs: sinon.SinonStub[];
  let headersStub: sinon.SinonStub;
  let restorePrisma: () => void;
  let findManyArgs: PaginatedArgs | undefined;

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = sinon.stub(nextHeaders, 'headers').resolves(new Headers());
    findManyArgs = undefined;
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
      'message.count': async () => 0,
    });
  });

  afterEach(() => {
    sessionStubs.forEach((s) => s.restore());
    headersStub.restore();
    restorePrisma();
  });

  it('accepts the server `${createdAt}|${id}` cursor and paginates on it', async () => {
    const cursor = `${new Date('2026-01-01T00:00:00.000Z').toISOString()}|${MESSAGE_ID}`;
    const result = await getLoadThreadMessages()({ threadId: THREAD_ID, cursor });

    expect(result.error).to.be.null;
    expect(result.data.messages).to.deep.equal([]);
    // Cursor survived validation and reached the read query as an OR filter.
    expect(findManyArgs?.where?.OR).to.deep.equal([
      { createdAt: { lt: new Date('2026-01-01T00:00:00.000Z') } },
      { createdAt: new Date('2026-01-01T00:00:00.000Z'), id: { lt: MESSAGE_ID } },
    ]);
  });

  it('rejects a malformed cursor', async () => {
    const result = await getLoadThreadMessages()({ threadId: THREAD_ID, cursor: 'not-a-date|nope' });
    expect(result.errorCode).to.equal('VALIDATION_ERROR');
  });

  it('backfill is a read: a banned-but-can-read user can still sync', async () => {
    const result = await getBackfillThreadMessages()({
      threadId: THREAD_ID,
      since: '2026-01-01T00:00:00.000Z',
    });
    expect(result.error).to.be.null;
    expect(result.data.messages).to.deep.equal([]);
  });
});
