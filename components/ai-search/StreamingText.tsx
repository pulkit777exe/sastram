'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Citation, Source } from '@/modules/ai-search/types';
import { toasts } from '@/lib/utils/toast';
import { isSafePublicUrl } from "@/lib/services/content-safety";
import { Button } from '@/components/ui/button';

/* ─────────────────────────────────────────────────────────
 * STREAMING TEXT
 * Words resolve out of blur, inline source chips appear in
 * context, then actions and follow-up prompts become usable.
 * ───────────────────────────────────────────────────────── */

// Word entrance cadence + length of the stream-in animation (must match the
// duration applied below so reveal-settled timing stays accurate).
const WORD_MS = 30;
const WORD_ANIM_MS = 420;
const WORD_ANIM_EASING = 'cubic-bezier(0.22,0.61,0.25,1)';

export type Token = { text: string; cite?: Source };

export type FeedbackType = 'up' | 'down';

export type RetryStyle = 'same' | 'professional' | 'general' | 'tactical';

interface StreamingTextProps {
  text: string;
  sources?: Source[];
  citations?: Citation[];
  onCiteClick?: (sourceId: string) => void;
  onDone?: () => void;
  isStreaming: boolean;
  fromHistory?: boolean;
  onRetry?: (style: RetryStyle) => void;
  onFeedback?: (type: FeedbackType, reason?: string) => void;
}

function SourceChip({ source, onCiteClick }: { source: Source; onCiteClick?: (sourceId: string) => void }) {
  return (
    <a
      href={isSafePublicUrl(source.url) ? source.url : "#"}
      target="_blank"
      rel="noreferrer"
      onClick={() => onCiteClick?.(source.id)}
      className="ml-0 mr-1 inline-flex h-4.5 translate-y-[-1px] items-center gap-1 rounded-control
        bg-inset pr-[3px] pl-[3px] align-middle font-mono text-[10.5px] text-ink-2 shadow-hairline
        transition-colors duration-150 hover:bg-hover hover:text-ink"
      style={{ animation: 'pop-in 250ms cubic-bezier(0.23,1,0.32,1) both' }}
    >
      <span className="size-3 rounded-sm bg-ink/10 flex items-center justify-center text-ink-3">
        <svg width="8" height="8" viewBox="0 0 16 16" fill="currentColor">
          <path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm7.5-6.923c-.67.204-1.335.82-1.887 1.855A7.97 7.97 0 0 0 5.145 4H7.5V1.077zM4.09 4a9.267 9.267 0 0 1 .64-1.539 6.7 6.7 0 0 1 .597-.933A7.025 7.025 0 0 0 2.255 4H4.09zm-.582 3.5c.03-.877.138-1.718.312-2.5H1.674a6.958 6.958 0 0 0-.656 2.5h2.49zM4.847 5a12.5 12.5 0 0 0-.338 2.5H7.5V5H4.847zM8.5 5v2.5h2.99a12.495 12.495 0 0 0-.337-2.5H8.5zM4.51 8.5a12.5 12.5 0 0 0 .337 2.5H7.5V8.5H4.51zm3.99 0V11h2.653c.187-.765.306-1.608.338-2.5H8.5zM5.145 12c.138.386.295.744.468 1.068.552 1.035 1.218 1.65 1.887 1.855V12H5.145zm.182 2.472a6.696 6.696 0 0 1-.597-.933A9.268 9.268 0 0 1 4.09 12H2.255a7.024 7.024 0 0 0 3.072 2.472zM3.82 11a13.652 13.652 0 0 1-.312-2.5h-2.49c.062.89.291 1.733.656 2.5H3.82zm6.853 3.472A7.024 7.024 0 0 0 13.745 12H11.91a9.27 9.27 0 0 1-.64 1.539 6.688 6.688 0 0 1-.597.933zM8.5 12v2.923c.67-.204 1.335-.82 1.887-1.855.173-.324.33-.682.468-1.068H8.5zm3.68-1h2.146c.365-.767.594-1.61.656-2.5h-2.49a13.65 13.65 0 0 1-.312 2.5zm2.802-3.5a6.959 6.959 0 0 0-.656-2.5H12.18c.174.782.282 1.623.312 2.5h2.49zM11.27 2.461c.247.464.462.98.64 1.539h1.835a7.024 7.024 0 0 0-3.072-2.472c.218.284.418.598.597.933zM10.855 4a7.966 7.966 0 0 0-.468-1.068C9.835 1.897 9.17 1.282 8.5 1.077V4h2.355z"/>
        </svg>
      </span>
      <span className="max-w-[80px] truncate">{source.domain}</span>
    </a>
  );
}

