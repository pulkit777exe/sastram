import { describe, it, expect } from 'vitest';
import { buildReportStats, buildSeverityBreakdown, calculateTrustScore } from '@/modules/reports/stats';

describe('report stats (extracted pure computations)', () => {
  it('buckets pending categories by severity (critical stays 0: no category maps to it)', () => {
    const bySeverity = buildSeverityBreakdown([
      { category: 'SPAM', _count: 3 },
      { category: 'HARASSMENT', _count: 2 },
      { category: 'MISINFORMATION', _count: 1 },
      { category: 'ADULT_CONTENT', _count: 4 },
      { category: 'OTHER', _count: 1 },
      { category: 'UNKNOWN_CATEGORY', _count: 5 },
    ]);
    // Unknown categories fall back to 'low' (preserved verbatim).
    expect(bySeverity).to.deep.equal({ critical: 0, high: 3, medium: 4, low: 9 });
  });

  it('buildReportStats preserves exact output shape', () => {
    const stats = buildReportStats({
      total: 42,
      pending: 10,
      resolvedToday: 7,
      pendingByCategory: [
        { category: 'HARASSMENT', _count: 2 },
        { category: 'SPAM', _count: 3 },
      ],
      autoModCount: 4,
    });
    expect(stats).to.deep.equal({
      total: 42,
      pending: 10,
      critical: 0,
      high: 2,
      medium: 0,
      low: 3,
      resolvedToday: 7,
      autoModActions: 4,
    });
  });

  it('calculateTrustScore matches original formula and clamps to [0,100]', () => {
    expect(calculateTrustScore(0, 0, 0)).to.equal(50);
    expect(calculateTrustScore(10, 1, 2)).to.equal(25);
    expect(calculateTrustScore(1000, 0, 0)).to.equal(100);
    expect(calculateTrustScore(0, 10, 10)).to.equal(0);
  });
});
