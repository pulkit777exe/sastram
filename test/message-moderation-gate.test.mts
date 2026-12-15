import { describe, it, beforeEach, afterEach, expect } from 'vitest';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { aiService } from '@/lib/ai';
import { GeminiService } from '@/lib/ai/gemini';
import { OpenAIService } from '@/lib/ai/openai';
import { MessageService } from '@/modules/messages/moderation-processor';
import { AIJobType } from '@/lib/queue/config';
import { moderateThreadContent } from '@/lib/services/moderation';
import { resetEnvCache } from '@/lib/config/env';

describe('MessageService moderation gate-then-write', () => {
  let restorePrisma: () => void;
  let transactionCalls: number;
  let messageCreateCalls: number;
  let origTransaction: unknown;
  let savedEnv: Record<string, string | undefined>;
  let origClassifyToxicity: typeof aiService.classifyToxicity;
  let origGeminiClassify: unknown;
  let origOpenAIClassify: unknown;

  const ML_ENV_KEYS = ['CONTENT_MODERATION_ENABLED', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'AI_PROVIDER'] as const;

  // Vitest isolates each test file's module graph, so the statically
  // imported aiService singleton IS the instance the processor calls.
  function freshAiService() {
    return aiService;
  }

  // Enable ML moderation and stub the provider seam (aiService singleton used
  // by MLClassifier). providerKey:false exercises the missing-key short-circuit.
  function enableMlWithToxicity(impl: (text: string) => Promise<number>, opts: { providerKey?: boolean } = {}) {
    process.env.CONTENT_MODERATION_ENABLED = 'true';
    process.env.AI_PROVIDER = 'gemini';
    if (opts.providerKey === false) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = 'test-gemini-key';
    }
    const fresh = freshAiService();
    (fresh as unknown as { classifyToxicity: typeof aiService.classifyToxicity }).classifyToxicity = impl;
    GeminiService.prototype.classifyToxicity = impl;
    OpenAIService.prototype.classifyToxicity = impl;
    resetEnvCache();
  }

  beforeEach(() => {
    transactionCalls = 0;
    messageCreateCalls = 0;
    savedEnv = Object.fromEntries(ML_ENV_KEYS.map((key) => [key, process.env[key]]));
    origClassifyToxicity = freshAiService().classifyToxicity;
    origGeminiClassify = GeminiService.prototype.classifyToxicity;
    origOpenAIClassify = OpenAIService.prototype.classifyToxicity;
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
    (freshAiService() as unknown as { classifyToxicity: typeof aiService.classifyToxicity }).classifyToxicity =
      origClassifyToxicity;
    GeminiService.prototype.classifyToxicity = origGeminiClassify as typeof GeminiService.prototype.classifyToxicity;
    OpenAIService.prototype.classifyToxicity = origOpenAIClassify as typeof OpenAIService.prototype.classifyToxicity;
    for (const key of ML_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    resetEnvCache();
  });

  it('BLOCK verdict returns before any message/poll/counter write', async () => {
    const service = new MessageService();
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
    const service = new MessageService();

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

  it('degraded classifier (provider throw) fail-opens past regex and CREATES the message', async () => {
    enableMlWithToxicity(async () => {
      throw new Error('provider down');
    });
    const createdIds: string[] = [];
    const prismaRecord = prisma as unknown as Record<string, unknown>;
    prismaRecord.$transaction = async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        message: {
          create: async () => {
            createdIds.push('msg-degraded-1');
            return {
              id: 'msg-degraded-1',
              content: 'a perfectly civil reply',
              threadId: 'thread-1',
              senderId: 'gate-user-4',
              parentId: null,
              depth: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
              attachments: [],
            };
          },
        },
        thread: { update: async () => ({}) },
        poll: { create: async () => ({}) },
      });

    const service = new MessageService();
    const result = await service.processMessage(
      { content: 'a perfectly civil reply', authorId: 'gate-user-4', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-4'], recentHistory: [] }
    );

    expect(result.action).to.equal('REVIEW');
    expect(result.degradedMl).to.equal(true);
    expect(result.success).to.equal(true);
    expect(result.pendingModeration).to.equal(false);
    expect(result.messageId).to.equal('msg-degraded-1');
    expect(createdIds).to.deep.equal(['msg-degraded-1']);
  });

  it('missing provider key is degraded REVIEW (success=true for the edit path), no writes', async () => {
    enableMlWithToxicity(async () => 0, { providerKey: false });

    const service = new MessageService();
    const result = await service.evaluateMessage(
      { content: 'a perfectly civil reply', authorId: 'gate-user-5', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-5'], recentHistory: [] }
    );

    expect(result.action).to.equal('REVIEW');
    expect(result.degradedMl).to.equal(true);
    expect(result.success).to.equal(true);
    expect(transactionCalls).to.equal(0);
    expect(messageCreateCalls).to.equal(0);
  });

  it('evidence REVIEW (toxicity in review band) creates nothing', async () => {
    enableMlWithToxicity(async () => 0.8);

    const service = new MessageService();
    const result = await service.processMessage(
      { content: 'a perfectly civil reply', authorId: 'gate-user-6', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-6'], recentHistory: [] }
    );

    expect(result.success).to.equal(false);
    expect(result.action).to.equal('REVIEW');
    expect(result.degradedMl).to.not.equal(true);
    expect(result.messageId).to.equal(undefined);
    expect(transactionCalls).to.equal(0);
    expect(messageCreateCalls).to.equal(0);
  });

  it('ML BLOCK (toxicity >= block threshold) creates nothing', async () => {
    enableMlWithToxicity(async () => 0.95);

    const service = new MessageService();
    const result = await service.processMessage(
      { content: 'a perfectly civil reply', authorId: 'gate-user-7', threadId: 'thread-1', parentId: null },
      { threadId: 'thread-1', participantIds: ['gate-user-7'], recentHistory: [] }
    );

    expect(result.success).to.equal(false);
    expect(result.action).to.equal('BLOCK');
    expect(result.messageId).to.equal(undefined);
    expect(transactionCalls).to.equal(0);
    expect(messageCreateCalls).to.equal(0);
  });

  it('moderateThreadContent (thread path) runs the same pipeline: regex BLOCK', async () => {
    const result = await moderateThreadContent({
      content: 'a blockedword title',
      userId: 'gate-user-t1',
    });
    expect(result.success).to.equal(false);
    expect(result.action).to.equal('BLOCK');
    expect(result.reason).to.include('Matched rule');
  });

  it('moderateThreadContent: degraded ML fail-opens as ALLOW-through', async () => {
    enableMlWithToxicity(async () => {
      throw new Error('provider down');
    });
    const result = await moderateThreadContent({
      content: 'a perfectly civil title',
      userId: 'gate-user-t2',
    });
    expect(result.success).to.equal(true);
    expect(result.action).to.equal('REVIEW');
    expect(result.degradedMl).to.equal(true);
  });

  it('moderateThreadContent: evidence REVIEW rejects like the message path', async () => {
    enableMlWithToxicity(async () => 0.8);
    const result = await moderateThreadContent({
      content: 'a perfectly civil title',
      userId: 'gate-user-t3',
    });
    expect(result.success).to.equal(false);
    expect(result.action).to.equal('REVIEW');
    expect(result.degradedMl).to.not.equal(true);
  });

  it('moderateThreadContent: caller history reaches ML prompt + contextual escalation applies', async () => {
    const prompts: string[] = [];
    enableMlWithToxicity(async (text: string) => {
      prompts.push(text);
      return 0;
    });
    const result = await moderateThreadContent({
      content: 'THIS IS ALL CAPS SHOUTING TEXT',
      userId: 'gate-user-t4',
      threadId: 'thread-1',
      recentHistory: ['short one', 'short two', 'short three'],
    });
    expect(prompts[0]).to.include('short one');
    expect(prompts[0]).to.include('THIS IS ALL CAPS SHOUTING TEXT');
    expect(result.success).to.equal(false);
    expect(result.action).to.equal('REVIEW');
    expect(result.reason).to.include('Contextual escalation');
  });

  // Primary atomic outbox: background @sai row commits inside the ALLOW
  // (or degraded-allow) transaction; client-streamed replies skip it.
  describe('atomic @sai outbox row', () => {
    function installAllowTx(outboxCreates: unknown[], msgId: string, content: string) {
      const prismaRecord = prisma as unknown as Record<string, unknown>;
      prismaRecord.$transaction = async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          message: {
            create: async () => ({
              id: msgId,
              content,
              threadId: 'thread-1',
              senderId: 'gate-user-ai',
              parentId: null,
              depth: 0,
              createdAt: new Date(),
              updatedAt: new Date(),
              attachments: [],
            }),
            update: async () => ({}),
          },
          thread: { update: async () => ({}) },
          poll: { create: async () => ({}) },
          outboxEvent: {
            create: async (args: unknown) => {
              outboxCreates.push(args);
              return args;
            },
          },
        });
    }

    it('ALLOW + @sai writes an unstamped outbox row in the tx and flags aiInlineQueued', async () => {
      const outboxCreates: unknown[] = [];
      installAllowTx(outboxCreates, 'msg-ai-1', '@sai what is the plan?');

      const service = new MessageService();
      const result = await service.processMessage(
        { content: '@sai what is the plan?', authorId: 'gate-user-ai', threadId: 'thread-1', parentId: null },
        { threadId: 'thread-1', participantIds: ['gate-user-ai'], recentHistory: [] }
      );

      expect(result.action).to.equal('ALLOW');
      expect(result.messageId).to.equal('msg-ai-1');
      expect(result.aiInlineQueued).to.equal(true);
      expect(outboxCreates).to.have.length(1);
      const data = (outboxCreates[0] as { data: { jobType: string; payload: Record<string, unknown> } }).data;
      expect(data.jobType).to.equal(AIJobType.GENERATE_AI_INLINE);
      expect(data.payload).to.deep.equal({
        messageId: 'msg-ai-1',
        threadId: 'thread-1',
        userId: 'gate-user-ai',
        query: 'what is the plan?',
      });
      expect('alreadyBilled' in data.payload).to.equal(false);
    });

    it('ALLOW + @sai with clientStreams writes no row', async () => {
      const outboxCreates: unknown[] = [];
      installAllowTx(outboxCreates, 'msg-ai-2', '@sai what is the plan?');

      const service = new MessageService();
      const result = await service.processMessage(
        { content: '@sai what is the plan?', authorId: 'gate-user-ai', threadId: 'thread-1', parentId: null },
        { threadId: 'thread-1', participantIds: ['gate-user-ai'], recentHistory: [] },
        undefined,
        { clientStreams: true }
      );

      expect(result.messageId).to.equal('msg-ai-2');
      expect(result.aiInlineQueued).to.equal(false);
      expect(outboxCreates).to.have.length(0);
    });

    it('ALLOW without @sai writes no row', async () => {
      const outboxCreates: unknown[] = [];
      installAllowTx(outboxCreates, 'msg-ai-3', 'a perfectly civil reply');

      const service = new MessageService();
      const result = await service.processMessage(
        { content: 'a perfectly civil reply', authorId: 'gate-user-ai', threadId: 'thread-1', parentId: null },
        { threadId: 'thread-1', participantIds: ['gate-user-ai'], recentHistory: [] }
      );

      expect(result.aiInlineQueued).to.equal(false);
      expect(outboxCreates).to.have.length(0);
    });

    it('degraded-allow + @sai still writes the row (message persisted)', async () => {
      enableMlWithToxicity(async () => {
        throw new Error('provider down');
      });
      const outboxCreates: unknown[] = [];
      installAllowTx(outboxCreates, 'msg-ai-4', '@sai summarize this');

      const service = new MessageService();
      const result = await service.processMessage(
        { content: '@sai summarize this', authorId: 'gate-user-ai', threadId: 'thread-1', parentId: null },
        { threadId: 'thread-1', participantIds: ['gate-user-ai'], recentHistory: [] }
      );

      expect(result.degradedMl).to.equal(true);
      expect(result.messageId).to.equal('msg-ai-4');
      expect(result.aiInlineQueued).to.equal(true);
      expect(outboxCreates).to.have.length(1);
    });

    it('BLOCK + @sai writes nothing and never opens a transaction', async () => {
      const service = new MessageService();
      const result = await service.processMessage(
        { content: '@sai blockedword what?', authorId: 'gate-user-ai', threadId: 'thread-1', parentId: null },
        { threadId: 'thread-1', participantIds: ['gate-user-ai'], recentHistory: [] }
      );

      expect(result.success).to.equal(false);
      expect(result.action).to.equal('BLOCK');
      expect(result.aiInlineQueued).to.equal(undefined);
      expect(transactionCalls).to.equal(0);
    });
  });
});
