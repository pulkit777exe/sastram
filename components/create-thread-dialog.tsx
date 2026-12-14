'use client';

import { useState, useTransition, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Plus, AlertTriangle, X, Loader2 } from 'lucide-react';
import { createThreadAction } from '@/modules/threads/actions';
import { toasts } from '@/lib/utils/toast';
import { ROUTES } from '@/lib/config/routes';
import { cn } from '@/lib/utils/cn';

interface SimilarThread {
  id: string;
  name: string;
  slug: string;
  similarity: number;
}

// Each check costs one unit of the 30/day AI analysis quota, so a single
// compose session must not be able to drain it while the user iterates.
const MAX_CHECKS_PER_SESSION = 3;

// Wait for a real pause in typing, not a micro-pause mid-sentence.
const SIMILARITY_DEBOUNCE_MS = 1500;

// Build payload for dedup — use JSON.stringify instead of clever null-separator trick
function buildPayload(titleText: string, descText: string): string {
  return JSON.stringify({ title: titleText.trim(), desc: descText.trim() });
}

export function CreateThreadDialog() {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [similarThreads, setSimilarThreads] = useState<SimilarThread[]>([]);
  const [checkingSimilar, setCheckingSimilar] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checksUsedRef = useRef(0);
  const lastCheckedRef = useRef<string | null>(null);

  const checkSimilar = useCallback(async (titleText: string, descText: string) => {
    if (titleText.trim().length < 10) {
      setSimilarThreads([]);
      return;
    }

    // Never spend more than MAX_CHECKS_PER_SESSION quota units while the user
    // iterates on a draft. The daily AI analysis quota is only 30.
    if (checksUsedRef.current >= MAX_CHECKS_PER_SESSION) return;

    // Skip identical payloads (retyping the same text, description-only edits
    // that leave the analysed text unchanged).
    const payload = buildPayload(titleText, descText);
    if (lastCheckedRef.current === payload) return;
    lastCheckedRef.current = payload;
    checksUsedRef.current += 1;

    setCheckingSimilar(true);
    try {
      const res = await fetch('/api/threads/similar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: titleText, description: descText || undefined }),
      });
      const data = await res.json();
      if (data?.ok && data.data?.similar) {
        setSimilarThreads(data.data.similar);
      } else {
        setSimilarThreads([]);
      }
    } catch {
      setSimilarThreads([]);
    } finally {
      setCheckingSimilar(false);
    }
  }, []);

  useEffect(() => {
    if (dismissed) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void checkSimilar(title, description);
    }, SIMILARITY_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [title, description, dismissed, checkSimilar]);

  const handleOpenChange = (newOpen: boolean) => {
    setOpen(newOpen);
    if (!newOpen) {
      setTitle('');
      setDescription('');
      setSimilarThreads([]);
      setDismissed(false);
      setFieldErrors({});
      setFormError(null);
      checksUsedRef.current = 0;
      lastCheckedRef.current = null;
    }
  };

  const handleSubmit = (formData: FormData) => {
    startTransition(async () => {
      setFieldErrors({});
      setFormError(null);
      const result = await createThreadAction(formData);
      if (result?.error) {
        const { _root, ...fieldLevel } = result.fieldErrors ?? {};
        setFieldErrors(fieldLevel);
        setFormError(_root?.[0] ?? (Object.keys(fieldLevel).length === 0 ? result.error : null));
      } else {
        const slug = (result as { data?: { slug?: string } })?.data?.slug;
        toasts.success('Thread created', 'Sai is analyzing topics and resolution — opening thread…');
        setOpen(false);
        if (slug) {
          router.push(ROUTES.THREAD(slug));
        } else {
          // No slug in the response — the thread exists, so land on the list.
          router.push(ROUTES.DASHBOARD_THREADS);
        }
      }
    });
  };

  const showSimilar = similarThreads.length > 0 && !dismissed && title.trim().length >= 10;
  const titleError = fieldErrors.title?.[0];
  const descriptionError = fieldErrors.description?.[0];
  const pollQuestionError = fieldErrors.pollQuestion?.[0];
  const pollOptionsError = fieldErrors.pollOptions?.[0];
  const pollExpiresAtError = fieldErrors.pollExpiresAt?.[0];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="h-4 w-4 mr-2" />
          Create Thread
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-120">
        <DialogHeader>
          <DialogTitle>Create a new thread</DialogTitle>
          <DialogDescription>
            Start a new conversation. You can add a poll optionally.
          </DialogDescription>
        </DialogHeader>
        <form action={handleSubmit} className="space-y-4 mt-2">
          {formError && (
            <p id="thread-form-error" role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="thread-title">Title</Label>
            <Input
              id="thread-title"
              name="title"
              placeholder="What is this thread about?"
              required
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) clearFieldError('title');
              }}
              aria-invalid={!!titleError}
              aria-describedby={titleError ? 'thread-title-error' : undefined}
            />
            {titleError && (
              <p id="thread-title-error" role="alert" className="text-xs text-destructive">
                {titleError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="thread-description">Description</Label>
            <Textarea
              id="thread-description"
              name="description"
              placeholder="Provide some context..."
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (descriptionError) clearFieldError('description');
              }}
              aria-invalid={!!descriptionError}
              aria-describedby={descriptionError ? 'thread-description-error' : undefined}
            />
            {descriptionError && (
              <p id="thread-description-error" role="alert" className="text-xs text-destructive">
                {descriptionError}
              </p>
            )}
          </div>

          {checkingSimilar && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
              <Loader2 className="h-3 w-3 animate-spin" />
              Checking for similar threads…
            </div>
          )}

          {showSimilar && (
            <div className="border border-amber-500/30 bg-amber-500/5 rounded-control p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-sm font-medium text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Similar threads found
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss similar threads"
                  onClick={() => setDismissed(true)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <ul className="space-y-1.5">
                {similarThreads.map((t) => (
                  <li key={t.id}>
                    <a
                      href={`/dashboard/threads/${t.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        'flex items-center justify-between text-xs px-2 py-1.5 rounded',
                        'bg-background/60 hover:bg-background border border-line/50',
                        'transition-colors'
                      )}
                    >
                      <span className="truncate flex-1">{t.name}</span>
                      <span className="text-muted-foreground ml-2 shrink-0">
                        {Math.round(t.similarity * 100)}% match
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Consider joining an existing conversation before creating a new one.
              </p>
            </div>
          )}

          <div className="border rounded-control p-3 space-y-3 bg-muted/30">
            <Label className="text-sm font-medium">Poll (optional)</Label>
            <div className="space-y-2">
              <Input
                name="pollQuestion"
                placeholder="Poll question"
                aria-label="Poll question"
                onChange={() => pollQuestionError && clearFieldError('pollQuestion')}
                aria-invalid={!!pollQuestionError}
                aria-describedby={pollQuestionError ? 'poll-question-error' : undefined}
              />
              {pollQuestionError && (
                <p id="poll-question-error" role="alert" className="text-xs text-destructive">
                  {pollQuestionError}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Textarea
                name="pollOptions"
                placeholder="Option 1&#10;Option 2"
                className="font-mono text-sm"
                aria-label="Poll options, one per line"
                onChange={() => pollOptionsError && clearFieldError('pollOptions')}
                aria-invalid={!!pollOptionsError}
                aria-describedby={['poll-options-hint', pollOptionsError ? 'poll-options-error' : null].filter(Boolean).join(' ')}
              />
              <p id="poll-options-hint" className="text-xs text-muted-foreground">One option per line, at least 2.</p>
              {pollOptionsError && (
                <p id="poll-options-error" role="alert" className="text-xs text-destructive">
                  {pollOptionsError}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Input
                name="pollExpiresAt"
                type="datetime-local"
                aria-label="Poll expiration date and time"
                onChange={() => pollExpiresAtError && clearFieldError('pollExpiresAt')}
                aria-invalid={!!pollExpiresAtError}
                aria-describedby={pollExpiresAtError ? 'poll-expires-at-error' : undefined}
              />
              {pollExpiresAtError && (
                <p id="poll-expires-at-error" role="alert" className="text-xs text-destructive">
                  {pollExpiresAtError}
                </p>
              )}
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={isPending}>
            {isPending ? 'Creating...' : 'Publish thread'}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
