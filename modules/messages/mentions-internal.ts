import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import { filterReadableUserIds } from '@/lib/thread-access';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';
import { ROUTES } from '@/lib/config/routes';

const EMAIL_PREVIEW_LENGTH = 200;

function buildMentionRows(messageId: string, mentions: string[]) {
  return mentions.map((userId) => ({ messageId, userId }));
}

function buildMentionNotifications(
  mentions: string[],
  mentionerName: string,
  messageId: string,
  threadId: string,
  linkUrl: string | null
) {
  return mentions.map((userId) => ({
    userId,
    type: 'MENTION' as const,
    title: 'You were mentioned',
    message: `${mentionerName} mentioned you in a message`,
    data: { messageId, threadId, linkUrl },
  }));
}

export async function createMentionsForMessage({
  messageId,
  threadId,
  mentions,
  mentionedBy,
  content,
  threadSlug,
  sideEffects,
  mentionsValidated,
}: {
  messageId: string;
  threadId: string;
  mentions: string[];
  mentionedBy: {
    id: string;
    name: string | null;
  };
  content: string;
  threadSlug: string | null;
  sideEffects: MessageSideEffectsPort;
  /**
   * Set when the caller already validated these ids against live users
   * (post.ts filterValidMentionIds). Skips the duplicate existence query;
   * createMany skipDuplicates below stays as the race guard.
   */
  mentionsValidated?: boolean;
}) {
  if (mentions.length === 0) return;

  const thread = await prisma.thread.findFirst({
    where: { id: threadId, deletedAt: null },
    select: { name: true, slug: true, visibility: true, createdBy: true },
  });
  if (!thread) return;

  // Validate mentionIds exist and are not soft-deleted — prevents FK errors and mention injection.
  // Skipped when the caller validated at the module seam (same request, same ids).
  const existingIds =
    mentionsValidated === true
      ? mentions
      : (
          await prisma.user.findMany({
            where: { id: { in: mentions }, deletedAt: null },
            select: { id: true },
          })
        ).map((u) => u.id);
  if (existingIds.length === 0) return;

  // Never persist or email a mention for someone who cannot read the thread.
  // This is the last line of defence even when the caller set mentionsValidated.
  const validIds = await filterReadableUserIds(
    { threadId, createdBy: thread.createdBy, visibility: thread.visibility },
    existingIds
  );
  if (validIds.length === 0) return;

  const mentionerName = mentionedBy.name?.trim() || 'A user';
  const mentionRows = buildMentionRows(messageId, validIds);
  await prisma.messageMention.createMany({ data: mentionRows, skipDuplicates: true });

  const linkUrl = threadSlug ? `${ROUTES.THREAD(threadSlug)}?focus=${messageId}` : null;
  const notifications = buildMentionNotifications(validIds, mentionerName, messageId, threadId, linkUrl);
  await sideEffects.createBulkNotifications(notifications);

  const threadUrl = `${process.env.NEXT_PUBLIC_APP_URL}${ROUTES.THREAD(thread.slug)}`;
  const mentionedUsers = await prisma.user.findMany({
    where: { id: { in: validIds }, deletedAt: null },
    select: { email: true },
  });

  // Fire-and-forget: a bounced mention email must not fail the post.
  for (const { email } of mentionedUsers) {
    sideEffects
      .sendMentionEmail({
        toEmail: email,
        mentionedByName: mentionerName,
        threadName: thread.name,
        contentPreview: content.substring(0, EMAIL_PREVIEW_LENGTH),
        threadUrl,
      })
      .catch((error) => {
        logger.error('[createMentionsForMessage] failed mention email', error);
      });
  }
}
