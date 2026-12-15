'use client';

import { useEffect, useState } from 'react';
import { backfillThreadMessages } from '@/modules/threads/actions';
import type { Message } from '@/lib/types/index';
import type { AiInlineStatusMap } from './ai-inline-status';
import { toasts } from '@/lib/utils/toast';

interface UseThreadPollingOptions {
  threadId: string;
  lastMessageTimestampRef: React.MutableRefObject<string>;
  aiInlineStatusRef: React.MutableRefObject<AiInlineStatusMap>;
  liveMessagesRef: React.MutableRefObject<Message[]>;
  mapBackfillMessage: (m: import('@/modules/threads/service').ThreadMessage) => Message;
  mergeBackfill: (newMessages: Message[]) => boolean;
  onAiStatusCleared?: (parentId: string) => void;
  /** Extra work per visible tick (e.g. poll refresh) — shares the one scheduler. */
  onTickExtra?: () => Promise<void>;
}

interface InternalPollingOptions extends UseThreadPollingOptions {
  onStaleChange?: (stale: boolean) => void;
}

// Adaptive polling: 20s base → 60s after 3 empty polls, 3s when AI in flight (queued/streaming/pending), paused when tab hidden
const BASE_INTERVAL_MS = 20_000;
const FAST_INTERVAL_MS = 3_000;
const MAX_INTERVAL_MS = 60_000;
const BACKOFF_MULTIPLIER = 2;
const BACKOFF_THRESHOLD = 3;

function isFastPollMode(aiInlineStatus: AiInlineStatusMap): boolean {
  // Fast-poll while any AI reply is in flight (queued/streaming, not just pending).
  return Object.values(aiInlineStatus).some(
    (status) => status === 'pending' || status === 'queued' || status === 'streaming'
  );
}

function syncThreadPolling(options: InternalPollingOptions): () => void {
  const {
    threadId,
    lastMessageTimestampRef,
    aiInlineStatusRef,
    mapBackfillMessage,
    mergeBackfill,
    onAiStatusCleared,
    onStaleChange,
    onTickExtra,
  } = options;

  let currentInterval = BASE_INTERVAL_MS;
  let emptyPollCount = 0;
  let failureCount = 0;
  let cancelled = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;

  function clearScheduled(): void {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  }

  // Single poll attempt — updates backoff counters and merges new messages
  async function pollOnce(): Promise<void> {
    const isFastMode = isFastPollMode(aiInlineStatusRef.current);
    try {
      const since = lastMessageTimestampRef.current;
      const result = await backfillThreadMessages({ threadId, since });
      failureCount = 0;
      onStaleChange?.(false);

      const hasNoMessages = !result?.ok || !result.data?.messages?.length;
      if (hasNoMessages) {
        if (!isFastMode) {
          emptyPollCount++;
          if (emptyPollCount >= BACKOFF_THRESHOLD) {
            currentInterval = Math.min(currentInterval * BACKOFF_MULTIPLIER, MAX_INTERVAL_MS);
          }
        }
        return;
      }

      const newMessages: Message[] = result.data!.messages.map(mapBackfillMessage);
      const hasNew = mergeBackfill(newMessages);

      if (hasNew) {
        emptyPollCount = 0;
        failureCount = 0;
        onStaleChange?.(false);
        currentInterval = BASE_INTERVAL_MS;
        // Clear AI pending for any AI replies that arrived
        for (const msg of newMessages) {
          if (msg.isAiResponse && msg.parentId && msg.content.trim().length > 0) {
            onAiStatusCleared?.(msg.parentId);
          }
        }
        return;
      }

      if (!isFastMode) {
        emptyPollCount++;
        if (emptyPollCount >= BACKOFF_THRESHOLD) {
          currentInterval = Math.min(currentInterval * BACKOFF_MULTIPLIER, MAX_INTERVAL_MS);
        }
      }
    } catch {
      failureCount++;
      if (failureCount === 2) toasts.error('Connection slow — retrying');
      if (failureCount >= 3) {
        currentInterval = Math.min(currentInterval * BACKOFF_MULTIPLIER, MAX_INTERVAL_MS);
        onStaleChange?.(true);
      }
    }
  }

  async function runPollCycle(includeExtras: boolean): Promise<void> {
    if (cancelled || inFlight) return;
    inFlight = true;
    try {
      await pollOnce();
      if (includeExtras) {
        // Shared clock: extras (poll refresh) ride the same visible tick.
        await onTickExtra?.().catch(() => {});
      }
    } finally {
      inFlight = false;
    }
  }

  // Schedule next poll with adaptive delay
  function scheduleNext(): void {
    if (cancelled) return;
    clearScheduled();
    const isFastMode = isFastPollMode(aiInlineStatusRef.current);
    const delay = isFastMode ? FAST_INTERVAL_MS : currentInterval;
    timeoutId = setTimeout(async () => {
      timeoutId = null;
      if (document.visibilityState === 'visible') {
        await runPollCycle(true);
      }
      scheduleNext();
    }, delay);
  }

  // Resume immediately when tab becomes visible
  function onVisibilityChange(): void {
    if (document.visibilityState === 'visible') {
      clearScheduled();
      if (!inFlight) {
        void runPollCycle(false).then(() => {
          if (!cancelled) scheduleNext();
        });
      }
      // If a poll is already in flight, its active cycle will schedule next.
    }
  }

  void runPollCycle(false).then(() => {
    if (!cancelled) scheduleNext();
  });
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    cancelled = true;
    clearScheduled();
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

export function useThreadPolling(options: UseThreadPollingOptions): boolean {
  const { threadId, lastMessageTimestampRef, aiInlineStatusRef, liveMessagesRef, mapBackfillMessage, mergeBackfill, onAiStatusCleared, onTickExtra } = options;
  const [isStale, setIsStale] = useState(false);

  useEffect(
    () =>
      syncThreadPolling({
        threadId,
        lastMessageTimestampRef,
        aiInlineStatusRef,
        liveMessagesRef,
        mapBackfillMessage,
        mergeBackfill,
        onAiStatusCleared,
        onTickExtra,
        onStaleChange: setIsStale,
      }),
    [threadId, liveMessagesRef, mapBackfillMessage, mergeBackfill, lastMessageTimestampRef, aiInlineStatusRef, onAiStatusCleared, onTickExtra]
  );

  return isStale;
}
