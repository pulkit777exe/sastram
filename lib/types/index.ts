export interface Sender {
  id: string;
  name: string | null;
  image: string | null;
}

export interface Attachment {
  id: string;
  name: string | null;
  url: string;
  type: string;
  size: number | null;
  messageId?: string;
}

export interface Message {
  id: string;
  content: string;
  threadId: string;
  senderId: string | null;
  parentId: string | null;
  depth: number;
  isEdited: boolean;
  isPinned: boolean;
  likeCount: number;
  replyCount: number;
  /** Seeded from the server when known (thread queries); client state otherwise. */
  isLiked?: boolean;
  isAiResponse: boolean;
  factCheckStatus?: 'UNCHECKED' | 'VERIFIED' | 'DISPUTED' | string | null;
  truncated?: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;

  // Null once the author is soft-deleted; render as a deleted/anonymous user.
  sender: Sender | null;
  // Optional: server-mapped client messages no longer embed a per-message
  // thread object (threadId + page-level title/slug carry the same data);
  // locally constructed messages may still provide it.
  thread?: {
    id: string;
    name?: string;
    slug: string;
  };
  attachments: Attachment[];
  reactions?: MessageReaction[];
  readReceipts?: ReadReceipt[];
  replies?: Message[];
  poll?: Poll | null;
  claims?: Claim[];
}

export interface Claim {
  id: string;
  messageId: string;
  position: number;
  text: string;
  status: 'OPEN' | 'CONFIRMED' | 'DISPUTED' | 'CONTESTED';
  sourceLabel: string | null;
  sourceUrl: string | null;
  excerpt: string | null;
  confidence: number | null;
  confirmCount: number;
  disputeCount: number;
  net?: number;
}

export interface Poll {
  id: string;
  threadId: string;
  question: string;
  options: string[];
  isActive: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  votes?: PollVote[];
}

export interface PollVote {
  id: string;
  pollId: string;
  userId: string;
  optionIndex: number;
  createdAt: Date;
}

export interface Reaction {
  id: string;
  emoji: string;
  messageId: string;
  userId: string;
  createdAt: Date;
}

/** Aggregated reactions for one emoji on a message, as rendered by the UI. */
export interface MessageReaction {
  emoji: string;
  count: number;
  hasReacted: boolean;
}

export interface ReadReceipt {
  id: string;
  threadId: string;
  lastReadMessageId: string | null;
  userId: string;
  readAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** How the @sai inline reply for a just-posted message will be delivered. */
export type AiInlineDelivery = 'streaming' | 'queued' | 'limited' | null;

export interface AiInlineMeta {
  aiInline?: AiInlineDelivery;
  /** Temp/optimistic message id for the confirmed post, so only that optimistic entry is reconciled. */
  optimisticId?: string;
}
