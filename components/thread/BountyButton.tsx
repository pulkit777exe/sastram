'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toasts } from '@/lib/utils/toast';
import { Trophy, Loader2 } from 'lucide-react';

export function BountyButton({ threadId, iconOnly = false, canClaim = false }: { threadId: string; iconOnly?: boolean; canClaim?: boolean }) {
  const [total, setTotal] = React.useState<number | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [adding, setAdding] = React.useState(false);
  const [claiming, setClaiming] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState('10');
  const [amountError, setAmountError] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(`/api/bounties?threadId=${threadId}`);
      if (!res.ok) throw new Error('fetch failed');
      const json = await res.json();
      setTotal(json.data?.total ?? 0);
    } catch {
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [threadId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const addBounty = async () => {
    if (adding || loading) return;
    const value = Number.parseInt(amount, 10);
    if (Number.isNaN(value) || value < 1 || value > 1000) {
      setAmountError('Amount must be between 1 and 1000.');
      return;
    }
    setAmountError(null);
    setFormError(null);
    setAdding(true);
    let fieldErrorShown = false;
    try {
      const res = await fetch('/api/bounties', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId, amount: value }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const fieldMsg = json?.fieldErrors?.amount?.[0];
        if (fieldMsg) {
          fieldErrorShown = true;
          setAmountError(fieldMsg);
        }
        throw new Error(fieldMsg || json?.error?.message || json?.error || 'Failed to add bounty');
      }
      toasts.success(`Bounty +${value} added`);
      setOpen(false);
      setAmount('10');
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to add bounty';
      if (!fieldErrorShown) setFormError(msg);
      toasts.error(msg);
    } finally {
      setAdding(false);
    }
  };

  const tooltip = total ? `Add bounty · ${total} current` : 'Add bounty';

  const claim = async () => {
    if (claiming || adding) return;
    setFormError(null);
    setAmountError(null);
    setClaiming(true);
    try {
      const res = await fetch('/api/bounties/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || 'Failed to claim bounty');
      const claimed = json.data?.amount ?? 0;
      toasts.success(claimed > 0 ? `Claimed ${claimed} bounty` : 'Nothing left to claim');
      setOpen(false);
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to claim bounty';
      setFormError(msg);
      toasts.error(msg);
    } finally {
      setClaiming(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setAmountError(null);
          setFormError(null);
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button
              variant="ghost"
              size={iconOnly ? 'icon' : 'sm'}
              className={
                iconOnly
                  ? 'size-8 shrink-0 p-0 text-ink-3 hover:text-ink hover:bg-hover'
                  : 'h-7 px-2 text-xs gap-1.5'
              }
              aria-label={tooltip}
              aria-busy={adding || loading}
            >
              {adding || loading ? <Loader2 size={iconOnly ? 15 : 12} className="animate-spin" /> : <Trophy size={iconOnly ? 15 : 12} />}
              {!iconOnly && (loading ? '…' : total ? `${total} bounty` : 'Bounty')}
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {tooltip}
        </TooltipContent>
      </Tooltip>

      <DialogContent className="sm:max-w-xs rounded-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trophy size={16} /> Add bounty
          </DialogTitle>
          <DialogDescription className="text-xs">
            Put points behind this thread so it gets more attention.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          {formError && (
            <p id="bounty-form-error" role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
          <Label htmlFor="bounty-amount" className="text-xs">
            Amount (1-1000)
          </Label>
          <Input
            id="bounty-amount"
            type="number"
            min={1}
            max={1000}
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              if (amountError) setAmountError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void addBounty();
            }}
            className="h-9"
            aria-invalid={!!amountError}
            aria-describedby={amountError ? 'bounty-amount-error' : undefined}
          />
          {amountError && (
            <p id="bounty-amount-error" role="alert" className="text-xs text-destructive">
              {amountError}
            </p>
          )}
        </div>
        <DialogFooter>
          {canClaim && total !== null && total > 0 && (
            <Button variant="secondary" onClick={() => void claim()} disabled={claiming || adding}>
              {claiming ? <Loader2 size={14} className="animate-spin" /> : <Trophy size={14} />}
              Claim {total}
            </Button>
          )}
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => void addBounty()} disabled={adding || claiming}>
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Trophy size={14} />}
            Add bounty
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
