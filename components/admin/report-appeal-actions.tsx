'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { toasts } from '@/lib/utils/toast';
import { resolveReportAppealAction } from '@/modules/reports/actions';

export function ReportAppealActions({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function resolve(decision: 'APPROVED' | 'REJECTED') {
    setBusy(decision);
    setError(null);
    const res = await resolveReportAppealAction({ reportId, decision });
    setBusy(null);
    if (res?.error) {
      setError(res.error);
      return;
    }
    toasts.success(res?.data?.message ?? 'Appeal updated');
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => resolve('APPROVED')}>
          {busy === 'APPROVED' ? 'Approving...' : 'Approve & reopen'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => resolve('REJECTED')}>
          {busy === 'REJECTED' ? 'Rejecting...' : 'Reject appeal'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
