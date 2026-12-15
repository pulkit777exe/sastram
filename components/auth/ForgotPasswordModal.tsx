'use client';

import { FormEvent, useEffect, useRef, useState, useTransition } from 'react';

const NON_DIGIT_PATTERN = /[^0-9]/g;
const OTP_LENGTH = 6;
const RESEND_COUNTDOWN_SECONDS = 60;
const COUNTDOWN_INTERVAL_MS = 1000;
import { useRouter } from 'next/navigation';
import { clientLogger } from '@/lib/utils/client-logger';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { toasts } from '@/lib/utils/toast';
import { validatePassword } from '@/lib/utils/password-validation';
import { Check, X } from 'lucide-react';

interface ForgotPasswordModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialEmail?: string;
}

function ForgotPasswordEmailForm({
  initialEmail,
  onSuccess,
  onEmailChange,
  isSubmitting,
  setIsSubmitting,
}: {
  initialEmail: string;
  onSuccess: () => void;
  onEmailChange: (email: string) => void;
  isSubmitting: boolean;
  setIsSubmitting: (v: boolean) => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!email.trim()) {
      setFormError('Enter your email address below.');
      return;
    }
    setFormError(null);
    onEmailChange(email);
    setIsSubmitting(true);

    try {
      const response = await fetch('/api/forget-password/email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      let result;
      try {
        result = await response.json();
      } catch {
        result = {};
      }

      if (!response.ok || result?.error) {
        setFormError('Could not send the reset code. Check your email address and try again.');
        toasts.serverError();
        return;
      }

      toasts.sent();
      onSuccess();
    } catch (error) {
      clientLogger.error('ForgotPassword', 'Request OTP failed', error);
      setFormError('Network error. Check your connection and try again.');
      toasts.networkError();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>Forgot Password</DialogTitle>
        <DialogDescription>
          Enter your email and we will send a 6-digit reset code.
        </DialogDescription>
      </DialogHeader>

      <div className="py-4">
        {formError && (
          <p id="forgot-modal-email-error" role="alert" className="text-sm text-destructive mb-3">
            {formError}
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor="reset-email">Email</Label>
          <Input
            id="reset-email"
            type="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (formError) setFormError(null);
            }}
            disabled={isSubmitting}
            placeholder="name@example.com"
            aria-invalid={!!formError}
            aria-describedby={formError ? 'forgot-modal-email-error' : undefined}
          />
        </div>
      </div>

      <DialogFooter>
        <Button type="submit" disabled={isSubmitting || !email}>
          {isSubmitting ? 'Sending...' : 'Send Reset Code'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ForgotPasswordOtpForm({
  email,
  onBack,
  onSuccess,
  onClose: _onClose,
}: {
  email: string;
  onBack: () => void;
  onSuccess: () => void;
  onClose: () => void;
}) {
  const [otp, setOtp] = useState(Array(OTP_LENGTH).fill(''));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(RESEND_COUNTDOWN_SECONDS);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const verifyingRef = useRef(false);
  const [, startTransition] = useTransition();

  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (countdown <= 0) {
      return;
    }

    const timer = window.setTimeout(() => {
      startTransition(() => {
        setCountdown((value) => value - 1);
      });
    }, COUNTDOWN_INTERVAL_MS);

    return () => window.clearTimeout(timer);
  }, [countdown, startTransition]);

  const verifyOtp = async (code: string) => {
    if (!email || code.length !== OTP_LENGTH || verifyingRef.current) {
      return;
    }

    verifyingRef.current = true;
    setIsSubmitting(true);
    setFormError(null);

    try {
      const response = await fetch('/api/email-otp/check-verification-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp: code, type: 'forget-password' }),
      });

      let result: { error?: { message?: string } | string } = {};
      try {
        result = (await response.json()) as { error?: { message?: string } | string };
      } catch {
        result = {};
      }

      if (!response.ok || result?.error) {
        const errorMessage =
          typeof result?.error === 'string'
            ? result.error
            : result?.error?.message || 'Invalid verification code';

        setFormError(/expired/i.test(errorMessage) ? 'This code has expired. Request a new code.' : 'Invalid verification code. Check the 6-digit code and try again.');
        if (/expired/i.test(errorMessage)) {
          toasts.otpExpired();
        } else {
          toasts.invalidOtp();
        }

        return;
      }

      window.sessionStorage.setItem('forgot_password_email', email);
      window.sessionStorage.setItem('forgot_password_otp', code);
      onSuccess();
    } catch (error) {
      clientLogger.error('ForgotPassword', 'Verify OTP failed', error);
      setFormError('Network error. Check your connection and try again.');
      toasts.networkError();
    } finally {
      verifyingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleOtpChange = (index: number, rawValue: string) => {
    if (formError) setFormError(null);
    const value = rawValue.replace(NON_DIGIT_PATTERN, '');

    if (value.length > 1) {
      const pastedValues = value.slice(0, OTP_LENGTH).split('');
      const nextOtp = [...otp];

      pastedValues.forEach((char, charIndex) => {
        if (index + charIndex < OTP_LENGTH) {
          nextOtp[index + charIndex] = char;
        }
      });

      setOtp(nextOtp);
      inputRefs.current[Math.min(OTP_LENGTH - 1, index + pastedValues.length)]?.focus();

      if (nextOtp.join('').length === OTP_LENGTH) {
        void verifyOtp(nextOtp.join(''));
      }

      return;
    }

    const nextOtp = [...otp];
    nextOtp[index] = value;
    setOtp(nextOtp);

    if (value && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }

    if (nextOtp.join('').length === OTP_LENGTH) {
      void verifyOtp(nextOtp.join(''));
    }
  };

  const handleResend = async () => {
    if (!email || countdown > 0) {
      return;
    }

    setIsSubmitting(true);
    setFormError(null);

    try {
      const response = await fetch('/api/forget-password/email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      let result: { error?: unknown } = {};
      try {
        result = await response.json();
      } catch {
        result = {};
      }

      if (!response.ok || result?.error) {
        setFormError('Could not resend the reset code. Please try again.');
        toasts.serverError();
        setIsSubmitting(false);
        return;
      }

      setOtp(Array(OTP_LENGTH).fill(''));
      inputRefs.current[0]?.focus();
      setCountdown(RESEND_COUNTDOWN_SECONDS);
      toasts.sent();
      setIsSubmitting(false);
    } catch (error) {
      clientLogger.error('ForgotPassword', 'Resend OTP failed', error);
      setFormError('Network error. Check your connection and try again.');
      toasts.networkError();
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Verify Reset Code</DialogTitle>
        <DialogDescription>
          Enter the 6-digit code sent to {email}.
        </DialogDescription>
      </DialogHeader>

      <div className="py-4 space-y-4">
        <div className="flex justify-center gap-2">
          {otp.map((digit, index) => (
            <Input
              key={index}
              ref={(input) => {
                inputRefs.current[index] = input;
              }}
              type="text"
              inputMode="numeric"
              maxLength={1}
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              aria-label={`Digit ${index + 1} of verification code`}
              aria-invalid={!!formError}
              aria-describedby={formError ? 'forgot-modal-otp-error' : undefined}
              className="w-10 text-center"
              value={digit}
              disabled={isSubmitting}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text').replace(NON_DIGIT_PATTERN, '');
                if (pasted.length <= 1) return;
                event.preventDefault();
                const nextOtp = [...otp];
                pasted.slice(0, OTP_LENGTH).split('').forEach((char, i) => {
                  if (index + i < OTP_LENGTH) nextOtp[index + i] = char;
                });
                setOtp(nextOtp);
                inputRefs.current[Math.min(OTP_LENGTH - 1, index + pasted.length)]?.focus();
                if (nextOtp.every((d) => d) && nextOtp.join('').length === OTP_LENGTH) {
                  void verifyOtp(nextOtp.join(''));
                }
              }}
              onChange={(event) => handleOtpChange(index, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Backspace' && !otp[index] && index > 0) {
                  inputRefs.current[index - 1]?.focus();
                }
              }}
            />
          ))}
        </div>

        {formError && (
          <p id="forgot-modal-otp-error" role="alert" className="text-sm text-destructive text-center">
            {formError}
          </p>
        )}

        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onBack}
            disabled={isSubmitting}
            className="flex-1"
          >
            Back
          </Button>
          <Button
            type="button"
            onClick={() => void verifyOtp(otp.join(''))}
            disabled={isSubmitting || otp.join('').length !== OTP_LENGTH}
            className="flex-1"
          >
            {isSubmitting ? 'Verifying...' : 'Verify Code'}
          </Button>
        </div>

        <Button
          type="button"
          variant="link"
          onClick={handleResend}
          disabled={isSubmitting || countdown > 0}
          className="w-full"
        >
          {countdown > 0 ? `Resend in ${countdown}s` : 'Resend Code'}
        </Button>
      </div>
    </>
  );
}

function ForgotPasswordResetForm({
  email,
  onBack,
  onClose,
}: {
  email: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const validation = validatePassword(password, confirmPassword);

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
      const storedOtp = window.sessionStorage.getItem('forgot_password_otp') ?? '';
      const response = await fetch('/api/email-otp/reset-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp: storedOtp, password }),
      });

      const result = await response.json();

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

      onClose();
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
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>Set New Password</DialogTitle>
        <DialogDescription>
          Choose a strong password for your account.
        </DialogDescription>
      </DialogHeader>

      <div className="py-4 space-y-4">
        {formError && (
          <p id="forgot-modal-reset-error" role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor="new-password">New Password</Label>
          <Input
            id="new-password"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (formError) setFormError(null);
            }}
            disabled={isSubmitting}
            required
            aria-describedby="forgot-modal-password-rules"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm-password">Confirm Password</Label>
          <Input
            id="confirm-password"
            type="password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              if (formError) setFormError(null);
            }}
            disabled={isSubmitting}
            required
            aria-describedby="forgot-modal-password-rules"
          />
        </div>

        <div id="forgot-modal-password-rules" className="rounded-control border border-line p-3 text-xs space-y-1 text-muted-foreground">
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

        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onBack}
            disabled={isSubmitting}
            className="flex-1"
          >
            Back
          </Button>
          <Button
            type="submit"
            disabled={isSubmitting || !validation.valid}
            className="flex-1"
          >
            {isSubmitting ? 'Updating...' : 'Update Password'}
          </Button>
        </div>
      </div>
    </form>
  );
}

