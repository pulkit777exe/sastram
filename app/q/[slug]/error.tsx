'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ROUTES } from '@/lib/config/routes';
import { clientLogger } from '@/lib/utils/client-logger';

export default function ThreadPageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const pathname = usePathname();
  const slug = pathname.startsWith('/q/') ? pathname.split('/')[2] : undefined;
  const knowledgeHref = slug ? `/k/${slug}` : undefined;

  useEffect(() => {
    clientLogger.error('thread-page-error', error.message, error.digest);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <h2 className="text-lg font-semibold text-ink">Unable to load this discussion</h2>
      <p className="max-w-md text-sm text-ink-3">
        Something went wrong while loading this page. You can try again, return home, or open the knowledge page.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
        <Button variant="outline" asChild>
          <Link href={ROUTES.HOME}>Go home</Link>
        </Button>
        {knowledgeHref ? (
          <Button variant="outline" asChild>
            <Link href={knowledgeHref}>View knowledge page</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
