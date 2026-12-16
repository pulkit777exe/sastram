'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { EmojiPickerPopover } from '@/components/ui/emoji-picker-popover';
import {
  Paperclip,
  SmilePlus,
  AtSign,
  Send,
  Loader2,
  FileIcon,
  X,
  MessageSquare,
} from 'lucide-react';
import { useMessageComposer } from '@/hooks/chat/use-message-composer';
import type { AiInlineMeta, Message } from '@/lib/types/index';
import { MentionSuggest } from '@/components/chat/mention-suggest';
import { cn } from '@/lib/utils/cn';

interface PostMessageFormProps {
  threadId: string;
  currentUser?: {
    id: string;
    name: string;
    image: string | null;
    role?: string;
  };
  onMessagePosted?: (message: Message, meta?: AiInlineMeta) => void;
  onOptimisticMessage?: (message: Message) => void;
  onMessageError?: (tempId: string) => void;
  aiClientStream?: boolean;
  replyTo?: {
    messageId: string;
    userName: string;
  } | null;
  onCancelReply?: () => void;
  canManagePoll?: boolean;
  showPoll?: boolean;
  onTogglePoll?: (show: boolean) => void;
}

export function PostMessageForm({
  threadId,
  currentUser,
  onMessagePosted,
  onOptimisticMessage,
  onMessageError,
  aiClientStream,
  replyTo,
  onCancelReply,
  canManagePoll,
  showPoll: _showPoll,
  onTogglePoll,
}: PostMessageFormProps) {
  void _showPoll;
  const [formatOpen, setFormatOpen] = useState(false);
  const formatMenuId = useId();
  const mentionListId = useId();
  const composerErrorId = useId();

  const {
    content,
    selectedFile,
    setSelectedFile,
    handleFileSelect,
    fileInputRef,
    handleBold,
    handleItalic,
    handleCode,
    handleLink,
    mentionCandidates,
    mentionOpen,
    activeMentionIndex,
    setActiveMentionIndex,
    applyMentionSelection,
    closeMentions,
    mentionListRef,
    handleEmojiSelect,
    handleAtSai,
    handleSubmit,
    isSubmitting,
    error,
    canSubmit,
    textareaRef,
    handleKeyDown,
    handleChange,
    handleBlur,
  } = useMessageComposer({
    threadId,
    replyTo,
    onMessagePosted,
    onOptimisticMessage,
    onMessageError,
    onCancelReply,
    currentUser,
    aiClientStream,
  });

  const formRef = useRef<HTMLFormElement>(null);
  const formatButtonRef = useRef<HTMLDivElement>(null);
  const formatPanelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;

      if (mentionListRef.current?.contains(target) || textareaRef.current?.contains(target)) {
        return;
      }

      closeMentions();

      if (
        formatOpen &&
        !formatButtonRef.current?.contains(target) &&
        !formatPanelRef.current?.contains(target)
      ) {
        setFormatOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [closeMentions, formatOpen, mentionListRef, textareaRef]);

  useEffect(() => {
    if (!formatOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFormatOpen(false);
        (formatButtonRef.current?.querySelector('button') as HTMLButtonElement | null)?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [formatOpen]);

  function getPlaceholder(): string {
    const isReply = replyTo !== null && replyTo !== undefined;
    if (isReply) {
      return `Reply to @${replyTo.userName}…`;
    }
    return 'Ask a question, share context, or mention @sai for grounded help…';
  }

  const placeholder = getPlaceholder();
  const isReplyMode = Boolean(replyTo);
  const selectedFilePosition = isReplyMode ? '-top-20' : '-top-11';
  const composerLabel = isReplyMode && replyTo ? `Reply to @${replyTo.userName}` : 'Message';

  // Tailwind class constants — grouped: layout / color / interactivity
  // Extracted to avoid 8+ class inline strings.
  const replyBannerClasses = 'absolute -top-11 left-0 right-0 bg-brand/10 border-x border-t border-brand/15 px-4 py-2 rounded-t-card text-xs flex items-center justify-between z-10 animate-in slide-in-from-bottom-1 duration-150';
  const fileChipBase = 'absolute left-0 bg-muted/90 backdrop-blur border border-line px-3 py-1.5 rounded-t-card text-xs flex items-center gap-2 shadow-card z-10';
  const composerBase = 'flex flex-col border border-line rounded-card bg-surface shadow-card overflow-hidden';
  const composerInteractive = 'hover:border-brand/20 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20 transition-all';
  const composerReplyVariant = 'rounded-t-none border-t-0';
  const textareaClasses = 'flex-1 min-h-11 max-h-[30vh] bg-transparent border-none focus-visible:ring-0 focus-visible:ring-offset-0 resize-none py-1.5 px-0 text-sm leading-relaxed placeholder-muted-foreground/60 text-foreground';

  return (
    <form ref={formRef} onSubmit={(e) => { e.preventDefault(); void handleSubmit(); }} className="relative w-full">
      {replyTo && (
        <div className={replyBannerClasses}>
          <div className="flex items-center gap-2 text-brand">
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Replying to</span>
            <span className="font-semibold">@{replyTo.userName}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onCancelReply}
            aria-label="Cancel reply"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {selectedFile && (
        <div
          className={cn(fileChipBase, selectedFilePosition)}
        >
          <FileIcon className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="truncate max-w-50 text-foreground font-medium">{selectedFile.name}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="ml-1"
            aria-label="Remove attachment"
            onClick={() => {
              setSelectedFile(null);
              if (fileInputRef.current) fileInputRef.current.value = '';
            }}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <div
        className={cn(composerBase, composerInteractive, replyTo && composerReplyVariant)}
      >
        {/* Top Tier: Textarea */}
        <div className="flex items-start px-4 pt-3 pb-1">
          {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- multiline composer implementing the activedescendant combobox pattern (aria-expanded/controls/activedescendant below); native <input list> is single-line and would lose the multiline composer and rich mention popup. */}
          <Textarea
            ref={textareaRef}
            name="content"
            aria-label={composerLabel}
            aria-invalid={!!error}
            aria-describedby={error ? composerErrorId : undefined}
            placeholder={placeholder}
            value={content}
            onChange={handleChange}
            className={textareaClasses}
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

        {error && (
          <p id={composerErrorId} role="alert" className="px-4 pb-2 text-xs text-destructive">
            {error}
          </p>
        )}

        {/* Bottom Tier: Toolbar — SAI field token, not generic muted */}
        <div className="flex items-center justify-between px-2 sm:px-3 py-2 bg-inset border-t border-line/60 select-none">
          <div className="flex items-center gap-0.5 sm:gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Attach file"
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip className="h-4.5 w-4.5" />
            </Button>
            <input type="file" ref={fileInputRef} className="hidden" onChange={handleFileSelect} aria-label="Choose file to attach" />

            <EmojiPickerPopover
              side="top"
              align="start"
              onSelect={handleEmojiSelect}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Add emoji"
                >
                  <SmilePlus className="h-4 w-4" />
                </Button>
              }
            />

            <Button type="button" variant="ghost" size="icon" aria-label="Mention @sai" onClick={handleAtSai}>
              <AtSign className="h-4 w-4" />
            </Button>

            <div className="relative">
              <div ref={formatButtonRef}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Formatting options"
                  aria-haspopup="menu"
                  aria-expanded={formatOpen}
                  aria-controls={formatMenuId}
                  onClick={() => setFormatOpen((o) => !o)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M4 7V4h16v3" />
                    <path d="M9 20h6" />
                    <path d="M12 4v16" />
                  </svg>
                </Button>
              </div>
              {formatOpen && (
                <div
                  ref={formatPanelRef}
                  id={formatMenuId}
                  role="menu"
                  aria-label="Formatting options"
                  className="absolute bottom-10 left-0 z-30 w-36 rounded-card border border-line bg-surface p-1 shadow-overlay"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    role="menuitem"
                    className="w-full justify-start"
                    onClick={() => { handleBold(); setFormatOpen(false); }}
                  >
                    Bold
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    role="menuitem"
                    className="w-full justify-start"
                    onClick={() => { handleItalic(); setFormatOpen(false); }}
                  >
                    Italic
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    role="menuitem"
                    className="w-full justify-start"
                    onClick={() => { handleCode(); setFormatOpen(false); }}
                  >
                    Code
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    role="menuitem"
                    className="w-full justify-start"
                    onClick={() => { handleLink(); setFormatOpen(false); }}
                  >
                    Link
                  </Button>
                  {canManagePoll && (
                    <Button
                      type="button"
                      variant="ghost"
                      role="menuitem"
                      className="w-full justify-start"
                      onClick={() => { onTogglePoll?.(true); setFormatOpen(false); }}
                    >
                      Poll
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          <Button
            type="submit"
            size="icon"
            aria-label={isSubmitting ? 'Sending message' : 'Send message'}
            disabled={isSubmitting || !canSubmit}
          >
            {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          </Button>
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
    </form>
  );
}
