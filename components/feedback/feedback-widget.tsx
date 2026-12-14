'use client';

import { useState } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { toasts } from '@/lib/utils/toast';
import { submitFeedback } from '@/modules/feedback/actions';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<'BUG' | 'SUGGESTION' | 'OTHER'>('BUG');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const messageError = fieldErrors.message?.[0];
  const typeError = fieldErrors.type?.[0];

  const handleSubmit = async () => {
    setFieldErrors({});
    setFormError(null);
    if (message.trim().length < 10) {
      setFieldErrors({ message: ['Please provide at least 10 characters.'] });
      return;
    }

    setSubmitting(true);
    try {
      const result = await submitFeedback({
        type,
        message: message.trim(),
        route: window.location.pathname,
      });

      if (result?.ok) {
        toasts.success('Feedback submitted! Thank you.');
        setMessage('');
        setOpen(false);
      } else {
        const { _root, ...fieldLevel } = result?.fieldErrors ?? {};
        setFieldErrors(fieldLevel);
        setFormError(
          _root?.[0] ?? (Object.keys(fieldLevel).length === 0 ? result?.error || 'Failed to submit feedback.' : null)
        );
      }
    } catch {
      setFormError('Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          setFieldErrors({});
          setFormError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button"
          className="fixed bottom-4 right-4 z-40 rounded-full shadow-lg h-10 px-4"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span className="hidden sm:inline">Feedback</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send Feedback</DialogTitle>
          <DialogDescription>
            Report a bug or suggest a feature. Your input helps shape Sastram.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {formError && (
            <p id="feedback-form-error" role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="feedback-type">Type</Label>
            <Select
              value={type}
              onValueChange={(v) => {
                setType(v as typeof type);
                if (typeError) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.type;
                    return next;
                  });
                }
              }}
            >
              <SelectTrigger
                id="feedback-type"
                aria-invalid={!!typeError}
                aria-describedby={typeError ? 'feedback-type-error' : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="BUG">Bug Report</SelectItem>
                <SelectItem value="SUGGESTION">Suggestion</SelectItem>
                <SelectItem value="OTHER">Other</SelectItem>
              </SelectContent>
            </Select>
            {typeError && (
              <p id="feedback-type-error" role="alert" className="text-xs text-destructive">
                {typeError}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="feedback-message">Details</Label>
            <Textarea
              id="feedback-message"
              placeholder="Describe the bug or suggestion in detail…"
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (messageError) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.message;
                    return next;
                  });
                }
              }}
              className="min-h-32 resize-none"
              aria-invalid={!!messageError}
              aria-describedby={
                ['feedback-message-hint', messageError ? 'feedback-message-error' : null].filter(Boolean).join(' ')
              }
            />
            <p id="feedback-message-hint" className="text-xs text-muted-foreground">
              {message.length < 10 ? `${10 - message.length} more characters needed` : `${message.length}/2000`}
            </p>
            {messageError && (
              <p id="feedback-message-error" role="alert" className="text-xs text-destructive">
                {messageError}
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="button"
            onClick={handleSubmit}
            disabled={submitting || message.trim().length < 10}
          >
            {submitting ? 'Sending…' : 'Submit'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
