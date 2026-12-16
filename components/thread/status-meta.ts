/** Shared claim-status badge metadata (claim-list + public-claim-summary). */
export const DEFAULT_STATUS_META: { label: string; className: string } = {
  label: 'Open',
  className: 'bg-muted text-ink-2 border-line',
};

export const STATUS_META: Record<string, { label: string; className: string }> = {
  OPEN: DEFAULT_STATUS_META,
  CONFIRMED: { label: 'Confirmed', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' },
  DISPUTED: { label: 'Disputed', className: 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/20' },
  CONTESTED: { label: 'Contested', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20' },
};
