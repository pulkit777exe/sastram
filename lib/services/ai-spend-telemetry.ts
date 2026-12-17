import { prisma } from '@/lib/infrastructure/prisma';

export interface OperationSpend {
  operation: string;
  totalCostUsd: number;
  callCount: number;
  avgLatencyMs: number;
}

export async function getOperationSpend(fromDate: string, toDate: string): Promise<OperationSpend[]> {
  const rows = await prisma.aiUsageLog.groupBy({
    by: ['operation'],
    where: { createdAt: { gte: new Date(fromDate), lt: new Date(toDate) } },
    _sum: { costUsd: true },
    _count: { id: true },
    _avg: { latencyMs: true },
    orderBy: { _sum: { costUsd: 'desc' } },
  });

  return rows.map((r) => ({
    operation: r.operation,
    totalCostUsd: Number(r._sum.costUsd ?? 0),
    callCount: r._count.id,
    avgLatencyMs: Math.round(r._avg.latencyMs ?? 0),
  }));
}

export async function getByProvider(fromDate: string, toDate: string) {
  const rows = await prisma.aiUsageLog.groupBy({
    by: ['provider'],
    where: { createdAt: { gte: new Date(fromDate), lt: new Date(toDate) } },
    _sum: { costUsd: true },
    _count: { id: true },
  });

  const result: Record<string, { costUsd: number; callCount: number }> = {};
  for (const r of rows) {
    result[r.provider] = {
      costUsd: Number(r._sum.costUsd ?? 0),
      callCount: r._count.id,
    };
  }
  return result;
}

export async function getByModel(fromDate: string, toDate: string) {
  const rows = await prisma.aiUsageLog.groupBy({
    by: ['model'],
    where: { createdAt: { gte: new Date(fromDate), lt: new Date(toDate) } },
    _sum: { costUsd: true },
    _count: { id: true },
  });

  const result: Record<string, { costUsd: number; callCount: number }> = {};
  for (const r of rows) {
    result[r.model] = {
      costUsd: Number(r._sum.costUsd ?? 0),
      callCount: r._count.id,
    };
  }
  return result;
}

export async function getPeriodTotal(fromDate: string, toDate: string) {
  const range = { gte: new Date(fromDate), lt: new Date(toDate) };
  const baseWhere = { createdAt: range };
  const [costSum, totalCount, successCount, failureCount] = await Promise.all([
    prisma.aiUsageLog.aggregate({ where: baseWhere, _sum: { costUsd: true } }),
    prisma.aiUsageLog.count({ where: baseWhere }),
    prisma.aiUsageLog.count({ where: { ...baseWhere, success: true } }),
    prisma.aiUsageLog.count({ where: { ...baseWhere, success: false } }),
  ]);

  return {
    costUsd: Number(costSum._sum.costUsd ?? 0),
    callCount: totalCount,
    successCount,
    failureCount,
  };
}
