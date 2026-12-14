import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from '@/test/support/fake-prisma';

const getMessageServiceClass = () =>
  require('@/modules/messages/moderation-processor').MessageService as typeof import('@/modules/messages/moderation-processor').MessageService;

describe('MessageService moderation gate-then-write', () => {
  let restorePrisma: () => void;
  let transactionCalls: number;
  let messageCreateCalls: number;
  let origTransaction: unknown;

  beforeEach(() => {
    transactionCalls = 0;
    messageCreateCalls = 0;
    restorePrisma = installFakePrisma({
      'moderationRule.findMany': async () => [
        { id: 'rule-1', pattern: 'blockedword', action: 'BLOCK', severity: 'HIGH', category: 'test' },
      ],
      'message.create': async () => {
        messageCreateCalls += 1;
        throw new Error('message.create must not run for blocked content');
      },
      'report.create': async () => {
        throw new Error('report.create must not run for blocked content');
      },
    });
    const prismaRecord = prisma as unknown as Record<string, unknown>;
    origTransaction = prismaRecord.$transaction;
    prismaRecord.$transaction = async () => {
      transactionCalls += 1;
      throw new Error('$transaction must not run for blocked content');
    };
  });

  afterEach(() => {
    (prisma as unknown as Record<string, unknown>).$transaction = origTransaction;
    restorePrisma();
  });

  it('BLOCK verdict returns before any message/poll/counter write', async () => {
    const service = new (getMessageServiceClass())();
    const result = await service.processMessage(
      { content: 'this contains blockedword', authorId: 'gate-user-1', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-1'], recentHistory: [] }
    );

    expect(result.success).to.equal(false);
    expect(result.action).to.equal('BLOCK');
    expect(result.message).to.equal(undefined);
    expect(result.messageId).to.equal(undefined);
    expect(transactionCalls).to.equal(0);
    expect(messageCreateCalls).to.equal(0);
  });

  it('evaluateMessage (edit path) returns the verdict without writes', async () => {
    const service = new (getMessageServiceClass())();

    const blocked = await service.evaluateMessage(
      { content: 'this contains blockedword', authorId: 'gate-user-2', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-2'], recentHistory: [] }
    );
    expect(blocked.success).to.equal(false);
    expect(blocked.action).to.equal('BLOCK');

    const allowed = await service.evaluateMessage(
      { content: 'a perfectly civil reply', authorId: 'gate-user-3', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-3'], recentHistory: [] }
    );
    expect(allowed.success).to.equal(true);
    expect(allowed.action).to.equal('ALLOW');

    expect(transactionCalls).to.equal(0);
    expect(messageCreateCalls).to.equal(0);
  });
});
