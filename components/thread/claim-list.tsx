'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { diffWords } from 'diff';
import { ThumbsDown, ThumbsUp, ExternalLink, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils/cn';
import { toasts } from '@/lib/utils/toast';
import { isSafePublicUrl } from '@/lib/services/content-safety';
import { getClaimSetClaimsAction, getClaimSetHistoryAction, rematerializeClaimSetAction, voteClaimAction } from '@/modules/threads/actions';

type UiClaim = {
  id: string;
  messageId?: string;
  position?: number;
  text: string;
  status: string;
  sourceLabel?: string | null;
  sourceUrl?: string | null;
  excerpt?: string | null;
  confidence?: number | null;
  confirmCount: number;
  disputeCount: number;
  net?: number;
};

import { DEFAULT_STATUS_META, STATUS_META } from './status-meta';

function ClaimRow({
  claim,
  onVote,
  busy,
}: {
  claim: UiClaim;
  onVote: (claimId: string, type: 'CONFIRM' | 'DISPUTE') => void;
  busy: boolean;
}) {
  const meta = STATUS_META[claim.status] ?? DEFAULT_STATUS_META;
  const href = claim.sourceUrl && isSafePublicUrl(claim.sourceUrl) ? claim.sourceUrl : null;
  return (
    <li className="rounded-control border border-line bg-surface/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm leading-relaxed text-ink/90 flex-1 min-w-0">{claim.text}</p>
        <Badge variant="outline" className={cn('shrink-0 text-[11px]', meta.className)}>
          {meta.label}
        </Badge>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        <span>Confirm {claim.confirmCount}</span>
        <span>Dispute {claim.disputeCount}</span>
        {claim.confidence != null ? <span>Confidence {claim.confidence}%</span> : null}
        {claim.sourceLabel ? <span>{claim.sourceLabel}</span> : null}
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sai-accent hover:underline">
            Source <ExternalLink size={11} />
          </a>
        ) : null}
      </div>
      {claim.excerpt ? <p className="mt-1.5 text-xs text-ink-2 line-clamp-2">{claim.excerpt}</p> : null}
      <div className="mt-2 flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          onClick={() => onVote(claim.id, 'CONFIRM')}
          disabled={busy}
          aria-label={`Confirm claim: ${claim.text.slice(0, 60)}`}
        >
          <ThumbsUp size={12} /> Confirm
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          onClick={() => onVote(claim.id, 'DISPUTE')}
          disabled={busy}
          aria-label={`Dispute claim: ${claim.text.slice(0, 60)}`}
        >
          <ThumbsDown size={12} /> Dispute
        </Button>
      </div>
    </li>
  );
}

