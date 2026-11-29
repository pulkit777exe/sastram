'use server';

import { logger } from '@/lib/infrastructure/logger';
import { prisma } from '@/lib/infrastructure/prisma';
import { requireSession } from '@/modules/auth';
import { z } from 'zod';
import { REPORT_STATUS, REPORT_CATEGORY_LABELS } from '@/lib/config/constants';
import { createReportSchema, updateReportStatusSchema, resolveReportSchema, myReportsFiltersSchema } from './schemas';
import { dispatch } from '@/modules/notifications/dispatcher';
import { requireModerationRole } from '@/modules/policy';
import { recordActivity } from '@/modules/activity/repository';
import { revalidatePath } from 'next/cache';
import { ROUTES } from '@/lib/config/routes';
import type { ReportCategory, ReportStatus, Role } from '@prisma/client';
import { requireReadOrThrow } from '@/lib/thread-access';
import { actionSuccess, actionFailure, withValidation } from '@/lib/utils/server-action';
import { AppError } from '@/lib/utils/errors';
import type { ActionErrorCode } from '@/lib/utils/server-action';
import { resolveReport as resolveReportService } from './service';
import { rateLimit } from '@/lib/services/rate-limit';
import type { MyReportListItem } from './types';


// ── Shared select constants ────────────────────────────────────────────────
const REPORT_SENDER_SELECT = {
  id: true,
  name: true,
  email: true,
  image: true,
  status: true,
  createdAt: true,
} as const;

const REPORT_THREAD_SELECT = {
  id: true,
  name: true,
  slug: true,
} as const;

const REPORT_CONTEXT_THREAD_SELECT = {
  id: true,
  name: true,
  slug: true,
  messageCount: true,
} as const;

const REPORT_REPORTER_SELECT = {
  id: true,
  name: true,
  email: true,
} as const;

const REPORT_REPORTER_WITH_DATE_SELECT = {
  id: true,
  name: true,
  email: true,
  createdAt: true,
} as const;

const MESSAGE_FOR_REPORT_SELECT = {
  id: true,
  content: true,
  senderId: true,
  threadId: true,
  thread: { select: { name: true, slug: true } },
} as const;

// ── Error helpers ──────────────────────────────────────────────────────────
function toActionErrorCode(code: string | undefined): ActionErrorCode {
  switch (code) {
    case 'AUTH_REQUIRED':
    case 'FORBIDDEN':
    case 'VALIDATION_ERROR':
    case 'NOT_FOUND':
    case 'RATE_LIMITED':
    case 'CONFLICT':
    case 'INTERNAL_ERROR':
      return code;
    default:
      return 'INTERNAL_ERROR';
  }
}

function isValidReportStatus(value: string): value is ReportStatus {
  return value === REPORT_STATUS.PENDING || value === REPORT_STATUS.RESOLVED || value === REPORT_STATUS.DISMISSED;
}

function buildReportWhereClause(status?: string): { status?: ReportStatus } {
  if (status && isValidReportStatus(status)) {
    return { status };
  }
  return {};
}

// ── Notification helpers ───────────────────────────────────────────────────
function getModeratorNotificationLabel(isAutoMod?: boolean): string {
  if (isAutoMod) {
    return 'Auto-mod flagged';
  }
  return 'New report';
}

async function notifyModerators(opts: {
  reportId: string;
  category: string;
  messagePreview: string;
  threadName: string;
  isAutoMod?: boolean;
}) {
  const label = getModeratorNotificationLabel(opts.isAutoMod);
  const autoModFlag = opts.isAutoMod === true;
  await dispatch({
    recipients: { roles: ['MODERATOR', 'ADMIN'] },
    category: 'SYSTEM',
    title: `${label}: ${opts.category}`,
    message: `Reported in "${opts.threadName}": ${opts.messagePreview.substring(0, 120)}`,
    data: { reportId: opts.reportId, autoMod: autoModFlag },
  });
}

const reportFiltersSchema = z.object({
  status: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});

const reportIdSchema = z.object({
  reportId: z.string().cuid(),
});

