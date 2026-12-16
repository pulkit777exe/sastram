'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, AlertTriangle, MessageSquarePlus, GitFork } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { ConflictInfo, Citation, Source, ResearchEvidence } from '@/modules/ai-search/types';
import { orderSourcesByCitation } from '@/modules/ai-search/citations';
import { StreamingText, type RetryStyle, type FeedbackType } from './StreamingText';
import { CollectionSaveButton } from '@/components/collections/CollectionSaveButton';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { createThreadAction, createVerificationThreadAction } from '@/modules/threads/actions';
import { renderCitationSources } from '@/modules/ai-search/citation-sources';

interface SynthesisCardProps {
  text: string;
  citations?: Citation[];
  sources?: Source[];
  conflictData?: ConflictInfo | null;
  sourceCount: number;
  queryType: 'factual' | 'opinion' | 'technical' | 'comparison';
  query?: string;
  sessionId?: string;
  resultId?: string;
  publicSourceOnly?: boolean;
  saveFailed?: boolean;
  evidence?: ResearchEvidence[];
  onCiteClick?: (sourceId: string) => void;
  isStreaming?: boolean;
  fromHistory?: boolean;
  onRetry?: (style: RetryStyle) => void;
  onFeedback?: (type: FeedbackType, reason?: string) => void;
  onRegenerate?: () => void;
}

const QUERY_TYPE_LABELS: Record<string, { label: string; variant: 'live' | 'warning' | 'success' | 'secondary' }> = {
  factual: { label: 'Factual', variant: 'live' },
  opinion: { label: 'Opinion', variant: 'warning' },
  technical: { label: 'Technical', variant: 'success' },
  comparison: { label: 'Comparison', variant: 'secondary' },
};

