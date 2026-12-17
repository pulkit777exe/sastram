import type { Citation, Source } from '@/modules/ai-search/types';

/* ─────────────────────────────────────────────────────────
 * STREAMING TEXT UTILITIES
 * Pure helpers extracted from StreamingText.tsx (behavior-preserving):
 * word/citation tokenizer, reveal-timing math, and button-class helpers.
 * ───────────────────────────────────────────────────────── */

// Word entrance cadence + length of the stream-in animation (must match the
// duration applied below so reveal-settled timing stays accurate).
export const WORD_MS = 30;
export const WORD_ANIM_MS = 420;
export const WORD_ANIM_EASING = 'cubic-bezier(0.22,0.61,0.25,1)';

export type Token = { text: string; cite?: Source };

export type FeedbackType = 'up' | 'down';

export type RetryStyle = 'same' | 'professional' | 'general' | 'tactical';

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

export const RETRY_STYLES: { key: RetryStyle; label: string; desc: string }[] = [
  { key: 'same',         label: 'Same prompt',    desc: 'Regenerate with the exact same query' },
  { key: 'professional', label: 'Professional',   desc: 'Rewrite with a formal, professional tone' },
  { key: 'general',      label: 'General',        desc: 'Rewrite for a broader, more accessible audience' },
  { key: 'tactical',     label: 'Tactical',       desc: 'Rewrite with actionable, step-by-step focus' },
];

export const DISLIKE_REASONS: { key: string; label: string }[] = [
  { key: 'inaccurate',   label: 'Factually inaccurate' },
  { key: 'irrelevant',   label: 'Not relevant to my query' },
  { key: 'incomplete',   label: 'Incomplete or missing info' },
  { key: 'outdated',     label: 'Outdated information' },
  { key: 'unclear',      label: 'Hard to understand' },
  { key: 'other',        label: 'Something else' },
];

// --- Style helpers — avoid chained ternaries in JSX ---

export function getCopyButtonClass(isCopied: boolean): string {
  if (isCopied) {
    return 'text-sai-green';
  }
  return 'text-ink-3 hover:text-ink-2';
}

export function getUpvoteButtonClass(feedback: 'up' | 'down' | null): string {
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

export function getDownvoteButtonClass(feedback: 'up' | 'down' | null): string {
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

export function getDislikeOptionClass(isSelected: boolean): string {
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
