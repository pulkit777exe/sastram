'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getClaimSetHistoryAction, getKnowledgePromotionDiagnosticAction } from '@/modules/threads/actions';

type Diagnostic = {
  eligible: boolean;
  reasons: string[];
  signals: {
    visibility: string | null;
    deleted: boolean;
    outdated: boolean;
    verified: boolean;
    resolutionScore: number | null;
    hasAiSummary: boolean;
    hasBlockingClaims: boolean;
  };
};

type ClaimSetHistoryItem = {
  id: string;
  version: number;
  status: string;
  createdAt: string | Date;
  supersededAt: string | Date | null;
  _count: { claims: number };
};

export function KnowledgePromotionDiagnostic({ threadId }: { threadId: string }) {
  const [loading, setLoading] = useState(false);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const [claimSets, setClaimSets] = useState<ClaimSetHistoryItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [res, historyRes] = await Promise.all([
        getKnowledgePromotionDiagnosticAction({ threadId }),
        getClaimSetHistoryAction({ threadId }),
      ]);
      if (res?.ok && res.data) {
        setDiagnostic(res.data as Diagnostic);
      } else {
        setError(res?.error || 'Failed to load diagnostic');
      }
      if (historyRes?.ok) setClaimSets(historyRes.data?.claimSets ?? []);
    } catch {
      setError('Failed to load diagnostic');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="border-line bg-surface/80">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-ink">Knowledge promotion</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-xs text-ink-2">
        <p>Admin diagnostic: why this thread is or is not promoted to a Knowledge Page.</p>
        <Button size="sm" variant="outline" onClick={load} disabled={loading}>
          {loading ? 'Checking...' : diagnostic ? 'Refresh diagnostic' : 'Check promotion status'}
        </Button>
        {error && <p role="alert" className="text-red-600">{error}</p>}
        {diagnostic && (
          <div className="space-y-2 rounded-control border border-line/60 p-3">
            <p className="font-medium text-ink">
              {diagnostic.eligible ? 'Eligible for promotion' : 'Not eligible for promotion'}
            </p>
            {diagnostic.reasons.length > 0 ? (
              <ul className="list-disc pl-4 space-y-1">
                {diagnostic.reasons.map((r) => <li key={r}>{r}</li>)}
              </ul>
            ) : (
              <p>No blocking reasons reported.</p>
            )}
            <div className="grid grid-cols-2 gap-1 text-[11px] text-ink-3 pt-1 border-t border-line/40">
              <span>Visibility: {diagnostic.signals.visibility ?? 'n/a'}</span>
              <span>Deleted: {String(diagnostic.signals.deleted)}</span>
              <span>Outdated: {String(diagnostic.signals.outdated)}</span>
              <span>Verified: {String(diagnostic.signals.verified)}</span>
              <span>Score: {diagnostic.signals.resolutionScore ?? 'n/a'}</span>
              <span>AI summary: {String(diagnostic.signals.hasAiSummary)}</span>
              <span>Blocking claims: {String(diagnostic.signals.hasBlockingClaims)}</span>
            </div>
          </div>
        )}
        {claimSets.length > 0 && (
          <div className="rounded-control border border-line/60 p-3 space-y-1">
            <p className="font-medium text-ink">Claim set history (audit)</p>
            {claimSets.map((s) => (
              <div key={s.id} className="flex flex-wrap gap-2 text-[11px] text-ink-3">
                <span className="text-ink-2">v{s.version}</span>
                <span>{s.status}</span>
                <span>{s._count.claims} claims</span>
                <span>{new Date(s.createdAt).toLocaleString('en-US')}</span>
                {s.supersededAt && <span>superseded {new Date(s.supersededAt).toLocaleString('en-US')}</span>}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
