import { NextRequest, NextResponse } from 'next/server';
import { ok, withErrorHandling } from '@/lib/utils/api-response';
import { requireAdmin } from '@/lib/middleware/moderation';
import { getAiSpendUsage } from '@/lib/services/ai-spend-cap';
import {
  getByModel,
  getByProvider,
  getOperationSpend,
  getPeriodTotal,
  type OperationSpend,
} from '@/lib/services/ai-spend-telemetry';

interface DailySpend {
  date: string;
  used: number;
  limit: number;
  remaining: number;
}

interface SpendTelemetry {
  today: DailySpend;
  byOperation: OperationSpend[];
  byProvider: Record<string, { costUsd: number; callCount: number }>;
  byModel: Record<string, { costUsd: number; callCount: number }>;
  periodTotal: { costUsd: number; callCount: number; successCount: number; failureCount: number };
}

export const GET = withErrorHandling(async (_req: NextRequest) => {
  await requireAdmin();

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const todaySpend = await getAiSpendUsage();

  const [byOp, byProv, byModel, periodTotal] = await Promise.all([
    getOperationSpend(weekAgo, today),
    getByProvider(weekAgo, today),
    getByModel(weekAgo, today),
    getPeriodTotal(weekAgo, today),
  ]);

  const response: SpendTelemetry = {
    today: {
      date: todaySpend.date,
      used: todaySpend.used,
      limit: todaySpend.limit,
      remaining: Math.max(0, todaySpend.limit - todaySpend.used),
    },
    byOperation: byOp,
    byProvider: byProv,
    byModel: byModel,
    periodTotal: {
      costUsd: periodTotal.costUsd,
      callCount: periodTotal.callCount,
      successCount: periodTotal.successCount,
      failureCount: periodTotal.failureCount,
    },
  };

  return NextResponse.json(ok(response));
});
