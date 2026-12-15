import { prisma } from '@/lib/infrastructure/prisma';
import { type FactCheckStatus, type Prisma, type ThreadVisibility } from '@prisma/client';
import { cache } from 'react';
import { threadAccessPolicy } from '@/lib/thread-access';

export type ThreadMessageReactionAggregate = {
  type: string;
  _count: number;
};

export type ThreadMessageClaim = {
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
};

export type ThreadMessage = {
  id: string;
  content: string;
  threadId: string;
  senderId: string | null;
  parentId: string | null;
  depth: number;
  createdAt: Date;
  updatedAt: Date;
  isEdited: boolean;
  isPinned: boolean;
  isAI: boolean;
  deletedAt: Date | null;
  factCheckStatus?: FactCheckStatus | null;
  likeCount: number;
  replyCount: number;
  author: {
    id: string;
    name: string | null;
    image: string | null;
  };
  reactions: ThreadMessageReactionAggregate[];
  /** Emojis this viewer has reacted with. Present only for signed-in reads. */
  reactedEmojis?: string[];
  /** Whether the requesting user reacted with 👍. */
  likedByUser?: boolean;
  _count: {
    replies: number;
  };
  attachments?: Array<{
    id: string;
    url: string;
    type: string;
    name: string | null;
    size: number | null;
  }>;
  poll?: {
    id: string;
    question: string;
    options: string[];
    isActive: boolean;
    expiresAt: Date | null;
    createdAt: Date;
    votes?: Array<{
      id: string;
      pollId: string;
      userId: string;
      optionIndex: number;
      createdAt: Date;
    }>;
  } | null;
  claims?: ThreadMessageClaim[];
};

type ThreadTag = {
  tag: {
    id: string;
    name: string;
    slug: string;
  };
};

type ThreadAiSource = {
  source: string;
  url: string | null;
  confidence: number;
  snippet: string | null;
};

type ThreadAiSearchSession = {
  lastUpdated: Date;
  results: ThreadAiSource[];
} | null;

type ThreadPoll = {
  id: string;
  question: string;
  options: string[];
  isActive: boolean;
  expiresAt: Date | null;
  createdAt: Date;
} | null;

export type ThreadWithFullContext = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  createdBy: string | null;
  visibility: ThreadVisibility;
  aiSummary: string | null;
  resolutionScore: number | null;
  isOutdated: boolean;
  threadDna: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
  lastVerifiedAt: Date | null;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  forkedFromId: string | null;
  forkKind: 'ASSUMPTION' | 'CONTINUE' | 'REMIX_AI' | 'EXTERNAL' | null;
  forkPremise: string | null;
  carryOverMode: 'SUMMARY' | 'SELECTED_MESSAGES' | 'NONE' | null;
  carryOverSnapshot: string | null;
  externalSourceUrl: string | null;
  externalExcerpt: string | null;
  externalAttribution: string | null;
  supersedeStatus: 'NONE' | 'PROPOSED' | 'ACCEPTED' | 'DECLINED';
  supersedeReason: string | null;
  supersedeProposedBy: string | null;
  supersedeProposedAt: Date | null;
  supersedeDecidedBy: string | null;
  supersedeDecidedAt: Date | null;
  verificationSessionId: string | null;
  author: {
    id: string;
    name: string | null;
    image: string | null;
  } | null;
  tags: ThreadTag[];
  aiSearchSession: ThreadAiSearchSession;
  poll: ThreadPoll;
  activeClaimSet: {
    id: string;
    version: number;
    sourceResultId: string | null;
    sourceSessionId: string | null;
    createdAt: Date;
  } | null;
  hasNewerAiResult: boolean;
  _count: {
    messages: number;
  };
  isBookmarked: boolean;
  isSubscribed: boolean;
};

type ThreadRow = Omit<
  ThreadWithFullContext,
  'tags' | '_count' | 'isBookmarked' | 'isSubscribed' | 'activeClaimSet' | 'hasNewerAiResult'
> & {
  tags: ThreadTag[] | null;
  message_count: number | null;
  is_bookmarked: boolean | null;
  is_subscribed: boolean | null;
};

