'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { GithubIcon } from '@/public/icons/github';
import { ChromeIcon } from '@/public/icons/google';
import { unlinkAccountAction } from '@/modules/users/account-actions';

interface LinkedAccount {
  provider: string;
  linkedAt: Date;
  displayName?: string | null;
}

const PROVIDERS = [
  { id: 'google', label: 'Google', icon: ChromeIcon },
  { id: 'github', label: 'GitHub', icon: GithubIcon },
] as const;

export function ConnectedAccountsCard({ linked }: { linked: LinkedAccount[] }) {
  const [unlinking, setUnlinking] = useState<string | null>(null);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const linkedSet = new Set(linked.map((l) => l.provider));

  async function handleUnlink(provider: string) {
    setUnlinking(provider);
    setUnlinkError(null);
    try {
      const result = await unlinkAccountAction({ provider });
      if (result.error) {
        setUnlinkError(result.fieldErrors?.provider?.[0] ?? result.fieldErrors?._root?.[0] ?? result.error);
        return;
      }
      toast.success(`Unlinked ${provider}`);
    } finally {
      setUnlinking(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connected accounts</CardTitle>
        <CardDescription>
          Social accounts are automatically linked when you sign in with the same email.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {unlinkError && (
          <p id="unlink-account-error" role="alert" className="text-sm text-destructive">
            {unlinkError}
          </p>
        )}
        {PROVIDERS.map((provider) => {
          const Icon = provider.icon;
          const account = linked.find((l) => l.provider === provider.id);
          const isLinked = !!account;
          return (
            <div
              key={provider.id}
              className="flex items-center justify-between rounded-control border border-line p-3"
            >
              <div className="flex items-center gap-3">
                <Icon className="h-5 w-5" />
                <div>
                  <p className="text-sm font-medium">{provider.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {isLinked ? (account.displayName ?? 'Connected') : 'Not connected'}
                  </p>
                </div>
              </div>
              {isLinked && (
                <Button variant="outline" size="sm"
                  disabled={unlinking === provider.id || linkedSet.size <= 1}
                  onClick={() => handleUnlink(provider.id)}
                >
                  {unlinking === provider.id ? 'Unlinking…' : 'Unlink'}
                </Button>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
