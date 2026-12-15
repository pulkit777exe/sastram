import { NextResponse } from 'next/server';
import { requireModerator } from '@/lib/middleware/moderation';
import { ok, withErrorHandling } from '@/lib/utils/api-response';
import { prisma } from '@/lib/infrastructure/prisma';
import { activeBanWhere } from '@/lib/thread-access';

export const GET = withErrorHandling(async () => {
  await requireModerator();

  const [pendingReports, activeBans, resolvedReports, totalRules] = await Promise.all([
    prisma.report.count({ where: { status: 'PENDING' } }),
    prisma.userBan.count({ where: activeBanWhere() }),
    prisma.report.count({ where: { status: 'RESOLVED' } }),
    prisma.moderationRule.count(),
  ]);

  const latestStats = [
    { label: 'Pending Reports', value: pendingReports },
    { label: 'Active Bans', value: activeBans },
    { label: 'Resolved Reports', value: resolvedReports },
    { label: 'Moderation Rules', value: totalRules },
  ];

  return NextResponse.json(
    ok({
      latestStats,
      queueSize: pendingReports,
    })
  );
});
