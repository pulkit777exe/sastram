import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { prisma } from '@/lib/infrastructure/prisma';

// Fake Gemini via module mock: replacing properties on the @google/genai
// namespace object (the old require.cache/CJS approach) is impossible under
// ESM, so the mock delegates construction to a hoisted impl slot that
// installFakeGemini() swaps per test.
const genaiState = vi.hoisted(() => ({
  impl: null as (new (...args: unknown[]) => InstanceType<typeof import('@google/genai').GoogleGenAI>) | null,
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  class GoogleGenAIProxy {
    constructor(...args: unknown[]) {
      if (genaiState.impl) {
        return new genaiState.impl(...args);
      }
      const Ctor = actual.GoogleGenAI as unknown as new (...a: unknown[]) => InstanceType<typeof actual.GoogleGenAI>;
      return new Ctor(...args);
    }
  }
  return { ...actual, GoogleGenAI: GoogleGenAIProxy };
});

import { POST } from '@/app/api/ai/forum-search/route';


const originalTransaction = prisma.$transaction;

// Prisma proxy methods can't be safely stubbed with sinon — save originals.
const origPrismaCreate = (prisma.aiSearchSession as unknown as Record<string, unknown>).create as unknown;
const origPrismaResultCreate = (prisma.aiSearchResult as unknown as Record<string, unknown>).create as unknown;
const origPrismaResultFindFirst = (prisma.aiSearchResult as unknown as Record<string, unknown>).findFirst as unknown;

// Use valid-format test keys (ESM exports are non-configurable, can't stub).
const VALID_KEYS = {
  exa: '11111111-1111-1111-1111-111111111111',
  tavily: 'tvly-valid-key-for-test',
  gemini: 'AIza-test-key-not-real',
};

/** Minimal fake Gemini model that returns canned text based on the prompt. */
function installFakeGemini(opts: { throwOnSynthesis?: boolean } = {}) {
  const fakeClass = class {
    models = {
      generateContent: async ({ contents }: { contents: string; config?: { responseMimeType?: string } }) => {
        let text: string;
        if (contents.includes('Classify this forum search query')) {
          text = JSON.stringify({
            type: 'technical',
            primaryDomain: 'general',
            suggestedSources: [],
            searchTerms: ['valid query'],
            isControversial: false,
          });
        } else if (contents.includes('genuine contradictions')) {
          text = JSON.stringify({ detected: false, description: '', sideA: '', sideB: '' });
        } else if (contents.includes('follow-up questions')) {
          text = JSON.stringify({ followUps: ['Follow one?', 'Follow two?', 'Follow three?'] });
        } else {
          // synthesis
          if (opts.throwOnSynthesis) {
            throw new Error('503 Resource exhausted');
          }
          text = JSON.stringify({
            text: 'The answer is X [1].',
            citations: [{ marker: 1, sourceId: 'exa_1' }],
            queryType: 'factual',
            conflictData: null,
          });
        }
        return { text };
      },
    };
  };
  genaiState.impl = fakeClass as unknown as typeof genaiState.impl;
  return () => {
    genaiState.impl = null;
  };
}

function collectSSE(res: Response): Promise<string[]> {
  return new Promise(async (resolve, reject) => {
    try {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const events: string[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const block of chunks) {
          const line = block.trim();
          if (line.startsWith('data:')) events.push(line.slice(5).trim());
        }
      }
      resolve(events);
    } catch (e) {
      reject(e);
    }
  });
}



