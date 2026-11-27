'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ROUTES } from '@/lib/config/routes';
import { clientLogger } from '@/lib/utils/client-logger';

export default function KnowledgePageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const pathname = usePathname();
  const slug = pathname.startsWith('/k/') ? pathname.split('/')[2] : undefined;
  const threadHref = slug ? `/q/${slug}` : undefined;

  useEffect(() => {
    clientLogger.error('knowledge-page-error', error.message, error.digest);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <h2 className="text-lg font-semibold text-ink">Unable to load this knowledge page</h2>
      <p className="max-w-md text-sm text-ink-3">
        Something went wrong while loading this page. You can try again, return home, or open the discussion.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
        <Button variant="outline" asChild>
          <Link href={ROUTES.HOME}>Go home</Link>
        </Button>
        {threadHref ? (
          <Button variant="outline" asChild>
            <Link href={threadHref}>View discussion</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