// ── createReport helpers ───────────────────────────────────────────────────
async function findDuplicateReport(messageId: string, reporterId: string) {
  return prisma.report.findFirst({ where: { messageId, reporterId } });
}

async function fetchMessageForReport(messageId: string) {
  return prisma.message.findUnique({ where: { id: messageId }, select: MESSAGE_FOR_REPORT_SELECT });
}

function isOwnMessage(senderId: string | null, reporterId: string): boolean {
  return senderId === reporterId;
}

function toReportCategory(value: string): ReportCategory {
  switch (value) {
    case 'SPAM':
    case 'HARASSMENT':
    case 'MISINFORMATION':
    case 'ADULT_CONTENT':
    case 'OTHER':
      return value;
    default:
      return 'OTHER';
  }
}

async function persistReportRecord(params: {
  messageId: string;
  reporterId: string;
  category: ReportCategory;
  details?: string;
}) {
  return prisma.report.create({
    data: {
      messageId: params.messageId,
      reporterId: params.reporterId,
      category: params.category,
      details: params.details,
      status: REPORT_STATUS.PENDING,
    },
  });
}

async function validateAndFetchReportContext(messageId: string, reporterId: string, reporterRole: string) {
  const existing = await findDuplicateReport(messageId, reporterId);
  if (existing !== null) {
    return { error: actionFailure('CONFLICT', 'You have already reported this message') };
  }
  const message = await fetchMessageForReport(messageId);
  if (message === null) {
    return { error: actionFailure('NOT_FOUND', 'Message not found') };
  }
  await requireReadOrThrow(message.threadId, reporterId, reporterRole as Role);
  if (isOwnMessage(message.senderId, reporterId)) {
    return { error: actionFailure('FORBIDDEN', 'You cannot report your own message') };
  }
  return { message };
}

export async function createReport(data: { messageId: string; category: string; details?: string }) {
  const validation = createReportSchema.safeParse(data);
  if (!validation.success) {
    return actionFailure('VALIDATION_ERROR', 'Invalid input');
  }

  const { messageId, category, details } = validation.data;

  try {
    const session = await requireSession();
    const rl = await rateLimit({ key: `report:${session.user.id}`, type: 'report' });
    if (!rl.success) {
      return actionFailure('RATE_LIMITED', 'Too many reports. Please try again later.');
    }
    const fetched = await validateAndFetchReportContext(messageId, session.user.id, session.user.role);
    if ('error' in fetched) return fetched.error;

    const report = await persistReportRecord({
      messageId,
      reporterId: session.user.id,
      category: toReportCategory(category),
      details,
    });

    await recordActivity({
      userId: session.user.id,
      type: 'REPORT_CREATED',
      entityType: 'Report',
      entityId: report.id,
      metadata: { messageId, category },
    });
    revalidatePath(ROUTES.ADMIN_MODERATION);
    revalidatePath(ROUTES.ADMIN_REPORTS);
    revalidatePath(ROUTES.DASHBOARD_REPORTS);
    revalidatePath(`/q/${fetched.message.thread.slug}`);
    revalidatePath(`/k/${fetched.message.thread.slug}`);

    await notifyModerators({
      reportId: report.id,
      category,
      messagePreview: fetched.message.content ?? '',
      threadName: fetched.message.thread.name,
    });

    return actionSuccess({
      reportId: report.id,
      message: 'Thank you for reporting. Our moderators will review it as soon as possible.',
    });
  } catch (error) {
    logger.error('[createReport]', error);
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}

const MY_REPORT_EXCERPT_MAX = 160;

function toMessageExcerpt(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MY_REPORT_EXCERPT_MAX) return normalized;
  return `${normalized.slice(0, MY_REPORT_EXCERPT_MAX - 1)}…`;
}

