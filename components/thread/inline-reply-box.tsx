'use client';

import { useEffect, useId, useRef } from 'react';
import { Reply, X, Loader2 } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { useMessageComposer } from '@/hooks/chat/use-message-composer';
import { MentionSuggest } from '@/components/chat/mention-suggest';
import { cn } from '@/lib/utils/cn';
import type { AiInlineMeta, Message } from '@/lib/types/index';

const MAX_VISUAL_DEPTH = 4;
const SHAKE_DURATION_MS = 300;
const REPLY_INDENT_PX = 20;

interface InlineReplyBoxProps {
  parentMessage: {
    id: string;
    depth: number;
    sender: {
      name: string | null;
    } | null;
  };
  threadId: string;
  currentUser: {
    id: string;
    name: string | null;
    image: string | null;
  };
  visualDepth: number;
  onCancel: () => void;
  onMessagePosted: (message: Message, meta?: AiInlineMeta) => void;
  onOptimisticMessage?: (message: Message) => void;
}

export function InlineReplyBox({
  parentMessage,
  threadId,
  currentUser,
  visualDepth,
  onCancel,
  onMessagePosted,
  onOptimisticMessage,
}: InlineReplyBoxProps) {
  const replyDepth = Math.min(parentMessage.depth + 1, MAX_VISUAL_DEPTH);
  const errorId = useId();
  const mentionListId = useId();

  const {
    content,
    isSubmitting,
    error,
    textareaRef,
    handleKeyDown,
    handleChange,
    handleBlur,
    detectMentionQuery,
    mentionCandidates,
    mentionOpen,
    activeMentionIndex,
    applyMentionSelection,
    setActiveMentionIndex,
    mentionListRef,
    handleSubmit,
    cleanup,
  } = useMessageComposer({
    threadId,
    parentId: parentMessage.id,
    depth: replyDepth,
    currentUser: currentUser ? { ...currentUser, name: currentUser.name ?? '' } : undefined,
    onMessagePosted,
    onOptimisticMessage,
    aiClientStream: true,
  });

  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [textareaRef]);

  useEffect(() => cleanup, [cleanup]);

  const triggerShake = () => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const input = wrap.querySelector('.t-input');
    if (!input) return;
    input.classList.remove('is-shaking');
    void (input as HTMLElement).offsetWidth;
    input.classList.add('is-shaking');
    setTimeout(() => input.classList.remove('is-shaking'), SHAKE_DURATION_MS);
  };

  const handleSubmitWithShake = async () => {
    if (!content.trim()) {
      triggerShake();
    }
    await handleSubmit();
  };

  const replyIndent = visualDepth > 0 ? REPLY_INDENT_PX : 0;

  return (
    <div
      className="mt-2 animate-in slide-in-from-top-1 fade-in duration-200"
      style={{ marginLeft: replyIndent }}
    >
        <div className="border border-brand/20 dark:border-brand/25 rounded-card p-3 bg-brand/10 dark:bg-brand/10 shadow-card">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Reply size={11} />
            <span>Replying to</span>
            <span className="font-semibold text-brand dark:text-brand">
              @{parentMessage.sender?.name || 'Anonymous'}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onCancel}
            aria-label="Cancel reply"
          >
            <X size={14} />
          </Button>
        </div>

        <div className="flex gap-2.5">
          <Avatar className="w-7 h-7 shrink-0 mt-0.5">
            <AvatarImage src={currentUser.image || ''} />
            <AvatarFallback className="text-xs bg-brand/15 text-[#2159cd]">
              {currentUser.name?.substring(0, 2).toUpperCase() || 'ME'}
            </AvatarFallback>
          </Avatar>
          <div ref={wrapRef} className={cn('t-input-wrap flex-1', error && 'is-error')}>
            <div className={cn('t-input', error && 'is-error')}>
              {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- multiline reply composer implementing the activedescendant combobox pattern (aria-expanded/controls/activedescendant below); native <input list> is single-line and would lose the multiline composer and rich mention popup. */}
              <Textarea
                ref={textareaRef}
                aria-label={`Reply to @${parentMessage.sender?.name || 'Anonymous'}`}
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                value={content}
                onChange={(e) => {
                  handleChange(e);
                  detectMentionQuery(e.target.value, e.target.selectionStart ?? e.target.value.length);
                }}
                placeholder="Write your reply…  Use @ to mention."
                className="min-h-15 max-h-50 text-sm resize-none shadow-none border-0 bg-transparent p-0 focus-visible:ring-0"
                onKeyDown={handleKeyDown}
                onBlur={handleBlur}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={mentionOpen}
                aria-controls={mentionOpen ? mentionListId : undefined}
                aria-activedescendant={
                  mentionOpen && mentionCandidates[activeMentionIndex]
                    ? `${mentionListId}-option-${mentionCandidates[activeMentionIndex].id}`
                    : undefined
                }
              />
            </div>

            <p
              id={errorId}
              role={error ? 'alert' : undefined}
              className="t-error-msg text-xs text-destructive mt-1"
            >
              {error || 'Reply cannot be empty'}
            </p>

            <div className="flex items-center justify-end gap-2 mt-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={onCancel}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSubmitWithShake}
                disabled={isSubmitting || !content.trim()}
              >
                {isSubmitting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                {isSubmitting ? 'Posting...' : 'Reply'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <MentionSuggest
        id={mentionListId}
        open={mentionOpen}
        candidates={mentionCandidates}
        activeIndex={activeMentionIndex}
        onSelect={applyMentionSelection}
        onHover={setActiveMentionIndex}
        listRef={mentionListRef}
      />
    </div>
  );
}
