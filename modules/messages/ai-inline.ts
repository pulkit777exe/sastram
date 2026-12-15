import { consumeQuota } from '@/lib/services/daily-quota';

type AiInlineQuota = (params: {
  userId: string;
  threadId: string;
}) => Promise<{ allowed: boolean; used: number }>;

const NOT_REQUESTED = {
  aiInlineQueued: false,
  aiInlineLimited: false,
  aiInlineStreaming: false,
} as const;

const LIMITED = { aiInlineQueued: false, aiInlineLimited: true, aiInlineStreaming: false } as const;

export function extractAiInlineQuery(content: string): string | null {
  const match = content.match(/(?:^|\s)@sai\s+(.+)/i);
  if (!match) {
    return null;
  }

  const rawQuery = match[1];
  if (!rawQuery) {
    return null;
  }

  const query = rawQuery.trim();
  if (query.length === 0) {
    return null;
  }

  return query;
}

/**
 * Client-streaming gate only. Background @sai replies no longer bill or
 * enqueue here: the moderation processor writes the outbox row inside the
 * message transaction, and the ai-inline worker consumes daily quota +
 * spend at generation time (persisting a limit reply when quota is denied).
 * This path still consumes inline quota to gate spam; spend is charged once
 * by the stream route.
 */
export async function queueAiInlineIfRequested(args: {
  content: string;
  userId: string;
  threadId: string;
  messageId: string;
  // The browser opens the SSE stream itself, so skip the background job to
  // avoid generating the reply twice.
  clientStreams?: boolean;
  quotaCheck?: AiInlineQuota;
}): Promise<{ aiInlineQueued: boolean; aiInlineLimited: boolean; aiInlineStreaming: boolean }> {
  const aiQuery = extractAiInlineQuery(args.content);
  if (!aiQuery || !args.clientStreams) {
    return { ...NOT_REQUESTED };
  }

  let quota: { allowed: boolean };
  if (args.quotaCheck) {
    quota = await args.quotaCheck({
      userId: args.userId,
      threadId: args.threadId,
    });
  } else {
    quota = await consumeQuota('inline', {
      userId: args.userId,
      threadId: args.threadId,
    });
  }
  if (!quota.allowed) {
    return { ...LIMITED };
  }

  return { aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: true };
}
