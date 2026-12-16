'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { editMessage } from '@/modules/messages';
import { toasts } from '@/lib/utils/toast';
import type { Message } from '@/lib/types/index';

// Compute whether each top-level message is compact (same sender, within 60s)
export function computeCompactFlags(messages: Message[]): boolean[] {
  const flags: boolean[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (i === 0) {
      flags.push(false);
    } else {
      const prev = messages[i - 1];
      const curr = messages[i];
      if (!prev || !curr) {
        flags.push(false);
        continue;
      }
      const timeDiff = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime();
      flags.push(curr.senderId === prev.senderId && timeDiff < 60_000);
    }
  }
  return flags;
}

// Simple helper: get direct replies for a parent, sorted chronologically.
// KISS: removed premature cache optimization — sorting <100 items is trivial.
// No recursion or descendant flattening needed for most threads; direct lookup keeps code simple and readable.
export function getRepliesForParent(parentId: string, repliesMap: Map<string, Message[]>): Message[] {
  const replies = repliesMap.get(parentId) || [];
  // Return a sorted copy — explicit loop sort, no caching.
  return [...replies].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

export function buildRepliesMap(messages: Message[]): Map<string, Message[]> {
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

export function trapTabKey(e: KeyboardEvent, container: HTMLElement | null) {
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
      last?.focus();
    }
  } else if (!inside || active === last) {
    e.preventDefault();
    first?.focus();
  }
}

/**
 * Derived render data for MessageList: top-level messages, the replies-by-
 * parent map, and per-message compact flags. Memoization boundaries match
 * the original inline useMemo calls in message-list.tsx.
 */
export function useMessageListDerived(messages: Message[]) {
  const topLevelMessages = useMemo(
    () => messages.filter((m) => !m.parentId),
    [messages]
  );

  const repliesMap = useMemo(() => buildRepliesMap(messages), [messages]);

  const compactFlags = useMemo(
    () => computeCompactFlags(topLevelMessages),
    [topLevelMessages]
  );

  return { topLevelMessages, repliesMap, compactFlags };
}

interface UseMessageListScrollOptions {
  topLevelMessages: Message[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}

/**
 * Scroll-attach + TanStack virtualizer + auto-scroll orchestration for
 * MessageList, extracted verbatim from message-list.tsx.
 */
export function useMessageListScroll({ topLevelMessages, scrollContainerRef }: UseMessageListScrollOptions) {
  // React attaches an ancestor's host ref after child layout effects have run,
  // so a virtualizer that reads `scrollContainerRef.current` on mount sees
  // null and — absent a re-render — never observes the element (the list then
  // renders zero rows). A passive effect runs after refs are attached; moving
  // the element into state re-renders once so the virtualizer can attach.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    setScrollElement(scrollContainerRef.current);
  }, [scrollContainerRef]);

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

  return { scrollElement, virtualizer, virtualItems, canRenderVirtual };
}

interface UsePopoverFocusTrapOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef: RefObject<HTMLElement | null>;
  onEscape: () => void;
  /**
   * Extra effect dependency that re-runs the trap (and re-focuses the
   * initial element) when it changes — mirrors the report popover's
   * original `[showReportForm, isReporting]` effect deps.
   */
  refocusKey?: unknown;
}

/**
 * Focus trap for the per-row delete/report popovers: focuses the initial
 * element on open, traps Tab inside the container, and routes Escape to
 * `onEscape` (which owns close + focus-restore). Extracted from the two
 * popover effects in MessageRow; the latest callback is read through a
 * ref so the registered listener is behavior-identical without
 * re-registering on every render.
 */
export function usePopoverFocusTrap({ open, containerRef, initialFocusRef, onEscape, refocusKey }: UsePopoverFocusTrapOptions) {
  const onEscapeRef = useRef(onEscape);
  useEffect(() => {
    onEscapeRef.current = onEscape;
  });

  useEffect(() => {
    if (!open) return;
    initialFocusRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current();
        return;
      }
      trapTabKey(event, containerRef.current);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, containerRef, initialFocusRef, refocusKey]);
}

interface UseMessageEditDraftOptions {
  messageId: string;
  messageContent: string;
  onMessageUpdate: (messageId: string, updates: Partial<Message>) => void;
}

/**
 * Per-row inline-edit draft state (editing flag, draft text, save-in-flight)
 * plus the save handler. Ephemeral by design: the draft is seeded from the
 * message content once at mount and is not resynced when the message
 * changes underneath — identical to the original MessageRow useState trio.
 */
export function useMessageEditDraft({ messageId, messageContent, onMessageUpdate }: UseMessageEditDraftOptions) {
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(messageContent);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const handleSaveEdit = useCallback(async () => {
    const trimmed = editContent.trim();
    if (!trimmed || trimmed === messageContent) return;
    setIsSavingEdit(true);
    const res = await editMessage({ messageId, content: trimmed });
    if (!res?.error) {
      onMessageUpdate(messageId, { content: trimmed, isEdited: true, updatedAt: new Date() });
      setIsEditing(false);
      setIsSavingEdit(false);
      return;
    }
    toasts.serverError();
    setIsSavingEdit(false);
  }, [editContent, messageId, messageContent, onMessageUpdate]);

  return { isEditing, setIsEditing, editContent, setEditContent, isSavingEdit, handleSaveEdit };
}
