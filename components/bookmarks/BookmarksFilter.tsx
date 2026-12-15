'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Bookmark, Search, X, MessageSquare, Calendar } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import TimeAgo from '@/components/ui/TimeAgo';
import { ROUTES } from '@/lib/config/routes';
import { CollectionSaveButton } from '@/components/collections/CollectionSaveButton';

type Thread = { id: string; slug: string; name: string; description: string | null; messageCount: number; createdAt: Date | string };

export function BookmarksFilter({ bookmarks, filter: initialFilter = '', total }: { bookmarks: Thread[]; filter?: string; total?: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = React.useState(initialFilter);
  const pushedRef = React.useRef(initialFilter);
  const prevInitialRef = React.useRef(initialFilter);
  const queryRef = React.useRef(query);

  React.useEffect(() => {
    queryRef.current = query;
  }, [query]);

  // Sync from the URL when it changes externally (back/forward, clear link)
  // without clobbering keystrokes typed ahead of the debounced push.
  React.useEffect(() => {
    if (initialFilter === prevInitialRef.current) return;
    prevInitialRef.current = initialFilter;
    if (queryRef.current === pushedRef.current) {
      pushedRef.current = initialFilter;
      setQuery(initialFilter);
    }
  }, [initialFilter]);

  // Debounced URL push (?filter=) — server filters via the repository.
  React.useEffect(() => {
    if (query === pushedRef.current) return;
    const timer = setTimeout(() => {
      pushedRef.current = query;
      const params = new URLSearchParams();
      if (query.trim()) params.set('filter', query.trim());
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, pathname, router]);

  const clearQuery = () => setQuery('');

  if (bookmarks.length === 0 && !query && !initialFilter) {
    return (
      <Card className="p-8 md:p-12 text-center flex flex-col items-center border-dashed shadow-none">
        <div className="w-14 h-14 rounded-full bg-field flex items-center justify-center mb-4">
          <Bookmark size={22} className="text-ink-2" />
        </div>
        <p className="text-lg font-semibold text-ink">No bookmarks yet</p>
        <p className="text-sm text-ink-3 mt-1 max-w-sm">Bookmark threads to find them easily later.</p>
        <Button asChild variant="outline" size="sm" className="mt-4">
          <Link href="/dashboard/threads">Browse threads</Link>
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Filter bookmarks" placeholder="Filter bookmarks…" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8 h-8 text-sm" />
          {query && <button type="button" aria-label="Clear filter" onClick={clearQuery} className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink"><X size={14}/></button>}
        </div>
        <span className="text-xs text-ink-3">{bookmarks.length}{total !== undefined ? ` of ${total}` : ''}{query ? ` for “${query}”` : ''}</span>
      </div>
      {bookmarks.length === 0 ? (
        <div className="flex flex-col items-center py-10 text-center rounded-card border border-dashed border-line bg-surface">
          <div className="w-9 h-9 rounded-full bg-field flex items-center justify-center mb-2">
            <Search size={16} className="text-ink-2" />
          </div>
          <p className="text-sm font-medium text-ink">No matches for “{query}”</p>
          <p className="text-xs text-ink-3 mt-1">Try a different keyword</p>
          <Button variant="outline" size="sm" className="mt-3 h-7 text-xs rounded-full" onClick={clearQuery}>Clear filter</Button>
        </div>
      ) : (
        <div className="grid gap-4">
          {bookmarks.map((thread) => (
            <div key={thread.id} className="group flex items-center gap-3 rounded-card border border-line bg-surface p-4 hover:bg-hover shadow-card transition-colors">
              <Link href={ROUTES.THREAD(thread.slug)} className="flex-1 min-w-0">
                <h3 className="font-semibold text-ink group-hover:text-brand truncate">{thread.name}</h3>
                {thread.description && <p className="text-sm text-ink-3 mt-1 line-clamp-2">{thread.description}</p>}
                <div className="flex items-center gap-4 text-xs text-ink-3 mt-2">
                  <span className="flex items-center gap-1"><MessageSquare className="h-3 w-3" />{thread.messageCount}</span>
                  <span className="flex items-center gap-1"><Calendar className="h-3 w-3" /><TimeAgo date={thread.createdAt as unknown as Date} /></span>
                </div>
              </Link>
              <div className="shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <CollectionSaveButton threadId={thread.id} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
