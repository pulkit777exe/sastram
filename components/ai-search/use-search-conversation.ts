'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { toasts } from '@/lib/utils/toast';
import type { SSEEvent } from '@/modules/ai-search/route-helpers';
import type { HistoryItem } from '@/components/ai-search/sai-search-layout';
import { getStoredApiKeys, type ApiKeyIssue } from '@/components/ai-search/ApiKeysModal';
import { parseSSE } from '@/lib/utils/sse';
import { SEARCH_HISTORY_LIMITS } from '@/modules/ai-search/types';
import type { SearchConfig, Source, SynthesisResult, Citation, ResearchEvidence } from '@/modules/ai-search/types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  query: string;
  text?: string;
  sources?: Source[];
  citations?: Citation[];
  followUps?: string[];
  conflictData?: SynthesisResult['conflictData'];
  queryType?: SynthesisResult['queryType'];
  sourceCount?: number;
  sessionId?: string;
  resultId?: string;
  publicSourceOnly?: boolean;
  saveFailed?: boolean;
  evidence?: ResearchEvidence[];
  timestamp: number;
}

export type AppState = 'idle' | 'loading' | 'results' | 'error' | 'blocked';

export const DEFAULT_CONFIG: SearchConfig = {
  exaMode: 'agentic',
  tavilyMode: 'search',
  sourceFilter: 'all',
  searchMode: 'pro',
};

export const SEARCH_PHASES: { id: string; label: string }[] = [
  { id: 'searching', label: 'Searching' },
  { id: 'reading', label: 'Reading' },
  { id: 'crossref', label: 'Cross-referencing' },
  { id: 'synthesizing', label: 'Synthesizing' },
];

function buildConversationHistory(messages: ChatMessage[]) {
  const completed = messages.filter((message, index) =>
    message.role === 'assistant' || messages[index + 1]?.role === 'assistant'
  );
  const history = [];
  let remaining: number = SEARCH_HISTORY_LIMITS.total;
  for (const { role, text, query } of completed.slice(-10).reverse()) {
    if (remaining === 0) break;
    const content = (text || query).slice(0, Math.min(remaining, SEARCH_HISTORY_LIMITS.message));
    remaining -= content.length;
    history.push({ role, content });
  }
  return history.reverse();
}

function createMessage(role: ChatMessage['role'], query: string): ChatMessage {
  return { id: crypto.randomUUID(), role, query, timestamp: Date.now() };
}

function validateQuery(q: string): string | null {
  const trimmed = q.trim();
  if (!trimmed || trimmed.length < 3) {
    toasts.error('Query too short', 'Please enter at least 3 characters.');
    return null;
  }
  if (trimmed.length > 500) {
    toasts.error('Query too long', 'Please keep your query under 500 characters.');
    return null;
  }
  return trimmed;
}

interface PendingSearch {
  query: string;
  config: SearchConfig;
  sessionId?: string;
  forceRefresh?: boolean;
}

function parseSearchEvent(data: string): SSEEvent | null {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function buildRequestBody(
  query: string,
  config: SearchConfig,
  keys: Partial<{ exa: string; tavily: string; gemini: string }>,
  conversationHistory: { role: string; content: string }[],
  sessionId?: string,
  forceRefresh?: boolean
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    query,
    config,
    keys: { exa: keys.exa || undefined, tavily: keys.tavily || undefined, gemini: keys.gemini || undefined },
    conversationHistory,
  };
  if (sessionId) body.sessionId = sessionId;
  if (forceRefresh) body.forceRefresh = true;
  return body;
}

function buildFinalizedMessage(
  base: ChatMessage,
  event: Extract<SSEEvent, { phase: 'done' }>
): ChatMessage {
  return {
    ...base,
    text: event.synthesis?.text || base.text,
    sources: event.sources ?? base.sources,
    citations: event.synthesis?.citations,
    followUps: event.followUps,
    conflictData: event.synthesis?.conflictData,
    queryType: event.synthesis?.queryType,
    sourceCount: event.synthesis?.sourceCount,
    sessionId: event.sessionId ?? base.sessionId,
    resultId: event.resultId,
    publicSourceOnly: event.publicSourceOnly,
    saveFailed: event.saveFailed,
    evidence: event.synthesis?.evidence ?? base.evidence,
  };
}

