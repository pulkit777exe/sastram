'use server';

import { z } from 'zod';
import { logger } from '@/lib/infrastructure/logger';
import { requireSession } from '@/modules/auth';
import { revalidatePath } from 'next/cache';
import { inviteFriendSchema } from './schemas';
import {
  actionSuccess,
  actionFailure,
  createServerAction,
  toActionErrorCode,
} from '@/lib/utils/server-action';
import type { ActionEnvelope } from '@/lib/utils/server-action';
import { AppError, isPrismaUniqueConstraintError } from '@/lib/utils/errors';
import {
  createInvitation,
  findInvitationById,
  findManageableThread,
  findThreadById,
  listThreadInvitations,
  revokeInvitation,
} from './repository';
import { sendThreadInvitation } from '@/lib/services/email';
import { rateLimit } from '@/lib/services/rate-limit';
import type { Role } from '@prisma/client';

// Raw-string schemas keep the historical call shape (list/revoke take a bare
// string id) while the factory owns validation + envelope. The transform runs
// after cuid validation, so handlers receive the named field.
const threadIdArgSchema = z.string().cuid().transform((threadId) => ({ threadId }));
const invitationIdArgSchema = z.string().cuid().transform((invitationId) => ({ invitationId }));

function toEnvelope<T>(error: unknown): ActionEnvelope<T> {
  if (isPrismaUniqueConstraintError(error)) {
    return actionFailure<T>('CONFLICT', 'You have already invited this friend to this thread');
  }
  if (error instanceof AppError) {
    const errorCode = toActionErrorCode(error.code);
    return actionFailure<T>(errorCode, error.message);
  }
  return actionFailure<T>('INTERNAL_ERROR', 'Something went wrong');
}

function revalidateThreadPath(slug: string) {
  revalidatePath(`/dashboard/threads/${slug}`);
}

type ManageableThread = NonNullable<Awaited<ReturnType<typeof findManageableThread>>>;

async function requireManageableThread(
  threadId: string,
  userId: string,
  role: Role
): Promise<ManageableThread | null> {
  const thread = await findManageableThread(threadId, userId, role);
  if (thread !== null) {
    return thread;
  }
  return null;
}

async function sendInvitationEmail(email: string, inviterName: string, threadName: string, invitationId: string): Promise<boolean> {
  const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL}/invitations/accept?id=${invitationId}`;
  try {
    await sendThreadInvitation(
      email,
      inviterName,
      threadName,
      `You've been invited to join the discussion on "${threadName}".`,
      inviteUrl
    );
    return true;
  } catch (err) {
    logger.error('[inviteFriendToThread] Failed to send email:', err);
    return false;
  }
}

export const inviteFriendToThread = createServerAction(
  { schema: inviteFriendSchema, actionName: 'inviteFriendToThread' },
  async ({ threadId, email }) => {
    try {
      const session = await requireSession();
      const rl = await rateLimit({ key: `invite-thread:${session.user.id}`, type: 'api' });
      if (!rl.success) {
        return actionFailure('RATE_LIMITED', 'Too many invitations. Please try again later.');
      }

      const thread = await requireManageableThread(threadId, session.user.id, session.user.role);
      if (!thread) {
        const exists = await findThreadById(threadId);
        if (!exists) return actionFailure('NOT_FOUND', 'Thread not found');
        return actionFailure('FORBIDDEN', 'Only the thread creator or moderators can invite people');
      }

      const invitation = await createInvitation({
        threadId,
        email,
        senderId: session.user.id,
      });

      if (invitation === null) {
        return actionFailure('CONFLICT', 'You have already invited this friend to this thread');
      }

      const inviterName = session.user.name || 'Someone';
      const emailed = await sendInvitationEmail(invitation.email, inviterName, thread.name, invitation.id);

      revalidateThreadPath(thread.slug);
      return actionSuccess({ ...invitation, emailed } as typeof invitation & { emailed: boolean });
    } catch (error) {
      logger.error('[inviteFriendToThread]', error);
      return toEnvelope(error);
    }
  }
);

export interface ThreadInvitationView {
  id: string;
  email: string;
  status: string;
  createdAt: Date;
}

export const listThreadInvitationsAction = createServerAction(
  { schema: threadIdArgSchema, actionName: 'listThreadInvitationsAction' },
  async ({ threadId }) => {
    try {
      const session = await requireSession();

      const thread = await requireManageableThread(threadId, session.user.id, session.user.role);
      if (!thread) {
        const exists = await findThreadById(threadId);
        if (!exists) return actionFailure('NOT_FOUND', 'Thread not found');
        return actionFailure('FORBIDDEN', 'Insufficient permissions');
      }

      const invitations = await listThreadInvitations(threadId);

      return actionSuccess(
        invitations.map((i) => ({
          id: i.id,
          email: i.email,
          status: i.status,
          createdAt: i.createdAt,
        }))
      );
    } catch (error) {
      logger.error('[listThreadInvitationsAction]', error);
      return toEnvelope<ThreadInvitationView[]>(error);
    }
  }
);

export const revokeThreadInvitationAction = createServerAction(
  { schema: invitationIdArgSchema, actionName: 'revokeThreadInvitationAction' },
  async ({ invitationId }) => {
    try {
      const session = await requireSession();
      const rl = await rateLimit({ key: `revoke-invite:${session.user.id}`, type: 'api' });
      if (!rl.success) return actionFailure('RATE_LIMITED', 'Too many requests. Please try again later.');

      const invitation = await findInvitationById(invitationId);

      if (invitation === null) {
        return actionFailure('NOT_FOUND', 'Invitation not found');
      }

      const thread = await requireManageableThread(
        invitation.threadId,
        session.user.id,
        session.user.role
      );
      if (!thread) {
        const exists = await findThreadById(invitation.threadId);
        if (!exists) return actionFailure('NOT_FOUND', 'Thread not found');
        return actionFailure('FORBIDDEN', 'Insufficient permissions');
      }

      await revokeInvitation(invitationId);

      revalidateThreadPath(thread.slug);
      return actionSuccess({ id: invitationId });
    } catch (error) {
      logger.error('[revokeThreadInvitationAction]', error);
      return toEnvelope(error);
    }
  }
);