// Matches citation markers like [1], [12] — named constant for readability
const CITATION_RE = /\[(\d+)\]/g;

/**
 * Parse text with [n] markers into word tokens and citation tokens.
 * Markers resolve through the citations list (marker -> sourceId -> Source);
 * markers with no matching citation are dropped (orphans stripped, no
 * positional fallback).
 */
export function buildTokens(text: string, sources: Source[], citations: Citation[] = []): Token[] {
  const tokens: Token[] = [];

  const sourceById = new Map<string, Source>();
  for (const source of sources) {
    if (!sourceById.has(source.id)) {
      sourceById.set(source.id, source);
    }
  }

  const sourceByMarker = new Map<number, Source>();
  for (const citation of citations) {
    if (typeof citation?.marker !== 'number') {
      continue;
    }
    if (typeof citation?.sourceId !== 'string') {
      continue;
    }
    if (sourceByMarker.has(citation.marker)) {
      continue;
    }
    const source = sourceById.get(citation.sourceId);
    if (source) {
      sourceByMarker.set(citation.marker, source);
    }
  }

  let last = 0;

  for (const match of text.matchAll(CITATION_RE)) {
    // Words before the citation
    const before = text.slice(last, match.index!);
    for (const word of before.split(' ').filter(Boolean)) {
      tokens.push({ text: word });
    }
    // Citation chip — resolved via the citation map, orphans dropped
    const markerNum = Number(match[1]);
    const source = sourceByMarker.get(markerNum);
    if (source) {
      tokens.push({ text: '', cite: source });
    }
    last = match.index! + match[0].length;
  }

  // Remaining words
  const tail = text.slice(last);
  for (const word of tail.split(' ').filter(Boolean)) {
    tokens.push({ text: word });
  }

  return tokens;
}

const RETRY_STYLES: { key: RetryStyle; label: string; desc: string }[] = [
  { key: 'same',         label: 'Same prompt',    desc: 'Regenerate with the exact same query' },
  { key: 'professional', label: 'Professional',   desc: 'Rewrite with a formal, professional tone' },
  { key: 'general',      label: 'General',        desc: 'Rewrite for a broader, more accessible audience' },
  { key: 'tactical',     label: 'Tactical',       desc: 'Rewrite with actionable, step-by-step focus' },
];

const DISLIKE_REASONS: { key: string; label: string }[] = [
  { key: 'inaccurate',   label: 'Factually inaccurate' },
  { key: 'irrelevant',   label: 'Not relevant to my query' },
  { key: 'incomplete',   label: 'Incomplete or missing info' },
  { key: 'outdated',     label: 'Outdated information' },
  { key: 'unclear',      label: 'Hard to understand' },
  { key: 'other',        label: 'Something else' },
];

// --- Style helpers — avoid chained ternaries in JSX ---

function getCopyButtonClass(isCopied: boolean): string {
  if (isCopied) {
    return 'text-sai-green';
  }
  return 'text-ink-3 hover:text-ink-2';
}

function getUpvoteButtonClass(feedback: 'up' | 'down' | null): string {
  const isUpvoted = feedback === 'up';
  const isDownvoted = feedback === 'down';

  if (isUpvoted) {
    return 'text-sai-green';
  }
  if (isDownvoted) {
    return 'text-ink-3/40 cursor-not-allowed';
  }
  return 'text-ink-3 hover:bg-hover-2 hover:text-ink-2';
}

function getDownvoteButtonClass(feedback: 'up' | 'down' | null): string {
  const isDownvoted = feedback === 'down';
  const isUpvoted = feedback === 'up';

  if (isDownvoted) {
    return 'text-sai-red';
  }
  if (isUpvoted) {
    return 'text-ink-3/40 cursor-not-allowed';
  }
  return 'text-ink-3 hover:bg-hover-2 hover:text-ink-2';
}

