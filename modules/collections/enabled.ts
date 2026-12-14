/**
 * Collections is always enabled (Phase 7). Legacy stored `collectionsEnabled: false`
 * is ignored safely; parsing remains backward-compatible for old preference blobs.
 * No env/config toggle exists for this — the former DB lookup discarded its
 * parsed result and the 60s cache never evicted, so both were removed.
 */
export async function isCollectionsEnabled(_userId: string): Promise<boolean> {
  return true;
}

// Kept as a no-op for existing callers (preference updates in
// modules/users/actions.ts); there is no cache left to invalidate.
export function invalidateCollectionsEnabledCache(_userId: string): void {}
