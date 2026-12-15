import React, { useState, useMemo, useRef, useCallback, useLayoutEffect, useEffect, useId } from 'react';
import Link from 'next/link';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Pin, Loader2 } from 'lucide-react';
import TimeAgo from '@/components/ui/TimeAgo';
import { editMessage, pinMessage, deleteMessage } from '@/modules/messages';
import { createReport } from '@/modules/reports/actions';
import { toggleReaction } from '@/modules/reactions/actions';
import { toasts } from '@/lib/utils/toast';
import { REPORT_CATEGORY_LABELS } from '@/lib/config/constants';
import type { Message, MessageReaction } from '@/lib/types/index';
import { useThreadDataContext, useThreadUIStateContext } from './thread-context';
import { InlineReplyThread } from './inline-reply-thread';
import { MessageActions } from './message-actions';
import { MessageReactions } from './message-reactions';
import { InlineReplyBox } from './inline-reply-box';
import { Badge } from '@/components/ui/badge';
import { AttachmentItem } from './attachment-item';
import { PollDisplay } from './poll-display';
import { ClaimList } from './claim-list';
import { renderContent } from '@/components/thread/render-content';
import { cn } from '@/lib/utils/cn';
import { useVirtualizer } from '@tanstack/react-virtual';
import { isAiNotConfigured } from '@/lib/services/ai-sentinel';
import { AiNotConfiguredNotice } from '@/components/ui/ai-not-configured';
import { CollectionSaveButton } from '@/components/collections/CollectionSaveButton';
import { EditHistory } from './edit-history';
import {
  canDeleteMessageView,
  canEditMessageView,
  canPinMessageView,
} from '@/lib/thread-access/client';

interface MessageListProps {
  messages: Message[];
  firstUnreadMessageId: string | null;
  hasNewerAiResult?: boolean;
  canRematerialize?: boolean;
}

// Compute whether each top-level message is compact (same sender, within 60s)
function computeCompactFlags(messages: Message[]): boolean[] {
  const flags: boolean[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (i === 0) {
      flags.push(false);
    } else {
      const prev = messages[i - 1];
      const curr = messages[i];
      const timeDiff = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime();
      flags.push(curr.senderId === prev.senderId && timeDiff < 60_000);
    }
  }
  return flags;
}

