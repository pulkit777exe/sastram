import { NextResponse } from 'next/server';
import { requireModerator } from '@/lib/middleware/moderation';
import { ok, withErrorHandling } from '@/lib/utils/api-response';
import { getModerationStats } from '@/modules/moderation';

export const GET = withErrorHandling(async () => {
  await requireModerator();

  const { pendingReports, activeBans, resolvedReports, totalRules } = await getModerationStats();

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