export function ClaimList({
  claims,
  hasNewerAiResult = false,
  canRematerialize = false,
  threadId,
}: {
  claims: UiClaim[];
  hasNewerAiResult?: boolean;
  canRematerialize?: boolean;
  threadId?: string;
}) {
  const router = useRouter();
  const sorted = useMemo(() => [...claims].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)), [claims]);
  const [items, setItems] = useState<UiClaim[]>(sorted);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rematerializing, setRematerializing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyItems, setHistoryItems] = useState<Array<{ id: string; version: number; status: string; createdAt: string | Date; supersededAt: string | Date | null; _count: { claims: number } }>>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [selectedHistorySetId, setSelectedHistorySetId] = useState<string | null>(null);
  const [comparisonSet, setComparisonSet] = useState<{ id: string; version: number; status: string; claims: Array<{ id: string; position: number; text: string; status: string; sourceLabel: string | null; sourceUrl: string | null }> } | null>(null);
  const [loadingComparison, setLoadingComparison] = useState(false);
  const needsCorrection = useMemo(
    () => sorted.some((claim) => claim.status === 'DISPUTED' || claim.status === 'CONTESTED'),
    [sorted]
  );

  // Sync when server data changes (e.g. revalidation/navigation), with a
  // vote-clobber guard: a stale prop snapshot racing a just-cast vote must
  // not overwrite the newer local counts/status for that claim.
  useEffect(() => {
    setItems((prev) =>
      sorted.map((incoming) => {
        const local = prev.find((c) => c.id === incoming.id);
        if (!local) return incoming;
        const localVotes = local.confirmCount + local.disputeCount;
        const incomingVotes = incoming.confirmCount + incoming.disputeCount;
        return localVotes > incomingVotes ? local : incoming;
      })
    );
  }, [sorted]);

  async function handleRematerialize() {
    if (!threadId || rematerializing) return;
    setRematerializing(true);
    setActionError(null);
    try {
      const res = await rematerializeClaimSetAction({ threadId });
      if (res?.ok) {
        toasts.success('Claims refreshed from the latest AI answer. Previous claim set is preserved in history.');
        router.refresh();
      } else {
        const msg = res?.error || 'Failed to refresh claims';
        setActionError(msg);
      }
    } catch {
      const msg = 'Failed to refresh claims';
      setActionError(msg);
    } finally {
      setRematerializing(false);
    }
  }

  async function toggleHistory() {
    const next = !showHistory;
    setShowHistory(next);
    if (!next) {
      setSelectedHistorySetId(null);
      setComparisonSet(null);
    }
    if (next && historyItems.length === 0 && threadId && !loadingHistory) {
      setLoadingHistory(true);
      setActionError(null);
      try {
        const res = await getClaimSetHistoryAction({ threadId });
        if (res?.ok) setHistoryItems(res.data?.claimSets ?? []);
        else setActionError(res?.error || 'Failed to load claim history');
      } catch {
        setActionError('Failed to load claim history');
      } finally {
        setLoadingHistory(false);
      }
    }
  }

  async function loadComparison(claimSetId: string) {
    if (!threadId) return;
    if (selectedHistorySetId === claimSetId) {
      setSelectedHistorySetId(null);
      setComparisonSet(null);
      return;
    }
    setSelectedHistorySetId(claimSetId);
    setLoadingComparison(true);
    setActionError(null);
    try {
      const res = await getClaimSetClaimsAction({ threadId, claimSetId });
      if (res?.ok && res.data?.claimSet) {
        const cs = res.data.claimSet;
        setComparisonSet({
          id: cs.id,
          version: cs.version,
          status: cs.status,
          claims: cs.claims.map((c) => ({ id: c.id, position: c.position, text: c.text, status: c.status, sourceLabel: c.sourceLabel ?? null, sourceUrl: c.sourceUrl ?? null })),
        });
      } else {
        setComparisonSet(null);
        setActionError(res?.error || 'Failed to load comparison');
      }
    } catch {
      setComparisonSet(null);
      setActionError('Failed to load comparison');
    } finally {
      setLoadingComparison(false);
    }
  }

  async function onVote(claimId: string, type: 'CONFIRM' | 'DISPUTE') {
    setBusyId(claimId);
    setActionError(null);
    try {
      const res = await voteClaimAction({ claimId, type });
      if (!res?.ok || !res.data?.claim) {
        const msg = res?.error || 'Failed to vote on claim';
        setActionError(msg);
        return;
      }
      const updated = res.data.claim as UiClaim;
      setItems((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated, net: (updated.confirmCount ?? c.confirmCount) - (updated.disputeCount ?? c.disputeCount) } : c)));
    } catch {
      const msg = 'Failed to vote on claim';
      setActionError(msg);
    } finally {
      setBusyId(null);
    }
  }

  if (items.length === 0) return null;

  return (
    <section className="mt-3 rounded-control border border-line/70 bg-canvas/40 p-3" aria-label="Verifiable claims">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Claims to verify</h4>
        <span className="text-[11px] text-ink-3">Confirm or dispute each claim</span>
      </div>
      {actionError && (
        <div role="alert" className="mb-2 rounded-control border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
          {actionError}
        </div>
      )}
      {hasNewerAiResult && (
        <div className="mb-2 rounded-control border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[12px] leading-relaxed text-sky-900 dark:text-sky-200">
          <p className="font-medium">A newer AI answer exists</p>
          <p className="mt-0.5 text-sky-900/90 dark:text-sky-200/90">
            These claims are a preserved snapshot from an earlier AI answer. They were not automatically rewritten.
            {canRematerialize ? ' You can create a fresh claim set from the latest answer; previous claims and votes stay in history.' : ''}
          </p>
          {canRematerialize && threadId && (
            <div className="mt-2">
              <Button size="sm" variant="outline" onClick={handleRematerialize} disabled={rematerializing}>
                <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', rematerializing && 'animate-spin')} />
                {rematerializing ? 'Refreshing claims...' : 'Refresh claims from latest answer'}
              </Button>
            </div>
          )}
        </div>
      )}
      {needsCorrection && (
        <div className="mb-2 rounded-control border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-900 dark:text-amber-200">
          <p className="font-medium">Some claims may need correction or review</p>
          <p className="mt-0.5 text-amber-900/90 dark:text-amber-200/90">
            One or more claims are disputed or contested. Add evidence or discuss corrections here; regenerating the source
            AI answer does not update these materialized claims.
          </p>
        </div>
      )}
      <ul className="space-y-2">
        {items.map((claim) => (
          <ClaimRow key={claim.id} claim={claim} onVote={onVote} busy={busyId === claim.id} />
        ))}
      </ul>

      {threadId && (
        <div className="mt-3 border-t border-line/40 pt-2">
          <button
            type="button"
            className="text-[11px] text-ink-3 hover:text-ink underline underline-offset-2"
            onClick={toggleHistory}
          >
            {showHistory ? 'Hide claim history' : 'View claim history'}
          </button>
          {showHistory && (
            <div className="mt-2 space-y-1 text-[11px] text-ink-2">
              {loadingHistory ? (
                <p className="text-ink-3">Loading history...</p>
              ) : historyItems.length === 0 ? (
                <p className="text-ink-3">No claim history available.</p>
              ) : (
                <>
                  {historyItems.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => loadComparison(s.id)}
                      className={cn(
                        'flex w-full flex-wrap items-center gap-2 rounded-control border px-2 py-1 text-left',
                        selectedHistorySetId === s.id ? 'border-brand/40 bg-brand/5' : 'border-line/40 hover:bg-hover/40'
                      )}
                    >
                      <span className="font-medium text-ink">v{s.version}</span>
                      <span>{s.status}</span>
                      <span>{s._count.claims} claims</span>
                      <span className="text-ink-3">{new Date(s.createdAt).toLocaleDateString('en-US')}</span>
                      {s.supersededAt && <span className="text-ink-3">superseded {new Date(s.supersededAt).toLocaleDateString('en-US')}</span>}
                      <span className="ml-auto text-ink-3">{selectedHistorySetId === s.id ? 'Hide diff' : 'Compare'}</span>
                    </button>
                  ))}
                  {selectedHistorySetId && (
                    <div className="mt-2 rounded-control border border-line/50 bg-canvas/30 p-2 space-y-2">
                      <p className="text-[11px] font-medium text-ink">Comparison (selected vs current active)</p>
                      {loadingComparison ? (
                        <p className="text-ink-3">Loading comparison...</p>
                      ) : comparisonSet ? (
                        (() => {
                          const currentByPos = new Map(items.map((c) => [c.position ?? 0, c]));
                          const selectedByPos = new Map(comparisonSet.claims.map((c) => [c.position, c]));
                          const positions = Array.from(new Set([...currentByPos.keys(), ...selectedByPos.keys()])).sort((a,b)=>a-b);
                          return positions.map((pos) => {
                            const cur = currentByPos.get(pos);
                            const sel = selectedByPos.get(pos);
                            const changed = !cur || !sel || cur.text !== sel.text || cur.status !== sel.status;
                            return (
                              <div key={pos} className={cn('rounded-control border px-2 py-1', changed ? 'border-amber-500/30 bg-amber-500/5' : 'border-line/30')}>
                                <p className="text-[10px] uppercase tracking-wide text-ink-3">Claim {pos + 1} {changed ? '• changed' : '• unchanged'}</p>
                                <div className="grid gap-1 md:grid-cols-2 mt-1">
                                  <div>
                                    <p className="text-[10px] text-ink-3">Selected v{comparisonSet.version}</p>
                                    <p className="text-ink-2">{sel?.text ?? '—'}</p>
                                    {sel && <p className="text-[10px] text-ink-3">{sel.status}</p>}
                                  </div>
                                  <div>
                                    <p className="text-[10px] text-ink-3">Current active</p>
                                    <p className="text-ink-2">{cur?.text ?? '—'}</p>
                                    {cur && <p className="text-[10px] text-ink-3">{cur.status}</p>}
                                  </div>
                                </div>
                                {changed && (
                                  <div className="mt-1 rounded-control border border-line/30 bg-surface/60 p-2">
                                    <p className="text-[10px] text-ink-3 mb-1">Text diff (selected → current)</p>
                                    <p className="text-[11px] leading-relaxed text-ink-2">
                                      {diffWords(sel?.text ?? '', cur?.text ?? '').map((part, i) => (
                                        <span
                                          key={i}
                                          className={cn(
                                            part.added && 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
                                            part.removed && 'bg-red-500/15 text-red-800 dark:text-red-200 line-through'
                                          )}
                                        >
                                          {part.value}
                                        </span>
                                      ))}
                                    </p>
                                  </div>
                                )}
                              </div>
                            );
                          });
                        })()
                      ) : (
                        <p className="text-ink-3">Unable to load comparison.</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
