'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ROUTES } from '@/lib/config/routes';
import { clientLogger } from '@/lib/utils/client-logger';

export default function InvitationAcceptError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const pathname = usePathname();
  const showSignIn = pathname !== ROUTES.LOGIN;

  useEffect(() => {
    clientLogger.error('invitation-accept-error', error.message, error.digest);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <h2 className="text-lg font-semibold text-ink">Invitation could not be loaded</h2>
      <p className="max-w-md text-sm text-ink-3">
        Something went wrong while loading this invitation. You can try again or return to your
        dashboard.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" onClick={reset}>
          Try again
        </Button>
        <Button variant="outline" asChild>
          <Link href={ROUTES.DASHBOARD}>Go to dashboard</Link>
        </Button>
        {showSignIn ? (
          <Button variant="outline" asChild>
            <Link href={ROUTES.LOGIN}>Sign in</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
