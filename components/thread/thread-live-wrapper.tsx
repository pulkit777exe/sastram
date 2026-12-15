'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CommentTree } from '@/components/thread/comment-tree';
import { PostMessageForm } from '@/components/chat/post-message-form';
import { useAIReplyStream, type AIStreamStart, type AIStreamError } from '@/hooks/useAIReplyStream';
import type { AiInlineMeta, Message } from '@/lib/types/index';
import { PollPanel } from '@/components/thread/poll-panel';
import { InlinePoll } from '@/components/thread/inline-poll';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { ThreadPageHeader } from './thread-page-header';
import { ThreadTagsManager, type ThreadTagItem } from './thread-tags-manager';
import { SaiViewTransition } from '@/components/ui/view-transition';
import { ThreadExternalPreview } from '@/components/thread/ExternalLinkPreview';
import { ArrowUp, ChevronDown, Loader2, Pin, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useThreadSync } from '@/hooks/thread/use-thread-sync';
import { useThreadReadReceipts } from '@/hooks/thread/use-thread-read-receipts';
import { usePollRefresh } from '@/hooks/thread/use-poll-refresh';

const SAI_MENTION_RE = /\B@sai\b/i;
const AI_REPLY_FALLBACK_CONTENT =
  "Sorry, I couldn't generate a response right now. Please try again later.";

// Magic numbers with intent
const SCROLL_BOTTOM_THRESHOLD_PX = 80;
const SCROLLED_UP_THRESHOLD_PX = 120;
const READ_DEBOUNCE_MS = 250;
const SCROLL_DEBOUNCE_MS = 100;
const SENTINEL_ROOT_MARGIN = '200px 0px 0px 0px';

function EmptyThreadState({ title, onCreatePoll }: { title: string; onCreatePoll: () => void }) {
  function focusComposer() {
    document.querySelector<HTMLTextAreaElement>('textarea[placeholder*="Reply"]')?.focus();
  }

  return (
    <div className="py-10">
      <SaiViewTransition name="thread-empty-state">
        <div className="rounded-card border border-line bg-surface shadow-card p-6">
          <div className="flex items-start gap-3 mb-5">
            <span className="size-2.5 rounded-full bg-sai-green mt-2 shrink-0" aria-hidden />
            <div className="min-w-0">
              <h3 className="font-serif-heading text-[17px] leading-tight text-ink">Start the thread</h3>
              <p className="text-[13px] leading-relaxed text-ink-2 mt-1">
                <span className="font-medium text-ink">{title}</span> has no replies yet. Sastram threads work best when the first message sets the question type — @sai will track Thread DNA and resolution from there.
              </p>
            </div>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <button type="button" onClick={focusComposer} className="text-left rounded-card border border-line bg-canvas hover:bg-hover p-3.5 transition-colors">
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                <span className="grid size-7 place-items-center rounded-control bg-sai-accent-tint text-sai-accent text-[11px] font-bold">@</span>
                Ask @sai
              </span>
              <span className="block text-[12px] leading-relaxed text-ink-2 mt-1.5">Mention @sai with your question — it replies in-thread with grounded context.</span>
            </button>
            <button type="button" onClick={focusComposer} className="text-left rounded-card border border-line bg-canvas hover:bg-hover p-3.5 transition-colors">
              <span className="text-[12.5px] font-semibold text-ink">Add context</span>
              <span className="block text-[12px] leading-relaxed text-ink-2 mt-1.5">Paste sources or set the expertise level so Thread DNA classifies it correctly.</span>
            </button>
            <button type="button" onClick={onCreatePoll} className="text-left rounded-card border border-line bg-canvas hover:bg-hover p-3.5 transition-colors">
              <span className="text-[12.5px] font-semibold text-ink">Create a poll</span>
              <span className="block text-[12px] leading-relaxed text-ink-2 mt-1.5">Use a poll when you need consensus — results feed the AI-estimated resolution score.</span>
            </button>
          </div>
          <p className="text-[11px] text-ink-3 mt-4">Tip: first message determines the thread’s question type and read time. Be specific.</p>
        </div>
      </SaiViewTransition>
    </div>
  );
}