function getDislikeOptionClass(isSelected: boolean): string {
  if (isSelected) {
    return 'bg-hover text-ink font-medium';
  }
  return 'text-ink-2 hover:bg-hover hover:text-ink';
}

/**
 * Pure: entrance delay (ms) for the word at `index` once `prevCount` words were
 * already revealed in an earlier render. New words cascade at WORD_MS/word;
 * words that were already on screen return 0 so they never re-animate.
 */
export function computeRevealDelay(index: number, prevCount: number): number {
  if (index < prevCount) return 0;
  return (index - prevCount) * WORD_MS;
}

/**
 * Pure: extend the per-index delay list with reveals for tokens `[prev, total)`.
 * Delays are assigned once and never change, so already-revealed words keep
 * their completed animation style instead of being re-diffed on every token.
 */
export function appendRevealDelays(delays: number[], total: number): number[] {
  const next = delays.slice();
  for (let i = delays.length; i < total; i++) {
    next.push(computeRevealDelay(i, delays.length));
  }
  return next;
}

function syncOutsideClick(params: {
  retryRef: React.RefObject<HTMLDivElement | null>;
  dislikeRef: React.RefObject<HTMLDivElement | null>;
  setShowRetryPopover: React.Dispatch<React.SetStateAction<boolean>>;
  setShowDislikePopover: React.Dispatch<React.SetStateAction<boolean>>;
  setDislikeReason: React.Dispatch<React.SetStateAction<string | null>>;
}): (() => void) | void {
  function handleClick(e: MouseEvent) {
    if (params.retryRef.current && !params.retryRef.current.contains(e.target as Node)) {
      params.setShowRetryPopover(false);
    }
    if (params.dislikeRef.current && !params.dislikeRef.current.contains(e.target as Node)) {
      params.setShowDislikePopover(false);
      params.setDislikeReason(null);
    }
  }
  document.addEventListener('mousedown', handleClick);
  return () => document.removeEventListener('mousedown', handleClick);
}

function CopyIcon({ isCopied }: { isCopied: boolean }) {
  if (isCopied) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 6L9 17l-5-5" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <g>
        <rect x="9" y="9" width="12" height="12" rx="2.5" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </g>
    </svg>
  );
}

