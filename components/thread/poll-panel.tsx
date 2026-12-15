'use client';

import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { useNow } from '@/components/ui/use-now';
import { PollDisplay } from '@/components/thread/poll-display';
import { createPollAction, closePollAction } from '@/modules/polls/actions';
import { toasts } from '@/lib/utils/toast';
import { ChevronDown, BarChart3, Plus } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { PollResults } from '@/modules/polls/types';

type PollShape = {
  id: string;
  threadId: string;
  question: string;
  options: string[];
  isActive: boolean;
  expiresAt: Date | null;
};

interface PollPanelProps {
  threadId: string;
  initialPoll: Omit<PollShape, 'threadId'> | null;
  canManagePoll: boolean;
  pollResults?: PollResults | null;
  pollRefreshKey?: number;
}

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const EMPTY_OPTIONS: string[] = ['', ''];

export function PollPanel({ threadId, initialPoll, canManagePoll, pollResults, pollRefreshKey }: PollPanelProps) {
  const [poll, setPoll] = useState<PollShape | null>(
    initialPoll ? { ...initialPoll, threadId } : null
  );
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(EMPTY_OPTIONS);
  const [expiresAt, setExpiresAt] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Shared 30s tab clock — was a per-instance interval.
  const now = useNow();

  // Sync internal poll state when parent provides fresh data (from poll tick)
  useEffect(() => {
    if (!initialPoll) return;
    // Avoid render phase warning — defer state update to next tick
    const timer = setTimeout(() => {
      setPoll((prev) => {
        const next = { ...initialPoll, threadId };
        // Only update if data actually changed to avoid unnecessary re-renders
        if (!prev) return next;
        if (prev.id !== next.id) return next;
        if (prev.isActive !== next.isActive) return next;
        if (prev.expiresAt !== next.expiresAt) return next;
        return prev;
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [initialPoll, threadId]);

  const trimmedOptions = useMemo(
    () => options.map((o) => o.trim()).filter((o) => o.length > 0),
    [options]
  );

  const isEffectivelyActive = useMemo(() => {
    if (!poll) return false;
    if (!poll.isActive) return false;
    if (poll.expiresAt && new Date(poll.expiresAt).getTime() <= now) return false;
    return true;
  }, [poll, now]);

  const isFormValid =
    question.trim().length > 0 &&
    trimmedOptions.length >= MIN_OPTIONS &&
    trimmedOptions.length <= MAX_OPTIONS;

  if (!poll && !canManagePoll) return null;
  if (poll && !isEffectivelyActive) return null;

  function handleAddOption() {
    setOptions((prev) => [...prev, '']);
  }

  function handleRemoveOption() {
    setOptions((prev) => prev.slice(0, -1));
  }

  function handleOptionChange(index: number, value: string) {
    setOptions((prev) => prev.map((item, i) => (i === index ? value : item)));
  }

  function handleCancelCreate() {
    setShowCreateForm(false);
    setQuestion('');
    setOptions(EMPTY_OPTIONS);
    setExpiresAt('');
  }

  async function handleCreatePoll() {
    if (!isFormValid) {
      toasts.error(
        'Invalid poll.',
        `Please add a question and between ${MIN_OPTIONS}–${MAX_OPTIONS} options.`
      );
      return;
    }

    setIsSaving(true);
    let result: Awaited<ReturnType<typeof createPollAction>>;
    try {
      result = await createPollAction({
        threadId,
        question: question.trim(),
        options: trimmedOptions,
        expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      });
    } catch {
      toasts.serverError();
      return;
    } finally {
      setIsSaving(false);
    }

    if (result.error || !result.data) {
      toasts.serverError();
      return;
    }

    const resultOptions = Array.isArray(result.data.options)
      ? (result.data.options as string[])
      : [];

    setPoll({
      id: result.data.id,
      threadId,
      question: result.data.question,
      options: resultOptions,
      isActive: result.data.isActive,
      expiresAt: result.data.expiresAt,
    });

    handleCancelCreate();
    toasts.saved();
  }

  async function handleClosePoll() {
    if (!poll) return;

    setIsSaving(true);
    let result: Awaited<ReturnType<typeof closePollAction>>;
    try {
      result = await closePollAction({ pollId: poll.id });
    } catch {
      toasts.serverError();
      return;
    } finally {
      setIsSaving(false);
    }

    if (result.error) {
      toasts.serverError();
      return;
    }

    setPoll((prev) => (prev ? { ...prev, isActive: false } : prev));
    toasts.saved();
  }

  return (
    <div className="mb-4 rounded-card border border-line bg-surface shadow-card overflow-hidden">
      {/* ── Header / Collapse trigger ── */}
      <button
        type="button"
        onClick={() => setIsCollapsed((prev) => !prev)}
        className={cn(
          'w-full flex items-center justify-between px-4 py-3 text-left',
          'transition-colors hover:bg-hover focus-visible:outline-none',
          'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1'
        )}
        aria-expanded={!isCollapsed}
      >
        <div className="flex items-center gap-2">
          {/* SAI green for active poll — feeds the AI-estimated resolution score */}
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full shrink-0',
              isEffectivelyActive
                ? 'bg-sai-green shadow-card'
                : 'bg-ink-3/40'
            )}
          />
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-3">
            {poll ? 'Poll' : 'Add poll'}
          </span>
          {poll && (
            <span className="hidden sm:inline text-xs text-ink-3/60 font-normal truncate max-w-50">
              · {poll.question}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Vote count badge */}
          {poll && (
            <span className="flex items-center gap-1 text-xs font-medium text-ink-2 bg-field px-2 py-0.5 rounded-full border border-line">
              <BarChart3 size={10} className="text-ink-3" />
              {isEffectivelyActive ? 'Active' : 'Closed'}
            </span>
          )}

          <div
            className="transition-transform duration-200 ease-in-out"
            style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
          >
            <ChevronDown size={15} className="text-muted-foreground/60" />
          </div>
        </div>
      </button>

      {/* ── Collapsible body ── */}
      {!isCollapsed && (
        <div className="px-4 pb-4 space-y-3 border-t border-line/40 pt-3">
              {poll ? (
                <div className="space-y-3">
                  <PollDisplay poll={poll} pollResults={pollResults} refreshKey={pollRefreshKey} />
                  {canManagePoll && isEffectivelyActive && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isSaving}
                      onClick={handleClosePoll}
                    >
                      {isSaving ? 'Closing...' : 'Close poll'}
                    </Button>
                  )}
                </div>
              ) : showCreateForm ? (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="poll-question" className="text-xs">
                      Question
                    </Label>
                    <Input
                      id="poll-question"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      placeholder="What should we prioritize?"
                      className="text-sm"
                      maxLength={500}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs">
                      Options
                      <span className="ml-1 text-muted-foreground font-normal">
                        ({trimmedOptions.length}/{MAX_OPTIONS})
                      </span>
                    </Label>

                    <AnimatePresence>
                      {options.map((option, index) => (
                        <motion.div
                          key={`poll-option-${index}`}
                          initial={{ opacity: 0, y: -6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -6 }}
                          transition={{ duration: 0.15 }}
                        >
                          <Input
                            value={option}
                            onChange={(e) => handleOptionChange(index, e.target.value)}
                            placeholder={`Option ${index + 1}`}
                            className="text-sm"
                            maxLength={200}
                          />
                        </motion.div>
                      ))}
                    </AnimatePresence>

                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={options.length >= MAX_OPTIONS}
                        onClick={handleAddOption}
                      >
                        <Plus size={11} />
                        Add option
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={options.length <= MIN_OPTIONS}
                        onClick={handleRemoveOption}
                      >
                        Remove last
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="poll-expiry" className="text-xs">
                      Expiry <span className="text-muted-foreground font-normal">(optional)</span>
                    </Label>
                    <Input
                      id="poll-expiry"
                      type="datetime-local"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                      className="text-sm"
                      min={new Date().toISOString().slice(0, 16)}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      className="flex-1"
                      onClick={handleCreatePoll}
                      disabled={isSaving || !isFormValid}
                    >
                      {isSaving ? 'Creating...' : 'Create poll'}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={handleCancelCreate}
                      disabled={isSaving}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center py-5 gap-2.5 text-center">
                  <p className="text-sm font-medium text-ink">No poll yet</p>
                  <p className="text-xs leading-relaxed text-ink-2 max-w-72">
                    Polls collect consensus and feed the thread’s AI-estimated resolution score. Add one when you need a clear decision.
                  </p>
                  {canManagePoll && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowCreateForm(true)}
                    >
                      <Plus size={12} />
                      Add poll
                    </Button>
                  )}
                </div>
              )}
            </div>
      )}
    </div>
  );
}