export type ThreadParticipant = {
  id: string;
  name: string | null;
  image: string | null;
  messageCount: number;
};

export type PaginatedMessagesResult = {
  messages: ThreadMessage[];
  hasMore: boolean;
  nextCursor: string | null;
  totalCount: number;
};

export async function getThreadParticipants(
  threadId: string,
  limit: number = 12
): Promise<ThreadParticipant[]> {
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    name: string | null;
    image: string | null;
    message_count: bigint;
  }>>`
    SELECT
      u.id,
      u.name,
      u.image,
      COUNT(m.id)::bigint AS message_count
    FROM "messages" m
    JOIN "users" u ON u.id = m."senderId"
    WHERE m."threadId" = ${threadId}
      AND m."deletedAt" IS NULL
      AND m."senderId" IS NOT NULL
    GROUP BY u.id, u.name, u.image
    ORDER BY MIN(m."createdAt") ASC
    LIMIT ${limit}
  `;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    image: r.image,
    messageCount: Number(r.message_count),
  }));
}

const IS_NOT_DELETED: Prisma.MessageWhereInput = { deletedAt: null };

function resolveAuthor(
  sender: { id: string; name: string | null; image: string | null } | null,
  fallbackSenderId: string | null
) {
  if (sender) return sender;
  return { id: fallbackSenderId ?? '', name: null, image: null };
}

function toNumberOrNull(value: bigint | number | null): number | null {
  if (value === null) return null;
  return Number(value);
}

function mapPoll(
  poll: {
    id: string;
    question: string;
    options: Prisma.JsonValue;
    isActive: boolean;
    expiresAt: Date | null;
    createdAt: Date;
  } | null
): ThreadMessage['poll'] {
  if (!poll) return null;
  return {
    id: poll.id,
    question: poll.question,
    options: Array.isArray(poll.options)
      ? poll.options.filter((o): o is string => typeof o === 'string')
      : [],
    isActive: poll.isActive,
    expiresAt: poll.expiresAt,
    createdAt: poll.createdAt,
  };
}

function mapDbMessageToThreadMessage(
  m: {
    id: string;
    content: string;
    threadId: string;
    senderId: string | null;
    parentId: string | null;
    depth: number;
    createdAt: Date;
    updatedAt: Date;
    isEdited: boolean;
    isPinned: boolean;
    isAiResponse: boolean;
    deletedAt: Date | null;
    factCheckStatus?: FactCheckStatus | null;
    likeCount: number;
    replyCount: number;
    sender: { id: string; name: string | null; image: string | null } | null;
    attachments: Array<{ id: string; url: string; type: string; name: string | null; size: bigint | null }>;
    poll: {
      id: string;
      question: string;
      options: Prisma.JsonValue;
      isActive: boolean;
      expiresAt: Date | null;
      createdAt: Date;
      votes?: Array<{ id: string; pollId: string; userId: string; optionIndex: number; createdAt: Date }>;
    } | null;
    claims?: Array<{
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
    }>;
  },
  reactionsByMessage: Map<string, ThreadMessageReactionAggregate[]>,
  userReactionsByMessage?: Map<string, Set<string>>
): ThreadMessage {
  const reactedEmojis = userReactionsByMessage?.get(m.id);
  return {
    id: m.id,
    content: m.content,
    threadId: m.threadId,
    senderId: m.senderId,
    parentId: m.parentId,
    depth: m.depth,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    isEdited: m.isEdited,
    isPinned: m.isPinned,
    isAI: m.isAiResponse,
    deletedAt: m.deletedAt,
    factCheckStatus: m.factCheckStatus ?? null,
    likeCount: m.likeCount,
    replyCount: m.replyCount,
    author: resolveAuthor(m.sender, m.senderId),
    reactions: reactionsByMessage.get(m.id) ?? [],
    reactedEmojis: reactedEmojis ? [...reactedEmojis] : [],
    likedByUser: reactedEmojis?.has('👍') ?? false,
    _count: { replies: m.replyCount },
    attachments: m.attachments.map((a) => ({
      id: a.id,
      url: a.url,
      type: a.type,
      name: a.name,
      size: toNumberOrNull(a.size),
    })),
    poll: mapPoll(m.poll),
    claims: (m.claims ?? []).map((c) => ({
      id: c.id,
      messageId: c.messageId,
      position: c.position,
      text: c.text,
      status: c.status,
      sourceLabel: c.sourceLabel,
      sourceUrl: c.sourceUrl,
      excerpt: c.excerpt,
      confidence: c.confidence,
      confirmCount: c.confirmCount,
      disputeCount: c.disputeCount,
    })),
  };
}

