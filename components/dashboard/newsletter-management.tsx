'use client';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Mail, X } from 'lucide-react';
import { unsubscribeFromThread } from '@/modules/newsletter/actions';
import { toasts } from '@/lib/utils/toast';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { TimeAgo } from '@/components/ui/TimeAgo';
import { ROUTES } from '@/lib/config/routes';

interface NewsletterSubscription {
  id: string;
  threadId: string;
  thread: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
  };
  frequency: string;
  createdAt: Date;
}

interface NewsletterManagementProps {
  subscriptions: NewsletterSubscription[];
}

export function NewsletterManagement({ subscriptions }: NewsletterManagementProps) {
  const [pendingSubscriptions, setPendingSubscriptions] = useState<Set<string>>(new Set());
  const [unsubscribeErrors, setUnsubscribeErrors] = useState<Record<string, string>>({});
  const [, startTransition] = useTransition();

  async function handleUnsubscribe(threadId: string) {
    setPendingSubscriptions((prev) => new Set(prev).add(threadId));
    setUnsubscribeErrors((prev) => {
      if (!prev[threadId]) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });

    startTransition(async () => {
      const result = await unsubscribeFromThread({ threadId });
      setPendingSubscriptions((prev) => {
        const next = new Set(prev);
        next.delete(threadId);
        return next;
      });

      if (result?.error) {
        setUnsubscribeErrors((prev) => ({ ...prev, [threadId]: result.error as string }));
      } else {
        toasts.success('Unsubscribed successfully!');
      }
    });
  }

  if (subscriptions.length === 0) {
    return (
      <div className="rounded-card border border-line bg-surface p-6 shadow-card">
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-field mb-4">
            <Mail className="h-8 w-8 text-ink-3" />
          </div>
          <h3 className="text-lg font-semibold text-ink mb-2">
            No Newsletter Subscriptions
          </h3>
          <p className="text-sm text-ink-3 max-w-sm">
            You haven&apos;t subscribed to any thread newsletters yet. Subscribe to threads to
            receive digests.
          </p>
          <Button asChild className="mt-4">
            <Link href="/dashboard/threads">Browse Threads</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-card border border-line bg-surface p-6 shadow-card">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-control bg-brand/10 text-brand">
          <Mail className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-bold text-ink">Newsletter Subscriptions</h2>
          <p className="text-sm text-ink-3">
            Manage your thread newsletter subscriptions.
          </p>
        </div>
      </div>

      <div className="space-y-3">
        {subscriptions.map((subscription) => {
          const isPending = pendingSubscriptions.has(subscription.threadId);
          const unsubscribeError = unsubscribeErrors[subscription.threadId];
          const unsubscribeErrorId = `unsubscribe-error-${subscription.threadId}`;
          return (
            <Card key={subscription.id} className="border-line bg-field/50">
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="font-semibold text-ink">{subscription.thread.name}</h3>
                    </div>
                    {subscription.thread.description && (
                      <p className="text-sm text-ink-3 mb-2 line-clamp-2">
                        {subscription.thread.description}
                      </p>
                    )}
                    <div className="flex items-center gap-4 text-xs text-ink-3">
                      <Badge variant="live">
                        {subscription.frequency.charAt(0) + subscription.frequency.slice(1).toLowerCase()}
                      </Badge>
                      <span>
                        Subscribed <TimeAgo date={subscription.createdAt} />
                      </span>
                      <Link
                        href={ROUTES.THREAD(subscription.thread.slug)}
                        className="text-brand hover:text-brand underline"
                      >
                        View Thread
                      </Link>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => handleUnsubscribe(subscription.threadId)}
                    disabled={isPending}
                    aria-describedby={unsubscribeError ? unsubscribeErrorId : undefined}
                  >
                    {isPending ? (
                      'Unsubscribing...'
                    ) : (
                      <>
                        <X className="h-4 w-4 mr-1" />
                        Unsubscribe
                      </>
                    )}
                  </Button>
                </div>
                {unsubscribeError && (
                  <p id={unsubscribeErrorId} role="alert" className="mt-2 text-xs text-destructive">
                    {unsubscribeError}
                  </p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
