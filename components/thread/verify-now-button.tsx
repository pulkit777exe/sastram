'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Check } from 'lucide-react';
import { markThreadVerified } from '@/modules/threads/actions';
import { toasts } from '@/lib/utils/toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';

interface VerifyNowButtonProps {
  threadId: string;
  revision: string;
}

export function VerifyNowButton({ threadId, revision }: VerifyNowButtonProps) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [verified, setVerified] = useState(false);

  const handleVerify = async () => {
    if (isVerifying) return;
    setIsVerifying(true);
    setError('');
    try {
      const res = await markThreadVerified({ threadId, revision });
      if (!res.ok) {
        setError(res.error || 'Could not verify the thread. Try again.');
        if (res.errorCode === 'CONFLICT') router.refresh();
        return;
      }
      setVerified(true);
      router.refresh();
      toasts.success('Thread marked as verified');
    } catch {
      setError('Could not verify the thread. Try again.');
    } finally {
      setIsVerifying(false);
    }
  };

  function getButtonStyles() {
    if (verified) return 'bg-chart-2/10 text-chart-2 cursor-default hover:bg-chart-2/10';
    return 'bg-chart-4/10 text-chart-4 hover:bg-chart-4/15';
  }

  function renderContent() {
    if (verified) {
      return (
        <>
          <Check size={12} />
          Verified
        </>
      );
    }
    return (
      <>
        <RefreshCw size={12} className={isVerifying ? 'animate-spin' : ''} />
        {isVerifying ? 'Verifying…' : 'Verify now'}
      </>
    );
  }

  return (
    <div className="space-y-1.5">
      <Button
        variant="ghost"
        size="sm"
        onClick={handleVerify}
        disabled={isVerifying || verified}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-semibold transition-all duration-200',
          getButtonStyles()
        )}
      >
        {renderContent()}
      </Button>
      {error && <p role="alert" className="text-xs text-sai-red">{error}</p>}
    </div>
  );
}
