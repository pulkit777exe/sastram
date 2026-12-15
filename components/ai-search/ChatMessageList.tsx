'use client';

import { useEffect, useRef, useState } from 'react';
import { Clock, AlertCircle, X, ArrowDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SynthesisCard } from '@/components/ai-search/SynthesisCard';
import { TaskSteps } from '@/components/ai-search/TaskSteps';
import type { ChatMessage, AppState } from '@/components/ai-search/use-search-conversation';
import { SEARCH_PHASES } from '@/components/ai-search/use-search-conversation';
import type { RetryStyle, FeedbackType } from '@/components/ai-search/StreamingText';
import type { Citation } from '@/modules/ai-search/types';
import { SaiViewTransition } from '@/components/ui/view-transition';

const FIRST_SYNTHESIS_VT_NAME = 'ai-search-first-synthesis';
const SCROLL_PIN_THRESHOLD_PX = 96;

function ChatMessageBubble({
  message,
  onFollowUp,
  onRetry,
  onFeedback,
  isLatest,
  onRegenerate,
}: {
  message: ChatMessage;
  onFollowUp: (q: string) => void;
  onRetry: (style: RetryStyle) => void;
  onFeedback: (type: FeedbackType, reason?: string) => void;
  isLatest: boolean;
  onRegenerate?: () => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] wrap-anywhere rounded-card bg-sai-accent-tint border border-sai-accent/20 px-4 py-2.5 text-sm text-ink">
          {message.query}
        </div>
      </div>
    );
  }

  if (!message.text) return null;

  const citations: Citation[] = message.citations ?? [];

  return (
    <div className="space-y-3">
      <SynthesisCard
        text={message.text}
        citations={citations}
        sources={message.sources}
        conflictData={message.conflictData}
        sourceCount={message.sourceCount ?? 0}
        queryType={message.queryType ?? 'technical'}
        query={message.query}
        sessionId={message.sessionId}
        resultId={message.resultId}
        publicSourceOnly={message.publicSourceOnly}
        saveFailed={message.saveFailed}
        evidence={message.evidence}
        isStreaming={false}
        fromHistory={true}
        onRetry={isLatest ? onRetry : undefined}
        onFeedback={isLatest ? onFeedback : undefined}
        onRegenerate={isLatest && message.sessionId ? onRegenerate : undefined}
      />

          {isLatest && message.followUps && message.followUps.length > 0 && (
        <div className="flex flex-col gap-2 max-w-full">
          {message.followUps.map((f) => (
            <Button
              key={f}
              variant="outline"
              size="sm"
              className="w-full max-w-full justify-start items-start text-left h-auto min-h-10 !whitespace-normal break-words text-wrap px-4 py-2.5 text-sm leading-snug text-ink bg-surface border-line hover:bg-hover hover:border-line-strong"
              onClick={() => onFollowUp(f)}
            >
              <span className="flex-1 min-w-0 break-words whitespace-normal text-left">{f}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ChatMessageListProps {
  messages: ChatMessage[];
  streamingMessage: ChatMessage | null;
  appState: AppState;
  currentStep: number;
  taskFailed: boolean;
  slowHint: boolean;
  errorMessage: string;
  isOffline: boolean;
  onFollowUp: (q: string) => void;
  onRetry: (style: RetryStyle) => void;
  onFeedback: (type: FeedbackType, reason?: string) => void;
  onNewSearch: () => void;
  onRetryLast?: () => void;
  onAbort?: () => void;
  onRegenerate?: () => void;
}

export function ChatMessageList({
  messages,
  streamingMessage,
  appState,
  currentStep,
  taskFailed,
  slowHint,
  errorMessage,
  isOffline,
  onFollowUp,
  onRetry,
  onFeedback,
  onNewSearch,
  onRetryLast,
  onAbort,
  onRegenerate,
}: ChatMessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const previousMessageCountRef = useRef(messages.length);
  const previousStreamingIdRef = useRef<string | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  useEffect(() => {
    const grew = messages.length > previousMessageCountRef.current;
    previousMessageCountRef.current = messages.length;
    const streamStarted = streamingMessage !== null && streamingMessage.id !== previousStreamingIdRef.current;
    previousStreamingIdRef.current = streamingMessage?.id ?? null;

    if ((grew && messages.at(-1)?.role === 'user') || streamStarted) {
      shouldAutoScrollRef.current = true;
      setShowJumpToLatest(false);
    }
    if (!shouldAutoScrollRef.current) return;

    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollHeight;
    // Guard for jsdom/browsers without smooth scrolling support.
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top, behavior: 'auto' });
    } else {
      el.scrollTop = top;
    }
  }, [messages, streamingMessage, appState]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_PIN_THRESHOLD_PX;
    shouldAutoScrollRef.current = atBottom;
    setShowJumpToLatest(!atBottom && (messages.length > 0 || streamingMessage !== null));
  }

  function jumpToLatest() {
    shouldAutoScrollRef.current = true;
    setShowJumpToLatest(false);
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }

  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full flex-1 overflow-y-auto overscroll-contain px-4 md:px-6 py-6"
      >
        <div className="max-w-3xl mx-auto space-y-6">
        {messages.map((msg) => (
          <ChatMessageBubble
            key={msg.id}
            message={msg}
            onFollowUp={onFollowUp}
            onRetry={onRetry}
            onFeedback={onFeedback}
            isLatest={msg.id === messages[messages.length - 1]?.id}
            onRegenerate={onRegenerate}
          />
        ))}

        {streamingMessage && appState === 'loading' && (
          <div className="space-y-4">
            <TaskSteps
              steps={SEARCH_PHASES}
              current={currentStep}
              failed={taskFailed}
              label="Search progress"
            />
            {streamingMessage.sources && streamingMessage.sources.length > 0 && (
              <p className="text-xs text-ink-3">
                Found {streamingMessage.sources.length} source{streamingMessage.sources.length !== 1 ? 's' : ''} — cross-referencing…
              </p>
            )}

            {slowHint && (
              <output className="block text-xs text-ink-2 motion-safe:animate-pulse">
                This is taking longer than usual — still working on it…
              </output>
            )}

            {onAbort && (
              <div className="flex justify-start">
                <Button variant="ghost" size="sm" onClick={onAbort} className="min-h-11 gap-1.5 text-xs text-ink-3 hover:text-ink">
                  <X size={12} />
                  Cancel search
                </Button>
              </div>
            )}

            {streamingMessage.text && (
              <SaiViewTransition name={FIRST_SYNTHESIS_VT_NAME} update="none">
                <SynthesisCard
                  text={streamingMessage.text}
                  citations={streamingMessage.citations}
                  sources={streamingMessage.sources}
                  conflictData={streamingMessage.conflictData}
                  sourceCount={streamingMessage.sourceCount ?? 0}
                  queryType={streamingMessage.queryType ?? 'technical'}
                  query={streamingMessage.query}
                  sessionId={streamingMessage.sessionId}
                  evidence={streamingMessage.evidence}
                  isStreaming={true}
                  fromHistory={false}
                />
              </SaiViewTransition>
            )}

            {!streamingMessage.text && (
              <div className="bg-surface border border-line rounded-card p-5 shadow-card space-y-4">
                <div className="flex items-center gap-2">
                  <div className="size-4 rounded-full bg-hover animate-pulse" />
                  <div className="h-3 w-24 bg-hover rounded-full animate-pulse" />
                  <div className="ml-auto h-3 w-12 bg-hover rounded-full animate-pulse" />
                </div>
                <div className="space-y-2">
                  <div className="h-3 w-full bg-hover rounded-full animate-pulse" />
                  <div className="h-3 w-5/6 bg-hover rounded-full animate-pulse" />
                  <div className="h-3 w-4/6 bg-hover rounded-full animate-pulse" />
                </div>
                <div className="flex gap-1.5 pt-1">
                  <div className="h-4 w-14 bg-hover rounded-full animate-pulse" />
                  <div className="h-4 w-14 bg-hover rounded-full animate-pulse" />
                  <div className="h-4 w-14 bg-hover rounded-full animate-pulse" />
                </div>
              </div>
            )}
          </div>
        )}

        {appState === 'blocked' && (
          <div className="w-full flex flex-col items-center pt-8 pb-4 text-center">
            <div className="w-12 h-12 rounded-full bg-hover flex items-center justify-center mb-4">
              <Clock size={20} className="text-ink-2" />
            </div>
            <h2 className="text-lg font-semibold mb-2 text-ink">Search limit reached</h2>
            <p role="alert" className="text-sm text-ink-2 max-w-md mb-6">{errorMessage}</p>
            <p className="text-xs text-ink-3">
              This resets automatically — no need to retry right now.
            </p>
          </div>
        )}

        {appState === 'error' && (
          <div className="w-full flex flex-col items-center pt-8 pb-4 text-center">
            <div className="w-12 h-12 rounded-full bg-sai-red/10 flex items-center justify-center mb-4">
              <AlertCircle size={20} className="text-sai-red" />
            </div>
            <h2 className="text-lg font-semibold mb-2 text-ink">
              {isOffline ? "You're offline" : 'Something went wrong'}
            </h2>
            <p role="alert" className="text-sm text-ink-2 max-w-md mb-6">{errorMessage}</p>
            <div className="flex gap-2">
              <Button
                onClick={() => (onRetryLast ? onRetryLast() : onNewSearch())}
                className="px-4 py-2 text-sm font-medium"
              >
                {isOffline ? 'Retry when back online' : 'Try Again'}
              </Button>
              {onRetryLast && (
                <Button variant="outline" onClick={onNewSearch} className="px-4 py-2 text-sm font-medium">
                  New search
                </Button>
              )}
            </div>
          </div>
        )}
        </div>
      </div>

      {showJumpToLatest && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={jumpToLatest}
            className="pointer-events-auto h-8 gap-1.5 rounded-full bg-surface/95 px-3 text-xs shadow-overlay backdrop-blur"
          >
            <ArrowDown size={13} />
            Latest
          </Button>
        </div>
      )}
    </div>
  );
}
