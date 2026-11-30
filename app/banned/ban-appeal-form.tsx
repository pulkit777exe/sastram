'use client';

import { useState, useTransition } from 'react';
import { submitAppeal } from '@/modules/appeals/actions';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

type FormStatus =
  | { type: 'idle' }
  | { type: 'success' }
  | { type: 'error'; message: string };

interface BanAppealFormProps {
  hasPendingAppeal: boolean;
}

const MIN_REASON_LENGTH = 10;

export function BanAppealForm({ hasPendingAppeal }: BanAppealFormProps) {
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState<FormStatus>(
    hasPendingAppeal ? { type: 'success' } : { type: 'idle' }
  );
  const [isPending, startTransition] = useTransition();

  const reasonTrimmed = reason.trim();
  const reasonTooShort = reasonTrimmed.length > 0 && reasonTrimmed.length < MIN_REASON_LENGTH;

  if (status.type === 'success') {
    return (
      <div
        className="rounded-card border border-green-500/30 bg-green-500/10 p-4 text-left text-sm"
        role="status"
        aria-live="polite"
      >
        <p className="font-medium text-green-700 dark:text-green-400">Appeal submitted</p>
        <p className="mt-1 text-muted-foreground">
          Your appeal is pending review. Moderators will evaluate it and you&apos;ll be notified of
          the decision. Submitting an appeal does not guarantee reinstatement.
        </p>
      </div>
    );
  }

  return (
    <form
      className="space-y-4 text-left"
      onSubmit={(e) => {
        e.preventDefault();
        const value = reason.trim();
        if (value.length < MIN_REASON_LENGTH) {
          setStatus({
            type: 'error',
            message: `Please provide at least ${MIN_REASON_LENGTH} characters so moderators can understand your appeal.`,
          });
          return;
        }

        setStatus({ type: 'idle' });
        startTransition(async () => {
          const result = await submitAppeal({ reason: value });
          if (!result.ok) {
            setStatus({
              type: 'error',
              message: result.error ?? 'Unable to submit appeal. Please try again.',
            });
            return;
          }
          setStatus({ type: 'success' });
          setReason('');
        });
      }}
    >
      <div className="space-y-2">
        <p className="text-sm font-medium text-foreground">Appeal this decision</p>
        <p className="text-xs text-muted-foreground">
          Appeals are reviewed by moderators. This is not a guaranteed reversal and review timing may vary. Include
          what happened, why you believe the decision should be reconsidered, and any context that helps review your
          case.
        </p>
        <p className="text-xs text-muted-foreground">
          Do not include passwords, payment details, or unnecessary sensitive personal information. Share only context
          relevant to the moderation decision.
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="ban-appeal-reason" className="text-sm font-medium text-foreground">
          Appeal reason
        </label>
        <Textarea
          id="ban-appeal-reason"
          name="reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Explain what happened and why this decision should be reviewed..."
          minLength={MIN_REASON_LENGTH}
          required
          rows={5}
          aria-describedby="ban-appeal-reason-help ban-appeal-status"
          disabled={isPending}
        />
        <p id="ban-appeal-reason-help" className="text-xs text-muted-foreground">
          Minimum {MIN_REASON_LENGTH} characters.
        </p>
      </div>

      <div id="ban-appeal-status" aria-live="polite" className="min-h-5 text-sm">
        {status.type === 'error' ? (
          <p className="text-destructive" role="alert">
            {status.message}
          </p>
        ) : reasonTooShort ? (
          <p className="text-muted-foreground">
            {MIN_REASON_LENGTH - reasonTrimmed.length} more characters required.
          </p>
        ) : null}
      </div>

      <Button type="submit" disabled={isPending} className="w-full">
        {isPending ? 'Submitting appeal...' : 'Submit appeal'}
      </Button>
    </form>
  );
}