export const getMyReports = withValidation(
  myReportsFiltersSchema,
  'getMyReports',
  async ({ limit, offset }) => {
    const session = await requireSession();

    const reports = await prisma.report.findMany({
      where: { reporterId: session.user.id },
      select: {
        id: true,
        category: true,
        status: true,
        details: true,
        createdAt: true,
        updatedAt: true,
        message: {
          select: {
            id: true,
            content: true,
            createdAt: true,
            deletedAt: true,
            thread: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });

    const items: MyReportListItem[] = reports.map((r) => ({
      id: r.id,
      category: r.category,
      status: r.status,
      details: r.details,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      target: {
        thread: {
          id: r.message.thread.id,
          name: r.message.thread.name,
          slug: r.message.thread.slug,
        },
        message: {
          id: r.message.id,
          excerpt: toMessageExcerpt(r.message.content),
          createdAt: r.message.createdAt,
          deletedAt: r.message.deletedAt,
        },
      },
    }));

    return actionSuccess(items);
  }
);

// ── getReports helpers ─────────────────────────────────────────────────────
async function fetchReports(where: { status?: ReportStatus }, limit: number, offset: number) {
  return prisma.report.findMany({
    where,
    include: {
      message: {
        include: {
          sender: { select: REPORT_SENDER_SELECT },
          thread: { select: REPORT_THREAD_SELECT },
        },
      },
      reporter: { select: REPORT_REPORTER_SELECT },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: offset,
  });
}

export async function getReports(filters?: { status?: string; limit?: number; offset?: number }) {
  const parsed = reportFiltersSchema.safeParse(filters ?? {});
  if (!parsed.success) {
    return actionFailure('VALIDATION_ERROR', 'Invalid input');
  }

  try {
    await requireModerationRole();

    const limit = Math.min(parsed.data.limit || 50, 100);
    const offset = parsed.data.offset || 0;

    const reports = await fetchReports(buildReportWhereClause(parsed.data.status), limit, offset);

    const resolverIds = [...new Set(reports.map((r) => r.resolvedBy).filter((id): id is string => id !== null))];
    const resolvers =
      resolverIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: resolverIds } },
            select: { id: true, name: true, email: true },
          })
        : [];
    const resolverMap = new Map(resolvers.map((r) => [r.id, r]));

    const reportsWithResolver = reports.map((r) => ({
      ...r,
      resolver: r.resolvedBy ? (resolverMap.get(r.resolvedBy) ?? null) : null,
    }));

    return actionSuccess(reportsWithResolver);
  } catch (error) {
    logger.error('[getReports]', error);
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}

// Category drives severity; there is no separate priority column on Report.
const CATEGORY_SEVERITY: Record<string, 'critical' | 'high' | 'medium' | 'low'> = {
  SPAM: 'low',
  HARASSMENT: 'high',
  MISINFORMATION: 'high',
  ADULT_CONTENT: 'medium',
  OTHER: 'low',
};

export async function getReportStats() {
  try {
    await requireModerationRole();

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [total, pending, resolvedToday, pendingByCategory, autoModCount] = await Promise.all([
      prisma.report.count(),
      prisma.report.count({ where: { status: 'PENDING' } }),
      prisma.report.count({
        where: { status: { in: ['RESOLVED', 'DISMISSED'] }, updatedAt: { gte: today } },
      }),
      prisma.report.groupBy({ by: ['category'], where: { status: 'PENDING' }, _count: true }),
      prisma.report.count({ where: { status: 'PENDING', reporterId: null } }),
    ]);

    const bySeverity = buildSeverityBreakdown(pendingByCategory);

    return actionSuccess({
      total,
      pending,
      ...bySeverity,
      resolvedToday,
      autoModActions: autoModCount,
    });
  } catch (error) {
    logger.error('[getReportStats]', error);
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}

function buildSeverityBreakdown(
  pendingByCategory: Array<{ category: string; _count: number }>
): Record<'critical' | 'high' | 'medium' | 'low', number> {
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const cat of pendingByCategory) {
    const severity = CATEGORY_SEVERITY[cat.category] ?? 'low';
    bySeverity[severity] += cat._count;
  }
  return bySeverity;
}

// ── getReportWithContext helpers ───────────────────────────────────────────
async function fetchReportWithRelations(reportId: string) {
  return prisma.report.findUnique({
    where: { id: reportId },
    include: {
      message: {
        include: {
          sender: { select: REPORT_SENDER_SELECT },
          thread: { select: REPORT_CONTEXT_THREAD_SELECT },
        },
      },
      reporter: { select: REPORT_REPORTER_WITH_DATE_SELECT },
    },
  });
}

async function fetchReportContext(report: NonNullable<Awaited<ReturnType<typeof fetchReportWithRelations>>>, reportId: string) {
  const senderId = report.message.senderId!;
  const [surroundingMessages, violationHistory, similarReports, userReportCount, reporterTotalReports] = await Promise.all([
    prisma.message.findMany({
      where: {
        threadId: report.message.thread.id,
        createdAt: {
          gte: new Date(report.message.createdAt.getTime() - 5 * 60 * 1000),
          lte: new Date(report.message.createdAt.getTime() + 5 * 60 * 1000),
        },
        deletedAt: null,
      },
      include: { sender: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 10,
    }),
    prisma.userBan.findMany({
      where: { userId: senderId },
      select: { id: true, reason: true, createdAt: true, isActive: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }),
    prisma.report.findMany({
      where: { messageId: report.messageId, id: { not: reportId } },
      select: { id: true, category: true, status: true, createdAt: true },
    }),
    prisma.report.count({ where: { message: { senderId }, status: 'RESOLVED' } }),
    report.reporterId ? prisma.report.count({ where: { reporterId: report.reporterId } }) : Promise.resolve(0),
  ]);
  // Ban total without a second same-table query: the 5-row history is exact
  // unless capped (5+ bans — only then pay for the count).
  const userBanCount =
    violationHistory.length < 5
      ? violationHistory.length
      : await prisma.userBan.count({ where: { userId: senderId } });
  return [surroundingMessages, violationHistory, similarReports, userBanCount, userReportCount, reporterTotalReports] as const;
}

function calculateTrustScore(accountAgeDays: number, banCount: number, reportCount: number): number {
  const raw = 50 + accountAgeDays * 0.5 - banCount * 20 - reportCount * 5;
  return Math.max(0, Math.min(100, raw));
}

function mapSurroundingMessages(
  messages: Awaited<ReturnType<typeof fetchReportContext>>[0],
  reportedMessageId: string
) {
  return messages.map((m) => ({
    id: m.id,
    content: m.content,
    senderId: m.senderId,
    senderName: m.sender?.name,
    createdAt: m.createdAt,
    isReported: m.id === reportedMessageId,
  }));
}

function mapViolationHistory(history: Awaited<ReturnType<typeof fetchReportContext>>[1]) {
  return history.map((v) => ({
    id: v.id,
    action: getViolationActionLabel(v.isActive),
    reason: v.reason,
    createdAt: v.createdAt,
  }));
}

function getViolationActionLabel(isActive: boolean): string {
  return isActive ? 'Active Ban' : 'Past Ban';
}

export async function getReportWithContext(reportId: string) {
  const parsed = reportIdSchema.safeParse({ reportId });
  if (!parsed.success) {
    return actionFailure('VALIDATION_ERROR', 'Invalid input');
  }

  try {
    await requireModerationRole();

    const report = await fetchReportWithRelations(parsed.data.reportId);

    if (report === null) {
      return actionFailure('NOT_FOUND', 'Report not found');
    }

    const [surroundingMessages, violationHistory, similarReports, userBanCount, userReportCount, reporterTotalReports] =
      await fetchReportContext(report, parsed.data.reportId);

    const resolver = report.resolvedBy
      ? await prisma.user.findUnique({
          where: { id: report.resolvedBy },
          select: { id: true, name: true, email: true },
        })
      : null;

    const senderCreatedAt = report.message.sender?.createdAt ?? report.message.createdAt;
    const accountAgeDays = Math.floor((Date.now() - new Date(senderCreatedAt).getTime()) / (1000 * 60 * 60 * 24));
    const trustScore = calculateTrustScore(accountAgeDays, userBanCount, userReportCount);
    const categoryLabel = REPORT_CATEGORY_LABELS[report.category as keyof typeof REPORT_CATEGORY_LABELS];

    return actionSuccess({
      ...report,
      resolver,
      categoryLabel,
      threadContext: {
        threadTitle: report.message.thread.name,
        threadSlug: report.message.thread.slug,
        messageCount: report.message.thread.messageCount,
        surroundingMessages: mapSurroundingMessages(surroundingMessages, report.messageId),
      },
      reporterProfile: report.reporter
        ? {
            id: report.reporter.id,
            name: report.reporter.name,
            email: report.reporter.email,
            createdAt: report.reporter.createdAt,
            totalReports: reporterTotalReports,
          }
        : null,
      reportedUserProfile: {
        id: report.message.sender?.id ?? 'unknown',
        email: report.message.sender?.email ?? 'unknown',
        name: report.message.sender?.name ?? null,
        createdAt: report.message.sender?.createdAt ?? report.message.createdAt,
        status: report.message.sender?.status ?? 'ACTIVE',
        trustScore: Math.round(trustScore),
        violationHistory: mapViolationHistory(violationHistory),
      },
      aiAnalysis: null,
      similarReports,
      reportCount: similarReports.length + 1,
    });
  } catch (error) {
    logger.error('[getReportWithContext]', error);
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}

function getResolvedBy(status: string, userId: string): string | null {
  const isResolving = status === 'RESOLVED' || status === 'DISMISSED';
  return isResolving ? userId : null;
}

export async function updateReportStatusAction(reportId: string, status: 'RESOLVED' | 'DISMISSED') {
  const validation = updateReportStatusSchema.safeParse({ reportId, status });
  if (!validation.success) {
    return actionFailure('VALIDATION_ERROR', 'Invalid input');
  }

  try {
    const session = await requireModerationRole();

    await prisma.report.update({
      where: { id: validation.data.reportId },
      data: {
        status: validation.data.status,
        resolvedBy: getResolvedBy(validation.data.status, session.user.id),
      },
    });

    const report = await prisma.report.findUnique({
      where: { id: validation.data.reportId },
      select: { message: { select: { thread: { select: { slug: true } } } } },
    });

    await recordActivity({
      userId: session.user.id,
      type: 'REPORT_STATUS_UPDATED',
      entityType: 'Report',
      entityId: validation.data.reportId,
      metadata: { status: validation.data.status },
    });
    revalidatePath(ROUTES.ADMIN_MODERATION);
    revalidatePath(ROUTES.ADMIN_REPORTS);
    revalidatePath(ROUTES.DASHBOARD_REPORTS);
    if (report?.message.thread.slug) {
      revalidatePath(`/q/${report.message.thread.slug}`);
      revalidatePath(`/k/${report.message.thread.slug}`);
    }

    return actionSuccess(null);
  } catch (error) {
    logger.error('[updateReportStatusAction]', error);
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}



export async function resolveReport(data: {
  reportId: string;
  action: 'DISMISS' | 'REMOVE_MESSAGE' | 'WARN_USER' | 'SUSPEND_USER' | 'BAN_USER';
  note: string;
  notifyReporter: boolean;
  duration?: string;
}) {
  const parsed = resolveReportSchema.safeParse(data);
  if (!parsed.success) {
    return actionFailure('VALIDATION_ERROR', 'Invalid input');
  }

  try {
    const session = await requireModerationRole();

    const target = await prisma.report.findUnique({
      where: { id: parsed.data.reportId },
      select: { message: { select: { thread: { select: { slug: true } } } } },
    });

    const result = await resolveReportService({
      ...parsed.data,
      resolverId: session.user.id,
    });

    revalidatePath(ROUTES.ADMIN_MODERATION);
    revalidatePath(ROUTES.ADMIN_REPORTS);
    revalidatePath(ROUTES.DASHBOARD_REPORTS);
    if (target?.message.thread.slug) {
      revalidatePath(`/q/${target.message.thread.slug}`);
      revalidatePath(`/k/${target.message.thread.slug}`);
    }

    return actionSuccess({ message: result.message });
  } catch (error) {
    logger.error('[resolveReport]', error);
    if (AppError.isAppError(error)) {
      const errorCode = toActionErrorCode(error.code);
      return actionFailure(errorCode, error.message);
    }
    return actionFailure('INTERNAL_ERROR', 'Something went wrong');
  }
}