// Simple helper: get direct replies for a parent, sorted chronologically.
// KISS: removed premature cache optimization — sorting <100 items is trivial.
// No recursion or descendant flattening needed for most threads; direct lookup keeps code simple and readable.
function getRepliesForParent(parentId: string, repliesMap: Map<string, Message[]>): Message[] {
  const replies = repliesMap.get(parentId) || [];
  // Return a sorted copy — explicit loop sort, no caching.
  return [...replies].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

function buildRepliesMap(messages: Message[]): Map<string, Message[]> {
  const map = new Map<string, Message[]>();
  messages.forEach((msg) => {
    if (msg.parentId) {
      const arr = map.get(msg.parentId) || [];
      arr.push(msg);
      map.set(msg.parentId, arr);
    }
  });
  return map;
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true');
}

function trapTabKey(e: KeyboardEvent, container: HTMLElement | null) {
  if (e.key !== 'Tab' || !container) return;
  const focusable = getFocusable(container);
  if (focusable.length === 0) {
    e.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && container.contains(active);
  if (e.shiftKey) {
    if (!inside || active === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    e.preventDefault();
    first.focus();
  }
}

export function MessageList({ messages, firstUnreadMessageId, hasNewerAiResult = false, canRematerialize = false }: MessageListProps) {
  const { scrollContainerRef } = useThreadDataContext();

  // React attaches an ancestor's host ref after child layout effects have run,
  // so a virtualizer that reads `scrollContainerRef.current` on mount sees
  // null and — absent a re-render — never observes the element (the list then
  // renders zero rows). A passive effect runs after refs are attached; moving
  // the element into state re-renders once so the virtualizer can attach.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    setScrollElement(scrollContainerRef.current);
  }, [scrollContainerRef]);

  const topLevelMessages = useMemo(
    () => messages.filter((m) => !m.parentId),
    [messages]
  );

  const repliesMap = useMemo(() => buildRepliesMap(messages), [messages]);

  const compactFlags = useMemo(
    () => computeCompactFlags(topLevelMessages),
    [topLevelMessages]
  );

  
  // eslint-disable-next-line react-hooks/incompatible-library -- useVirtualizer is a third-party hook (TanStack Virtual) that returns a ref the linter can't introspect. Verified safe with React 19.
  const virtualizer = useVirtualizer({
    count: topLevelMessages.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => 100,
    measureElement: (element) => element?.getBoundingClientRect().height ?? 100,
    overscan: 5,
    getItemKey: (index) => topLevelMessages[index]?.id ?? index,
  });

  // Auto-scroll to bottom when new messages arrive and user is at the bottom
  const prevCountRef = useRef(topLevelMessages.length);
  useLayoutEffect(() => {
    if (topLevelMessages.length > prevCountRef.current) {
      const container = scrollContainerRef.current;
      if (container) {
        const isAtBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= 120;
        if (isAtBottom) {
          container.scrollTop = container.scrollHeight;
        }
      }
    }
    prevCountRef.current = topLevelMessages.length;
  }, [topLevelMessages.length, scrollContainerRef]);

  const virtualItems = virtualizer.getVirtualItems();
  const canRenderVirtual = scrollElement !== null && virtualItems.length > 0;
  if (!canRenderVirtual && topLevelMessages.length > 0) {
    return (
      <div>
        {topLevelMessages.map((msg, index) => {
          const replies = getRepliesForParent(msg.id, repliesMap);
          const isCompact = compactFlags[index];
          return (
            <MessageRow
              key={msg.id}
              message={msg}
              isCompact={isCompact}
              isFirstUnread={msg.id === firstUnreadMessageId}
              replies={replies}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', height: `${virtualizer.getTotalSize()}px`, minHeight: 0 }}>
      {virtualItems.map((virtualItem) => {
        const msg = topLevelMessages[virtualItem.index];
        const replies = getRepliesForParent(msg.id, repliesMap);
        const isCompact = compactFlags[virtualItem.index];
        return (
          <div
            key={msg.id}
            data-index={virtualItem.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${virtualItem.start}px)`,
            }}
          >
            <MessageRow
              message={msg}
              isCompact={isCompact}
              isFirstUnread={msg.id === firstUnreadMessageId}
              replies={replies}
              hasNewerAiResult={hasNewerAiResult}
              canRematerialize={canRematerialize}
            />
          </div>
        );
      })}
    </div>
  );
}

function CompactTimestamp({ time }: { time: Date | string }) {
  const d = typeof time === 'string' ? new Date(time) : time;
  const timeStr = d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return (
    <span className="absolute left-2 top-2.5 text-xs text-muted-foreground/40 opacity-0 group-hover:opacity-100 select-none w-8 text-right font-mono transition-opacity">
      {timeStr}
    </span>
  );
}

interface MessageRowProps {
  message: Message;
  isCompact: boolean;
  isFirstUnread: boolean;
  replies: Message[];
  hasNewerAiResult?: boolean;
  canRematerialize?: boolean;
}

// getRepliesForParent returns a fresh sorted array each render, so the default
// shallow compare would defeat memo on every SSE token. Replies only matter
// here for identity-stable message objects — compare element-wise instead.
// Exported for the SSE re-render guard test (rows must only re-render when
// their own message/replies change, or via the UI-state context).
export function areMessageRowPropsEqual(prev: MessageRowProps, next: MessageRowProps): boolean {
  if (prev.message !== next.message) return false;
  if (prev.isCompact !== next.isCompact) return false;
  if (prev.isFirstUnread !== next.isFirstUnread) return false;
  if (prev.hasNewerAiResult !== next.hasNewerAiResult) return false;
  if (prev.canRematerialize !== next.canRematerialize) return false;
  if (prev.replies === next.replies) return true;
  if (prev.replies.length !== next.replies.length) return false;
  for (let i = 0; i < prev.replies.length; i++) {
    if (prev.replies[i] !== next.replies[i]) return false;
  }
  return true;
}

const MessageRow = React.memo(function MessageRow({
  message,
  isCompact,
  isFirstUnread,
  replies,
  hasNewerAiResult = false,
  canRematerialize = false,
}: MessageRowProps) {
  const {
    threadId,
    createdBy,
    currentUser,
    onReply,
    onCancelReply,
    onMessagePosted,
    onOptimisticMessage,
    onMessageUpdate,
  } = useThreadDataContext();
  const { activeReplyId, aiInlineStatus } = useThreadUIStateContext();

  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(message.content);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  
  const [reactions, setReactions] = useState<MessageReaction[]>(message.reactions ?? []);
  const [isReacting, setIsReacting] = useState(false);
  const lastSyncedReactionsRef = useRef(message.reactions);

  useEffect(() => {
    if (isReacting) return;
    if (message.reactions !== lastSyncedReactionsRef.current) {
      lastSyncedReactionsRef.current = message.reactions;
      setReactions(message.reactions ?? []);
    }
  }, [message.reactions, isReacting]);

  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportCategory, setReportCategory] = useState('SPAM');
  const [reportDetails, setReportDetails] = useState('');
  const [isReporting, setIsReporting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const deleteDialogLabelId = useId();
  const reportFormId = useId();
  const deleteDialogDescId = useId();
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null);
  const reportSelectRef = useRef<HTMLSelectElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const reportDialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showDeleteConfirm) return;
    deleteCancelRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowDeleteConfirm(false);
        setDeleteError(null);
        queueMicrotask(() => restoreFocusRef.current?.focus?.());
        return;
      }
      trapTabKey(event, deleteDialogRef.current);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showDeleteConfirm]);

  useEffect(() => {
    if (!showReportForm) return;
    reportSelectRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!isReporting) {
          setShowReportForm(false);
          queueMicrotask(() => restoreFocusRef.current?.focus?.());
        }
        return;
      }
      trapTabKey(event, reportDialogRef.current);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showReportForm, isReporting]);

  const isOwnMessage = message.senderId === currentUser.id;
  const isShowingReplyBox = activeReplyId === message.id;
  const isDeleted = !!message.deletedAt;
  const activeReplyTarget = activeReplyId
    ? replies.find((reply) => reply.id === activeReplyId) ?? null
    : null;

  // CONTRACT view fns (lib/thread-access/client.ts — pure, no I/O).
  // Ephemeral edit-draft state (isEditing/editContent/isSavingEdit) stays local.
  const canEdit = canEditMessageView({
    senderId: message.senderId ?? '',
    userId: currentUser.id,
    deletedAt: message.deletedAt,
  });
  const canDelete = canDeleteMessageView({
    createdBy: createdBy ?? null,
    senderId: message.senderId ?? '',
    userId: currentUser.id,
    userRole: currentUser.role ?? 'USER',
    deletedAt: message.deletedAt,
  });
  const canPin = canPinMessageView({
    createdBy: createdBy ?? null,
    userId: currentUser.id,
    userRole: currentUser.role ?? 'USER',
    deletedAt: message.deletedAt,
  });
  const canReport = Boolean(currentUser?.id) && !isOwnMessage && !isDeleted;

  const aiStatus = aiInlineStatus[message.id];

  const handleSaveEdit = useCallback(async () => {
    const trimmed = editContent.trim();
    if (!trimmed || trimmed === message.content) return;
    setIsSavingEdit(true);
    const res = await editMessage({ messageId: message.id, content: trimmed });
    if (!res?.error) {
      onMessageUpdate(message.id, { content: trimmed, isEdited: true, updatedAt: new Date() });
      setIsEditing(false);
      setIsSavingEdit(false);
      return;
    }
    toasts.serverError();
    setIsSavingEdit(false);
  }, [editContent, message.id, message.content, onMessageUpdate]);

  const handleToggleReaction = useCallback(
    async (emoji: string) => {
      if (isReacting) return;
      setIsReacting(true);
      const previous = reactions;
      const existing = reactions.find((reaction) => reaction.emoji === emoji);
      const hasReacted = !(existing?.hasReacted ?? false);
      const nextCount = Math.max(0, (existing?.count ?? 0) + (hasReacted ? 1 : -1));

      // Optimistic chip update — Discord-fast, reconciled with the server below.
      setReactions((current) => {
        const next = current.map((reaction) =>
          reaction.emoji === emoji ? { ...reaction, count: nextCount, hasReacted } : reaction
        );
        if (!existing) next.push({ emoji, count: nextCount, hasReacted });
        return next.filter((reaction) => reaction.count > 0);
      });

      try {
        const result = await toggleReaction({ messageId: message.id, emoji });
        const data = result?.data;
        if (result?.error) {
          setReactions(previous);
          toasts.error('Failed to update reaction');
        } else if (data) {
          setReactions((current) => {
            const next = current.map((reaction) =>
              reaction.emoji === emoji
                ? { ...reaction, count: data.likeCount, hasReacted: data.hasReacted }
                : reaction
            );
            return next.filter((reaction) => reaction.count > 0);
          });
        }
      } catch {
        setReactions(previous);
        toasts.error('Failed to update reaction');
      } finally {
        setIsReacting(false);
      }
    },
    [isReacting, message.id, reactions]
  );

  if (isDeleted) {
    return (
      <div
        id={`message-${message.id}`}
        className={cn(
          "group flex gap-3 px-3 py-1.5 rounded-control hover:bg-hover/50 relative transition-colors duration-75",
          isCompact && "pl-13"
        )}
      >
        {!isCompact && (
          <div className="w-8 h-8 mt-0.5 shrink-0 rounded-full bg-field flex items-center justify-center">
            <span className="text-ink-3/30 text-xs">?</span>
          </div>
        )}
        <div className="flex-1 min-w-0 py-0.5">
          <span className="text-xs text-ink-3/50 italic">[This message was deleted]</span>
        </div>
      </div>
    );
  }

  return (
    <>
      {isFirstUnread && (
        <div className="flex items-center gap-2.5 my-3" role="separator" aria-label="New messages indicator">
          <div className="flex-1 h-px bg-brand/30" />
          <span className="text-xs text-brand font-bold uppercase tracking-wider whitespace-nowrap bg-surface px-2.5">
            New messages
          </span>
          <div className="flex-1 h-px bg-brand/30" />
        </div>
      )}

      <div
        id={`message-${message.id}`}
        className={cn(
          "group flex gap-3 px-3 py-1.5 rounded-control hover:bg-hover/40 relative transition-colors duration-75",
          isCompact && "pl-13",
          isShowingReplyBox && "bg-brand/10 dark:bg-brand/10"
        )}
      >
        {isCompact ? (
          <CompactTimestamp time={message.createdAt} />
        ) : (
          <Avatar className="w-8 h-8 mt-0.5 shrink-0 ring-1 ring-line/30">
            <AvatarImage src={message.sender?.image || ''} />
            <AvatarFallback className="bg-brand/10 text-brand text-xs font-bold">
              {message.sender?.name?.substring(0, 2).toUpperCase() || 'U'}
            </AvatarFallback>
          </Avatar>
        )}

        <div className="flex-1 min-w-0">
          {!isCompact && (
            <div className="flex items-baseline gap-2 mb-0.5 flex-wrap">
              <span className="text-sm font-semibold text-ink leading-none">
                {message.sender?.name || 'Anonymous'}
              </span>
              {isOwnMessage && (
                <Badge variant="live" className="px-1.5 py-px text-xs leading-none">
                  you
                </Badge>
              )}
              {message.isAiResponse && (
                <Badge variant="live" className="px-1.5 py-px text-xs leading-none">
                  Sai
                </Badge>
              )}
              {String(message.factCheckStatus ?? '').toLowerCase() === 'verified' && (
                <Badge variant="secondary" className="px-1.5 py-px text-xs leading-none bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" title="AI-estimated signal: sources appear to support this claim (not authoritative)">
                  ✓ AI signal: verified
                </Badge>
              )}
              {String(message.factCheckStatus ?? '').toLowerCase() === 'disputed' && (
                <Badge variant="secondary" className="px-1.5 py-px text-xs leading-none bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/20" title="AI-estimated signal: sources appear to conflict with this claim (not authoritative)">
                  ! AI signal: disputed
                </Badge>
              )}
              {message.truncated && (
                <span className="text-xs text-ink-3/60 italic">
                  (truncated)
                </span>
              )}
              {message.isPinned && (
                <span className="text-chart-4 inline-flex items-center gap-0.5 text-xs leading-none" title="Pinned">
                  <Pin size={10} className="fill-current" />
                  Pinned
                </span>
              )}
              <span className="text-xs text-ink-3/60 font-medium">
                <TimeAgo date={message.createdAt} />
              </span>
              {message.isEdited && (
                <EditHistory messageId={message.id} />
              )}
            </div>
          )}

          {isEditing ? (
            <div className="w-full max-w-lg mt-1 relative space-y-2">
              <Textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                className="min-h-20 max-h-64 resize-none text-sm"
                // eslint-disable-next-line jsx-a11y/no-autofocus -- inline edit replaces the Edit button that had focus; without this, keyboard focus is lost to <body> on edit activation.
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setIsEditing(false);
                    setEditContent(message.content);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSaveEdit();
                  }
                }}
              />
              <div className="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsEditing(false);
                    setEditContent(message.content);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={isSavingEdit || !editContent.trim() || editContent === message.content}
                  onClick={() => void handleSaveEdit()}
                >
                  {isSavingEdit ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </div>
          ) : message.isAiResponse ? (
            <div className="mt-0.5 rounded-control bg-brand/[0.04] dark:bg-brand/[0.07] px-3 py-2 -mx-1">
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.12em] text-brand/70">
                <span className="h-1 w-1 rounded-full bg-brand/60" />
                Synthesis
              </div>
              <div className="text-ink/85 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word">
                {isAiNotConfigured(message.content) ? (
                  <AiNotConfiguredNotice />
                ) : message.content ? (
                  renderContent(message.content)
                ) : (
                  <div className="flex items-center gap-2 text-ink-3 text-xs">
                    <Loader2 size={12} className="animate-spin" />
                    Generating…
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="text-ink/85 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word">
              {renderContent(message.content)}
            </div>
          )}

          {aiStatus === 'pending' && !message.isAiResponse && (
            <div className="mt-2 flex items-center gap-2 rounded-control border border-brand/20 bg-brand/5 px-3 py-2">
              <Loader2 size={12} className="animate-spin text-brand shrink-0" />
              <span className="text-xs font-medium text-brand">Sai is drafting a reply…</span>
              <span className="text-xs text-ink-3">a few seconds</span>
            </div>
          )}

          {aiStatus === 'limited' && !message.isAiResponse && (
            <div className="mt-2 flex items-center gap-2 rounded-control border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/30">
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">@sai limit reached</span>
              <span className="text-xs text-amber-700/70 dark:text-amber-300/70">3 per thread per day — try tomorrow or continue without @sai.</span>
            </div>
          )}

          {aiStatus === 'failed' && !message.isAiResponse && (
            <p className="text-xs text-sai-red mt-2 flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-sai-red shrink-0" />
              Sai couldn&apos;t process this. Try rephrasing your question.
            </p>
          )}

          {message.attachments && message.attachments.length > 0 && !isEditing && (
            <div className="flex flex-wrap gap-2 mt-2">
              {message.attachments.map((file) => (
                <AttachmentItem key={file.id} file={file} />
              ))}
            </div>
          )}

          {message.poll && !isEditing && (
            <div className="mt-2 max-w-lg">
              <PollDisplay
                poll={{
                  id: message.poll.id,
                  threadId: message.poll.threadId,
                  question: message.poll.question,
                  options: message.poll.options,
                  isActive: message.poll.isActive,
                  expiresAt: message.poll.expiresAt,
                }}
              />
            </div>
          )}

          {message.claims && message.claims.length > 0 && !isEditing && (
            <ClaimList
              claims={message.claims}
              hasNewerAiResult={hasNewerAiResult}
              canRematerialize={canRematerialize}
              threadId={threadId}
            />
          )}

          <MessageReactions reactions={reactions} onToggle={handleToggleReaction} isPending={isReacting} />

          {replies.length > 0 && (
            <InlineReplyThread
              replies={replies}
              onReplyClick={(messageId = message.id) => onReply(messageId)}
            />
          )}

          {activeReplyTarget && (
            <InlineReplyBox
              parentMessage={activeReplyTarget}
              threadId={threadId}
              currentUser={currentUser}
              visualDepth={Math.min(activeReplyTarget.depth + 1, 3)}
              onCancel={onCancelReply}
              onMessagePosted={onMessagePosted}
              onOptimisticMessage={onOptimisticMessage}
            />
          )}
        </div>

        {!isEditing && (
          <div className="pointer-events-auto absolute right-2 -bottom-1 z-20 flex scale-100 items-center gap-0.5 rounded-card border border-line/80 bg-surface p-0.5 opacity-100 shadow-linear-lg transition-all duration-100 sm:right-3 sm:top-0 sm:bottom-auto sm:pointer-events-none sm:scale-95 sm:opacity-0 sm:group-hover:pointer-events-auto sm:group-hover:scale-100 sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:scale-100 sm:group-focus-within:opacity-100">
            <div className="scale-90">
              <CollectionSaveButton messageId={message.id} iconOnly />
            </div>
            <MessageActions
              onReply={() => onReply(message.id)}
              onEdit={canEdit ? () => setIsEditing(true) : undefined}
              onReact={handleToggleReaction}
              onReport={canReport ? () => { setReportError(null); setShowReportForm((v) => { if (!v) restoreFocusRef.current = document.activeElement as HTMLElement; else queueMicrotask(() => restoreFocusRef.current?.focus?.()); return !v; }); } : undefined}
              onPin={canPin ? async () => {
                const wasPinned = message.isPinned;
                onMessageUpdate(message.id, { isPinned: !wasPinned });
                const res = await pinMessage({ messageId: message.id });
                if (res?.error) {
                  onMessageUpdate(message.id, { isPinned: wasPinned });
                  toasts.error('Failed to pin message');
                }
              } : undefined}
              onDelete={canDelete ? () => { restoreFocusRef.current = document.activeElement as HTMLElement; setDeleteError(null); setShowDeleteConfirm(true); } : undefined}
              isPinned={message.isPinned}
              canPin={canPin}
              canDelete={canDelete}
              canEdit={canEdit}
              canReport={canReport}
            />
          </div>
        )}

        {showDeleteConfirm && (
          <div
            ref={deleteDialogRef}
            role="alertdialog"
            aria-modal="false"
            aria-labelledby={deleteDialogLabelId}
            aria-describedby={deleteDialogDescId}
            className="absolute right-4 top-10 z-30 space-y-2 rounded-control border border-line bg-surface p-2 text-xs shadow-linear-lg"
          >
            <div className="flex items-center gap-2">
              <span id={deleteDialogLabelId} className="font-medium text-destructive">Delete message?</span>
              <span id={deleteDialogDescId} className="sr-only">This action cannot be undone.</span>
              <Button
                size="sm"
                variant="destructive"
                disabled={isDeleting}
                onClick={async () => {
                  setIsDeleting(true);
                  setDeleteError(null);
                  const res = await deleteMessage({ messageId: message.id });
                  if (!res?.error) {
                    onMessageUpdate(message.id, { deletedAt: new Date() });
                    setShowDeleteConfirm(false);
                    queueMicrotask(() => restoreFocusRef.current?.focus?.());
                  } else {
                    // Stay open with an inline error (report-form pattern in
                    // this file) so keyboard/AT users get the failure where
                    // their focus already is, instead of a transient toast.
                    setDeleteError(typeof res.error === 'string' && res.error ? res.error : 'Failed to delete message. Please try again.');
                  }
                  setIsDeleting(false);
                }}
              >
                Delete
              </Button>
              <Button
                ref={deleteCancelRef}
                size="sm"
                variant="ghost"
                onClick={() => { setShowDeleteConfirm(false); setDeleteError(null); queueMicrotask(() => restoreFocusRef.current?.focus?.()); }}
              >
                Cancel
              </Button>
            </div>
            {deleteError && (
              <p role="alert" className="rounded-control border border-red-500/25 bg-red-500/10 px-2 py-1.5 text-[11px] text-red-700 dark:text-red-300">
                {deleteError}
              </p>
            )}
          </div>
        )}

        {showReportForm && (
          <div
            ref={reportDialogRef}
            id={reportFormId}
            role="dialog"
            aria-modal="true"
            aria-label="Report message"
            className="absolute right-4 top-10 z-30 w-[min(20rem,calc(100vw-2rem))] space-y-2 rounded-control border border-line bg-surface p-3 text-xs shadow-linear-lg"
          >
            <p className="font-medium text-ink">Report message</p>
            <p className="text-[11px] leading-snug text-ink-3">
              Pick the closest category. For copyright or IP concerns, use the{' '}
              <Link href="/dmca" className="text-brand hover:underline">
                DMCA/takedown notice flow
              </Link>
              . If nothing fits, choose {REPORT_CATEGORY_LABELS.OTHER} and add details below.
            </p>
            <p className="text-[11px] leading-snug text-ink-3">
              Reports help moderators review content. Submitting a report does not guarantee removal, action, or a
              response time. If someone may be in immediate danger, contact local emergency services or appropriate
              authorities.
            </p>
            {reportError && (
              <p role="alert" className="rounded-control border border-red-500/25 bg-red-500/10 px-2 py-1.5 text-[11px] text-red-700 dark:text-red-300">
                {reportError}
              </p>
            )}
            <label className="block space-y-1">
              <span className="text-ink-3">Reason</span>
              <select
                ref={reportSelectRef}
                className="h-8 w-full rounded-control border border-line bg-canvas px-2 text-xs text-ink"
                value={reportCategory}
                onChange={(e) => setReportCategory(e.target.value)}
                disabled={isReporting}
              >
                {Object.entries(REPORT_CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label htmlFor="report-details" className="block space-y-1">
              <span className="text-ink-3">Details (optional)</span>
              <Textarea
                id="report-details"
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                className="min-h-16 text-xs"
                placeholder="Add context for moderators"
                disabled={isReporting}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => { setShowReportForm(false); setReportError(null); queueMicrotask(() => restoreFocusRef.current?.focus?.()); }} disabled={isReporting}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={isReporting}
                onClick={async () => {
                  setIsReporting(true);
                  setReportError(null);
                  try {
                    const res = await createReport({
                      messageId: message.id,
                      category: reportCategory,
                      details: reportDetails.trim() || undefined,
                    });
                    if (res?.ok) {
                      toasts.success(res.data?.message || 'Report submitted. Moderators will review it according to available tools and policies. No specific outcome or response timeframe is guaranteed.');
                      setShowReportForm(false);
                      setReportDetails('');
                      setReportCategory('SPAM');
                      setReportError(null);
                      queueMicrotask(() => restoreFocusRef.current?.focus?.());
                    } else {
                      const msg = res?.error || 'Failed to submit report';
                      setReportError(msg);
                      toasts.error(msg);
                    }
                  } catch {
                    const msg = 'Failed to submit report';
                    setReportError(msg);
                    toasts.error(msg);
                  } finally {
                    setIsReporting(false);
                  }
                }}
              >
                {isReporting ? 'Submitting…' : 'Submit report'}
              </Button>
            </div>
          </div>
        )}
      </div>

      {isShowingReplyBox && (
        <div className="mt-1 ml-13">
          <InlineReplyBox
            parentMessage={message}
            threadId={threadId}
            currentUser={currentUser}
            visualDepth={1}
            onCancel={onCancelReply}
            onMessagePosted={onMessagePosted}
            onOptimisticMessage={onOptimisticMessage}
          />
        </div>
      )}
    </>
  );
}, areMessageRowPropsEqual);
