'use client';

// Shared logic for the "Save to collection" dropdowns (CollectionSaveButton
// and BulkSaveButton): collections fetch w/ tab-level cache, outside-click /
// Escape dismissal, and create-and-return-new-collection.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getCollectionsCache, setCollectionsCache, invalidateCollectionsCache } from './collections-cache';

export interface CollectionOption {
  id: string;
  title: string;
}

export function useCollectionsDropdown() {
  const [open, setOpen] = useState(false);
  const [collections, setCollections] = useState<CollectionOption[]>([]);
  const [newTitleState, setNewTitleState] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const clearError = useCallback(() => setError(null), []);

  // Typing a new title is a retry of the create flow — drop the stale error.
  const setNewTitle = useCallback((value: string) => {
    setNewTitleState(value);
    setError(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    const cached = getCollectionsCache();
    if (cached) {
      setCollections(cached);
      setLoading(false);
    } else {
      setLoading(true);
      fetch('/api/collections?light=1')
        .then((r) => {
          if (!r.ok) {
            if (r.status === 401 || r.status === 403 || r.status === 429) {
              if (!cancelled) setCollections([]);
              throw new Error('auth');
            }
            throw new Error('Failed to load');
          }
          return r.json();
        })
        .then((j) => {
          if (cancelled) return;
          const data = (j.data ?? []) as CollectionOption[];
          setCollections(data);
          setCollectionsCache(data);
        })
        .catch((e) => {
          if (cancelled) return;
          // 401/403/429 keep the prior silent behaviour (no collections shown to
          // signed-out/rate-limited viewers); other failures surface inline.
          if (e instanceof Error && e.message === 'auth') return;
          setError('Failed to load collections');
        })
        .finally(() => {
          if (cancelled) return;
          setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Close on outside click / Escape
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /**
   * Create a collection from the inline title input.
   * Returns the created collection id, or null if creation failed
   * (the failure is exposed via `error` for the consumer to render inline).
   */
  async function createCollectionFromInput(): Promise<string | null> {
    const title = newTitleState.trim();
    if (!title) return null;
    setError(null);
    try {
      const res = await fetch('/api/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j?.error?.message || (res.status === 409 ? 'Already exists' : 'Create failed'));
        return null;
      }
      const j = await res.json();
      const id = j.data?.id as string | undefined;
      if (!id) return null;
      invalidateCollectionsCache();
      setNewTitleState('');
      return id;
    } catch {
      setError('Create failed');
      return null;
    }
  }

  return { open, setOpen, collections, loading, newTitle: newTitleState, setNewTitle, containerRef, createCollectionFromInput, error, clearError };
}
