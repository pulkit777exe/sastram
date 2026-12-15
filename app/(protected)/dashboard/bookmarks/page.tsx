import { getUserBookmarks } from '@/modules/bookmarks/repository';
import { getSession } from '@/modules/auth';
import { redirect } from 'next/navigation';
import { Bookmark } from 'lucide-react';
import { BookmarksFilter } from '@/components/bookmarks/BookmarksFilter';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Bookmarks - Sastram',
  description: 'Your saved and bookmarked threads.',
};

const BOOKMARKS_PAGE_SIZE = 50;

export default async function BookmarksPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const session = await getSession();
  if (!session) {
    redirect('/login');
  }

  const filter = (await searchParams).filter?.trim() ?? '';

  // Server-side filter (?filter=) via the repository; the page already
  // holds the session, so it reads owner-scoped data directly instead of
  // routing through the unfiltered getBookmarkedThreads action envelope.
  const { bookmarks, total, hasMore } = await getUserBookmarks(
    session.user.id,
    BOOKMARKS_PAGE_SIZE,
    0,
    session.user.id,
    session.user.role,
    filter || undefined
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Bookmark className="h-6 w-6 text-ink" />
        <h1 className="font-serif-heading text-2xl text-ink">Bookmarks</h1>
        <span className="text-ink-3">
          ({bookmarks.length}{total > bookmarks.length ? ` of ${total}` : ''})
        </span>
        {hasMore && <span className="text-xs text-ink-3">— showing first {BOOKMARKS_PAGE_SIZE}</span>}
      </div>

      <BookmarksFilter
        bookmarks={bookmarks as unknown as { id: string; slug: string; name: string; description: string | null; messageCount: number; createdAt: Date }[]}
        filter={filter}
        total={total}
      />
      {hasMore && (
        <p className="text-xs text-ink-3 text-center">Pagination: showing {bookmarks.length} of {total} — use offset/limit to load more (hasMore=true)</p>
      )}
    </div>
  );
}
