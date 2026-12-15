'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toasts } from '@/lib/utils/toast';
import { GitFork, Loader2, ExternalLink, Link2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ROUTES } from '@/lib/config/routes';
import { forkThreadAction } from '@/modules/threads/actions';

type Visibility = 'PUBLIC' | 'PRIVATE' | 'RESTRICTED';
type ForkKind = 'ASSUMPTION' | 'CONTINUE' | 'REMIX_AI';
type CarryOverMode = 'SUMMARY' | 'NONE';

function VisibilityField({ visibility, onChange }: { visibility: Visibility; onChange: (v: Visibility) => void }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">Visibility</Label>
      <Select value={visibility} onValueChange={(v) => onChange(v as Visibility)}>
        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="PUBLIC">Public — anyone can see</SelectItem>
          <SelectItem value="RESTRICTED">Restricted — invited access</SelectItem>
          <SelectItem value="PRIVATE">Private — only you</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-xs text-ink-3">Visibility never widens beyond the source thread.</p>
    </div>
  );
}

function useForkSubmit(endpoint: string) {
  const [loading, setLoading] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const router = useRouter();

  async function submit(body: Record<string, unknown>, successMessage: string): Promise<boolean> {
    setSubmitError(null);
    setLoading(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.fieldErrors?.url?.[0] || json?.fieldErrors?.title?.[0] || json?.error?.message || json?.error || 'Fork failed');
      const slug = json?.data?.slug;
      toasts.success(successMessage);
      router.push(slug ? ROUTES.THREAD(slug) : ROUTES.DASHBOARD_THREADS);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Fork failed';
      setSubmitError(msg);
      toasts.error(msg);
      return false;
    } finally {
      setLoading(false);
    }
  }

  return { loading, submit, submitError, setSubmitError };
}

