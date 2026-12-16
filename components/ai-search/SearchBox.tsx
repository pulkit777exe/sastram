'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Filter } from 'lucide-react';

import type { SearchConfig } from '@/modules/ai-search/types';
import { Button } from '@/components/ui/button';

interface SearchBoxProps {
  onSearch: (query: string, config: SearchConfig) => void;
  isLoading: boolean;
  compact?: boolean;
  initialQuery?: string;
}

const MODELS = [
  { key: 'quick', name: 'Quick' },
  { key: 'pro', name: 'Pro' },
  { key: 'deep', name: 'Deep' },
];

const COMMANDS = [
  { key: 'compare', name: '/compare', desc: 'Compare sources side-by-side' },
  { key: 'summarize', name: '/summarize', desc: 'Summarize results so far' },
  { key: 'restock', name: '/restock', desc: 'Build a reorder list' },
  { key: 'table', name: '/table', desc: 'Return results as a table' },
  { key: 'draft', name: '/draft', desc: 'Draft a report from results' },
];

const SOURCE_FILTERS = [
  { value: 'all', label: 'All Sources' },
  { value: 'technical', label: 'Technical' },
  { value: 'reddit-hn', label: 'Reddit & HN' },
  { value: 'docs', label: 'Official Docs' },
] as const;

// Matches a trailing slash command at end of input, e.g. " /compare"
const SLASH_COMMAND_PATTERN = /(^|\s)(\/)([\w-]*)$/;

function parseToken(draft: string): { kind: 'slash'; query: string; start: number } | null {
  const match = SLASH_COMMAND_PATTERN.exec(draft);
  if (!match) return null;
  const queryPart = match[3];
  const prefix = match[1];
  if (queryPart === undefined || prefix === undefined) return null;
  return {
    kind: 'slash',
    query: queryPart.toLowerCase(),
    start: match.index + prefix.length,
  };
}

