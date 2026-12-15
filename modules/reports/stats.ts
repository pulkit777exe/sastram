/**
 * Pure report-stats computations extracted from reports/actions.ts
 * (behavior-preserving). Actions fetch aggregates via Prisma, then call these.
 */

export type ReportSeverity = 'critical' | 'high' | 'medium' | 'low';

// Category drives severity; there is no separate priority column on Report.
// NOTE: no category maps to 'critical', so the critical bucket always stays 0
// (preserved verbatim — do not "fix" without a product decision).
export const CATEGORY_SEVERITY: Record<string, ReportSeverity> = {
  SPAM: 'low',
  HARASSMENT: 'high',
  MISINFORMATION: 'high',
  ADULT_CONTENT: 'medium',
  OTHER: 'low',
};

export interface PendingReportsByCategoryRow {
  category: string;
  _count: number;
}

export interface ReportStatsInput {
  total: number;
  pending: number;
  resolvedToday: number;
  pendingByCategory: PendingReportsByCategoryRow[];
  autoModCount: number;
}

export interface ReportStats {
  total: number;
  pending: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  resolvedToday: number;
  autoModActions: number;
}

export function buildSeverityBreakdown(
  pendingByCategory: PendingReportsByCategoryRow[]
): Record<ReportSeverity, number> {
  const bySeverity: Record<ReportSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const cat of pendingByCategory) {
    const severity = CATEGORY_SEVERITY[cat.category] ?? 'low';
    bySeverity[severity] += cat._count;
  }
  return bySeverity;
}

export function buildReportStats(input: ReportStatsInput): ReportStats {
  const bySeverity = buildSeverityBreakdown(input.pendingByCategory);
  return {
    total: input.total,
    pending: input.pending,
    ...bySeverity,
    resolvedToday: input.resolvedToday,
    autoModActions: input.autoModCount,
  };
}

export function calculateTrustScore(accountAgeDays: number, banCount: number, reportCount: number): number {
  const raw = 50 + accountAgeDays * 0.5 - banCount * 20 - reportCount * 5;
  return Math.max(0, Math.min(100, raw));
}
