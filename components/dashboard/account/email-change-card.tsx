'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { changeEmailAction } from '@/modules/users/account-actions';

export function EmailChangeCard({ currentEmail }: { currentEmail: string }) {
  const [newEmail, setNewEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const newEmailError = fieldErrors.newEmail?.[0];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newEmail) return;
    setFieldErrors({});
    setFormError(null);
    setSaving(true);
    try {
      const result = await changeEmailAction({ newEmail });
      if (result.error) {
        const { _root, ...fieldLevel } = result.fieldErrors ?? {};
        setFieldErrors(fieldLevel);
        setFormError(_root?.[0] ?? (Object.keys(fieldLevel).length === 0 ? result.error : null));
        return;
      }
      toast.success('Verification email sent to your new address');
      setNewEmail('');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Email address</CardTitle>
        <CardDescription>
          Current email: <span className="font-medium">{currentEmail}</span>. Changing your email
          requires verification from the new address.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {formError && (
            <p id="email-form-error" role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="new-email">New email</Label>
            <Input
              id="new-email"
              type="email"
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                if (newEmailError) setFieldErrors({});
              }}
              placeholder="you@example.com"
              autoComplete="email"
              aria-invalid={!!newEmailError}
              aria-describedby={newEmailError ? 'new-email-error' : undefined}
            />
            {newEmailError && (
              <p id="new-email-error" role="alert" className="text-xs text-destructive">
                {newEmailError}
              </p>
            )}
          </div>
          <Button type="submit" disabled={saving || !newEmail}>
            {saving ? 'Sending verification…' : 'Send verification email'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
