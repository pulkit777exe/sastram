'use client';

import { use, useState, useTransition } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Flag, PlusCircle, TrendingUp } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { toasts } from '@/lib/utils/toast';
import { createThreadAction, deleteThreadAction } from '@/modules/threads/actions';
import { createThreadSchema, type CreateThreadInput } from '@/modules/threads/schemas';

const DEFAULT_VALUES: CreateThreadInput = {
  title: '',
  description: '',
  pollQuestion: '',
  pollOptions: '',
  pollExpiresAt: '',
};

interface AdminDashboardFormsProps {
  threadsPromise: Promise<{ threads: import('@/modules/threads/types').ThreadSummary[] }>;
}

export function AdminDashboardForms({ threadsPromise }: AdminDashboardFormsProps) {
  const { threads } = use(threadsPromise);
  const [isPending, startTransition] = useTransition();
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    clearErrors,
    setError,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateThreadInput>({
    resolver: zodResolver(createThreadSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const titleError = errors.title?.message;
  const descriptionError = errors.description?.message;
  const pollQuestionError = errors.pollQuestion?.message;
  const pollOptionsError = errors.pollOptions?.message;
  const pollExpiresAtError = errors.pollExpiresAt?.message;
  const formError = errors.root?.message;

  const onSubmit = handleSubmit(async (values) => {
    clearErrors();
    const result = await createThreadAction(values);
    if (result?.ok === false || result?.error) {
      const { _root, ...fieldLevel } = result.fieldErrors ?? {};
      for (const [field, messages] of Object.entries(fieldLevel)) {
        if (messages?.[0]) {
          setError(field as keyof CreateThreadInput, { type: 'server', message: messages[0] });
        }
      }
      const rootMessage = _root?.[0] ?? (Object.keys(fieldLevel).length === 0 ? (result.error ?? 'Failed to publish thread.') : null);
      if (rootMessage) {
        setError('root', { type: 'server', message: rootMessage });
      }
    } else {
      toasts.success('Thread published.');
      // React's form-action reset cleared the uncontrolled fields on
      // success; preserve that with an explicit RHF reset.
      reset(DEFAULT_VALUES);
    }
  });

  const handleDeleteThread = (threadId: string) => {
    const fd = new FormData();
    fd.append('threadId', threadId);
    setDeleteError(null);
    startTransition(async () => {
      const result = await deleteThreadAction(fd);
      if (result?.ok === false || result?.error) {
        setDeleteError(result.error ? `Failed to delete thread. ${result.error}` : 'Failed to delete thread.');
      } else {
        toasts.success('Thread deleted.');
      }
    });
  };

  return (
    <div className="space-y-8">
      <header className="rounded-card border border-line admin-header-gradient p-8 text-white shadow-linear-xl">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">Admin Workspace</p>
            <h1 className="mt-3 text-3xl font-semibold">Create and moderate</h1>
            <p className="mt-2 max-w-2xl text-sm text-white/70">
              Publish curated threads and keep conversations clean. Community containers were
              removed; permissions now flow from thread creators and global moderator roles.
            </p>
          </div>
<div className="flex gap-3">
            <Button asChild variant="destructive">
              <Link href="/dashboard/admin/reports">
                <Flag className="w-4 h-4 mr-2" />
                View Reports
              </Link>
            </Button>
            <Button asChild variant="outline" className="border-white/20 text-white/70 hover:bg-white/10">
              <Link href="/dashboard/admin/moderation">
                <Flag className="w-4 h-4 mr-2" />
                Moderation
              </Link>
            </Button>
            <Button asChild variant="outline" className="border-white/20 text-white/70 hover:bg-white/10">
              <Link href="/dashboard/admin/spend">
                <TrendingUp className="w-4 h-4 mr-2" />
                Spend Telemetry
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <section>
        <Card className="rounded-card border-line">
          <CardHeader>
            <CardTitle>Create a thread</CardTitle>
            <p className="text-sm text-muted-foreground">
              Threads are the top-level discussion surface.
            </p>
          </CardHeader>
          <CardContent>
            <form noValidate onSubmit={onSubmit} className="space-y-4">
              {formError && (
                <p id="admin-thread-form-error" role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="thread-title">Title</Label>
                <Input
                  id="thread-title"
                  placeholder="Photon propulsion L2 sync"
                  required
                  {...register('title')}
                  aria-invalid={!!titleError}
                  aria-describedby={titleError ? 'admin-thread-title-error' : undefined}
                />
                {titleError && (
                  <p id="admin-thread-title-error" role="alert" className="text-xs text-destructive">
                    {titleError}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="thread-description">Description</Label>
                <Textarea
                  id="thread-description"
                  placeholder="Gather specs, blockers, open questions."
                  {...register('description')}
                  aria-invalid={!!descriptionError}
                  aria-describedby={descriptionError ? 'admin-thread-description-error' : undefined}
                />
                {descriptionError && (
                  <p id="admin-thread-description-error" role="alert" className="text-xs text-destructive">
                    {descriptionError}
                  </p>
                )}
              </div>
              <div className="border rounded-card p-4 space-y-3 bg-muted/50">
                <div className="flex items-center gap-2">
                  <PlusCircle className="h-4 w-4 text-muted-foreground" />
                  <Label className="text-sm font-medium text-foreground">
                    Add a poll (optional)
                  </Label>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="poll-question">Poll Question</Label>
                  <Input
                    id="poll-question"
                    placeholder="What is your preferred approach?"
                    {...register('pollQuestion')}
                    aria-invalid={!!pollQuestionError}
                    aria-describedby={pollQuestionError ? 'admin-poll-question-error' : undefined}
                  />
                  {pollQuestionError && (
                    <p id="admin-poll-question-error" role="alert" className="text-xs text-destructive">
                      {pollQuestionError}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label>Options (one per line, at least 2)</Label>
                  <Textarea
                    id="poll-options"
                    placeholder="Option A&#10;Option B&#10;Option C"
                    className="font-mono text-sm"
                    {...register('pollOptions')}
                    aria-invalid={!!pollOptionsError}
                    aria-describedby={['admin-poll-options-hint', pollOptionsError ? 'admin-poll-options-error' : null].filter(Boolean).join(' ')}
                  />
                  <p id="admin-poll-options-hint" className="text-xs text-muted-foreground">
                    Separate each option with a new line.
                  </p>
                  {pollOptionsError && (
                    <p id="admin-poll-options-error" role="alert" className="text-xs text-destructive">
                      {pollOptionsError}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="poll-expires">Expires at (optional)</Label>
                  <Input
                    id="poll-expires"
                    type="datetime-local"
                    {...register('pollExpiresAt')}
                    aria-invalid={!!pollExpiresAtError}
                    aria-describedby={pollExpiresAtError ? 'admin-poll-expires-error' : undefined}
                  />
                  {pollExpiresAtError && (
                    <p id="admin-poll-expires-error" role="alert" className="text-xs text-destructive">
                      {pollExpiresAtError}
                    </p>
                  )}
                </div>
              </div>

              <Button type="submit" className="w-full" disabled={isSubmitting}>
                Publish thread
              </Button>
            </form>
          </CardContent>
        </Card>
      </section>

      <section className="rounded-card border border-line bg-surface p-6 shadow-card">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-foreground">Threads</h2>
            <p className="text-sm text-muted-foreground">Click slug to open the live view.</p>
          </div>
        </div>
        {deleteError && (
          <p id="admin-delete-thread-error" role="alert" className="mt-4 text-sm text-destructive">
            {deleteError}
          </p>
        )}
        <div className="mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="pb-3">Title</th>
                <th className="pb-3">Messages</th>
                <th className="pb-3">Slug</th>
                <th className="pb-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {threads.map((thread) => (
                <tr key={thread.id} className="text-foreground">
                  <td className="py-3 font-medium">{thread.name}</td>
                  <td className="py-3 text-muted-foreground">{thread.messageCount}</td>
                  <td className="py-3">
                    <a href={`/dashboard/threads/${thread.slug}`} className="text-foreground underline">
                      {thread.slug}
                    </a>
                  </td>
                  <td className="py-3 text-right">
                    <Button type="button"
                      variant="ghost"
                      className="text-red-500 hover:text-red-600"
                      disabled={isPending}
                      onClick={() => handleDeleteThread(thread.id)}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {threads.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <p className="text-sm font-medium text-ink">No threads yet</p>
              <p className="text-xs text-ink-3 mt-1">Create a thread above to get started.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
