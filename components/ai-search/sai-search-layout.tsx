'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Clock,
  Plus,
  Check,
  Trash2,
  CornerDownRight,
  KeyRound,
  X,
  AlertCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { Source, SynthesisResult, Citation, ResearchEvidence } from '@/modules/ai-search/types';
import { Button } from '@/components/ui/button';
import { Logo } from '@/components/logo';
import { CollectionSaveButton } from '@/components/collections/CollectionSaveButton';
import { truncateHistoryLabel, groupByHistoryDate } from '@/lib/utils/format';

export interface HistoryItem {
  id: string;
  resultId?: string;
  publicSourceOnly?: boolean;
  query: string;
  queryType: string | null;
  title: string | null;
  synthesis: string;
  citations: Citation[];
  sourceCount: number;
  sources: Source[];
  followUps: string[];
  evidence?: ResearchEvidence[];
  conflictData: SynthesisResult['conflictData'];
  parentSessionId: string | null;
  createdAt: string;
  children?: HistoryItem[];
}

/** Drawer list shape (listThreadedSessionsLite): scalars + lite children only.
 *  Full HistoryItem detail is fetched on select via GET ?id=. */
export interface LiteHistoryItem {
  id: string;
  query: string;
  title: string | null;
  parentSessionId: string | null;
  sourceCount?: number;
  createdAt: string;
  children?: LiteHistoryItem[];
}

interface SaiSearchLayoutProps {
  children: React.ReactNode;
  onSelectSession?: (item: HistoryItem) => void;
  onNewSearch?: () => void;
  currentSessionId?: string;
  hasApiKeys?: boolean;
  onOpenApiKeys?: () => void;
}

// Helpers now imported from lib/utils/format at top