async function readSearchResponse(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SSEEvent) => boolean,
  isCurrent: () => boolean
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (isCurrent()) {
      const { done, value } = await reader.read();
      if (!isCurrent()) return;
      if (done) {
        onEvent({ phase: 'error', message: 'The answer was interrupted. Try your search again.' });
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      const { events, remaining } = parseSSE(buffer);
      buffer = remaining;
      for (const { data } of events) {
        const event = parseSearchEvent(data);
        if (event && onEvent(event)) return;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function useSearchConversation(initialQuery: string = '') {
  const [appState, setAppState] = useState<AppState>('idle');
  const [query, setQuery] = useState(initialQuery);
  const [lastConfig, setLastConfig] = useState<SearchConfig>(DEFAULT_CONFIG);
  const [errorMessage, setErrorMessage] = useState('');
  const isStreaming = appState === 'loading';
  const [slowHint, setSlowHint] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [currentSessionId, setCurrentSessionId] = useState<string | undefined>(undefined);
  const [currentStep, setCurrentStep] = useState(0);
  const taskFailed = appState === 'error' || appState === 'blocked';
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
  const [, startTransition] = useTransition();

  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string | undefined>(undefined);
  const pendingSearchRef = useRef<PendingSearch | null>(null);
  const lastAttemptRef = useRef<(PendingSearch & { messageId: string }) | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const run = useCallback(
    async (
      q: string,
      config: SearchConfig,
      { sessionId, forceRefresh = false, messageId }: Omit<PendingSearch, 'query' | 'config'> & { messageId?: string } = {}
    ) => {
      const trimmed = validateQuery(q);
      if (!trimmed || abortRef.current) return;
      const keys = getStoredApiKeys();
      pendingSearchRef.current = null;

      const effectiveSessionId = sessionId ?? sessionIdRef.current;
      const userMessage = createMessage('user', trimmed);
      if (messageId) userMessage.id = messageId;
      lastAttemptRef.current = { query: trimmed, config, sessionId: effectiveSessionId, forceRefresh, messageId: userMessage.id };
      let assistantMessage = createMessage('assistant', trimmed);

      setQuery('');
      setLastConfig(config);
      setErrorMessage('');
      startTransition(() => {
        setAppState('loading');
        setSlowHint(false);
        setCurrentStep(0);
        setIsOffline(!navigator.onLine);
        setMessages((previous) => messageId ? [...previous.filter((message) => message.id !== messageId), userMessage] : [...previous, userMessage]);
        setStreamingMessage(assistantMessage);
      });

      const controller = new AbortController();
      abortRef.current = controller;
      const isCurrent = () => abortRef.current === controller;
      const clientTimeout = setTimeout(() => controller.abort('timeout'), 28_000);
      let slowTimer: ReturnType<typeof setTimeout> | undefined;
      const armSlowTimer = (phase: SSEEvent['phase']) => {
        clearTimeout(slowTimer);
        setSlowHint(false);
        slowTimer = setTimeout(() => {
          if (isCurrent()) setSlowHint(true);
        }, phase === 'synthesizing' ? 25_000 : 12_000);
      };
      const failSearch = (message: string, state: 'error' | 'blocked' = 'error') => {
        setErrorMessage(message);
        setAppState(state);
      };
      armSlowTimer('searching');

      try {
        const conversationHistory = forceRefresh ? [] : buildConversationHistory(messagesRef.current);
        const body = buildRequestBody(trimmed, config, keys, conversationHistory, effectiveSessionId, forceRefresh);

        const response = await fetch('/api/ai/forum-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!isCurrent()) return;
        if (response.status === 401 || response.status === 429) {
          if (response.status === 401) {
            toasts.error('Authentication required', 'Please sign in again.');
          } else {
            const retryAfter = response.headers.get('Retry-After');
            toasts.error('Rate limit exceeded', retryAfter ? `Please wait ${retryAfter} seconds.` : 'Please wait a moment before searching again.');
          }
          setAppState('idle');
          return;
        }
        if (response.status === 415) {
          failSearch('Unsupported request format.');
          return;
        }
        if (response.status === 503) {
          const message = 'Our AI is experiencing high demand right now. Please try again in a moment.';
          failSearch(message);
          toasts.error('Search failed', message);
          return;
        }

        if (!response.ok || !response.body) {
          const data = (await response.json().catch(() => ({}))) as {
            error?: {
              code?: string;
              message?: string;
              details?: { missingKeys?: ApiKeyIssue[]; invalidKeys?: ApiKeyIssue[] };
            };
          };
          if (!isCurrent()) return;
          const apiError = data.error;

          if (apiError?.code === 'MISSING_API_KEYS' || apiError?.code === 'INVALID_API_KEYS') {
            // Keep the query pending, roll the optimistic bubbles back, and
            // let the key dialog retry once the user supplies valid keys.
            pendingSearchRef.current = { query: trimmed, config, sessionId: effectiveSessionId, forceRefresh };
            setMessages((prev) => prev.filter((message) => message.id !== userMessage.id));
            setCurrentStep(0);
            setAppState('idle');
            window.dispatchEvent(new CustomEvent('sastram:open-api-keys', {
              detail: {
                code: apiError.code,
                message: apiError.message ?? 'Add your API keys to continue.',
                missingKeys: apiError.details?.missingKeys ?? [],
                invalidKeys: apiError.details?.invalidKeys ?? [],
              },
            }));
            return;
          }

          const msg =
            (typeof apiError?.message === 'string' ? apiError.message : null) ||
            `Search failed (${response.status}). Please try again.`;
          failSearch(msg);
          toasts.error('Search failed');
          return;
        }

        await readSearchResponse(response.body, (event) => {
          switch (event.phase) {
            case 'done': {
              if (event.sessionId) {
                sessionIdRef.current = event.sessionId;
                setCurrentSessionId(event.sessionId);
              }
              const answer = buildFinalizedMessage(assistantMessage, event);
              setMessages((previous) => [...previous, answer]);
              setCurrentStep(SEARCH_PHASES.length);
              setAppState('results');
              return true;
            }
            case 'blocked':
              failSearch(event.message || 'Search blocked by quota or usage cap.', 'blocked');
              return true;
            case 'error': {
              const message = event.message || 'Search failed. Please try again.';
              failSearch(message);
              toasts.error('Search failed', message);
              return true;
            }
            default: {
              const step = SEARCH_PHASES.findIndex(({ id }) => id === event.phase);
              if (step === -1) return false;
              armSlowTimer(event.phase);
              setCurrentStep(step);
              if (event.phase === 'reading' && event.sources) {
                assistantMessage = { ...assistantMessage, sources: event.sources };
                setStreamingMessage(assistantMessage);
              }
              return false;
            }
          }
        }, isCurrent);
      } catch {
        if (!isCurrent()) return;
        if (controller.signal.reason === 'canceled') {
          failSearch('Search canceled. Try again when you’re ready.');
        } else if (controller.signal.aborted) {
          failSearch('Request timed out. Please try again with a simpler query.');
        } else if (!navigator.onLine) {
          setIsOffline(true);
          failSearch('You appear to be offline. Check your connection and try again.');
        } else {
          failSearch('Network error. Please check your connection and try again.');
          toasts.error('Search failed');
        }
      } finally {
        clearTimeout(clientTimeout);
        clearTimeout(slowTimer);
        if (isCurrent()) {
          abortRef.current = null;
          setSlowHint(false);
          setStreamingMessage(null);
        }
      }
    },
    []
  );

  useEffect(() => {
    const resumePendingSearch = () => {
      const pending = pendingSearchRef.current;
      if (pending) void run(pending.query, pending.config, pending);
    };
    window.addEventListener('sastram:api-keys-saved', resumePendingSearch);
    return () => window.removeEventListener('sastram:api-keys-saved', resumePendingSearch);
  }, [run]);

  useEffect(() => () => {
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
  }, []);

  const newSearch = useCallback(
    (initial: string) => {
      abortRef.current?.abort();
      abortRef.current = null;
      setAppState('idle');
      setErrorMessage('');
      setSlowHint(false);
      setIsOffline(false);
      setCurrentSessionId(undefined);
      sessionIdRef.current = undefined;
      setCurrentStep(0);
      setQuery(initial);
      setMessages(() => []);
      setStreamingMessage(null);
      pendingSearchRef.current = null;
      lastAttemptRef.current = null;
    },
    []
  );

  const selectSession = useCallback(
    (item: HistoryItem) => {
      abortRef.current?.abort();
      abortRef.current = null;
      setErrorMessage('');
      setSlowHint(false);
      setCurrentStep(SEARCH_PHASES.length);
      setCurrentSessionId(item.id);
      sessionIdRef.current = item.id;
      setAppState('results');
      setStreamingMessage(null);

      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        query: item.query,
        timestamp: new Date(item.createdAt).getTime(),
      };
      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        query: item.query,
        text: item.synthesis,
        sources: item.sources ?? [],
        citations: item.citations ?? [],
        followUps: item.followUps ?? [],
        conflictData: (item.conflictData as SynthesisResult['conflictData']) ?? {
          detected: false,
          description: '',
          sideA: '',
          sideB: '',
        },
        queryType: (item.queryType as SynthesisResult['queryType']) || 'technical',
        sourceCount: item.sourceCount,
        sessionId: item.id,
        resultId: item.resultId,
        publicSourceOnly: item.publicSourceOnly,
        evidence: item.evidence ?? [],
        timestamp: new Date(item.createdAt).getTime(),
      };
      setMessages(() => [userMsg, assistantMsg]);
      setQuery('');
      pendingSearchRef.current = null;
      lastAttemptRef.current = null;
    },
    []
  );

  const abort = useCallback(() => {
    abortRef.current?.abort('canceled');
  }, []);

  const retryLast = useCallback(async () => {
    const attempt = lastAttemptRef.current;
    if (attempt) await run(attempt.query, attempt.config, attempt);
  }, [run]);

  const regenerate = useCallback(() => {
    const lastAssistant = [...messagesRef.current].reverse().find((m) => m.role === 'assistant' && m.sessionId && m.query);
    const sessionId = lastAssistant?.sessionId ?? sessionIdRef.current;
    const queryText = lastAssistant?.query ?? [...messagesRef.current].reverse().find((m) => m.role === 'user')?.query;
    if (!sessionId || !queryText || isStreaming) return;
    void run(queryText, lastConfig, { sessionId, forceRefresh: true });
  }, [isStreaming, lastConfig, run]);

  return {
    appState,
    query,
    lastConfig,
    errorMessage,
    isStreaming,
    slowHint,
    isOffline,
    currentSessionId,
    currentStep,
    taskFailed,
    messages,
    streamingMessage,
    setQuery,
    run,
    newSearch,
    selectSession,
    abort,
    regenerate,
    retryLast,
  };
}