const DRAFT_MAX_LENGTH = 500;
const DRAFT_WARNING_THRESHOLD = 400;
const INPUT_MIN_HEIGHT = 28;
const INPUT_MAX_HEIGHT = 120;
const INLINE_WIDTH_OFFSET = 16;
const subscribeToHydration = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export function SearchBox({
  onSearch,
  isLoading,
  compact = false,
  initialQuery = '',
}: SearchBoxProps) {
  const hydrated = useSyncExternalStore(subscribeToHydration, getClientSnapshot, getServerSnapshot);
  const [draft, setDraft] = useState(initialQuery);
  const [model, setModel] = useState(MODELS[1] ?? MODELS[0] ?? { key: 'pro', name: 'Pro' });
  const [modelOpen, setModelOpen] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SearchConfig['sourceFilter']>('all');
  const [sourceOpen, setSourceOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [rowBox, setRowBox] = useState<{ top: number; height: number } | null>(null);
  const [engaged, setEngaged] = useState(false);

  const token = dismissed ? null : parseToken(draft);
  const menu = token?.kind ?? null;
  const query = token?.query ?? '';
  const rows = menu === 'slash' ? COMMANDS.filter((c) => c.name.slice(1).startsWith(query)) : [];

  useLayoutEffect(() => {
    const target = rowRefs.current[active];
    if (target) setRowBox({ top: target.offsetTop, height: target.offsetHeight });
  }, [menu, query, active, rows.length]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const controls = controlsRef.current;
    const measure = measureRef.current;
    const modelButton = modelRef.current;
    if (!input || !controls || !measure || !modelButton) return;

    const fixedWidth = INPUT_MIN_HEIGHT * 2 + modelButton.offsetWidth;
    const inlineWidth = controls.clientWidth - fixedWidth - INLINE_WIDTH_OFFSET;
    const needsFullWidth = draft.includes('\n') || measure.offsetWidth + 8 > inlineWidth;
    if (needsFullWidth !== expanded) setExpanded(needsFullWidth);

    input.style.height = '0px';
    const content = input.scrollHeight;
    input.style.height = `${Math.min(Math.max(content, INPUT_MIN_HEIGHT), INPUT_MAX_HEIGHT)}px`;
    input.style.overflowY = content > INPUT_MAX_HEIGHT ? 'auto' : 'hidden';
  }, [draft, expanded]);

  const pick = (row: { name: string }) => {
    setDraft(`${token ? draft.slice(0, token.start) : draft}${row.name} `);
    setDismissed(false);
    inputRef.current?.focus();
  };

  const MIN_QUERY_LENGTH = 3;
  const canSend = hydrated && draft.trim().length >= MIN_QUERY_LENGTH && !isLoading;

  const send = () => {
    if (!hydrated || isLoading) return;
    if (draft.trim().length < MIN_QUERY_LENGTH) {
      setQueryError('Type at least 3 characters');
      return;
    }
    setQueryError(null);
    onSearch(draft.trim(), {
      exaMode: 'agentic',
      tavilyMode: 'search',
      sourceFilter,
      searchMode: model.key as SearchConfig['searchMode'],
    });
    setDraft('');
    setDismissed(true);
  };

  return (
    <div className="w-full max-w-3xl transition-all duration-300">
      {!compact && (
        <div className="flex items-center gap-2 mb-3">
          <div className="relative">
            <Button
              type="button"
              onClick={() => setSourceOpen((o) => !o)}
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
            >
              <Filter size={12} />
              {SOURCE_FILTERS.find((f) => f.value === sourceFilter)?.label ?? 'All Sources'}
            </Button>
            {sourceOpen && (
              <div className="absolute left-0 top-full z-20 mt-1 w-40 rounded-card bg-surface border border-line p-1 shadow-overlay">
                {SOURCE_FILTERS.map((f) => (
                  <Button
                    key={f.value}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSourceFilter(f.value);
                      setSourceOpen(false);
                    }}
                    variant="ghost"
                    size="sm"
                    className="w-full justify-between rounded-control text-left h-auto"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                      {f.label}
                    </span>
                    {sourceFilter === f.value && (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20 6L9 17l-5-5" />
                      </svg>
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Composer card — same tokens as SearchInputBar inner */}
      <div className="relative">
        {/* /command menu */}
        {menu && rows.length > 0 && (
          <div
            onMouseLeave={() => setEngaged(false)}
            className="absolute inset-x-0 bottom-full z-10 mb-2 rounded-card bg-surface border border-line p-1 shadow-overlay"
            style={{
              animation: 'pop-in 180ms cubic-bezier(0.23,1,0.32,1) both',
              transformOrigin: 'bottom center',
            }}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-1 rounded-control bg-hover"
              style={{
                top: rowBox?.top ?? 0,
                height: rowBox?.height ?? 0,
                opacity: rowBox && engaged ? 1 : 0,
                transition:
                  'top 220ms cubic-bezier(0.23,1,0.32,1), height 220ms cubic-bezier(0.23,1,0.32,1), opacity 150ms ease',
              }}
            />
            {rows.map((row, i) => (
              <Button
                key={row.key}
                type="button"
                ref={(el) => {
                  rowRefs.current[i] = el as unknown as HTMLButtonElement;
                }}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => {
                  setActive(i);
                  setEngaged(true);
                }}
                onClick={() => pick(row)}
                variant="ghost"
                className="relative z-10 h-9 w-full items-center gap-2.5 rounded-control px-2 text-left justify-start"
              >
                <span className="shrink-0 text-[12.5px] font-medium text-ink font-mono">
                  {row.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">
                  {row.desc}
                </span>
              </Button>
            ))}
            <div className="mt-1 border-t border-line px-2 pt-1.5 pb-1 text-[11px] text-ink-2">
              Type to search commands · ↑↓ to navigate · Enter to pick
            </div>
          </div>
        )}

        {/* Composer — unified with active input */}
        <div className="relative">
          <div
            className={`relative flex flex-col gap-1 bg-surface border border-line-strong rounded-card shadow-sm p-4 transition-all duration-150 focus-within:border-sai-accent/30 focus-within:shadow-md focus-within:ring-2 focus-within:ring-sai-accent/10`}
          >
          <span
            ref={measureRef}
            aria-hidden
            className="pointer-events-none absolute invisible whitespace-pre text-[14px] leading-5"
          >
            {draft}
          </span>

          <div
            ref={controlsRef}
            className="grid items-end gap-x-0.5 gap-y-2 grid-cols-[minmax(0,1fr)_auto_24px_24px]"
          >
            {/* Textarea */}
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value.substring(0, DRAFT_MAX_LENGTH));
                if (queryError) setQueryError(null);
                setDismissed(false);
                setModelOpen(false);
              }}
              onKeyDown={(e) => {
                if (menu && rows.length > 0) {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setEngaged(true);
                    setActive(
                      (a) => (a + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length
                    );
                    return;
                  }
                  if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                    e.preventDefault();
                    const row = rows[active];
                    if (row) pick(row);
                    return;
                  }
                }
                if (e.key === 'Escape') {
                  setDismissed(true);
                  setModelOpen(false);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              disabled={!hydrated || isLoading}
              placeholder={compact ? 'Search again…' : 'Search or type / for commands…'}
              aria-label="Search query"
              aria-invalid={!!queryError}
              aria-describedby={queryError ? 'search-box-query-error' : undefined}
              className="min-h-7 min-w-0 w-full col-span-full resize-none px-1 py-1 text-[15px] leading-6 text-ink outline-none wrap:anywhere placeholder:text-ink-2"
            />

            {/* Model picker */}
            <div className="relative col-start-1 row-start-2">
              <Button
                ref={modelRef}
                type="button"
                aria-expanded={modelOpen}
                aria-label="Choose search mode"
                onClick={() => setModelOpen((o) => !o)}
                variant="outline"
                size="sm"
                className="h-6 shrink-0 gap-1 text-[11px] font-medium"
              >
                {model.name}
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </Button>

              {modelOpen && (
                <div
                  className="absolute left-0 bottom-full z-20 mb-1 w-fit min-w-30 rounded-card bg-surface border border-line p-1 shadow-overlay"
                  style={{
                    animation: 'pop-in 180ms cubic-bezier(0.23,1,0.32,1) both',
                    transformOrigin: 'bottom left',
                  }}
                >
                  {MODELS.map((m) => (
                    <Button
                      key={m.key}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setModel(m);
                        setModelOpen(false);
                        inputRef.current?.focus();
                      }}
                      variant="ghost"
                      className="w-full items-center gap-2 rounded-control px-2 text-left h-auto py-1.5"
                    >
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
                        {m.name}
                      </span>
                      <span
                        className={`shrink-0 text-ink ${m.key === model.key ? '' : 'invisible'}`}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M20 6L9 17l-5-5" />
                        </svg>
                      </span>
                    </Button>
                  ))}
                </div>
              )}
            </div>

            {!compact && (
              <span className="col-start-2 row-start-2 text-[11px] text-ink-2 flex items-center gap-1 h-6 px-0.5">
                {sourceFilter !== 'all' && (
                  <span className="inline-flex h-4.5 items-center rounded px-1 text-[10px] text-ink bg-hover gap-0.5">
                    {SOURCE_FILTERS.find((f) => f.value === sourceFilter)?.label}
                    <Button
                      type="button"
                      onClick={() => setSourceFilter('all')}
                      variant="ghost"
                      size="icon-sm"
                      className="text-ink-2 hover:text-ink"
                    >
                      ×
                    </Button>
                  </span>
                )}
              </span>
            )}

            {/* Send */}
            <Button
              type="button"
              aria-label="Send"
              disabled={!canSend}
              onClick={send}
              className="size-9 shrink-0 rounded-full transition-all duration-200 enabled:active:scale-[0.94] col-start-4 row-start-2"
              style={{
                background: canSend ? 'var(--sai-accent)' : 'var(--field)',
                color: canSend ? 'white' : 'var(--ink-2)',
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </Button>
          </div>
        </div>
        </div>
      </div>

      {queryError && (
        <p id="search-box-query-error" role="alert" className="text-xs text-destructive mt-1">
          {queryError}
        </p>
      )}

      {!compact && draft.length > DRAFT_WARNING_THRESHOLD && (
        <p className="text-xs text-ink-2 mt-1 text-right">
          {draft.length}/{DRAFT_MAX_LENGTH}
        </p>
      )}
    </div>
  );
}
