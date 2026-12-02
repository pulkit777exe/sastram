'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { toasts } from '@/lib/utils/toast';
import { createReportAppealAction } from '@/modules/reports/actions';

export function ReportAppealForm({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    if (reason.trim().length < 10) {
      toasts.error('Please provide at least 10 characters.');
      return;
    }
    setSubmitting(true);
    const result = await createReportAppealAction({ reportId, reason: reason.trim() });
    setSubmitting(false);
    if (result?.error) {
      toasts.error(result.error);
      return;
    }
    toasts.success(result?.data?.message ?? 'Appeal submitted.');
    setOpen(false);
    setReason('');
    router.refresh();
  }

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Appeal outcome
      </Button>
    );
  }

  return (
    <div className="space-y-2 rounded-control border border-line/60 p-3">
      <p className="text-xs text-ink-3">
        You can submit one appeal for this report outcome. Provide factual context for review. Moderator identities and private notes are not shared.
      </p>
      <Textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        placeholder="Explain why this report should be reviewed again..."
      />
      <div className="flex gap-2">
        <Button size="sm" onClick={submit} disabled={submitting}>
          {submitting ? 'Submitting...' : 'Submit appeal'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
