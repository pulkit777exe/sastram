'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toasts } from '@/lib/utils/toast';
import { createReportAppealAction } from '@/modules/reports/actions';

export function ReportAppealForm({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reasonId = 'report-appeal-reason';
  const reasonHintId = 'report-appeal-reason-hint';
  const reasonErrorId = 'report-appeal-reason-error';
  const trimmedReason = reason.trim();
  const isTooShort = trimmedReason.length < 10;
  const describedBy = error ? `${reasonHintId} ${reasonErrorId}` : reasonHintId;

  async function submit() {
    if (isTooShort) {
      setError('Please provide at least 10 characters.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await createReportAppealAction({ reportId, reason: trimmedReason });
    setSubmitting(false);
    if (result?.error) {
      setError(result.error);
      return;
    }
    toasts.success(result?.data?.message ?? 'Appeal submitted.');
    setOpen(false);
    setReason('');
    setError(null);
    router.refresh();
  }

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => { setOpen(true); setError(null); }}>
        Appeal outcome
      </Button>
    );
  }

  return (
    <div className="space-y-2 rounded-control border border-line/60 p-3">
      <p className="text-xs text-ink-3">
        You can submit one appeal for this report outcome. Provide factual context for review. Moderator identities and private notes are not shared.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={reasonId} className="text-xs">Appeal reason</Label>
        <Textarea
          id={reasonId}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (error) setError(null);
          }}
          rows={3}
          placeholder="Explain why this report should be reviewed again..."
          aria-invalid={!!error}
          aria-describedby={describedBy}
        />
        <p id={reasonHintId} className="text-xs text-ink-3">
          At least 10 characters ({trimmedReason.length}/10 minimum).
        </p>
        {error && (
          <p id={reasonErrorId} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={submit} disabled={submitting}>
          {submitting ? 'Submitting...' : 'Submit appeal'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { setOpen(false); setError(null); }} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