const MESSAGE_CURSOR_SEPARATOR = '|';

function parseMessageCursor(raw: string | null | undefined): { createdAt: Date; id: string } | null {
  if (!raw) return null;
  const sepIndex = raw.lastIndexOf(MESSAGE_CURSOR_SEPARATOR);
  if (sepIndex === -1) return null;
  const datePart = raw.slice(0, sepIndex);
  const id = raw.slice(sepIndex + 1);
  if (!id) return null;
  const createdAt = new Date(datePart);
  if (Number.isNaN(createdAt.getTime())) return null;
  return { createdAt, id };
}

function formatMessageCursor(message: { id: string; createdAt: Date }): string {
  return `${message.createdAt.toISOString()}${MESSAGE_CURSOR_SEPARATOR}${message.id}`;
}

async function buildMessageWhereClause(
  threadId: string,
  cursor?: string | null,
  since?: Date
): Promise<Prisma.MessageWhereInput> {
  const where: Prisma.MessageWhereInput = {
    threadId,
    ...IS_NOT_DELETED,
    ...(since ? { updatedAt: { gte: since } } : {}),
  };
  if (!cursor) return where;

  const parsed = parseMessageCursor(cursor);
  if (parsed) {
    // KISS: handle same-timestamp messages by tie-breaking on id (cuid is time-ordered)
    // where (createdAt < cursorCreatedAt) OR (createdAt == cursorCreatedAt AND id < cursorId)
    return {
      ...where,
      OR: [
        { createdAt: { lt: parsed.createdAt } },
        { createdAt: parsed.createdAt, id: { lt: parsed.id } },
      ],
    };
  }

  // Backward compatibility: if cursor is just an id, fall back to lookup
  const cursorMessage = await prisma.message.findUnique({
    where: { id: cursor },
    select: { createdAt: true, id: true },
  });
  if (!cursorMessage) return where;
  return {
    ...where,
    OR: [
      { createdAt: { lt: cursorMessage.createdAt } },
      { createdAt: cursorMessage.createdAt, id: { lt: cursor } },
    ],
  };
}

async function fetchReactionsByMessage(
  messageIds: string[]
): Promise<Map<string, ThreadMessageReactionAggregate[]>> {
  const byMessage = new Map<string, ThreadMessageReactionAggregate[]>();
  if (messageIds.length === 0) return byMessage;
  const reactionRows = await prisma.reaction.groupBy({
    by: ['messageId', 'emoji'],
    where: { messageId: { in: messageIds } },
    _count: { _all: true },
  });
  for (const r of reactionRows) {
    const list = byMessage.get(r.messageId) ?? [];
    list.push({ type: r.emoji, _count: r._count._all });
    byMessage.set(r.messageId, list);
  }
  return byMessage;
}

// Single query for every emoji the viewer used on this page — seeds the
// reaction chips so their highlighted state survives reloads.
async function fetchUserReactionsByMessage(
  messageIds: string[],
  userId: string
): Promise<Map<string, Set<string>>> {
  const byMessage = new Map<string, Set<string>>();
  if (messageIds.length === 0) return byMessage;
  const rows = await prisma.reaction.findMany({
    where: { messageId: { in: messageIds }, userId },
    select: { messageId: true, emoji: true },
  });
  for (const row of rows) {
    const emojis = byMessage.get(row.messageId) ?? new Set<string>();
    emojis.add(row.emoji);
    byMessage.set(row.messageId, emojis);
  }
  return byMessage;
}