export function StreamingText({
  text,
  sources = [],
  citations = [],
  onCiteClick,
  onDone,
  isStreaming,
  fromHistory = false,
  onRetry,
  onFeedback,
}: StreamingTextProps) {
  const allTokens = buildTokens(text, sources, citations);

  // Entrance delays are assigned once per word, in arrival batches, and kept in
  // state: the animation style must stay identical after it is applied (a ref
  // would be read during render, which react-hooks/refs forbids).
  const [delays, setDelays] = useState<number[]>([]);
  // performance.now() timestamp when the newest word's entrance settles.
  const [revealEndsAt, setRevealEndsAt] = useState(0);
  const [revealed, setRevealed] = useState(fromHistory);
  const done = fromHistory || revealed;

  // Assign delays synchronously before paint so newly arrived words never flash
  // un-animated. Only the new tail of the token list is touched — everything
  // already rendered keeps its completed animation style.
  useLayoutEffect(() => {
    if (fromHistory) return;
    const total = allTokens.length;
    if (total < delays.length) {
      setDelays(delays.slice(0, total));
      return;
    }
    if (total === delays.length) return;
    const next = appendRevealDelays(delays, total);
    setDelays(next);
    setRevealed(false);
    const lastDelay = next[next.length - 1] ?? 0;
    setRevealEndsAt(performance.now() + lastDelay + WORD_ANIM_MS);
  }, [fromHistory, allTokens.length, delays]);

  // Feedback state
  const [copied, setCopied] = useState(false);
  const [feedbackGiven, setFeedbackGiven] = useState<'up' | 'down' | null>(null);
  const [showRetryPopover, setShowRetryPopover] = useState(false);
  const [showDislikePopover, setShowDislikePopover] = useState(false);
  const [dislikeReason, setDislikeReason] = useState<string | null>(null);
  const retryRef = useRef<HTMLDivElement>(null);
  const dislikeRef = useRef<HTMLDivElement>(null);
  const retryTriggerRef = useRef<HTMLButtonElement>(null);
  const dislikeTriggerRef = useRef<HTMLButtonElement>(null);
  const retryMenuId = useId();
  const dislikeMenuId = useId();

  // Callback kept in a ref so parent re-renders don't reset the settle timer.
  const onDoneRef = useRef(onDone);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  // Reset reveal state when a fresh stream starts on a reused instance.
  const isStreamingRef = useRef(isStreaming);

  useEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  useEffect(() => {
    if (!fromHistory && !isStreamingRef.current && isStreaming) {
      setDelays([]);
      setRevealEndsAt(0);
      setRevealed(false);
    }
  }, [isStreaming, fromHistory]);

  // Reveal settles once the newest word's entrance animation completes (skip
  // when loaded from history — there is nothing to reveal).
  useEffect(() => {
    if (fromHistory || isStreaming || revealed) return;
    const remainingMs = Math.max(0, revealEndsAt - performance.now());
    const timer = setTimeout(() => {
      setRevealed(true);
      onDoneRef.current?.();
    }, remainingMs);
    return () => clearTimeout(timer);
  }, [fromHistory, isStreaming, revealed, revealEndsAt]);

  // Close popovers on outside click — extracted to named sync helper
  useEffect(() => {
    if (!showRetryPopover && !showDislikePopover) return;
    return syncOutsideClick({ retryRef, dislikeRef, setShowRetryPopover, setShowDislikePopover, setDislikeReason });
  }, [showRetryPopover, showDislikePopover]);

  // Menu keyboard behaviour: move focus to the first menuitem on open, and
  // Escape closes the open menu and restores focus to its trigger. (Outside
  // click closes without stealing focus from whatever was clicked.)
  useEffect(() => {
    if (showRetryPopover) {
      retryRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    }
    if (showDislikePopover) {
      dislikeRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    }
    if (!showRetryPopover && !showDislikePopover) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (showRetryPopover) {
        setShowRetryPopover(false);
        retryTriggerRef.current?.focus();
      } else {
        setShowDislikePopover(false);
        setDislikeReason(null);
        dislikeTriggerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showRetryPopover, showDislikePopover]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toasts.copied();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toasts.error('Failed to copy', 'Please try selecting and copying manually.');
    }
  };

  const handleRetry = (style: RetryStyle) => {
    setShowRetryPopover(false);
    onRetry?.(style);
    retryTriggerRef.current?.focus();
  };

  const handleUpvote = () => {
    if (feedbackGiven) return;
    setFeedbackGiven('up');
    toasts.success('Thanks for your feedback!', 'This helps improve Sai synthesis.');
    onFeedback?.('up');
  };

  const handleDownvote = () => {
    if (feedbackGiven === 'up') return;
    if (showDislikePopover) return;
    setShowDislikePopover(true);
  };

  const handleDislikeSubmit = () => {
    setFeedbackGiven('down');
    setShowDislikePopover(false);
    toasts.success('Thanks for your feedback!', "We'll use this to improve results.");
    onFeedback?.('down', dislikeReason ?? undefined);
    setDislikeReason(null);
    dislikeTriggerRef.current?.focus();
  };

  const displayedSources = sources;

  return (
    <div className="w-full">
      {/* Streaming content */}
      <p className="text-[13px] leading-relaxed text-ink">
        {allTokens.map((token, i) => {
          if (token.cite) {
            return <SourceChip key={i} source={token.cite} onCiteClick={onCiteClick} />;
          }
          const delayMs = fromHistory ? undefined : delays[i];
          return (
            <span
              key={i}
              style={
                delayMs === undefined
                  ? undefined
                  : {
                      animation: `stream-in ${WORD_ANIM_MS}ms ${WORD_ANIM_EASING} both`,
                      animationDelay: `${delayMs}ms`,
                    }
              }
            >
              {token.text}{' '}
            </span>
          );
        })}
        {!done && !fromHistory && (
          <span
            className="ml-0.5 inline-block h-3 w-0.5 translate-y-0.5 rounded-full bg-ink"
            style={{ animation: 'fade-in 150ms ease-out both' }}
          />
        )}
      </p>

      {/* Action row */}
      <div
        className="mt-2 flex items-center gap-0.5 transition-opacity duration-400"
        style={{ opacity: done ? 1 : 0, pointerEvents: done ? 'auto' : 'none' }}
      >
        {/* Copy */}
        <Button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Copied' : 'Copy'}
          variant="ghost"
          className={`size-6 rounded-control transition-colors duration-100 hover:bg-hover-2 ${getCopyButtonClass(copied)}`}
        >
          <CopyIcon isCopied={copied} />
        </Button>

        {/* Retry/Regenerate */}
        <div ref={retryRef} className="relative">
          <Button
            ref={retryTriggerRef}
            type="button"
            onClick={() => { setShowRetryPopover((o) => !o); }}
            aria-label="Regenerate"
            aria-haspopup="menu"
            aria-expanded={showRetryPopover}
            aria-controls={showRetryPopover ? retryMenuId : undefined}
            variant="ghost"
            className="size-6 rounded-control text-ink-3
              transition-colors duration-100 hover:bg-hover-2 hover:text-ink-2"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
            </svg>
          </Button>
          {showRetryPopover && (
            <div
              id={retryMenuId}
              role="menu"
              aria-label="Regenerate as"
              className="absolute left-0 bottom-full z-20 mb-2 w-56 rounded-card border border-line bg-surface p-1 shadow-overlay"
              style={{ animation: 'pop-in 180ms cubic-bezier(0.23,1,0.32,1) both' }}
            >
              <p className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-ink-3 uppercase tracking-wider">Regenerate as</p>
              {RETRY_STYLES.map((s) => (
                <Button
                  key={s.key}
                  type="button"
                  role="menuitem"
                  onClick={() => handleRetry(s.key)}
                  variant="ghost"
                  className="w-full flex-col items-start rounded-control px-2 py-1.5 text-left h-auto"
                >
                  <span className="text-[12.5px] font-medium text-ink">{s.label}</span>
                  <span className="text-[11px] text-ink-3">{s.desc}</span>
                </Button>
              ))}
            </div>
          )}
        </div>

        {/* Upvote */}
        <Button
          type="button"
          onClick={handleUpvote}
          aria-label="Helpful"
          disabled={feedbackGiven !== null}
          variant="ghost"
          className={`size-6 rounded-control transition-colors duration-100 ${getUpvoteButtonClass(feedbackGiven)}`}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill={feedbackGiven === 'up' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M7 10v12M15 5.88L14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88z" />
          </svg>
        </Button>

        {/* Downvote */}
        <div ref={dislikeRef} className="relative">
          <Button
            ref={dislikeTriggerRef}
            type="button"
            onClick={handleDownvote}
            aria-label="Not helpful"
            aria-haspopup="menu"
            aria-expanded={showDislikePopover}
            aria-controls={showDislikePopover ? dislikeMenuId : undefined}
            disabled={feedbackGiven === 'up'}
            variant="ghost"
            className={`size-6 rounded-control transition-colors duration-100 ${getDownvoteButtonClass(feedbackGiven)}`}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill={feedbackGiven === 'down' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 14V2M9 18.12L10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88z" />
            </svg>
          </Button>
          {showDislikePopover && (
            <div
              id={dislikeMenuId}
              role="menu"
              aria-label="What didn't you like?"
              className="absolute right-0 bottom-full z-20 mb-2 w-60 rounded-card border border-line bg-surface p-2 shadow-overlay"
              style={{ animation: 'pop-in 180ms cubic-bezier(0.23,1,0.32,1) both' }}
            >
              <p className="px-1 pb-1.5 text-[12px] font-medium text-ink">What didn&apos;t you like?</p>
              <div className="space-y-0.5">
                {DISLIKE_REASONS.map((r) => {
                  const isSelected = dislikeReason === r.key;
                  const optionClass = getDislikeOptionClass(isSelected);
                  const dotClass = isSelected ? 'border-ink bg-ink/10' : 'border-line-strong';
                  return (
                    <Button
                      key={r.key}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => setDislikeReason(r.key)}
                      variant="ghost"
                      className={`w-full items-center gap-2 rounded-control px-2 py-1.5 text-left h-auto ${optionClass}`}
                    >
                      <span className={`size-3.5 rounded-full border ${dotClass}`} />
                      {r.label}
                    </Button>
                  );
                })}
              </div>
              <div className="mt-1.5 flex gap-1.5 px-1">
                <Button
                  type="button"
                  role="menuitem"
                  onClick={() => { setShowDislikePopover(false); setDislikeReason(null); dislikeTriggerRef.current?.focus(); }}
                  variant="outline"
                  className="flex-1 rounded-control py-1 text-[11px]"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  role="menuitem"
                  onClick={handleDislikeSubmit}
                  disabled={!dislikeReason}
                  className="flex-1 rounded-control bg-ink py-1 text-[11px] font-medium text-canvas"
                >
                  Submit
                </Button>
              </div>
            </div>
          )}
        </div>

        {displayedSources.length > 0 && (
          <span className="ml-1.5 inline-flex items-center gap-1.5 rounded-control px-1.5 py-0.5 text-[12px] text-ink-2">
            <span className="flex -space-x-1">
              {displayedSources.slice(0, 3).map((s) => (
                <span
                  key={s.id}
                  className="size-3.5 rounded-full bg-ink/10 shadow-[0_0_0_1.5px_var(--canvas)] flex items-center justify-center"
                >
                  <svg width="7" height="7" viewBox="0 0 16 16" fill="var(--ink-3)">
                    <path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm7.5-6.923c-.67.204-1.335.82-1.887 1.855A7.97 7.97 0 0 0 5.145 4H7.5V1.077z"/>
                  </svg>
                </span>
              ))}
            </span>
            {displayedSources.length} source{displayedSources.length !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Sources drawer — always visible provenance */}
      {displayedSources.length > 0 && (
        <div
          className="grid transition-[grid-template-rows,opacity] duration-300"
          style={{
            gridTemplateRows: done ? '1fr' : '0fr',
            opacity: done ? 1 : 0,
            transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
          }}
        >
          <div className="overflow-hidden">
            <div className="mt-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-ink-3 mb-1.5 px-1">Sources &amp; provenance · tier · AI-estimated confidence · freshness</p>
              <div className="flex flex-col rounded-card border border-line bg-inset p-1 shadow-hairline max-h-[min(50vh,360px)] overflow-y-auto overscroll-contain gap-0.5">
              {displayedSources.map((source) => (
                <a
                  key={source.id}
                  href={isSafePublicUrl(source.url) ? source.url : "#"}
                  target="_blank"
                  rel="noreferrer"
                  className="flex flex-col gap-1 rounded-control px-2 py-1.5 text-[12px] transition-colors duration-150 hover:bg-hover group"
                >
                  <span className="flex items-center gap-2">
                    <span className="inline-flex items-center rounded-full bg-surface border border-line px-1.5 py-0.5 text-[10px] font-medium text-ink-2 shrink-0" title={source.tierLabel || `Tier ${source.tier}`}>
                      {source.tierLabel || `T${source.tier}`}
                    </span>
                    <span className="flex-1 min-w-0 truncate font-medium text-ink group-hover:text-ink">{source.title || source.domain}</span>
                    <span className="ml-auto font-mono text-[10.5px] text-ink-3 shrink-0">{source.domain}</span>
                  </span>
                  <span className="flex items-center gap-2 text-[11px] text-ink-3">
                    <span className="h-1 flex-1 max-w-[60px] rounded-full bg-field overflow-hidden">
                      <span className="block h-full bg-sai-accent" style={{ width: `${Math.round(source.confidence)}%` }} />
                    </span>
                    <span className="tabular-nums">{Math.round(source.confidence)}%</span>
                    <span className="size-1.5 rounded-full shrink-0" style={{ background: source.provider === 'exa' ? 'var(--sai-accent)' : 'var(--sai-green)' }} title={source.provider} />
                    <span className="truncate">{source.sourceLabel || source.provider}</span>
                    {source.publishedDate && <span className="truncate">· {new Date(source.publishedDate).toLocaleDateString('en-US')}</span>}
                    {source.isOutdated && <span className="text-sai-orange">· outdated</span>}
                    {!source.contentFetched && <span className="text-ink-3">· snippet only</span>}
                  </span>
                </a>
              ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
