import { sendMentionNotification } from '@/lib/services/email';
import { prisma } from '@/lib/infrastructure/prisma';
import { enqueueOutbox } from '@/lib/services/outbox';
import { AIJobType } from '@/lib/queue/config';
import { randomUUID } from 'node:crypto';
import { dispatch } from '@/modules/notifications/dispatcher';
import { recordActivity } from '@/modules/activity/repository';
import { revalidatePath } from 'next/cache';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';

export const infraMessageSideEffects: MessageSideEffectsPort = {
  async sendMentionEmail({ toEmail, mentionedByName, threadName, contentPreview, threadUrl }) {
    await sendMentionNotification(toEmail, mentionedByName, threadName, contentPreview, threadUrl);
  },
  async enqueueAiInline(args) {
    // Quota + spend were already consumed by the caller
    // (queueAiInlineIfRequested pre-flights both) — stamp the request-scoped
    // idempotency key so the worker skips re-consumption (no double-billing).
    // Durable outbox row (own small transaction, after quota) instead of a
    // direct enqueue: relayPendingOutbox publishes it via QStash and retries
    // dropped/failed publishes, so a committed row no longer loses the job
    // to a QStash outage or daily-cap drop. A throw here (row write fails)
    // propagates so the caller refunds quota and reports not-queued.
    // Residual window: a crash between the caller's quota consumption and
    // this row committing loses the reply (quota stays consumed).
    await prisma.$transaction(async (tx) => {
      await enqueueOutbox(tx, AIJobType.GENERATE_AI_INLINE, { ...args, alreadyBilled: randomUUID() });
    });
  },
  async createBulkNotifications(notifications) {
    // Dispatcher is best-effort; fan out per notification to preserve category/title variance
    for (const n of notifications) {
      await dispatch({
        recipients: { userIds: [n.userId] },
        category: n.type,
        title: n.title,
        message: n.message,
        data: n.data as Record<string, unknown> | null,
      });
    }
  },
  recordActivity(args) {
    return recordActivity(args);
  },
  revalidateThreadPage(slug) {
    if (slug) revalidatePath(`/dashboard/threads/${slug}`);
  },
  revalidateDashboard() {
    revalidatePath('/dashboard');
  },
};