export function ForgotPasswordModal({ open, onOpenChange, initialEmail = '' }: ForgotPasswordModalProps) {
  const [step, setStep] = useState<'email' | 'otp' | 'reset'>('email');
  const [email, setEmail] = useState(initialEmail);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const handleOtpSent = () => {
    setIsSubmitting(false);
    setStep('otp');
  };

  const handleOtpVerified = () => {
    setIsSubmitting(false);
    setStep('reset');
  };

  const handleBack = () => {
    if (typeof window !== 'undefined') {
      window.sessionStorage.removeItem('forgot_password_email');
      window.sessionStorage.removeItem('forgot_password_otp');
    }
    setStep('email');
    setFormKey((k) => k + 1);
  };

  const handleClose = (isOpen: boolean) => {
    onOpenChange(isOpen);
    if (!isOpen) {
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem('forgot_password_email');
        window.sessionStorage.removeItem('forgot_password_otp');
      }
      setStep('email');
      setFormKey((k) => k + 1);
      setEmail(initialEmail);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-106.25">
        {step === 'email' ? (
          <ForgotPasswordEmailForm
            key={formKey}
            initialEmail={email}
            onSuccess={handleOtpSent}
            onEmailChange={setEmail}
            isSubmitting={isSubmitting}
            setIsSubmitting={setIsSubmitting}
          />
        ) : step === 'otp' ? (
          <ForgotPasswordOtpForm
            email={email}
            onBack={handleBack}
            onSuccess={handleOtpVerified}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <ForgotPasswordResetForm email={email} onBack={handleBack} onClose={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}