export function SaiSearchLayout({
  children,
  onSelectSession,
  onNewSearch,
  currentSessionId,
  hasApiKeys = false,
  onOpenApiKeys,
}: SaiSearchLayoutProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searches, setSearches] = useState<LiteHistoryItem[]>([]);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [selectError, setSelectError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cursorRef = useRef<string | null>(null);
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const historyPanelRef = useRef<HTMLDivElement>(null);
  // Guards the restore-focus effect so it cannot steal focus on mount.
  const historyWasOpenRef = useRef(false);
  const [hasMore, setHasMore] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const pendingDeleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  // Single keydown listener for the hand-fixed drawer below: Escape closes,
  // Tab is trapped inside the panel. (Previously two duplicate Escape
  // listeners existed — one on document, one on window.)
  // Hand-fix rather than Sheet: the Sheet wrapper's overlay (bg-black/50),
  // built-in close button and Presence-deferred focus restore change this
  // drawer's look/behaviour materially, while the trap/restore/initial-focus
  // requirements are all achievable here without disturbing the layout.
  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setHistoryOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = historyPanelRef.current;
      if (!panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && panel.contains(active);
      if (e.shiftKey) {
        if (!inside || active === first) {
          e.preventDefault();
          last?.focus();
        }
      } else if (!inside || active === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [historyOpen]);

  // Restore focus to the Clock trigger when the drawer closes — only after
  // it was actually opened, so mounting never steals focus.
  useEffect(() => {
    if (historyOpen) {
      historyWasOpenRef.current = true;
      return;
    }
    if (historyWasOpenRef.current) {
      historyWasOpenRef.current = false;
      historyTriggerRef.current?.focus();
    }
  }, [historyOpen]);

  const loadHistory = useCallback(async (reset: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ threaded: '1', limit: '20' });
      const currentCursor = reset ? null : cursorRef.current;
      if (currentCursor) params.set('cursor', currentCursor);
      const res = await fetch(`/api/ai/search-history?${params.toString()}`, {
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        setError('Failed to load search history. Please try again.');
        return;
      }
      const body = await res.json();
      const data = body?.data as { sessions?: Record<string, unknown>[]; nextCursor?: string | null } | undefined;
      if (!body?.success || !data) {
        setError('Failed to load search history. Please try again.');
        return;
      }
      const toLite = (raw: Record<string, unknown>): LiteHistoryItem => ({
        id: String(raw.id ?? ''),
        query: String(raw.query ?? ''),
        title: typeof raw.title === 'string' ? raw.title : null,
        parentSessionId: typeof raw.parentSessionId === 'string' ? raw.parentSessionId : null,
        sourceCount: typeof raw.sourceCount === 'number' ? raw.sourceCount : undefined,
        createdAt: raw.createdAt ? String(raw.createdAt) : new Date().toISOString(),
        children: ((raw.children as Record<string, unknown>[]) ?? []).map(toLite),
      });
      const fetched: LiteHistoryItem[] = (data.sessions ?? []).map((s: Record<string, unknown>) => toLite(s));
      setSearches((prev) => (reset ? fetched : [...prev, ...fetched]));
      const nextCursor = data.nextCursor ?? null;
      cursorRef.current = nextCursor;
      setHasMore(Boolean(data.nextCursor));
    } catch {
      setError('Failed to load search history. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  // History is only needed once the drawer is opened — skip the mount fetch.
  const historyRequestedRef = useRef(false);
  useEffect(() => {
    if (!historyOpen || historyRequestedRef.current) return;
    historyRequestedRef.current = true;
    void loadHistory(true);
  }, [historyOpen, loadHistory]);

  useEffect(() => {
    return () => {
      if (pendingDeleteTimer.current) clearTimeout(pendingDeleteTimer.current);
    };
  }, []);

  const armDelete = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (pendingDeleteTimer.current) clearTimeout(pendingDeleteTimer.current);
    setPendingDeleteId(id);
    pendingDeleteTimer.current = setTimeout(() => setPendingDeleteId(null), 3000);
  }, []);

  const confirmDelete = useCallback(async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (pendingDeleteTimer.current) clearTimeout(pendingDeleteTimer.current);
    setPendingDeleteId(null);

    // Optimistic removal
    setSearches((prev) => {
      const removed = prev.filter((s) => s.id !== id && s.parentSessionId !== id);
      return removed;
    });

    try {
      const res = await fetch(`/api/ai/search-history?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        // Rollback on failure — reload from server
        loadHistory(true);
      }
    } catch {
      // Rollback on failure — reload from server
      loadHistory(true);
    }
  }, [loadHistory]);

  const handleDeleteClick = useCallback(
    (id: string, e: React.MouseEvent) => {
      if (pendingDeleteId === id) confirmDelete(id, e);
      else armDelete(id, e);
    },
    [pendingDeleteId, armDelete, confirmDelete]
  );

  // Fetch-on-select: the lite list carries no synthesis/sources/evidence;
  // load the full owner-scoped session detail before handing it to the
  // conversation (drawer stays open with a loading state until then).
  const handleSelect = useCallback(
    async (item: LiteHistoryItem) => {
      if (selectingId) return;
      setSelectingId(item.id);
      setSelectError(null);
      try {
        const res = await fetch(`/api/ai/search-history?id=${encodeURIComponent(item.id)}`, {
          headers: { 'Content-Type': 'application/json' },
        });
        if (!res.ok) throw new Error('detail fetch failed');
        const body = await res.json();
        const detail = body?.data as Record<string, unknown> | undefined;
        if (!body?.success || !detail) throw new Error('detail fetch failed');
        const full: HistoryItem = {
          synthesis: '',
          citations: [],
          sourceCount: item.sourceCount ?? 0,
          sources: [],
          followUps: [],
          evidence: [],
          conflictData: { detected: false, description: '', sideA: '', sideB: '' },
          queryType: null,
          title: null,
          query: item.query,
          parentSessionId: item.parentSessionId,
          ...(detail as Partial<HistoryItem>),
          id: typeof detail.id === 'string' ? detail.id : item.id,
          createdAt: detail.createdAt ? String(detail.createdAt) : item.createdAt,
        };
        onSelectSession?.(full);
        setHistoryOpen(false);
      } catch {
        setSelectError('Failed to load that search. Please try again.');
      } finally {
        setSelectingId(null);
      }
    },
    [onSelectSession, selectingId]
  );

  const groupedSearches = groupByHistoryDate(searches);

  const renderItem = (item: LiteHistoryItem, depth: number) => {
    const isSelected = item.id === currentSessionId;
    const isPendingDelete = pendingDeleteId === item.id;
    const isSelecting = selectingId === item.id;

    // Tailwind: layout / color / interactivity grouped
    const historyItemBase = 'w-full justify-start pr-3 py-1.5 text-xs rounded-control truncate h-auto';
    const historyItemActive = 'bg-hover/80 text-ink font-medium';
    const historyItemIdle = 'text-ink-2 hover:text-ink hover:bg-hover/40';
    const historyItemClasses = cn(historyItemBase, isSelected ? historyItemActive : historyItemIdle);

    return (
      <div key={item.id} className="group relative">
        {isSelected && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-sai-accent" />}
        <Button type="button"
          onClick={() => void handleSelect(item)}
          disabled={selectingId !== null}
          aria-busy={isSelecting || undefined}
          aria-current={isSelected ? 'true' : undefined}
          variant="ghost"
          className={historyItemClasses}
          style={{ paddingLeft: depth > 0 ? 22 : 12 }}
        >
          {depth > 0 && <CornerDownRight size={11} className="shrink-0 text-ink-3" />}
          <span className="truncate block flex-1">{isSelecting ? 'Loading…' : truncateHistoryLabel(item.title, item.query)}</span>
        </Button>
        <span className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          {!isPendingDelete && typeof item.sourceCount === 'number' && <span className="text-xs text-ink-3 pointer-events-none">{item.sourceCount} src</span>}
          <span className="hidden group-hover:block group-focus-within:block">
            <CollectionSaveButton sessionId={item.id} />
          </span>
          <Button type="button"
            onClick={(e) => handleDeleteClick(item.id, e)}
            variant="ghost"
            size="icon-sm"
            className={cn(
              'p-0.5',
              isPendingDelete ? 'text-red-400 bg-red-500/10 opacity-100' : 'text-ink-3 hover:text-red-400'
            )}
            aria-label={isPendingDelete ? 'Confirm delete' : 'Remove from history'}
            title={isPendingDelete ? 'Click again to delete' : 'Remove from history'}
          >
            {isPendingDelete ? <Check size={11} /> : <Trash2 size={11} />}
          </Button>
        </span>
      </div>
    );
  };

  return (
    <div className="flex h-full w-full overflow-hidden">

      {/* Content column */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">

        {/* Header bar — KISS: same h-14 + bg as DashboardShell mobile */}
        <div className="h-14 flex items-center justify-between gap-3 px-4 bg-surface/90 backdrop-blur-md border-b border-line shrink-0 supports-[backdrop-filter]:bg-surface/70">
          <div className="flex items-center gap-2 min-w-0">
            <Logo className="size-6 shrink-0 hidden sm:block" />
            <span className="font-serif-heading text-[17px] font-semibold tracking-tight text-ink truncate">Sai Search</span>
            <span className="hidden sm:inline-flex items-center rounded-full bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 px-2.5 py-0.5 text-[10px] font-bold tracking-widest text-amber-950 uppercase shadow-sm shadow-amber-500/20 border border-amber-300/50">Beta</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button type="button"
              ref={historyTriggerRef}
              onClick={() => setHistoryOpen(true)}
              variant="ghost"
              size="icon"
              title="Search history"
              aria-label="Open search history"
              aria-expanded={historyOpen}
              aria-controls="sai-history-drawer"
              className="size-8 rounded-full"
            >
              <Clock size={16} />
            </Button>
            <Button type="button"
              onClick={() => { setHistoryOpen(false); onNewSearch?.(); }}
              variant="ghost"
              size="sm"
              title="New search"
              className="h-8 rounded-full gap-1.5 px-3 border border-line bg-surface hover:bg-hover"
            >
              <Plus size={14} />
              <span className="hidden xs:inline text-xs font-medium">New</span>
            </Button>
            <Button type="button"
              onClick={onOpenApiKeys}
              variant="ghost"
              size="icon"
              title="API Keys"
              className="size-8 rounded-full relative"
            >
              <KeyRound size={15} />
              {hasApiKeys && <span className="absolute top-1 right-1 size-2 rounded-full bg-sai-green ring-2 ring-surface" />}
            </Button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">{children}</div>
      </div>

      {/* History drawer (hand-fixed custom dialog — see keydown effect above
          for why Sheet was not used here). */}
      {historyOpen && (
        <div className="fixed inset-0 z-50">
          {/* Backdrop is a native button (mouse dismissal); tabIndex -1 keeps the keyboard path on Escape + Close button with no extra tab stop for a full-screen surface. */}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close history"
            className="absolute inset-0 bg-ink/20 backdrop-blur-sm"
            onClick={() => setHistoryOpen(false)}
          />
          {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom drawer dialog: focus trap/Escape/autoFocus/restore are hand-fixed above; native <dialog> showModal is undefined in jsdom 29.1.1 and top-layer rendering would break the backdrop-button layout. */}
          <div ref={historyPanelRef} id="sai-history-drawer" role="dialog" aria-modal="true" aria-label="Search history" className="absolute inset-y-0 left-0 w-80 max-w-[85vw] bg-canvas border-r border-line shadow-overlay flex flex-col animate-in slide-in-from-left duration-200">
            <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
              <span className="text-sm font-semibold text-ink tracking-tight">History</span>
              <Button type="button"
                onClick={() => setHistoryOpen(false)}
                variant="ghost"
                size="icon-sm"
                aria-label="Close history"
                // eslint-disable-next-line jsx-a11y/no-autofocus -- custom drawer: move focus into the dialog on open so keyboard/AT users land inside it; Escape closes via the document keydown listener above.
                autoFocus
              >
                <X size={15} />
              </Button>
            </div>

            <div
              className="flex-1 min-h-0 overflow-y-auto"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (hasMore && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 80 && listEndRef.current) {
                  loadHistory(false);
                }
              }}
            >
              {selectError && (
                <p role="alert" className="px-5 py-2 text-xs text-sai-red">{selectError}</p>
              )}
              {error ? (
                <div className="flex flex-col items-center justify-center px-5 py-8 text-center">
                  <AlertCircle size={20} className="text-sai-red mb-2" />
                  <p className="text-xs text-ink-2 mb-3">{error}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => loadHistory(true)}
                  >
                    Retry
                  </Button>
                </div>
              ) : searches.length === 0 ? (
                <p className="px-5 text-xs text-ink-3 italic">{loading ? 'Loading…' : 'No recent searches'}</p>
              ) : (
                <div ref={listEndRef} className="px-3">
                  {groupedSearches.map(({ group, items }) => (
                    <div key={group} className="mb-3 last:mb-0">
                      <p className="px-2 pb-1 text-[11px] text-ink-3">{group}</p>
                      <div className="space-y-0.5">
                        {items.map((s) => (
                          <div key={s.id}>
                            {renderItem(s, 0)}
                            {s.children && s.children.length > 0 && (
                              <div className="ml-2">{s.children.map((c) => renderItem(c, 1))}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {hasMore && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full py-2 text-xs text-ink-3"
                      onClick={() => loadHistory(false)}
                      disabled={loading}
                    >
                      {loading ? 'Loading…' : 'Load more'}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
