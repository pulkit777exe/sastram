import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { act, cleanup, renderHook } from '@testing-library/react';
import { DEFAULT_CONFIG, useSearchConversation } from '@/components/ai-search/use-search-conversation';

describe('useSearchConversation', () => {
  afterEach(() => {
    cleanup();
    sinon.restore();
  });

  it('finishes an answer with its persisted result ID', async () => {
    sinon.stub(globalThis, 'fetch').resolves(new Response(
      'data: {"phase":"reading","sources":[]}\n\n' +
      'data: {"phase":"done","synthesis":{"text":"The answer"},"sessionId":"session-1","resultId":"result-1"}\n\n'
    ));
    const { result } = renderHook(() => useSearchConversation());

    await act(() => result.current.run('Explain server rendering', DEFAULT_CONFIG));

    expect(result.current.appState).to.equal('results');
    expect(result.current.isStreaming).to.equal(false);
    expect(result.current.streamingMessage).to.equal(null);
    expect(result.current.messages[1]).to.include({ text: 'The answer', resultId: 'result-1' });
    expect(result.current.currentSessionId).to.equal('session-1');
  });

  it('retries an interrupted first search without sending it as conversation history', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(new Response('data: {"phase":"searching"}\n\n'));
    fetch.onSecondCall().resolves(new Response('data: {"phase":"done","synthesis":{"text":"Recovered"}}\n\n'));
    const { result } = renderHook(() => useSearchConversation());

    await act(() => result.current.run('Explain server rendering', DEFAULT_CONFIG));
    expect(result.current.appState).to.equal('error');
    expect(result.current.errorMessage).to.include('interrupted');
    expect(result.current.isStreaming).to.equal(false);

    await act(() => result.current.retryLast());
    const retry = JSON.parse(String(fetch.secondCall.args[1]?.body));
    expect(retry.conversationHistory).to.deep.equal([]);
    expect(result.current.appState).to.equal('results');
    expect(result.current.messages.map(({ role }) => role)).to.deep.equal(['user', 'assistant']);
    expect(result.current.messages.at(-1)?.text).to.equal('Recovered');
  });

  it('keeps the regeneration target when retrying a failed regeneration', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(new Response('data: {"phase":"error","message":"Try again"}\n\n'));
    fetch.onSecondCall().resolves(new Response('data: {"phase":"done","synthesis":{"text":"New answer"}}\n\n'));
    const { result } = renderHook(() => useSearchConversation());
    const opts = { sessionId: 'owned-search', forceRefresh: true };

    await act(() => result.current.run('Explain server rendering', DEFAULT_CONFIG, opts));
    await act(() => result.current.retryLast());

    expect(JSON.parse(String(fetch.secondCall.args[1]?.body))).to.include(opts);
  });

  it('bounds long answers before sending follow-up history', async () => {
    const fetch = sinon.stub(globalThis, 'fetch');
    const longAnswer = 'x'.repeat(14_000);
    fetch.onFirstCall().resolves(new Response(
      `data: ${JSON.stringify({ phase: 'done', synthesis: { text: longAnswer } })}\n\n`
    ));
    fetch.onSecondCall().resolves(new Response('data: {"phase":"done","synthesis":{"text":"Follow-up answer"}}\n\n'));
    const { result } = renderHook(() => useSearchConversation());

    await act(() => result.current.run('Explain server rendering', DEFAULT_CONFIG));
    await act(() => result.current.run('What is hydration?', DEFAULT_CONFIG));

    const { conversationHistory } = JSON.parse(String(fetch.secondCall.args[1]?.body));
    expect(conversationHistory).to.deep.equal([
      { role: 'user', content: 'Explain server rendering' },
      { role: 'assistant', content: longAnswer.slice(0, 2000) },
    ]);
    expect(result.current.messages[1]?.text).to.equal(longAnswer);
  });

  it('shows cancellation without calling it a timeout', async () => {
    sinon.stub(globalThis, 'fetch').callsFake((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }));
    const { result } = renderHook(() => useSearchConversation());
    let run!: Promise<void>;
    act(() => { run = result.current.run('Explain server rendering', DEFAULT_CONFIG); });

    await act(async () => {
      result.current.abort();
      await run;
    });

    expect(result.current.errorMessage).to.include('Search canceled');
    expect(result.current.isStreaming).to.equal(false);
  });

  it('ignores the old response after starting a new conversation', async () => {
    let resolveResponse!: (response: Response) => void;
    const pendingResponse = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    sinon.stub(globalThis, 'fetch').returns(pendingResponse);
    const { result } = renderHook(() => useSearchConversation());
    let run!: Promise<void>;
    act(() => { run = result.current.run('Explain server rendering', DEFAULT_CONFIG); });
    expect(result.current.isStreaming).to.equal(true);

    act(() => result.current.newSearch('A new question'));
    await act(async () => {
      resolveResponse(new Response('data: {"phase":"done","synthesis":{"text":"Old answer"}}\n\n'));
      await run;
    });

    expect(result.current.appState).to.equal('idle');
    expect(result.current.query).to.equal('A new question');
    expect(result.current.messages).to.deep.equal([]);
    expect(result.current.streamingMessage).to.equal(null);
  });
});
