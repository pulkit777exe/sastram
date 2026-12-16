'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { useNow } from '@/components/ui/use-now';
import { voteOnPollAction, getUserVoteAction, getPollResultsAction } from '@/modules/polls/actions';
import { toasts } from '@/lib/utils/toast';
import { CheckCircle2, BarChart3 } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { TimeAgo } from '@/components/ui/TimeAgo';
import { Button } from '@/components/ui/button';
import type { PollResults } from '@/modules/polls/types';
import { CollectionSaveButton } from '@/components/collections/CollectionSaveButton';

interface PollDisplayProps {
  poll: {
    id: string;
    threadId: string;
    question: string;
    options: string[];
    isActive: boolean;
    expiresAt: Date | null;
    isMarket?: boolean;
    resolvedOptionIndex?: number | null;
  };
  /** Fresh results from parent's poll tick — skips internal fetch when provided. */
  pollResults?: PollResults | null;
  /** Increment to trigger a re-fetch of results. */
  refreshKey?: number;
}

function PollSkeleton({ optionCount }: { optionCount: number }) {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="h-5 w-3/4 bg-field rounded" />
      <div className="space-y-2">
        {Array.from({ length: optionCount }).map((_, i) => (
          <div key={i} className="space-y-1">
            <div className="h-4 w-1/2 bg-field rounded" />
            <div className="h-2 w-full bg-field rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PollDisplay({ poll, pollResults, refreshKey }: PollDisplayProps) {
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [hasVoted, setHasVoted] = useState(false);
  const [results, setResults] = useState<PollResults | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isVoting, setIsVoting] = useState(false);
  // Roving-tabindex anchor for the option radios (focus-only navigation —
  // see handleOptionKeyDown). Defaults to the first option.
  const [focusedOption, setFocusedOption] = useState(0);
  const optionButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadPollData = useCallback(async () => {
    if (!mountedRef.current) return;

    // If parent provides fresh results (from poll tick), use them directly
    if (pollResults) {
      setResults(pollResults);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    try {
      const [voteResult, resultsResult] = await Promise.all([
        getUserVoteAction({ pollId: poll.id }),
        getPollResultsAction({ pollId: poll.id }),
      ]);

      if (!mountedRef.current) return;

      if (voteResult?.data) {
        setSelectedOption(voteResult.data.optionIndex);
        setHasVoted(true);
      }

      if (resultsResult?.data) {
        setResults(resultsResult.data);
      } else if (resultsResult?.error) {
        toasts.error('Failed to load poll results.', 'Try refreshing the page.');
      }
    } catch {
      if (!mountedRef.current) return;
      toasts.error('Failed to load poll results.', 'Try refreshing the page.');
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, [poll.id, pollResults]);

  // loadPollData is now stable (useCallback with [poll.id])
  // so this effect only runs once per poll.id change or refreshKey bump
  useEffect(() => {
    (async () => {
      await loadPollData();
    })();
  }, [loadPollData, refreshKey]);

  const handleVote = async (optionIndex: number) => {
    if (hasVoted || isVoting) return;

    setIsVoting(true);
    try {
      const result = await voteOnPollAction({ pollId: poll.id, optionIndex });
      if (!mountedRef.current) return;

      if (result?.error) {
        toasts.error(result.error);
      } else {
        setSelectedOption(optionIndex);
        setHasVoted(true);
        // "saved" is misleading for a vote action
        toasts.success('Vote recorded!');
        await loadPollData();
      }
    } catch {
      if (mountedRef.current) toasts.serverError();
    } finally {
      if (mountedRef.current) setIsVoting(false);
    }
  };

  // Arrow keys move focus between options ONLY — unlike a native radio group
  // they do not select, because selecting here would cast a vote. Voting
  // still requires an explicit Enter/Space (native button click) or click.
  function handleOptionKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta =
      e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 :
      e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0) return;
    e.preventDefault();
    const nextIndex = (index + delta + poll.options.length) % poll.options.length;
    setFocusedOption(nextIndex);
    optionButtonRefs.current[nextIndex]?.focus();
  }

  // Shared 30s tab clock — was a per-instance interval.
  const now = useNow();

  function isPollExpired(expiresAt: Date | null, currentTime: number): boolean {
    if (!expiresAt) return false;
    return new Date(expiresAt).getTime() <= currentTime;
  }

  const isExpired = isPollExpired(poll.expiresAt, now);
  const showResults = hasVoted || !poll.isActive || isExpired;
  const isMarket = Boolean(poll.isMarket);
  const resolvedIndex = poll.resolvedOptionIndex ?? null;
  const [resolving, setResolving] = useState(false);

  const handleResolveMarket = async (idx: number) => {
    if (!isMarket || !poll.isActive || resolving) return;
    setResolving(true);
    try {
      const res = await fetch(`/api/polls/${poll.id}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolvedOptionIndex: idx }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || 'Resolve failed');
      toasts.success(`Market resolved to "${poll.options[idx]}"`);
      await loadPollData();
    } catch (e) {
      toasts.error(e instanceof Error ? e.message : 'Resolve failed');
    } finally {
      setResolving(false);
    }
  };

  if (isLoading) {
    return <PollSkeleton optionCount={poll.options.length} />;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="rounded-card border border-line bg-surface p-5 space-y-4 shadow-card max-w-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-ink tracking-tight">{poll.question}</h3>
          {isMarket && <span className="inline-flex items-center rounded-chip border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">MARKET</span>}
          {isMarket && resolvedIndex != null && <span className="text-xs text-ink-3">Resolved: {poll.options[resolvedIndex]}</span>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <CollectionSaveButton threadId={poll.threadId} label="Save" />
          {showResults && <BarChart3 className="h-4 w-4 text-ink-3 shrink-0" />}
        </div>
      </div>

      <div className="space-y-2.5" role="radiogroup" aria-label={poll.question}>
        {poll.options.map((option, index) => {
          const result = results?.results.find((r) => r.index === index);
          const percentage = result?.percentage ?? 0;
          const isSelected = selectedOption === index;

          return (
            <motion.div
              key={index}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: index * 0.04 }}
            >
              {showResults ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5 text-ink font-medium">
                      {option}
                      {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-sai-accent" />}
                    </span>
                    <span className="text-ink-2 font-mono text-xs tabular-nums">
                      {result?.votes ?? 0} votes ({percentage.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 bg-field rounded-full overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${percentage}%` }}
                      transition={{ duration: 0.5, delay: index * 0.08 }}
                      className={cn(
                        'h-full rounded-full',
                        isSelected ? 'bg-sai-accent' : 'bg-line-strong'
                      )}
                    />
                  </div>
                </div>
              ) : (
                /* eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- arrows are focus-only by design (handleOptionKeyDown): native radios select on arrow, firing change that casts an immediate irreversible vote; voting stays explicit Enter/Space/click. */
                <button
                  ref={(el) => { optionButtonRefs.current[index] = el; }}
                  type="button"
                  onClick={() => handleVote(index)}
                  onKeyDown={(e) => handleOptionKeyDown(e, index)}
                  onFocus={() => setFocusedOption(index)}
                  disabled={isVoting || hasVoted || !poll.isActive || isExpired}
                  role="radio"
                  tabIndex={(selectedOption ?? focusedOption) === index ? 0 : -1}
                  aria-checked={isSelected}
                  aria-label={`Vote for: ${option}`}
                  className={cn(
                    'w-full text-left px-3.5 py-2 rounded-control border text-sm font-medium transition-all duration-200',
                    isSelected
                      ? 'bg-sai-accent-tint border-sai-accent text-sai-accent'
                      : 'bg-transparent border-line text-ink hover:border-line-strong hover:bg-hover disabled:opacity-50'
                  )}
                >
                  {option}
                </button>
              )}
            </motion.div>
          );
        })}
      </div>

      {poll.expiresAt && (
        <p className="text-xs font-mono uppercase tracking-wider text-ink-3">
          Poll expires <TimeAgo date={poll.expiresAt} />
        </p>
      )}
      {isMarket && poll.isActive && showResults && (
        <div className="pt-2 border-t border-line/60">
          <p className="text-xs font-medium text-ink mb-1.5">Resolve market (OP/admin only)</p>
          <div className="flex flex-wrap gap-1.5">
            {poll.options.map((opt, idx) => (
              <Button key={idx} variant={resolvedIndex === idx ? 'default' : 'outline'} size="sm" className="h-7 text-xs" disabled={resolving} onClick={() => handleResolveMarket(idx)}>
                {opt}
              </Button>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
}