export function ForkButton({
  threadId,
  threadName,
  iconOnly = false,
}: {
  threadId: string;
  threadName: string;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState(`${threadName} (fork)`);
  const [visibility, setVisibility] = React.useState<Visibility>('PUBLIC');
  const [forkKind, setForkKind] = React.useState<ForkKind>('CONTINUE');
  const [premise, setPremise] = React.useState('');
  const [carryOverMode, setCarryOverMode] = React.useState<CarryOverMode>('SUMMARY');
  const [count, setCount] = React.useState<number | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [titleError, setTitleError] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  const router = useRouter();

  React.useEffect(() => {
    if (open) setTitle(`${threadName} (fork)`);
  }, [open, threadName]);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/threads/${threadId}/fork`);
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled) setCount(json.data?.forks?.length ?? 0);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  const handleFork = async () => {
    setFormError(null);
    if (title.trim().length < 3) {
      setTitleError('Title must be at least 3 characters.');
      return;
    }
    setTitleError(null);
    setLoading(true);
    let fieldErrorShown = false;
    try {
      const result = await forkThreadAction({
        threadId,
        title: title.trim(),
        visibility,
        forkKind,
        premise: premise.trim() || undefined,
        carryOverMode,
      });
      if (!result.ok || !result.data) {
        const fieldErrors = (result as { fieldErrors?: Record<string, string[]> }).fieldErrors;
        const titleMsg = fieldErrors?.title?.[0];
        if (titleMsg) {
          fieldErrorShown = true;
          setTitleError(titleMsg);
        }
        throw new Error(titleMsg || fieldErrors?._root?.[0] || result.error || 'Fork failed');
      }
      const slug = (result.data as { slug?: string }).slug;
      toasts.success('Fork created');
      setOpen(false);
      router.push(slug ? ROUTES.THREAD(slug) : ROUTES.DASHBOARD_THREADS);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Fork failed';
      if (!fieldErrorShown) setFormError(msg);
      toasts.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setTitleError(null);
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
              aria-label="Fork thread"
            >
              <GitFork size={iconOnly ? 15 : 12} />
              {!iconOnly && <span>Fork{count != null && count > 0 ? ` ${count}` : ''}</span>}
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {count != null && count > 0 ? `Fork thread · ${count} forks` : 'Fork thread'}
        </TooltipContent>
      </Tooltip>
      <DialogContent className="sm:max-w-lg rounded-card max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><GitFork size={16}/> Fork thread</DialogTitle>
          <DialogDescription className="text-xs">Create a new discussion linked to “{threadName}”. Choose intent, carry-over, and visibility.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label className="text-xs">Fork intent</Label>
            <Select value={forkKind} onValueChange={(v) => setForkKind(v as ForkKind)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="CONTINUE">Continue — extend or revive discussion</SelectItem>
                <SelectItem value="ASSUMPTION">Change assumption — test a different premise</SelectItem>
                <SelectItem value="REMIX_AI">Remix AI — edit claims/sources and re-run later</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {formError && (
            <p id="fork-form-error" role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="fork-title" className="text-xs">Title</Label>
            <Input
              id="fork-title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) setTitleError(null);
              }}
              placeholder="New thread title"
              className="h-8 text-sm"
              aria-invalid={!!titleError}
              aria-describedby={titleError ? 'fork-title-error' : undefined}
            />
            {titleError && (
              <p id="fork-title-error" role="alert" className="text-xs text-destructive">
                {titleError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-premise" className="text-xs">Why / premise (optional, recommended)</Label>
            <Textarea id="fork-premise" value={premise} onChange={(e) => setPremise(e.target.value)} placeholder="What assumption are you changing or why continue/remix?" className="text-sm min-h-[72px]" maxLength={500} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Carry-over</Label>
            <Select value={carryOverMode} onValueChange={(v) => setCarryOverMode(v as CarryOverMode)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="SUMMARY">AI summary snapshot (default)</SelectItem>
                <SelectItem value="NONE">Nothing — start fresh</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-ink-3">Carry-over is a snapshot at fork time; only accessible content is copied.</p>
          </div>
          <VisibilityField visibility={visibility} onChange={setVisibility} />
          <Button onClick={handleFork} disabled={loading || title.trim().length < 3} className="w-full h-8 gap-1.5">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <GitFork size={14} />} Create fork
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ForkFromUrlButton() {
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [excerpt, setExcerpt] = React.useState('');
  const [attribution, setAttribution] = React.useState('');
  const [premise, setPremise] = React.useState('');
  const [visibility, setVisibility] = React.useState<Visibility>('PUBLIC');
  const [urlError, setUrlError] = React.useState<string | null>(null);
  const [extTitleError, setExtTitleError] = React.useState<string | null>(null);
  const { loading, submit, submitError, setSubmitError } = useForkSubmit('/api/threads/fork-external');

  const handleFork = async () => {
    setSubmitError(null);
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setUrlError('Paste a public URL.');
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      setUrlError('Enter a valid URL.');
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      setUrlError('URL must use http or https.');
      return;
    }
    setUrlError(null);
    if (title.trim() && title.trim().length < 3) {
      setExtTitleError('Title must be at least 3 characters.');
      return;
    }
    setExtTitleError(null);
    const ok = await submit(
      {
        url: trimmedUrl,
        title: title.trim() || undefined,
        excerpt: excerpt.trim() || undefined,
        attribution: attribution.trim() || undefined,
        premise: premise.trim() || undefined,
        visibility,
      },
      'External fork created'
    );
    if (ok) {
      setOpen(false);
      setUrl('');
      setTitle('');
      setExcerpt('');
      setAttribution('');
      setPremise('');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setUrlError(null);
          setExtTitleError(null);
          setSubmitError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 gap-1.5">
          <ExternalLink size={14} />
          Fork from URL
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg rounded-card max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Link2 size={16}/> Fork from external</DialogTitle>
          <DialogDescription className="text-xs">Import a user-provided public link as a new discussion seed. Title, short excerpt, source link, and attribution only — no full mirroring.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          {submitError && (
            <p id="fork-external-form-error" role="alert" className="text-xs text-destructive">
              {submitError}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="fork-url" className="text-xs">Source URL *</Label>
            <Input
              id="fork-url"
              placeholder="https://..."
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (urlError) setUrlError(null);
              }}
              className="h-9 text-sm"
              aria-invalid={!!urlError}
              aria-describedby={urlError ? 'fork-url-error' : undefined}
            />
            {urlError && (
              <p id="fork-url-error" role="alert" className="text-xs text-destructive">
                {urlError}
              </p>
            )}
            <p className="text-xs text-ink-3">Must be a safe public http/https URL (SSRF-protected).</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-external-title" className="text-xs">Title (optional — auto from URL)</Label>
            <Input
              id="fork-external-title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (extTitleError) setExtTitleError(null);
              }}
              placeholder="Leave blank to auto-generate"
              className="h-8 text-sm"
              aria-invalid={!!extTitleError}
              aria-describedby={extTitleError ? 'fork-external-title-error' : undefined}
            />
            {extTitleError && (
              <p id="fork-external-title-error" role="alert" className="text-xs text-destructive">
                {extTitleError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-excerpt" className="text-xs">Short excerpt (optional, user-provided)</Label>
            <Textarea id="fork-excerpt" value={excerpt} onChange={(e) => setExcerpt(e.target.value)} placeholder="Paste a short excerpt (max 500 chars). Do not paste full third-party content." className="text-sm min-h-[72px]" maxLength={500} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-attribution" className="text-xs">Attribution (optional)</Label>
            <Input id="fork-attribution" value={attribution} onChange={(e) => setAttribution(e.target.value)} placeholder="e.g. Author or source label" className="h-8 text-sm" maxLength={200} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-ext-premise" className="text-xs">Why / premise (optional)</Label>
            <Textarea id="fork-ext-premise" value={premise} onChange={(e) => setPremise(e.target.value)} placeholder="Why import this source?" className="text-sm min-h-[60px]" maxLength={500} />
          </div>
          <VisibilityField visibility={visibility} onChange={setVisibility} />
          <Button onClick={handleFork} disabled={loading || !url.trim()} className="w-full h-9 gap-1.5">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <GitFork size={14} />} Fork from URL
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