function LoadMoreButton({
  isLoading,
  remaining,
  onLoadMore,
}: {
  isLoading: boolean;
  remaining: number;
  onLoadMore: () => void;
}) {
  const label = remaining > 0 ? `Load older messages (${remaining} remaining)` : 'Load older messages';

  return (
    <div className="flex min-h-9 items-center justify-center" aria-live="polite" aria-atomic="true">
      {isLoading ? (
        <div className="flex items-center gap-2 rounded-control border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 shadow-sm">
          <Loader2 size={14} className="animate-spin text-brand" aria-hidden />
          <span>Loading older messages…</span>
          <span className="sr-only">Loading older messages</span>
        </div>
      ) : (
        <Button variant="outline" size="sm" onClick={onLoadMore} aria-label={label}>
          {label}
        </Button>
      )}
    </div>
  );
}

function PinnedBanner({ message }: { message: Message }) {
  function handleJump() {
    document.getElementById(`message-${message.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return (
    <div className="shrink-0 px-6 pt-3">
      <div className="max-w-4xl mx-auto flex items-center gap-2 px-4 py-2 rounded-card border border-line bg-surface animate-in fade-in slide-in-from-top-1 duration-150">
        <Pin size={13} className="text-ink-3 shrink-0" />
        <span className="min-w-0 truncate text-xs text-ink-2 font-medium">{message.content}</span>
        <button type="button" className="shrink-0 text-xs font-semibold text-sai-accent hover:underline" onClick={handleJump}>
          Jump
        </button>
      </div>
    </div>
  );
}

interface ThreadLiveWrapperProps {
  messages: Message[];
  threadId: string;
  initialUnreadCount: number;
  initialFirstUnreadMessageId: string | null;
  hasMoreMessages: boolean;
  nextCursor: string | null;
  totalMessageCount: number;
  poll: {
    id: string;
    question: string;
    options: string[];
    isActive: boolean;
    expiresAt: Date | null;
  } | null;
  canManagePoll: boolean;
  currentUser: {
    id: string;
    name: string;
    image: string | null;
    role?: string;
  };
  title: string;
  slug: string;
  initialFrequency: 'DAILY' | 'WEEKLY' | 'NEVER' | null;
  resolutionScore?: number | null;
  aiSummary?: string | null;
  threadDescription?: string | null;
  /** OP/moderators can edit the thread title/description. */
  canEditThread?: boolean;
  /** Server-known bookmark state — avoids a status round-trip on mount. */
  isBookmarked?: boolean;
  /** User tags for this thread (managed in place, no refresh). */
  tags?: ThreadTagItem[];
  /** Thread creator id — feeds pin/delete view predicates (null = unknown, fail-closed). */
  createdBy?: string | null;
  hasNewerAiResult?: boolean;
}

export function ThreadLiveWrapper({
  messages,
  threadId,
  initialUnreadCount,
  initialFirstUnreadMessageId,
  hasMoreMessages: initialHasMore,
  nextCursor: initialNextCursor,
  totalMessageCount,
  poll,
  canManagePoll,
  currentUser,
  title: initialTitle,
  slug,
  initialFrequency,
  resolutionScore: _resolutionScore = null,
  aiSummary = null,
  threadDescription = null,
  canEditThread = false,
  isBookmarked,
  tags = [],
  createdBy,
  hasNewerAiResult = false,
}: ThreadLiveWrapperProps) {
  // Editable thread metadata — EditThreadDialog updates these in place.
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState<string | null>(threadDescription);

  const handleThreadEdited = useCallback((nextTitle: string, nextDescription: string | null) => {
    setTitle(nextTitle);
    setDescription(nextDescription);
  }, []);
  // Poll UI state (refresh rides the shared poll tick — no second clock)
  const [showPoll, setShowPoll] = useState(false);
  const { currentPoll, setCurrentPoll, pollResults, pollRefreshKey, refreshPoll } = usePollRefresh({
    threadId,
    initialPoll: poll,
  });

  // Scroll state
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const readDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Live sync: messages + AI inline status + polling (+ stream ref)
  const sync = useThreadSync({
    initialMessages: messages,
    threadId,
    title,
    slug,
    hasMoreMessages: initialHasMore,
    nextCursor: initialNextCursor,
    totalMessageCount,
    onPollTick: refreshPoll,
  });
  const {
    liveMessages,
    liveMessagesRef,
    aiInlineStatus,
    setAiPending,
    setAiInlineStatus,
    clearAiStatus,
    streamParentRef,
    isPollingStale,
  } = sync;
  const threadMessages = sync.threadMessages;
  const prependAnchorRef = useRef<{ scrollTop: number; scrollHeight: number; prevDisplayed: number } | null>(null);

  // Stable — used by read-receipts hook
  const isAtBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_BOTTOM_THRESHOLD_PX;
  }, []);

  const readReceipts = useThreadReadReceipts({
    threadId,
    initialUnreadCount,
    initialFirstUnreadMessageId,
    liveMessagesRef,
    isAtBottom,
  });

  // Receipt increment: poll arrivals (new ids not from the current user)
  // bump unread. First run only seeds the id set (initial render is not "new");
  // id-set diff (not length) keeps load-older prepends from miscounting.
  const prevLiveMessageIdsRef = useRef<Set<string> | null>(null);
  const notifyNewMessages = readReceipts.notifyNewMessages;
  useEffect(() => {
    const currentIds = new Set(liveMessages.map((m) => m.id));
    const prevIds = prevLiveMessageIdsRef.current;
    prevLiveMessageIdsRef.current = currentIds;
    if (prevIds === null) return;
    const incoming = liveMessages.filter((m) => !prevIds.has(m.id) && m.senderId !== currentUser.id);
    if (incoming.length > 0) {
      notifyNewMessages(incoming);
    }
  }, [liveMessages, currentUser.id, notifyNewMessages]);

  // Derived — cheap, no memo needed
  const pinnedMessage = liveMessages.find((m) => m.isPinned) ?? null;

  function hasAiMention(content: string) {
    return SAI_MENTION_RE.test(content);
  }

  // ---- AI stream handlers (plain functions) ----
  function handleStreamStart(info: AIStreamStart) {
    const aiMsg: Message = {
      id: info.messageId,
      content: '',
      threadId,
      senderId: info.senderId,
      parentId: info.parentId,
      depth: info.depth,
      isEdited: false,
      isPinned: false,
      likeCount: 0,
      replyCount: 0,
      isAiResponse: true,
      createdAt: new Date(info.createdAt),
      updatedAt: new Date(info.createdAt),
      deletedAt: null,
      sender: {
        id: info.senderId,
        name: info.senderName ?? 'Sastram AI',
        image: info.senderImage,
      },
      thread: { id: threadId, name: title, slug },
      attachments: [],
    };
    threadMessages.addMessage(aiMsg);
  }

  function handleStreamUpdate(messageId: string, content: string) {
    threadMessages.updateMessageContent(messageId, content);
  }

  function handleStreamDone() {
    const parentId = streamParentRef.current;
    streamParentRef.current = null;
    if (parentId) clearAiStatus(parentId);
  }

  function handleStreamError(err: AIStreamError) {
    const parentId = streamParentRef.current;
    streamParentRef.current = null;

    // The server may have persisted a failure copy (or a partial reply). Paint
    // it now instead of leaving the empty placeholder spinning until refresh.
    if (err.messageId) {
      threadMessages.updateMessageContent(
        err.messageId,
        err.content ?? AI_REPLY_FALLBACK_CONTENT
      );
    }
    if (parentId) {
      setAiInlineStatus(parentId, 'failed');
    }
  }

  const { startStream, stopStream } = useAIReplyStream({
    threadId,
    onStart: handleStreamStart,
    onMessageUpdate: handleStreamUpdate,
    onDone: handleStreamDone,
    onError: handleStreamError,
  });

  function resolveAiInlineStatus(meta: AiInlineMeta | undefined, messageContent: string): AiInlineMeta['aiInline'] {
    if (meta?.aiInline !== undefined) return meta.aiInline as AiInlineMeta['aiInline'];
    if (hasAiMention(messageContent)) return 'queued';
    return null;
  }

  function handleMessagePosted(newMessage: Message, meta?: AiInlineMeta) {
    threadMessages.addMessage(newMessage, { optimisticId: meta?.optimisticId });

    const aiInline = resolveAiInlineStatus(meta, newMessage.content);
    if (aiInline === 'streaming') {
      setAiPending(newMessage.id);
      streamParentRef.current = newMessage.id;
      startStream(newMessage.id);
    } else if (aiInline === 'queued') {
      setAiPending(newMessage.id);
    } else if (aiInline === 'limited') {
      setAiInlineStatus(newMessage.id, 'limited');
    }
  }

  function handleOptimisticMessage(optimisticMsg: Message) {
    threadMessages.addOptimistic(optimisticMsg);
  }

  function handleMessageError(tempId: string) {
    threadMessages.removeOptimistic(tempId);
  }

  // Load more observer
  const { hasMoreMessages, loadMoreMessages, displayedCount } = threadMessages;
  const wrappedLoadMoreMessages = useCallback(async () => {
    const el = scrollContainerRef.current;
    if (el) {
      prependAnchorRef.current = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        prevDisplayed: displayedCount,
      };
    }
    try {
      await loadMoreMessages();
    } catch {
      prependAnchorRef.current = null;
    }
  }, [displayedCount, loadMoreMessages]);

  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollContainerRef.current;
    if (!anchor || !el) return;
    if (displayedCount > anchor.prevDisplayed) {
      const delta = el.scrollHeight - anchor.scrollHeight;
      if (delta !== 0) {
        el.scrollTop = anchor.scrollTop + delta;
      }
      prependAnchorRef.current = null;
    }
  }, [displayedCount]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const root = scrollContainerRef.current;
    if (!sentinel || !root || !hasMoreMessages) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void wrappedLoadMoreMessages();
        }
      },
      { root, rootMargin: SENTINEL_ROOT_MARGIN }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreMessages, wrappedLoadMoreMessages]);

  // Cleanup (AI timers are owned by useAiInlineStatus)
  useEffect(() => {
    return () => {
      if (readDebounceRef.current) clearTimeout(readDebounceRef.current);
      if (scrollDebounceRef.current) clearTimeout(scrollDebounceRef.current);
      stopStream();
    };
  }, [stopStream]);

  // AI pending -> clear when response arrives
  useEffect(() => {
    for (const [pendingMsgId, status] of Object.entries(aiInlineStatus)) {
      if (status !== 'pending') continue;
      if (
        liveMessages.some(
          (m) => m.parentId === pendingMsgId && m.isAiResponse && m.content.trim().length > 0
        )
      ) {
        // Defer to next tick to avoid setState during effect
        setTimeout(() => clearAiStatus(pendingMsgId), 0);
      }
    }
  }, [liveMessages, aiInlineStatus, clearAiStatus]);

  // Derived flags — cheap, no memo
  const hasPinnedMessage = pinnedMessage !== null;
  const isEmptyThread = liveMessages.length === 0;
  const canRematerializeClaims = currentUser.id === createdBy || currentUser.role === 'MODERATOR' || currentUser.role === 'ADMIN';
  const hasMoreToLoad = threadMessages.hasMoreMessages;
  const isLoadingMore = threadMessages.isLoadingMore;
  // Clamp: live arrivals can make displayed totals stale; never show a negative/confusing count.
  const remainingToLoad = Math.max(0, threadMessages.totalMessageCount - threadMessages.displayedCount);
  const showScrollButton = isScrolledUp;

  // Scroll handlers — plain functions
  function handleViewportScroll() {
    if (readDebounceRef.current) clearTimeout(readDebounceRef.current);
    readDebounceRef.current = setTimeout(() => {
      void readReceipts.markThreadAsRead(false);
    }, READ_DEBOUNCE_MS);
    if (scrollDebounceRef.current) clearTimeout(scrollDebounceRef.current);
    scrollDebounceRef.current = setTimeout(() => {
      const el = scrollContainerRef.current;
      if (el) setIsScrolledUp(el.scrollHeight - el.scrollTop - el.clientHeight > SCROLLED_UP_THRESHOLD_PX);
    }, SCROLL_DEBOUNCE_MS);
  }

  function handleScrollToBottom() {
    scrollContainerRef.current?.scrollTo({ top: scrollContainerRef.current.scrollHeight, behavior: 'smooth' });
    void readReceipts.markThreadAsRead(true);
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <ThreadPageHeader
        title={title}
        threadId={threadId}
        slug={slug}
        initialFrequency={initialFrequency}
        description={description}
        canEdit={canEditThread}
        onEdited={handleThreadEdited}
        isBookmarked={isBookmarked}
        canClaimBounty={createdBy != null && createdBy === currentUser.id}
      />

      {isPollingStale && (
        <div className="shrink-0 px-6 pt-3">
          <div className="max-w-4xl mx-auto flex items-center gap-2 px-3 py-2 rounded-card border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertCircle size={14} className="shrink-0" aria-hidden />
            <span className="text-xs font-medium">Connection unstable — live updates paused. Retrying…</span>
          </div>
        </div>
      )}

      {hasPinnedMessage && <PinnedBanner message={pinnedMessage as Message} />}

      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto px-6 py-4"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Thread messages"
        onScroll={handleViewportScroll}
      >
        {/* Poll section */}
        <div className="max-w-4xl mx-auto">
          <InlinePoll
            threadId={threadId}
            canManagePoll={canManagePoll}
            isOpen={showPoll}
            onToggle={setShowPoll}
            onPollCreated={(newPoll) => {
              setCurrentPoll(newPoll);
            }}
          />
          {currentPoll && (
            <div className="mb-4">
              <PollPanel
                threadId={threadId}
                initialPoll={currentPoll}
                canManagePoll={canManagePoll}
                pollResults={pollResults}
                pollRefreshKey={pollRefreshKey}
              />
            </div>
          )}
        </div>

        {/* Source preview — in discussion, not title — subtle card with images from post */}
        <div className="max-w-4xl mx-auto mb-4">
          <ThreadExternalPreview description={description} content={aiSummary} title={title} />
        </div>

        {/* User tags — attach/detach in place for editors, chips for viewers */}
        <ThreadTagsManager threadId={threadId} initialTags={tags} canEdit={canEditThread} />

        {/* Thread content */}
        <div className="max-w-4xl mx-auto">
          {isEmptyThread ? (
            <EmptyThreadState title={title} onCreatePoll={() => setShowPoll(true)} />
          ) : (
            <ErrorBoundary>
              {hasMoreToLoad && (
                <>
                  {readReceipts.unreadCount > 0 && !readReceipts.firstUnreadMessageId && (
                    <div className="mb-3 flex justify-center">
                      <p className="rounded-card border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 shadow-card">
                        {readReceipts.unreadCount} unread message{readReceipts.unreadCount === 1 ? '' : 's'} may be above — load older to find them.
                      </p>
                    </div>
                  )}
                  <div ref={loadMoreSentinelRef} aria-hidden className="h-px" />
                  {threadMessages.loadMoreError && (
                    <div
                      id={`load-more-error-${threadId}`}
                      role="alert"
                      className="mb-3 flex items-center justify-center gap-2 rounded-card border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300"
                    >
                      <AlertCircle size={13} className="shrink-0" aria-hidden />
                      <span>{threadMessages.loadMoreError}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => void wrappedLoadMoreMessages()}
                        disabled={isLoadingMore}
                        aria-describedby={`load-more-error-${threadId}`}
                      >
                        Retry
                      </Button>
                    </div>
                  )}
                  <div className="mb-4 flex justify-center">
                    <LoadMoreButton isLoading={isLoadingMore} remaining={remainingToLoad} onLoadMore={wrappedLoadMoreMessages} />
                  </div>
                </>
              )}
              <CommentTree
                messages={liveMessages}
                threadId={threadId}
                createdBy={createdBy ?? null}
                currentUser={currentUser}
                aiInlineStatus={aiInlineStatus}
                onOptimisticMessage={handleOptimisticMessage}
                onMessagePosted={handleMessagePosted}
                onMessageUpdate={threadMessages.applyMessagePatch}
                firstUnreadMessageId={readReceipts.firstUnreadMessageId}
                scrollContainerRef={scrollContainerRef}
                hasNewerAiResult={hasNewerAiResult}
                canRematerialize={canRematerializeClaims}
              />
            </ErrorBoundary>
          )}
        </div>
      </div>

      {showScrollButton && (
        <div className="absolute bottom-32 right-6 z-30 flex flex-col items-center gap-1 animate-in fade-in slide-in-from-bottom-2 duration-150">
          {readReceipts.firstUnreadMessageId && (
            <Button
              size="icon"
              variant="outline"
              className="w-9 h-9 rounded-full border-line bg-surface text-ink-2 shadow-linear-lg hover:bg-hover hover:text-ink"
              onClick={() => readReceipts.scrollToFirstUnread()}
              title="Jump to first unread"
              aria-label={readReceipts.unreadCount > 0 ? `Jump to first unread message (${readReceipts.unreadCount} unread)` : 'Jump to first unread message'}
            >
              <ArrowUp size={16} strokeWidth={2.5} aria-hidden />
            </Button>
          )}
          <Button
            size="icon"
            className="relative w-9 h-9 rounded-full bg-brand hover:bg-brand/90 text-primary-foreground shadow-linear-lg hover:scale-110 active:scale-95"
            onClick={handleScrollToBottom}
            title={readReceipts.unreadCount > 0 ? `New messages (${readReceipts.unreadCount > 99 ? '99+' : readReceipts.unreadCount}) — scroll to bottom` : 'Scroll to bottom'}
            aria-label={readReceipts.unreadCount > 0 ? `Scroll to latest messages (${readReceipts.unreadCount} new)` : 'Scroll to bottom'}
          >
            {readReceipts.unreadCount > 0 && (
              <span className="absolute -top-2 -right-2 min-w-4.5 h-4.5 rounded-full bg-brand text-primary-foreground text-xs font-bold flex items-center justify-center px-1 border-2 border-background" aria-hidden>
                {readReceipts.unreadCount > 99 ? '99+' : readReceipts.unreadCount}
              </span>
            )}
            <ChevronDown size={16} strokeWidth={2.5} aria-hidden />
          </Button>
        </div>
      )}

      <div className="p-4 border-t border-line/60 shrink-0">
        <div className="max-w-4xl mx-auto">
          <PostMessageForm
            threadId={threadId}
            currentUser={currentUser}
            onMessagePosted={handleMessagePosted}
            onOptimisticMessage={handleOptimisticMessage}
            onMessageError={handleMessageError}
            aiClientStream
            canManagePoll={canManagePoll}
            showPoll={showPoll}
            onTogglePoll={setShowPoll}
          />
        </div>
      </div>
    </div>
  );
}
