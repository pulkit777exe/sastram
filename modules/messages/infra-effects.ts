import { sendMentionNotification } from '@/lib/services/email';
import { dispatch } from '@/modules/notifications/dispatcher';
import { recordActivity } from '@/modules/activity/repository';
import { revalidatePath } from 'next/cache';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';

export const infraMessageSideEffects: MessageSideEffectsPort = {
  async sendMentionEmail({ toEmail, mentionedByName, threadName, contentPreview, threadUrl }) {
    await sendMentionNotification(toEmail, mentionedByName, threadName, contentPreview, threadUrl);
  },
  async enqueueAiInline(_args) {
    // No-op by design: background @sai jobs are written atomically inside
    // the moderation processor transaction (primary outbox design), not via
    // this port. Retained for port compatibility — enqueueing here would
    // double-generate and double-bill.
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
