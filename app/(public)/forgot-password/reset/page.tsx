'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toasts } from '@/lib/utils/toast';
import { clientLogger } from '@/lib/utils/client-logger';
import { validatePassword } from '@/lib/utils/password-validation';
import { SerifHeading } from '@/components/layout/serif-heading';
import { Check, X } from 'lucide-react';

function getSessionItem(key: string): string {
  if (typeof window === 'undefined') {
    return '';
  }
  return window.sessionStorage.getItem(key) ?? '';
}

export default function ForgotPasswordResetPage() {
  const router = useRouter();
  const [email] = useState(() => getSessionItem('forgot_password_email'));
  const [otp] = useState(() => getSessionItem('forgot_password_otp'));
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!email || !otp) {
      router.replace('/forgot-password');
    }
  }, [email, otp, router]);

  const validation = useMemo(
    () => validatePassword(password, confirmPassword),
    [password, confirmPassword]
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!validation.valid) {
      setFormError('Please fix the password requirements below.');
      toasts.error('Please fix password validation issues.');
      return;
    }

    setFormError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch('/api/email-otp/reset-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp, password }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok || result?.error) {
        const message = result?.error?.message || result?.error || 'Password reset failed';
        if (/expired/i.test(String(message))) {
          setFormError('This code has expired. Request a new code and try again.');
          toasts.otpExpired();
        } else {
          setFormError('Could not reset your password. Please try again.');
          toasts.error('Failed to reset password.', String(message));
        }

        return;
      }

      window.sessionStorage.removeItem('forgot_password_email');
      window.sessionStorage.removeItem('forgot_password_otp');

      toasts.success('Password updated. Please sign in.');
      router.replace('/login');
    } catch (error) {
      clientLogger.error('ForgotPassword', 'Reset password failed', error);
      setFormError('Network error. Check your connection and try again.');
      toasts.networkError();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex flex-1 items-center justify-center py-16 px-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-card border border-line bg-surface p-8 space-y-5 shadow-card"
      >
        <div className="space-y-1">
          <SerifHeading as="h1" className="text-2xl tracking-tight block">
            Set New Password
          </SerifHeading>
          <p className="text-sm text-muted-foreground">
            Choose a strong password for {email || 'your account'}.
          </p>
        </div>

        {formError && (
          <p id="reset-password-error" role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <div className="space-y-2">
          <Label htmlFor="password">New Password</Label>
          <Input
            id="password"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (formError) setFormError(null);
            }}
            disabled={isSubmitting}
            required
            className="h-11 rounded-card"
            aria-describedby="password-rules"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirmPassword">Confirm Password</Label>
          <Input
            id="confirmPassword"
            type="password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              if (formError) setFormError(null);
            }}
            disabled={isSubmitting}
            required
            className="h-11 rounded-card"
            aria-describedby="password-rules"
          />
        </div>

        <div id="password-rules" className="rounded-card border border-line p-3 text-xs space-y-1 text-muted-foreground">
          {(
            [
              { ok: validation.minLength, label: 'Minimum 8 characters' },
              { ok: validation.includesNumber, label: 'At least one number' },
              { ok: validation.includesSpecial, label: 'At least one special character' },
              { ok: validation.matches, label: 'Passwords match' },
            ] as const
          ).map(({ ok, label }) => (
            <p key={label} className={`flex items-center gap-1.5 ${ok ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
              {ok ? (
                <Check size={12} aria-hidden="true" className="shrink-0" />
              ) : (
                <X size={12} aria-hidden="true" className="shrink-0" />
              )}
              <span className="sr-only">{ok ? 'Met: ' : 'Not met: '}</span>
              {label}
            </p>
          ))}
        </div>

        <Button
          type="submit"
          className="w-full h-11"
          disabled={isSubmitting || !validation.valid}
        >
          {isSubmitting ? 'Updating...' : 'Update Password'}
        </Button>
      </form>
    </main>
  );
}
