'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toasts } from '@/lib/utils/toast';
import { clientLogger } from '@/lib/utils/client-logger';
import { SerifHeading } from '@/components/layout/serif-heading';

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    if (!email.trim()) {
      setEmailError('Enter your email address.');
      return;
    }
    setEmailError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch('/api/forget-password/email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok || result?.error) {
        setFormError('Could not send the reset code. Check your email address and try again.');
        toasts.serverError();
        return;
      }

      toasts.sent();
      router.push(`/forgot-password/verify?email=${encodeURIComponent(email)}`);
    } catch (error) {
      clientLogger.error('ForgotPassword', 'Request OTP failed', error);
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
            Forgot Password
          </SerifHeading>
          <p className="text-sm text-muted-foreground">
            Enter your email and we&apos;ll send a 6-digit reset code.
          </p>
        </div>

        {formError && (
          <p id="forgot-password-error" role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (emailError) setEmailError(null);
            }}
            disabled={isSubmitting}
            placeholder="name@example.com"
            className="h-11 rounded-card"
            aria-invalid={!!emailError}
            aria-describedby={emailError ? 'forgot-email-error' : undefined}
          />
          {emailError && (
            <p id="forgot-email-error" role="alert" className="text-xs text-destructive">
              {emailError}
            </p>
          )}
        </div>

        <Button
          type="submit"
          className="w-full h-11"
          disabled={isSubmitting || !email}
        >
          {isSubmitting ? 'Sending...' : 'Send Reset Code'}
        </Button>
      </form>
    </main>
  );
}
