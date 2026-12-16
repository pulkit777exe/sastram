import type { Message } from '@/lib/types/index';
import { useThreadDataContext } from './thread-context';
import { MessageRow } from './message-row';
import {
  getRepliesForParent,
  useMessageListDerived,
  useMessageListScroll,
} from '@/hooks/thread/use-message-list';

// Re-exported so existing importers (incl. the SSE re-render guard test in
// test/thread-components.test.tsx) keep importing from message-list.
export { areMessageRowPropsEqual } from './message-row';
export type { MessageRowProps } from './message-row';

interface MessageListProps {
  messages: Message[];
  firstUnreadMessageId: string | null;
  hasNewerAiResult?: boolean;
  canRematerialize?: boolean;
}

export function MessageList({ messages, firstUnreadMessageId, hasNewerAiResult = false, canRematerialize = false }: MessageListProps) {
  const { scrollContainerRef } = useThreadDataContext();

  const { topLevelMessages, repliesMap, compactFlags } = useMessageListDerived(messages);

  const { virtualizer, virtualItems, canRenderVirtual } = useMessageListScroll({
    topLevelMessages,
    scrollContainerRef,
  });

  if (!canRenderVirtual && topLevelMessages.length > 0) {
    return (
      <div>
        {topLevelMessages.map((msg, index) => {
          const replies = getRepliesForParent(msg.id, repliesMap);
          const isCompact = compactFlags[index] ?? false;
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
        if (!msg) return null;
        const replies = getRepliesForParent(msg.id, repliesMap);
        const isCompact = compactFlags[virtualItem.index] ?? false;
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
