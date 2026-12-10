import { getSession } from '@/modules/auth';
import { prisma } from '@/lib/infrastructure/prisma';
import { redirect } from 'next/navigation';
import TimeAgo from '@/components/ui/TimeAgo';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { SerifHeading } from '@/components/layout/serif-heading';
import type { Metadata } from 'next';
import { findPendingAppealForUser } from '@/modules/appeals/repository';
import { BanAppealForm } from './ban-appeal-form';

export const metadata: Metadata = {
  title: 'Account Suspended - Sastram',
  description: 'Your account has been suspended.',
};

export default async function BannedPage() {
  const session = await getSession();
  if (!session) return null;
  const status = session.user.status;
  const isBanned = status === 'BANNED';

  if (status !== 'BANNED' && status !== 'SUSPENDED') {
    redirect('/dashboard');
  }

  const [ban, pendingAppeal] = await Promise.all([
    prisma.userBan.findFirst({
      where: { userId: session.user.id, isActive: true },
      orderBy: { createdAt: 'desc' },
      include: { issuer: { select: { name: true } } },
    }),
    findPendingAppealForUser(session.user.id),
  ]);

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <PublicNavbar
        user={{
          name: session.user.name,
          email: session.user.email,
          image: session.user.image,
        }}
      />
      <div className="flex-1 flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full bg-surface border border-line rounded-card p-8 shadow-linear-xl space-y-6 text-center">
          <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto text-red-500 text-3xl">
            Restricted
          </div>

          <div className="space-y-2">
            <SerifHeading as="h1" className="text-2xl font-bold text-foreground block">
              {isBanned ? 'Account Banned' : 'Account Suspended'}
            </SerifHeading>
            <p className="text-muted-foreground">
              Your account has been {isBanned ? 'permanently banned' : 'suspended'} from
              Sastram.
            </p>
          </div>

          {ban && (
            <div className="bg-muted/50 p-4 rounded-card text-left space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Reason:</span>
                <span className="font-medium">{ban.reason}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Date:</span>
                <TimeAgo date={ban.createdAt} />
              </div>
              {ban.expiresAt && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Expires:</span>
                  <TimeAgo date={ban.expiresAt} />
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Issued By:</span>
                <span>{ban.issuer?.name || 'System'}</span>
              </div>
            </div>
          )}

          <div className="pt-4 border-t border-line">
            <BanAppealForm hasPendingAppeal={pendingAppeal !== null} />
          </div>

          <div className="text-xs text-muted-foreground pt-4 border-t border-line">
            For non-sensitive technical project questions, you can open an issue in the{' '}
            <a
              href="https://github.com/pulkit777exe/sastram/issues"
              target="_blank"
              rel="noreferrer"
              className="text-brand hover:underline"
            >
              Sastram repository
            </a>{' '}
            as a secondary fallback. Account-access, abuse, emergency, legal, privacy, or
            sensitive-data concerns should not be sent through public issues. Use this page, in-app
            reporting where available, or operator-configured private contacts when available. Do
            not share passwords or sensitive personal data in public issues; no private contact
            should be invented.
          </div>
        </div>
      </div>
    </div>
  );
}
