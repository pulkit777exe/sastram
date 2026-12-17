import { prisma } from '@/lib/infrastructure/prisma';
import { activeBanWhere } from '@/lib/thread-access';

/** Aggregate counters for the moderation dashboard/API. */
export async function getModerationStats() {
  const [pendingReports, activeBans, resolvedReports, totalRules] = await Promise.all([
    prisma.report.count({ where: { status: 'PENDING' } }),
    prisma.userBan.count({ where: activeBanWhere() }),
    prisma.report.count({ where: { status: 'RESOLVED' } }),
    prisma.moderationRule.count(),
  ]);

  return { pendingReports, activeBans, resolvedReports, totalRules };
}
