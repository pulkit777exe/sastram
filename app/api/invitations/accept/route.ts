import { NextRequest, NextResponse } from 'next/server';
import { ok, fail, HTTP_STATUS } from '@/lib/utils/api-response';
import { prisma } from '@/lib/infrastructure/prisma';
import { requireSessionOrThrow } from '@/modules/auth';
import { logger } from '@/lib/infrastructure/logger';
import { AppError } from '@/lib/utils/errors';
import { rateLimit } from '@/lib/services/rate-limit';
import { revalidatePath } from 'next/cache';

type InvitationState = {
  status: string;
  thread: { slug: string; deletedAt: Date | null } | null;
} | null;

async function loadInvitationState(invitationId: string): Promise<InvitationState> {
  return prisma.threadInvitation.findUnique({
    where: { id: invitationId },
    select: { status: true, thread: { select: { slug: true, deletedAt: true } } },
  });
}

/**
 * Response for a freshly re-read invitation after a conditional transition
 * lost its race. Returns null when the row is still PENDING (caller decides).
 */
function responseForCurrentState(current: InvitationState): NextResponse | null {
  if (!current || current.thread === null || current.thread.deletedAt !== null) {
    return NextResponse.json(fail('NOT_FOUND', 'Invitation not found'), { status: HTTP_STATUS.NOT_FOUND });
  }
  if (current.status === 'ACCEPTED') {
    return NextResponse.json(ok({ threadSlug: current.thread.slug, alreadyAccepted: true }));
  }
  if (current.status === 'DECLINED' || current.status === 'EXPIRED') {
    return NextResponse.json(fail(current.status, `This invitation has been ${current.status.toLowerCase()}`), { status: 410 });
  }
  return null;
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireSessionOrThrow();
    const rl = await rateLimit({ key: `invitations:${session.user.id}`, type: 'api' });
    if (!rl.success) return NextResponse.json(fail('RATE_LIMITED', 'Too many invitation attempts'), { status: HTTP_STATUS.RATE_LIMITED });

    const body = await request.json();
    const rawInvitationId = body.invitationId as string;

    if (!rawInvitationId || typeof rawInvitationId !== 'string') {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Missing invitationId'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    // Validate cuid shape to avoid P2025 leak
    if (!/^c[a-z0-9]{24}$/.test(rawInvitationId)) {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid invitationId'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    const invitationId = rawInvitationId;

    const invitation = await prisma.threadInvitation.findUnique({
      where: { id: invitationId },
      include: {
        thread: { select: { id: true, slug: true, name: true, deletedAt: true } },
      },
    });

    if (invitation?.thread?.deletedAt) {
      return NextResponse.json(fail('NOT_FOUND', 'Invitation not found'), { status: HTTP_STATUS.NOT_FOUND });
    }

    if (!invitation) {
      return NextResponse.json(fail('NOT_FOUND', 'Invitation not found'), { status: HTTP_STATUS.NOT_FOUND });
    }

    // Do not reveal the invited address (or the invitation status) to anyone
    // else holding a forwarded link.
    if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) {
      return NextResponse.json(
        fail('EMAIL_MISMATCH', 'This invitation was issued to a different email address'),
        { status: HTTP_STATUS.FORBIDDEN }
      );
    }

    // Status wins over the clock: an accepted membership must never
    // retroactively expire, and declined/expired rows report their status.
    if (invitation.status === 'ACCEPTED') {
      return NextResponse.json(ok({ threadSlug: invitation.thread.slug, alreadyAccepted: true }));
    }

    if (invitation.status === 'DECLINED' || invitation.status === 'EXPIRED') {
      return NextResponse.json(fail(invitation.status, `This invitation has been ${invitation.status.toLowerCase()}`), { status: 410 });
    }

    // Only PENDING remains. Transitions below are conditional on PENDING so
    // a concurrent accept/decline/expire cannot be overwritten.
    const isExpired = invitation.expiresAt && invitation.expiresAt.getTime() <= Date.now();
    if (isExpired) {
      const expired = await prisma.threadInvitation.updateMany({
        where: { id: invitationId, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      if (expired.count === 0) {
        // Race loser: report the state a concurrent request transitioned to.
        const current = await loadInvitationState(invitationId);
        const currentResponse = responseForCurrentState(current);
        if (currentResponse) return currentResponse;
      }
      return NextResponse.json(fail('EXPIRED', 'This invitation has expired'), { status: 410 });
    }

    const accepted = await prisma.threadInvitation.updateMany({
      where: { id: invitationId, status: 'PENDING' },
      data: { status: 'ACCEPTED', inviteeId: session.user.id },
    });
    if (accepted.count === 0) {
      const current = await loadInvitationState(invitationId);
      const currentResponse = responseForCurrentState(current);
      if (currentResponse) return currentResponse;
      logger.error('[invitations/accept] conditional accept lost with invitation still PENDING', { invitationId });
      return NextResponse.json(fail('INTERNAL_ERROR', 'Something went wrong'), { status: HTTP_STATUS.INTERNAL });
    }

    revalidatePath(`/dashboard/threads/${invitation.thread.slug}`);
    return NextResponse.json(ok({ threadSlug: invitation.thread.slug }));
  } catch (error) {
    if (AppError.isAppError(error) && error.code === 'AUTH_REQUIRED') {
      return NextResponse.json(fail('AUTH_REQUIRED', 'Unauthorized'), { status: HTTP_STATUS.UNAUTHORIZED });
    }
    logger.error('[invitations/accept]', error);
    return NextResponse.json(fail('INTERNAL_ERROR', 'Something went wrong'), { status: HTTP_STATUS.INTERNAL });
  }
}
