import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';
import { installFakePrisma } from '../support/fake-prisma';
import { prisma } from '@/lib/infrastructure/prisma';
import { createThread } from '@/modules/threads/write';
import { AIJobType } from '@/lib/queue/config';

describe('createThread outbox integration', () => {
  let restore: (() => void) | null = null;
  const originalTransaction = prisma.$transaction;

  afterEach(() => {
    restore?.();
    restore = null;
    (prisma as unknown as Record<string, unknown>).$transaction = originalTransaction;
  });

  function installTxPassThrough() {
    (prisma as unknown as Record<string, unknown>).$transaction = async (
      fn: (tx: typeof prisma) => unknown
    ) => fn(prisma);
  }

  it('writes DNA + score outbox rows in the creation transaction', async () => {
    const created: unknown[] = [];
    const createdAt = new Date('2026-12-14T01:02:03.000Z');
    restore = installFakePrisma({
      'thread.create': async () => ({
        id: 'thread-1',
        slug: 'hello-world',
        messageCount: 1,
        messages: [{ id: 'msg-1', createdAt }],
      }),
      'outboxEvent.create': async (args: unknown) => {
        created.push(args);
        return args;
      },
    });
    installTxPassThrough();

    const result = await createThread({
      name: 'Hello world',
      slug: 'hello-world',
      createdBy: 'user-1',
      initialMessage: 'Opening post',
    });

    expect(result.thread.id).to.equal('thread-1');
    expect(result.messageCount).to.equal(1);
    expect(result.initialMessage).to.deep.equal({
      id: 'msg-1',
      content: 'Opening post',
      createdAt,
    });
    expect(created).to.deep.equal([
      {
        data: {
          jobType: AIJobType.GENERATE_THREAD_DNA,
          payload: {
            threadId: 'thread-1',
            messages: [
              {
                id: 'msg-1',
                content: 'Opening post',
                senderId: 'user-1',
                sender: { id: 'user-1', name: null, image: null },
                createdAt,
              },
            ],
          },
        },
      },
      {
        data: {
          jobType: AIJobType.CALCULATE_RESOLUTION_SCORE,
          payload: {
            threadId: 'thread-1',
            messages: [
              {
                id: 'msg-1',
                content: 'Opening post',
                senderId: 'user-1',
                sender: { id: 'user-1', name: null, image: null },
                createdAt,
              },
            ],
          },
        },
      },
    ]);
  });

  it('enqueues nothing when there is no initial message', async () => {
    const created: unknown[] = [];
    restore = installFakePrisma({
      'thread.create': async () => ({
        id: 'thread-2',
        slug: 'empty-thread',
        messageCount: 0,
        messages: [],
      }),
      'outboxEvent.create': async (args: unknown) => {
        created.push(args);
        return args;
      },
    });
    installTxPassThrough();

    const result = await createThread({
      name: 'Empty thread',
      slug: 'empty-thread',
      createdBy: 'user-1',
    });

    expect(result.initialMessage).to.equal(undefined);
    expect(result.messageCount).to.equal(0);
    expect(created).to.deep.equal([]);
  });
});