export function SynthesisCard({
  text,
  citations = [],
  sources = [],
  conflictData,
  sourceCount,
  queryType,
  query,
  sessionId,
  resultId,
  publicSourceOnly,
  saveFailed,
  evidence = [],
  onCiteClick,
  isStreaming = false,
  fromHistory = false,
  onRetry,
  onFeedback,
  onRegenerate,
}: SynthesisCardProps) {
  const router = useRouter();
  const [publication, setPublication] = useState<'fork' | 'verify' | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const publishButton = useRef<HTMLButtonElement | null>(null);
  const typeConfig = QUERY_TYPE_LABELS[queryType] ?? QUERY_TYPE_LABELS.technical ?? { label: 'Technical', variant: 'success' };

  const orderedSources = useMemo(() => orderSourcesByCitation(sources, citations), [sources, citations]);
  const canPublish = Boolean(publicSourceOnly && sessionId && resultId);
  const hasStructuredVerification = canPublish && evidence.length > 0;

  const saveMetadata = useMemo(
    () => ({ type: 'ai_synthesis', text, queryType, sourceCount, sources: orderedSources.slice(0, 3), citations }),
    [text, queryType, sourceCount, orderedSources, citations]
  );


  function confirmPublication(mode: 'fork' | 'verify', trigger: HTMLButtonElement) {
    publishButton.current = trigger;
    setActionError('');
    setPublication(mode);
  }

  async function forkIntoThread() {
    if (!text || !publication || actionBusy || saveFailed) return;
    const mode = publication;
    setActionBusy(true);
    setActionError('');
    try {
      const q = (query || 'AI search result').slice(0, 100);
      if (canPublish && sessionId && resultId) {
        const purpose = mode === 'verify' && hasStructuredVerification ? 'verify' : 'discussion';
        const title = `${purpose === 'verify' ? 'Verify' : 'Discussion'}: ${q}`;
        const res = await createVerificationThreadAction({ sessionId, resultId, title, purpose });
        if (res.ok && res.data?.slug) {
          setPublication(null);
          router.push(`/dashboard/threads/${res.data.slug}`);
        } else {
          setActionError(res.error || 'Could not create the verification thread. Try again.');
        }
        return;
      }

      const title = mode === 'verify' ? `Verify: ${q}`.slice(0, 120) : `Discussion: ${q}`.slice(0, 120);
      const citeLines = renderCitationSources(citations, orderedSources as Parameters<typeof renderCitationSources>[1]).slice(0, 8).join('\n');
      const body = [
        query ? `**Question:** ${query}` : '',
        mode === 'verify' ? '**Ask:** Can the community verify this AI-synthesized answer and add missing evidence/corrections?' : '**Context:** Forked from an AI multi-source synthesis for discussion.',
        '',
        text,
        citeLines ? `\n**Sources**\n${citeLines}` : '',
      ].filter(Boolean).join('\n\n').slice(0, 9000);
      const res = await createThreadAction({ title, description: `From Sai multi-source search (${queryType})`, initialMessage: body, visibility: 'PRIVATE' });
      if (res.ok && res.data?.slug) {
        setPublication(null);
        router.push(`/dashboard/threads/${res.data.slug}`);
      } else {
        setActionError(res.error || 'Could not create the discussion. Try again.');
      }
    } catch {
      setActionError('Could not create the thread. Try again.');
    } finally {
      setActionBusy(false);
    }
  }

  if (!text) {
    return (
      <div className="bg-surface border border-line rounded-card p-5 text-center text-sm text-ink-2 shadow-card">
        No synthesis available.
      </div>
    );
  }

  return (
    <div className="relative bg-surface border border-line rounded-card shadow-card overflow-hidden">
      {/* Top shimmering loader line when streaming */}
      <div className="h-0.5 w-full bg-linear-to-r from-transparent via-line-strong to-transparent">
        {isStreaming && (
          <div
            className="h-full w-1/3 bg-linear-to-r from-transparent via-ink-2 to-transparent"
            style={{
              backgroundSize: '200% 100%',
              animation: 'shimmer-text 1.4s linear infinite',
            }}
          />
        )}
      </div>

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Sparkles size={15} className="text-ink" />
          <span className="text-[13px] font-semibold text-ink">Sai Synthesis</span>
          <span className="text-[12px] text-ink-3">
            · {sourceCount} source{sourceCount !== 1 ? 's' : ''}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant={typeConfig.variant} className="px-2 py-0.5 text-[11px] font-medium rounded-full">
            {typeConfig.label}
          </Badge>
        </div>
      </div>

      {/* Content wrapper */}
      <div className="min-w-0 px-4 pb-5 sm:px-5">
        <StreamingText
          text={text}
          sources={orderedSources}
          citations={citations}
          onCiteClick={onCiteClick}
          isStreaming={isStreaming}
          fromHistory={fromHistory}
          onDone={() => {}}
          onRetry={onRetry}
          onFeedback={onFeedback}
        />
      </div>

      {!isStreaming && (
        <div className="space-y-3 border-t border-line px-4 py-3 sm:px-5">
          {saveFailed ? (
            <output className="block text-sm text-ink-2">
              This answer is visible here, but it couldn’t be saved to history. Start a new search to try saving another answer.
            </output>
          ) : (
            <>
              <p className="text-sm text-ink-2">
                {hasStructuredVerification
                  ? 'Invite the community to confirm or dispute individual claims.'
                  : canPublish ? 'Start a public discussion to ask for feedback and sources.' : 'Create a private discussion from this answer.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {canPublish && <Button type="button" className="min-h-11" onClick={(event) => confirmPublication('verify', event.currentTarget)}>
                  <MessageSquarePlus aria-hidden="true" />
                  {hasStructuredVerification ? 'Ask community to verify' : 'Ask community to review'}
                </Button>}
                <Button type="button" variant="outline" className="min-h-11" onClick={(event) => confirmPublication('fork', event.currentTarget)}>
                  <GitFork aria-hidden="true" /> {canPublish ? 'Fork into thread' : 'Create private discussion'}
                </Button>
                {sessionId && onRegenerate && (
                  <Button type="button" variant="ghost" className="min-h-11" onClick={onRegenerate}>
                    <Sparkles aria-hidden="true" /> Regenerate answer
                  </Button>
                )}
                <CollectionSaveButton metadata={saveMetadata} label="Save to collection" />
              </div>
            </>
          )}
        </div>
      )}

      <AlertDialog open={publication !== null} onOpenChange={(open) => { if (!open && !actionBusy) setPublication(null); }}>
        <AlertDialogContent onCloseAutoFocus={(event) => {
          event.preventDefault();
          publishButton.current?.focus();
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{!canPublish ? 'Create a private discussion?' : publication === 'verify' ? 'Publish for community review?' : 'Publish a discussion?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {canPublish
                ? 'Your question and this answer will be visible on a public thread. Review both before publishing.'
                : 'The thread will be private to your account when created.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {actionError && <p role="alert" className="text-sm text-sai-red">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionBusy}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={actionBusy} onClick={() => void forkIntoThread()}>
              {actionBusy ? 'Creating…' : canPublish ? 'Publish thread' : 'Create private thread'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Conflict Warning */}
      {conflictData?.detected && (
        <div className="mx-5 mb-5 px-4 py-3 bg-red-tint border border-line rounded-card animate-fade-up">
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={15} className="text-red mt-0.5 shrink-0" />
            <div className="text-[12.5px] leading-relaxed">
              <p className="font-semibold text-red mb-0.5">Conflict Detected</p>
              <p className="text-ink-2 mb-1.5">{conflictData.description}</p>
              {conflictData.sideA && (
                <p className="text-ink font-medium">
                  <span className="text-ink-3 font-normal">Side A:</span> {conflictData.sideA}
                </p>
              )}
              {conflictData.sideB && (
                <p className="text-ink font-medium">
                  <span className="text-ink-3 font-normal">Side B:</span> {conflictData.sideB}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