// With `options.since`, only rows updated at/after `since` match (SQL-side),
// newest-first capped at `limit` — if more than `limit` rows updated since,
// the newest `limit` are returned and the middle is skipped.
export async function getThreadMessagesPaginated(
  threadId: string,
  cursor?: string | null,
  limit: number = 50,
  userId?: string,
  options?: { since?: Date; skipCount?: boolean }
): Promise<PaginatedMessagesResult> {
  const effectiveLimit = Math.min(Math.max(limit, 1), 100);
  const where = await buildMessageWhereClause(threadId, cursor, options?.since);

  const messagesPromise = prisma.message.findMany({
    where,
    include: {
      sender: { select: { id: true, name: true, image: true } },
      attachments: { select: { id: true, url: true, type: true, name: true, size: true } },
      // No votes: poll tallies come from the getPollResults groupBy seam.
      poll: { select: { id: true, question: true, options: true, isActive: true, expiresAt: true, createdAt: true } },
      claims: {
        where: { OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] },
        select: {
          id: true,
          messageId: true,
          position: true,
          text: true,
          status: true,
          sourceLabel: true,
          sourceUrl: true,
          excerpt: true,
          confidence: true,
          confirmCount: true,
          disputeCount: true,
        },
        orderBy: { position: 'asc' },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: effectiveLimit + 1,
  });
  // KISS: count messages directly instead of relying on denormalized thread.messageCount
  // which requires an extra thread lookup and fails when prisma.thread is mocked.
  // Since-mode (backfill) skips the count entirely — callers there discard it.
  const totalCountPromise = options?.skipCount
    ? Promise.resolve(0)
    : prisma.message.count({
        where: { threadId, deletedAt: null },
      });
  const [messages, totalCount] = await Promise.all([messagesPromise, totalCountPromise]);

  const hasMore = messages.length > effectiveLimit;
  const page = hasMore ? messages.slice(0, effectiveLimit) : messages;
  const messageIds = page.map((m) => m.id);
  // Parallel tail: aggregate and viewer-specific reactions are independent.
  const [reactionsByMessage, userReactionsByMessage] = await Promise.all([
    fetchReactionsByMessage(messageIds),
    userId ? fetchUserReactionsByMessage(messageIds, userId) : Promise.resolve(undefined),
  ]);

  const lastPageMessage = page[page.length - 1];
  return {
    messages: page.map((m) => mapDbMessageToThreadMessage(m as never, reactionsByMessage, userReactionsByMessage)),
    hasMore,
    nextCursor: hasMore && page.length > 0 && lastPageMessage ? formatMessageCursor(lastPageMessage) : null,
    totalCount,
  };
}

async function fetchThreadRow(slug: string, uid: string): Promise<ThreadRow | null> {
  const rows = await prisma.$queryRaw<ThreadRow[]>`
      SELECT
        s.id,
        s.name,
        s.slug,
        s.description as description,
        s."createdBy" as "createdBy",
        s."visibility" as "visibility",
        s."aiSummary" as "aiSummary",
        s."resolutionScore" as "resolutionScore",
        s."isOutdated" as "isOutdated",
        s."threadDna" as "threadDna",
        s."createdAt" as "createdAt",
        s."updatedAt" as "updatedAt",
        s."lastVerifiedAt" as "lastVerifiedAt",
        s."verifiedAt" as "verifiedAt",
        s."verifiedBy" as "verifiedBy",
        s."forkedFromId" as "forkedFromId",
        s."forkKind" as "forkKind",
        s."forkPremise" as "forkPremise",
        s."carryOverMode" as "carryOverMode",
        s."carryOverSnapshot" as "carryOverSnapshot",
        s."externalSourceUrl" as "externalSourceUrl",
        s."externalExcerpt" as "externalExcerpt",
        s."externalAttribution" as "externalAttribution",
        s."supersedeStatus" as "supersedeStatus",
        s."supersedeReason" as "supersedeReason",
        s."supersedeProposedBy" as "supersedeProposedBy",
        s."supersedeProposedAt" as "supersedeProposedAt",
        s."supersedeDecidedBy" as "supersedeDecidedBy",
        s."supersedeDecidedAt" as "supersedeDecidedAt",
        s."verificationSessionId" as "verificationSessionId",
        CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object(
          'id', u.id,
          'name', u.name,
          'image', u.image
        ) END as author,
        COALESCE(tags.tags, '[]'::json) as tags,
        COALESCE(poll.poll, 'null'::json) as poll,
        COALESCE(counts.message_count, 0) as message_count,
        EXISTS (
          SELECT 1 FROM "user_bookmarks" b
          WHERE b."threadId" = s.id AND b."userId" = ${uid}
        ) as is_bookmarked,
        EXISTS (
          SELECT 1 FROM "thread_subscriptions" ts
          WHERE ts."threadId" = s.id AND ts."userId" = ${uid} AND ts."isActive" = true
        ) as is_subscribed
      FROM "threads" s
      LEFT JOIN "users" u ON u.id = s."createdBy"
      LEFT JOIN LATERAL (
        SELECT json_agg(
          json_build_object('tag', json_build_object('id', tt.id, 'name', tt.name, 'slug', tt.slug))
        ) as tags
        FROM "thread_tag_relations" ttr
        JOIN "thread_tags" tt ON tt.id = ttr."tagId"
        WHERE ttr."threadId" = s.id
      ) tags ON true
      LEFT JOIN LATERAL (
        SELECT json_build_object(
          'id', p.id,
          'question', p.question,
          'options', p.options,
          'isActive', p."isActive",
          'expiresAt', p."expiresAt",
          'createdAt', p."createdAt"
        ) as poll
        FROM "polls" p
        WHERE p."threadId" = s.id
          AND p."messageId" IS NULL
      ) poll ON true
      LEFT JOIN LATERAL (
        SELECT
          (SELECT COUNT(*)::int FROM "messages" m2 WHERE m2."threadId" = s.id AND m2."deletedAt" IS NULL) as message_count
      ) counts ON true
      WHERE s.slug = ${slug}
        AND s."deletedAt" IS NULL
      LIMIT 1
    `;
  return rows[0] ?? null;
}

async function isPrivateThreadAccessible(row: ThreadRow, userId?: string): Promise<boolean> {
  return threadAccessPolicy.canReadRow(
    { threadId: row.id, createdBy: row.createdBy, visibility: row.visibility as ThreadVisibility },
    userId
  );
}

function mapThreadRowToDto(row: ThreadRow, extras?: { activeClaimSet: ThreadWithFullContext['activeClaimSet']; hasNewerAiResult: boolean }): ThreadWithFullContext {
  const { message_count, is_bookmarked, is_subscribed, tags, ...thread } = row;
  return {
    ...thread,
    tags: tags ?? [],
    aiSearchSession: null,
    activeClaimSet: extras?.activeClaimSet ?? null,
    hasNewerAiResult: extras?.hasNewerAiResult ?? false,
    _count: { messages: message_count ?? 0 },
    isBookmarked: is_bookmarked ?? false,
    isSubscribed: is_subscribed ?? false,
  };
}

async function getClaimLineageExtras(threadId: string, verificationSessionId: string | null) {
  if (!verificationSessionId) return { activeClaimSet: null, hasNewerAiResult: false };

  const [activeClaimSet, latestResult] = await Promise.all([
    prisma.claimSet.findFirst({
      where: { status: 'ACTIVE', message: { threadId, deletedAt: null } },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      select: { id: true, version: true, sourceResultId: true, sourceSessionId: true, createdAt: true },
    }),
    prisma.aiSearchResult.findFirst({
      where: { sessionId: verificationSessionId, supersededAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    }),
  ]);

  const hasNewerAiResult = Boolean(
    activeClaimSet && latestResult?.id && activeClaimSet.sourceResultId !== latestResult.id
  );

  return { activeClaimSet, hasNewerAiResult };
}

export const getThreadWithFullContext = cache(
  async (slug: string, userId?: string): Promise<ThreadWithFullContext | null> => {
    const uid = userId ?? '';
    const row = await fetchThreadRow(slug, uid);
    if (!row) return null;
    const allowed = await isPrivateThreadAccessible(row, userId);
    if (!allowed) return null;
    const extras = await getClaimLineageExtras(row.id, row.verificationSessionId);
    return mapThreadRowToDto(row, extras);
  }
);