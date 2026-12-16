import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from './helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { parseSSE } from '@/lib/utils/sse';
import { resetRateLimiters } from '@/lib/services/rate-limit';

const serviceMocks = vi.hoisted(() => ({
  fetchThreadContext: null as Mock | null,
  getOrCreateAiUser: null as Mock | null,
  createAiReplyMessageTx: null as Mock | null,
  streamAiReplyToMessage: null as Mock | null,
}));

vi.mock('@/modules/ai-reply/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/ai-reply/service')>();
  return {
    ...actual,
    fetchThreadContext: (...args: unknown[]) => serviceMocks.fetchThreadContext!(...args),
    getOrCreateAiUser: (...args: unknown[]) => serviceMocks.getOrCreateAiUser!(...args),
    createAiReplyMessageTx: (...args: unknown[]) => serviceMocks.createAiReplyMessageTx!(...args),
    streamAiReplyToMessage: (...args: unknown[]) => serviceMocks.streamAiReplyToMessage!(...args),
  };
});

import { GET } from '@/app/api/threads/[threadId]/ai-reply/stream/route';
import * as guardRouteModule from '@/lib/middleware/ai-guard-route';

const THREAD_ID = 'cklxy00000000000000000000';
const PARENT_ID = 'parent-msg-1';

interface StreamArgs {
  aiMessageId: string;
  onToken?: (chunk: string) => void;
}

interface CreateArgs {
  threadId: string;
  parentId: string;
  parentDepth: number | null | undefined;
  aiUserId: string;
}

interface RouteFakes {
  stream: Mock;
  create: Mock;
  fetchContext: Mock;
  getAiUser: Mock;
}

