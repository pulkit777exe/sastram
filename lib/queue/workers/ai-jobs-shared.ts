/**
 * Shared helpers for the ai-jobs family of workers.
 *
 * Message refetch (payloads carry ids only; bodies stay in the DB),
 * forked-thread context, and subscriber filtering. These helpers are used
 * only by the AI job handlers split out of the former `ai-jobs.ts`; they are
 * not part of `_shared.ts` (which owns the spend-guard seam used by every
 * worker), so sibling worker files import them from here rather than from
 * each other.
 */

import { prisma } from '@/lib/infrastructure/prisma';
import { isSafePublicUrl } from '@/lib/services/content-safety';
import { filterReadableUserIds } from '@/lib/thread-access';
import type { JobMessageData, SyntheticJobMessage } from '../types';

// ------------------------------------------------------------------
// message refetch (payloads carry ids only; bodies stay in the DB)
// ------------------------------------------------------------------

const JOB_MESSAGE_SELECT = {
  id: true,
  content: true,
  createdAt: true,
  updatedAt: true,
  senderId: true,
  threadId: true,
  parentId: true,
  depth: true,
  isAiResponse: true,
  sender: { select: { id: true, name: true, image: true } },
} as const;

/** Refetch payload message ids in chronological order. Missing/deleted rows
 * are skipped; an empty result falls through to each worker's existing
 * empty handling. */
export async function fetchJobMessages(threadId: string, messageIds: string[]): Promise<JobMessageData[]> {
  if (messageIds.length === 0) return [];
  return prisma.message.findMany({
    where: { id: { in: [...new Set(messageIds)] }, threadId, deletedAt: null },
    select: JOB_MESSAGE_SELECT,
    orderBy: { createdAt: 'asc' },
  });
}

export function payloadMessageIds(data: { messageIds?: string[]; messageId?: string }): string[] {
  if (data.messageIds && data.messageIds.length > 0) return data.messageIds;
  if (data.messageId) return [data.messageId];
  return data.messageIds ?? [];
}

/** Expand producer-synthesized messages (challenge counter-source) into
 * complete rows appended after the refetched messages. */
export function expandExtraMessages(threadId: string, extra?: SyntheticJobMessage[]): JobMessageData[] {
  if (!extra || extra.length === 0) return [];
  const now = new Date();
  return extra.map((m) => ({
    id: m.id,
    content: m.content,
    createdAt: now,
    updatedAt: now,
    senderId: m.senderId ?? null,
    threadId,
    parentId: null,
    depth: 0,
    isAiResponse: false,
    sender: { id: m.senderId ?? m.id, name: null, image: null },
  }));
}

export function syntheticJobMessage(
  id: string,
  content: string,
  senderId: string | null,
  threadId: string,
  createdAt: Date = new Date(),
): JobMessageData {
  return {
    id,
    content,
    createdAt,
    updatedAt: createdAt,
    senderId,
    threadId,
    parentId: null,
    depth: 0,
    isAiResponse: false,
    sender: senderId ? { id: senderId, name: null, image: null } : null,
  };
}

// ------------------------------------------------------------------
// forked-thread context (summary / dna / resolution / conflicts)
// ------------------------------------------------------------------

export async function getForkedContext(threadId: string): Promise<JobMessageData[]> {
  try {
    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: { forkedFromId: true, description: true },
    });
    const extra: JobMessageData[] = [];
    if (thread?.forkedFromId) {
      const source = await prisma.thread.findUnique({
        where: { id: thread.forkedFromId },
        select: { aiSummary: true, description: true, name: true, visibility: true },
      });
      // Only a public parent's summary/description/messages are safe to feed
      // into a fork summary. A private source would otherwise be paraphrased
      // into content that the fork's readers can see.
      if (source?.visibility === 'PUBLIC' && source.aiSummary) {
        extra.push(syntheticJobMessage(thread.forkedFromId, `Original thread "${source.name}" summary: ${source.aiSummary.slice(0, 2000)}`, null, thread.forkedFromId));
      } else if (source?.visibility === 'PUBLIC' && source.description) {
        extra.push(syntheticJobMessage(thread.forkedFromId, `Original thread "${source.name}": ${source.description.slice(0, 1000)}`, null, thread.forkedFromId));
      }
      if (source?.visibility === 'PUBLIC') {
        const sourceMessages = await prisma.message.findMany({
          where: { threadId: thread.forkedFromId, deletedAt: null },
          select: JOB_MESSAGE_SELECT,
          orderBy: { createdAt: 'desc' },
          take: 5,
        });
        for (const m of sourceMessages.reverse()) {
          extra.push({ ...m, content: `[Forked context] ${m.content.slice(0, 800)}` });
        }
      }
    }
    // For external forks, description contains "Forked from https://..."
    const urlMatch = thread?.description?.match(/https?:\/\/[^\s"')\]]+/);
    if (urlMatch) {
      const url = urlMatch[0];
      if (url.length >= 2048 || !isSafePublicUrl(url)) {
        // SSRF protection: skip private/internal or overlong URLs
      } else {
        try {
          const exaKey = process.env.SASTRAM_EXA_KEY;
          if (exaKey) {
            const res = await fetch('https://api.exa.ai/contents', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-api-key': exaKey },
              body: JSON.stringify({ urls: [url], text: { maxCharacters: 4000 } }),
              signal: AbortSignal.timeout(4000),
            });
            if (res.ok) {
              const json = (await res.json()) as { results?: Array<{ text?: string; title?: string }> };
              const text = json.results?.[0]?.text?.slice(0, 3000);
              const title = json.results?.[0]?.title;
              if (text) extra.unshift(syntheticJobMessage('fork-external', `External source ${url} ${title ? `(${title})` : ''}: ${text}`, null, threadId));
            }
          }
        } catch {
          // best-effort, ignore fetch failures
        }
      }
    }
    return extra;
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------
// subscriber filtering (daily-digest / insight-notifications)
// ------------------------------------------------------------------

export async function filterThreadSubscribers(threadId: string, subscriberIds: string[]): Promise<string[]> {
  const thread = await prisma.thread.findUnique({
    where: { id: threadId, deletedAt: null },
    select: { id: true, createdBy: true, visibility: true },
  });
  if (!thread) return [];
  return filterReadableUserIds(
    { threadId: thread.id, createdBy: thread.createdBy, visibility: thread.visibility },
    subscriberIds
  );
}
