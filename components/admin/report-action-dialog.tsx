'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { resolveReport } from '@/modules/reports/actions';
import { toasts } from '@/lib/utils/toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';

export const REPORT_ACTION_OPTIONS = [
  { value: 'DISMISS', label: 'Dismiss' },
  { value: 'REMOVE_MESSAGE', label: 'Remove Message' },
  { value: 'WARN_USER', label: 'Warn User' },
  { value: 'SUSPEND_USER', label: 'Suspend User' },
  { value: 'BAN_USER', label: 'Ban User' },
] as const;

export type ReportAction = (typeof REPORT_ACTION_OPTIONS)[number]['value'];

const REPORTER_OUTCOME_OPTIONS = [
  { value: 'NO_VIOLATION', label: 'No violation found' },
  { value: 'ACTION_TAKEN', label: 'Action taken' },
  { value: 'INSUFFICIENT_EVIDENCE', label: 'Insufficient evidence' },
  { value: 'WRONG_CHANNEL', label: 'Wrong channel' },
  { value: 'ALREADY_RESOLVED', label: 'Already resolved' },
] as const;

type ReporterOutcomeCategory = (typeof REPORTER_OUTCOME_OPTIONS)[number]['value'];

function defaultOutcomeForAction(action: ReportAction | null): ReporterOutcomeCategory {
  return action === 'DISMISS' ? 'NO_VIOLATION' : 'ACTION_TAKEN';
}

const DURATION_OPTIONS = [
  { value: '1h', label: '1 hour' },
  { value: '6h', label: '6 hours' },
  { value: '24h', label: '24 hours' },
  { value: '3d', label: '3 days' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
] as const;

function getDialogTitle(action: ReportAction | null): string {
  if (action === 'DISMISS') return 'Dismiss Report';
  return 'Resolve Report';
}

function getDialogDescription(action: ReportAction | null): string {
  if (action === 'DISMISS') {
    return 'Dismiss this report. No action will be taken against the reported user.';
  }
  if (action === 'REMOVE_MESSAGE') {
    return 'Remove the reported message. This action does not notify the reported user.';
  }
  if (action === 'WARN_USER' || action === 'SUSPEND_USER' || action === 'BAN_USER') {
    return 'Take action on this report. The reported user will be notified.';
  }
  return 'Select an action to resolve this report.';
}

function getSubmitVariant(action: ReportAction | null): 'destructive' | 'outline' | 'default' {
  if (action === 'BAN_USER') return 'destructive';
  if (action === 'DISMISS') return 'outline';
  return 'default';
}

function getSubmitClass(action: ReportAction | null): string {
  if (action === 'REMOVE_MESSAGE') return 'bg-amber-600 hover:bg-amber-500 text-white';
  if (action === 'DISMISS') return 'bg-muted hover:bg-muted/80 text-foreground';
  if (action && action !== 'BAN_USER') return 'bg-green-600 hover:bg-green-500 text-white';
  return '';
}

interface ReportActionDialogProps {
  reportId: string;
  action: ReportAction | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onResolved?: () => void;
}

/**
 * One confirmation flow for every moderation surface. The dialog owns the
 * mutation so the queue and the report cards cannot drift apart.
 */
export function ReportActionDialog({
  reportId,
  action,
  open,
  onOpenChange,
  onResolved,
}: ReportActionDialogProps) {
  const router = useRouter();
  const [selectedAction, setSelectedAction] = useState<ReportAction | null>(action);
  const [note, setNote] = useState('');
  const [notifyReporter, setNotifyReporter] = useState(true);
  const [duration, setDuration] = useState<string>('24h');
  const [reporterOutcomeCategory, setReporterOutcomeCategory] = useState<ReporterOutcomeCategory>(defaultOutcomeForAction(action));
  const [submitting, setSubmitting] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const noteErrorId = 'moderator-note-error';
  const noteHintId = 'moderator-note-hint';
  const noteDescribedBy = [
    selectedAction !== 'DISMISS' ? noteHintId : null,
    noteError ? noteErrorId : null,
  ].filter(Boolean).join(' ') || undefined;

  useEffect(() => {
    if (!open) return;
    setSelectedAction(action);
    setNote('');
    setDuration('24h');
    setNotifyReporter(true);
    setReporterOutcomeCategory(defaultOutcomeForAction(action));
    setNoteError(null);
  }, [action, open]);

  async function handleSubmit() {
    if (!selectedAction) return;

    if (selectedAction !== 'DISMISS' && note.trim().length < 10) {
      setNoteError('Please provide a resolution note (at least 10 characters).');
      return;
    }

    setSubmitting(true);
    setNoteError(null);
    try {
      const result = await resolveReport({
        reportId,
        action: selectedAction,
        note: note.trim(),
        notifyReporter,
        duration: selectedAction === 'SUSPEND_USER' ? duration : undefined,
        reporterOutcomeCategory,
      });

      if (result?.error) {
        setNoteError(result.error);
        return;
      }

      toasts.success(result?.data?.message ?? 'Report resolved');
      onResolved?.();
      onOpenChange(false);
      router.refresh();
    } catch {
      setNoteError('Failed to submit. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{getDialogTitle(selectedAction)}</DialogTitle>
          <DialogDescription>{getDialogDescription(selectedAction)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Reported user action</Label>
            <Select
              value={selectedAction ?? undefined}
              onValueChange={(value) => {
                const next = value as ReportAction;
                setSelectedAction(next);
                setReporterOutcomeCategory(defaultOutcomeForAction(next));
                if (next === 'DISMISS') setNoteError(null);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Select action" />
              </SelectTrigger>
              <SelectContent>
                {REPORT_ACTION_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedAction === 'SUSPEND_USER' && (
            <div className="space-y-2">
              <Label>Duration</Label>
              <Select value={duration} onValueChange={setDuration}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DURATION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="moderator-note">
              Moderator note{selectedAction !== 'DISMISS' ? ' (required, min 10 characters)' : ' (optional)'}
            </Label>
            <Textarea
              id="moderator-note"
              placeholder="Provide a reason for this action..."
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                if (noteError) setNoteError(null);
              }}
              rows={3}
              aria-invalid={!!noteError}
              aria-describedby={noteDescribedBy}
            />
            {selectedAction !== 'DISMISS' && (
              <p id={noteHintId} className="text-xs text-muted-foreground">A short reason helps keep moderation decisions clear and auditable.</p>
            )}
            {noteError && (
              <p id={noteErrorId} role="alert" className="text-xs text-destructive">
                {noteError}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label>Reporter-facing outcome</Label>
            <Select
              value={reporterOutcomeCategory}
              onValueChange={(value) => setReporterOutcomeCategory(value as ReporterOutcomeCategory)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REPORTER_OUTCOME_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Templated label shown to the reporter. Moderator identity and private notes are never exposed.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="notify-reporter"
              checked={notifyReporter}
              onCheckedChange={(checked) => setNotifyReporter(checked === true)}
            />
            <Label htmlFor="notify-reporter" className="text-sm font-normal">
              Notify the reporter of this action
            </Label>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || !selectedAction}
            variant={getSubmitVariant(selectedAction)}
            className={getSubmitClass(selectedAction)}
          >
            {submitting ? 'Submitting...' : 'Submit'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