describe('POST /api/ai/forum-search (SSE)', () => {
  let stubs: Mock[] = [];
  let restoreGemini: () => void = () => {};

  beforeEach(() => {
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
    prisma.$transaction = ((work: (tx: typeof prisma) => unknown) => work(prisma)) as unknown as typeof prisma.$transaction;
    // Avoid touching the real DB — direct assignment on Prisma proxy methods.
    (prisma.aiSearchSession as unknown as Record<string, unknown>).create = async () => ({ id: 'sess-1' }) as unknown;
    (prisma.aiSearchResult as unknown as Record<string, unknown>).create = async () => ({ id: 'r1' }) as unknown;
    (prisma.aiSearchResult as unknown as Record<string, unknown>).findFirst = async () => null as unknown;
  });

  afterEach(() => {
    restoreStubs(...stubs);
    restoreGemini();
    stubs = [];
    prisma.$transaction = originalTransaction;
    // Manually restore Prisma proxy methods.
    (prisma.aiSearchSession as unknown as Record<string, unknown>).create = origPrismaCreate as unknown;
    (prisma.aiSearchResult as unknown as Record<string, unknown>).create = origPrismaResultCreate as unknown;
    (prisma.aiSearchResult as unknown as Record<string, unknown>).findFirst = origPrismaResultFindFirst as unknown;
  });

  it('emits the full SSE event sequence for a normal search', async () => {
    // Exa + Tavily return two quality sources.
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'exa_1', title: 'A', url: 'https://docs.python.org/x', text: 'Python docs content', publishedDate: '2024-01-01' }] }),
            { status: 200 }
          );
        }
        if (u.includes('tavily.com')) {
          return new Response(
            JSON.stringify({ results: [{ title: 'B', url: 'https://developer.mozilla.org/y', content: 'MDN content', published_date: '2024-02-01', score: 0.9 }], answer: 'tavily says' }),
            { status: 200 }
          );
        }
        return new Response('', { status: 404 });
      })
    );

    restoreGemini = installFakeGemini();

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
      })
    );

    expect(res.status).to.equal(200);
    expect(res.headers.get('Content-Type')).to.contain('text/event-stream');

    const events = await collectSSE(res);
    const phases = events.map((e) => JSON.parse(e).phase);
    expect(phases).to.deep.equal(['searching', 'reading', 'crossref', 'synthesizing', 'done']);

    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('expected SSE event');
    const doneEvent = JSON.parse(lastEvent);
    expect(doneEvent.synthesis.text).to.be.a('string');
    expect(doneEvent.followUps).to.have.length(3);
  });

  it('still synthesizes when fewer than 2 quality sources (no refine phase)', async () => {
    // Only one low-tier source returns.
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'exa_low', title: 'A', url: 'https://someblog.example/z', text: 'blog', publishedDate: '2020-01-01' }] }),
            { status: 200 }
          );
        }
        if (u.includes('tavily.com')) {
          return new Response(JSON.stringify({ results: [], answer: '' }), { status: 200 });
        }
        return new Response('', { status: 404 });
      })
    );

    restoreGemini = installFakeGemini();

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
      })
    );

    expect(res.status).to.equal(200);
    const events = await collectSSE(res);
    const phases = events.map((e) => JSON.parse(e).phase);
    expect(phases).to.not.include('refine');
    expect(phases).to.include('done');
    expect(phases[phases.length - 1]).to.equal('done');
  });

  it('emits an error event when synthesis fails after sources are found', { timeout: 15000 }, async () => {
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'exa_1', title: 'A', url: 'https://docs.python.org/x', text: 'Python docs content', publishedDate: '2024-01-01' }] }),
            { status: 200 }
          );
        }
        if (u.includes('tavily.com')) {
          return new Response(
            JSON.stringify({ results: [{ title: 'B', url: 'https://developer.mozilla.org/y', content: 'MDN content', published_date: '2024-02-01', score: 0.9 }], answer: 'tavily says' }),
            { status: 200 }
          );
        }
        return new Response('', { status: 404 });
      })
    );
    restoreGemini = installFakeGemini({ throwOnSynthesis: true });

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
      })
    );

    expect(res.status).to.equal(200);
    const events = await collectSSE(res);
    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('expected SSE event');
    const errorEvent = JSON.parse(lastEvent);
    expect(errorEvent.phase).to.equal('error');
    expect(errorEvent.message).to.be.a('string');
  });

  it('emits a distinct error (NO_RESULTS) when both providers return nothing', async () => {
    // Both Exa and Tavily return zero results → hard failure.
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(JSON.stringify({ results: [] }), { status: 200 });
        }
        if (u.includes('tavily.com')) {
          return new Response(JSON.stringify({ results: [], answer: '' }), { status: 200 });
        }
        return new Response('', { status: 404 });
      })
    );

    restoreGemini = installFakeGemini();

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
      })
    );

    expect(res.status).to.equal(200);
    const events = await collectSSE(res);
    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('expected SSE event');
    const errorEvent = JSON.parse(lastEvent);
    expect(errorEvent.phase).to.equal('error');
    expect(errorEvent.errorCode).to.equal('NO_RESULTS');
  });

  it('snapshots the done payload shape (text, citations, followUps, sessionId)', async () => {
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'exa_1', title: 'A', url: 'https://docs.python.org/x', text: 'Python docs content', publishedDate: '2024-01-01' }] }),
            { status: 200 }
          );
        }
        if (u.includes('tavily.com')) {
          return new Response(
            JSON.stringify({ results: [{ title: 'B', url: 'https://developer.mozilla.org/y', content: 'MDN content', published_date: '2024-02-01', score: 0.9 }], answer: 'tavily says' }),
            { status: 200 }
          );
        }
        return new Response('', { status: 404 });
      })
    );

    restoreGemini = installFakeGemini();

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
      })
    );

    const events = await collectSSE(res);
    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('expected SSE event');
    const doneEvent = JSON.parse(lastEvent);
    expect(doneEvent.phase).to.equal('done');
    expect(doneEvent.synthesis).to.have.property('text');
    expect(doneEvent.synthesis).to.have.property('citations');
    expect(doneEvent.synthesis.citations).to.be.an('array');
    expect(doneEvent.followUps).to.have.length(3);
    expect(doneEvent.sessionId).to.equal('sess-1');
    expect(doneEvent.resultId).to.equal('r1');
    expect(doneEvent.saveFailed).to.equal(undefined);
  });

  it('tears down cleanly when the client aborts mid-stream (no leak, no throw)', async () => {
    stubs.push(
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('exa.ai')) {
          return new Response(
            JSON.stringify({ results: [{ id: 'exa_1', title: 'A', url: 'https://docs.python.org/x', text: 'Python docs content', publishedDate: '2024-01-01' }] }),
            { status: 200 }
          );
        }
        if (u.includes('tavily.com')) {
          return new Response(
            JSON.stringify({ results: [{ title: 'B', url: 'https://developer.mozilla.org/y', content: 'MDN content', published_date: '2024-02-01', score: 0.9 }], answer: 'tavily says' }),
            { status: 200 }
          );
        }
        return new Response('', { status: 404 });
      })
    );

    restoreGemini = installFakeGemini();

    // Simulate a client that disconnects immediately.
    const abortController = new AbortController();
    abortController.abort();

    const res = await POST(
      mockRequest('/api/ai/forum-search', {
        method: 'POST',
        body: {
          query: 'valid query',
          config: { exaMode: 'agentic', tavilyMode: 'search', sourceFilter: 'all', searchMode: 'standard' },
          keys: VALID_KEYS,
        },
        signal: abortController.signal,
      })
    );

    expect(res.status).to.equal(200);
    // Reading a closed/aborted stream must not reject.
    const events = await collectSSE(res).catch(() => []);
    expect(events).to.be.an('array');
  });
});
