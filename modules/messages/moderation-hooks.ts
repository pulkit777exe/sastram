import { prisma } from '@/lib/infrastructure/prisma';
import { AppError } from '@/lib/utils/errors';
import { MessageService } from '@/modules/messages/moderation-processor';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';
import { infraMessageSideEffects } from '@/modules/messages/infra-effects';

const messageService = new MessageService();

const RECENT_HISTORY_SIZE = 10;

type IncomingMessageArgs = {
  threadId: string;
  authorId: string;
  content: string;
  parentId: string | null;
  attachments?: { name?: string | null; url: string; type: string; size?: number | null }[];
  poll?: { question: string; options: string[]; expiresAt?: string | Date | null } | null;
  clientStreams?: boolean;
};

async function buildIncomingMessageContext(args: IncomingMessageArgs) {
  // Independent reads — one round trip instead of three serial ones.
  const [parent, recentHistory, thread] = await Promise.all([
    args.parentId
      ? prisma.message.findUnique({
          where: { id: args.parentId },
          select: { threadId: true, deletedAt: true },
        })
      : Promise.resolve(null),
    prisma.message.findMany({
      where: { threadId: args.threadId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: RECENT_HISTORY_SIZE,
      select: { id: true, content: true, senderId: true, createdAt: true },
    }),
    prisma.thread.findFirst({
      where: { id: args.threadId, deletedAt: null },
      select: { id: true, name: true, slug: true, visibility: true, createdBy: true },
    }),
  ]);
  if (parent?.deletedAt) {
    throw new AppError('Parent message not found', 'VALIDATION_ERROR', 400);
  }
  if (parent && parent.threadId !== args.threadId) {
    throw new AppError('Parent message belongs to a different thread', 'VALIDATION_ERROR', 400);
  }

  const messageLike = {
    id: '',
    content: args.content,
    authorId: args.authorId,
    threadId: args.threadId,
    parentId: args.parentId,
    timestamp: new Date(),
    metadata: { edited: false },
    attachments: args.attachments,
    poll: args.poll,
  };

  const context = {
    threadId: args.threadId,
    participantIds: [args.authorId],
    recentHistory,
    threadMetadata: {
      visibility: thread?.visibility,
      name: thread?.name,
      slug: thread?.slug,
      createdBy: thread?.createdBy,
    },
    relationships: new Map(),
  };

  return { messageLike, context, thread };
}

export async function moderateIncomingMessage(
  args: IncomingMessageArgs & { sideEffects?: MessageSideEffectsPort }
) {
  const { messageLike, context, thread } = await buildIncomingMessageContext(args);

  const result = await messageService.processMessage(
    messageLike,
    context,
    args.sideEffects ?? infraMessageSideEffects,
    { clientStreams: args.clientStreams }
  );

  if (result.message) {
    if (thread && thread.slug) {
      result.message.thread = { id: thread.id, name: thread.name, slug: thread.slug };
    }
  }

  return result;
}

/** Pipeline-only verdict for edits — never creates a message/poll/counters. */
export async function evaluateIncomingMessage(args: IncomingMessageArgs) {
  const { messageLike, context } = await buildIncomingMessageContext(args);
  return messageService.evaluateMessage(messageLike, context);
}