describe('GET /api/threads/[threadId]/ai-reply/stream (idempotency)', () => {
  let stubs: Mock[] = [];
  let restorePrisma: (() => void) | null = null;

  beforeEach(() => {
    resetRateLimiters();
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
    if (restorePrisma) {
      restorePrisma();
      restorePrisma = null;
    }
    guardRouteModule.setGuardDepsForTests(null);
    serviceMocks.fetchThreadContext = null;
    serviceMocks.getOrCreateAiUser = null;
    serviceMocks.createAiReplyMessageTx = null;
    serviceMocks.streamAiReplyToMessage = null;
  });

  function installFakes(
    parent: unknown,
    existing: unknown | null,
    options: {
      streamError?: Error;
      aiContent?: string | null;
      onUpdate?: (args: unknown) => void;
    } = {}
  ): RouteFakes {
    const stream = vi.fn();
    if (options.streamError) {
      stream.mockRejectedValue(options.streamError);
    } else {
      stream.mockImplementation(async (args: StreamArgs) => {
        args.onToken?.('hello ');
        args.onToken?.('world');
        return { content: 'hello world', truncated: false, isFallback: false };
      });
    }
    const create = vi.fn().mockImplementation(async (args: CreateArgs) => ({
      id: 'new-ai-msg',
      depth: Math.min((args.parentDepth ?? 0) + 1, 4),
    }));
    const fetchContext = vi.fn().mockResolvedValue('thread context');
    const getAiUser = vi.fn().mockResolvedValue({ id: 'ai-user', name: 'Sastram AI', image: null });

    serviceMocks.fetchThreadContext = fetchContext;
    serviceMocks.getOrCreateAiUser = getAiUser;
    serviceMocks.createAiReplyMessageTx = create;
    serviceMocks.streamAiReplyToMessage = stream;

    restorePrisma = installFakePrisma({
      // Write-access fixtures (allowAllGuardDeps bypasses the real check; these
      // keep the fake complete if a test ever swaps in real thread access).
      'thread.findUnique': async () => ({ id: THREAD_ID, createdBy: 'other-user', visibility: 'PUBLIC' }),
      'userBan.findFirst': async () => null,
      'message.findFirst': async (args: { where?: { parentId?: string } }) =>
        args?.where?.parentId !== undefined ? existing : parent,
      'message.findUnique': async () => ({ content: options.aiContent ?? '' }),
      'message.update': async (args: unknown) => {
        options.onUpdate?.(args);
        return { id: 'new-ai-msg' };
      },
    });

    guardRouteModule.setGuardDepsForTests(guardRouteModule.allowAllGuardDeps());

    return { stream, create, fetchContext, getAiUser };
  }

  async function callRoute(): Promise<Response> {
    return GET(
      mockRequest(`/api/threads/${THREAD_ID}/ai-reply/stream?messageId=${PARENT_ID}`),
      { params: Promise.resolve({ threadId: THREAD_ID }) }
    );
  }

  it('replays an existing non-empty AI reply without creating a message or calling the LLM', async () => {
    const existingReply = {
      id: 'existing-ai-msg',
      content: 'Previously generated answer.',
      depth: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      senderId: 'ai-user',
      sender: { name: 'Sastram AI', image: null },
    };
    const fakes = installFakes(
      { id: PARENT_ID, content: '@sai what is this?', depth: 0 },
      existingReply
    );

    const response = await callRoute();
    expect(response.status).to.equal(200);

    const { events } = parseSSE(await response.text());
    expect(events.map((event) => event.event)).to.deep.equal(['start', 'token', 'done']);
    const [startEvent, tokenEvent, doneEvent] = events;
    if (!startEvent || !tokenEvent || !doneEvent) throw new Error('expected SSE events');
    expect(JSON.parse(startEvent.data).messageId).to.equal('existing-ai-msg');
    expect(JSON.parse(startEvent.data).depth).to.equal(1);
    expect(JSON.parse(tokenEvent.data).content).to.equal('Previously generated answer.');
    expect(JSON.parse(doneEvent.data)).to.deep.include({ messageId: 'existing-ai-msg', truncated: false });

    expect(fakes.stream).not.toHaveBeenCalled();
    expect(fakes.create).not.toHaveBeenCalled();
    expect(fakes.fetchContext).not.toHaveBeenCalled();
  });

  it('streams into an existing empty AI reply instead of creating a duplicate', async () => {
    const existingReply = {
      id: 'existing-empty-msg',
      content: '   ',
      depth: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      senderId: 'ai-user',
      sender: { name: 'Sastram AI', image: null },
    };
    const fakes = installFakes(
      { id: PARENT_ID, content: '@sai what is this?', depth: 0 },
      existingReply
    );

    const response = await callRoute();
    const { events } = parseSSE(await response.text());

    expect(events.map((event) => event.event)).to.deep.equal(['start', 'token', 'token', 'done']);
    const startEvent = events[0];
    if (!startEvent) throw new Error('expected SSE start event');
    expect(JSON.parse(startEvent.data).messageId).to.equal('existing-empty-msg');
    expect(fakes.stream).toHaveBeenCalledOnce();
    expect(fakes.stream.mock.calls[0]?.[0]?.aiMessageId).to.equal('existing-empty-msg');
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('creates a new AI reply message and streams when none exists (depth folded into parent lookup)', async () => {
    const fakes = installFakes({ id: PARENT_ID, content: '@sai why?', depth: 2 }, null);

    const response = await callRoute();
    const { events } = parseSSE(await response.text());

    expect(events.map((event) => event.event)).to.deep.equal(['start', 'token', 'token', 'done']);
    const startEvent = events[0];
    if (!startEvent) throw new Error('expected SSE start event');
    expect(JSON.parse(startEvent.data).messageId).to.equal('new-ai-msg');
    expect(JSON.parse(startEvent.data).depth).to.equal(3);
    expect(fakes.create).toHaveBeenCalledOnce();
    expect(fakes.create.mock.calls[0]?.[0]).to.deep.include({
      threadId: THREAD_ID,
      parentId: PARENT_ID,
      parentDepth: 2,
      aiUserId: 'ai-user',
    });
    expect(fakes.stream).toHaveBeenCalledOnce();
  });

  it('sends terminal error content and persists it when generation fails', async () => {
    let persisted: unknown;
    installFakes(
      { id: PARENT_ID, content: '@sai why?', depth: 0 },
      null,
      {
        streamError: new Error('API key not valid. Please pass a valid API key. (UNAUTHENTICATED)'),
        onUpdate: (args) => {
          persisted = args;
        },
      }
    );

    const response = await callRoute();
    const { events } = parseSSE(await response.text());

    expect(events.map((event) => event.event)).to.deep.equal(['start', 'error']);
    const errorEvent = events[1];
    if (!errorEvent) throw new Error('expected SSE error event');
    const errorPayload = JSON.parse(errorEvent.data);
    expect(errorPayload.messageId).to.equal('new-ai-msg');
    expect(errorPayload.error).to.equal('Generation failed');
    expect(errorPayload.content).to.contain('API key');
    expect(persisted).to.deep.equal({
      where: { id: 'new-ai-msg' },
      data: { content: errorPayload.content },
    });
  });
});
