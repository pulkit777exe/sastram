'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { changePasswordAction } from '@/modules/users/account-actions';

export function PasswordResetCard() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const currentPasswordError = fieldErrors.currentPassword?.[0];
  const newPasswordError = fieldErrors.newPassword?.[0];
  const confirmError = fieldErrors.confirm?.[0];

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);
    if (newPassword !== confirm) {
      setFieldErrors({ confirm: ['New passwords do not match'] });
      return;
    }
    if (newPassword.length < 8) {
      setFieldErrors({ newPassword: ['Password must be at least 8 characters'] });
      return;
    }
    setSaving(true);
    try {
      const result = await changePasswordAction({ currentPassword, newPassword });
      if (result.error) {
        const { _root, ...fieldLevel } = result.fieldErrors ?? {};
        setFieldErrors(fieldLevel);
        setFormError(_root?.[0] ?? (Object.keys(fieldLevel).length === 0 ? result.error : null));
        return;
      }
      toast.success('Password updated');
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Change the password used to sign in with email.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {formError && (
            <p id="password-form-error" role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="current-password">Current password</Label>
            <Input
              id="current-password"
              type="password"
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.target.value);
                if (currentPasswordError) clearFieldError('currentPassword');
              }}
              autoComplete="current-password"
              aria-invalid={!!currentPasswordError}
              aria-describedby={currentPasswordError ? 'current-password-error' : undefined}
            />
            {currentPasswordError && (
              <p id="current-password-error" role="alert" className="text-xs text-destructive">
                {currentPasswordError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-password">New password</Label>
            <Input
              id="new-password"
              type="password"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (newPasswordError) clearFieldError('newPassword');
              }}
              autoComplete="new-password"
              aria-invalid={!!newPasswordError}
              aria-describedby={newPasswordError ? 'new-password-error' : undefined}
            />
            {newPasswordError && (
              <p id="new-password-error" role="alert" className="text-xs text-destructive">
                {newPasswordError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm-password">Confirm new password</Label>
            <Input
              id="confirm-password"
              type="password"
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
                if (confirmError) clearFieldError('confirm');
              }}
              autoComplete="new-password"
              aria-invalid={!!confirmError}
              aria-describedby={confirmError ? 'confirm-password-error' : undefined}
            />
            {confirmError && (
              <p id="confirm-password-error" role="alert" className="text-xs text-destructive">
                {confirmError}
              </p>
            )}
          </div>
          <Button type="submit" disabled={saving}>
            {saving ? 'Updating…' : 'Update password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
