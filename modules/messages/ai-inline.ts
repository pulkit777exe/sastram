import { consumeQuota, refundDailyQuota } from '@/lib/services/daily-quota';
import { enforceAiSpendCap } from '@/lib/services/ai-spend-cap';
import { AiCallPath, evaluateAiCostGate } from '@/lib/services/ai-cost-classification';
import { logger } from '@/lib/infrastructure/logger';
import type { MessageSideEffectsPort } from '@/modules/messages/side-effects';

type AiInlineQuota = (params: {
  userId: string;
  threadId: string;
}) => Promise<{ allowed: boolean; used: number }>;

type AiSpendCapCheck = () => Promise<{ allowed: boolean; remaining: number; used: number }>;

type AiInlineQuotaRefund = (params: { userId: string; threadId: string }) => Promise<void>;

// Best-effort quota refund for a failed/dropped enqueue: never throws, so it
// can never mask the original not-queued outcome. `refundDailyQuota` itself
// is already non-throwing; this catch is belt-and-suspenders for injected
// refund seams.
async function refundAiInlineQuota(args: {
  userId: string;
  threadId: string;
  messageId: string;
  quotaRefund?: AiInlineQuotaRefund;
}): Promise<void> {
  try {
    if (args.quotaRefund) {
      await args.quotaRefund({ userId: args.userId, threadId: args.threadId });
    } else {
      await refundDailyQuota('inline', { userId: args.userId, threadId: args.threadId });
    }
  } catch (error) {
    logger.warn('[ai-inline] @sai quota refund failed (best-effort) — quota may stay consumed', {
      error,
      messageId: args.messageId,
      threadId: args.threadId,
    });
  }
}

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

export async function queueAiInlineIfRequested(args: {
  content: string;
  userId: string;
  threadId: string;
  messageId: string;
  sideEffects: MessageSideEffectsPort;
  // The browser opens the SSE stream itself, so skip the background job to
  // avoid generating the reply twice. This path still consumes quota (spam
  // gate); spend is charged once by the stream route.
  clientStreams?: boolean;
  quotaCheck?: AiInlineQuota;
  quotaRefund?: AiInlineQuotaRefund;
  spendCapCheck?: AiSpendCapCheck;
}): Promise<{ aiInlineQueued: boolean; aiInlineLimited: boolean; aiInlineStreaming: boolean }> {
  const aiQuery = extractAiInlineQuery(args.content);
  if (!aiQuery) {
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

  // Client-streamed replies charge spend exactly once, on the stream route
  // (AI_REPLY_STREAM) that does the actual LLM work. This post path only
  // consumes quota to gate spam, so a streaming @sai reply is never billed
  // twice (post AI_INLINE_REPLY + stream AI_REPLY_STREAM).
  if (args.clientStreams) {
    return { aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: true };
  }

  let spendCap: { allowed: boolean };
  if (args.spendCapCheck) {
    spendCap = await args.spendCapCheck();
  } else {
    spendCap = await enforceAiSpendCap(AiCallPath.AI_INLINE_REPLY);
  }
  const gate = evaluateAiCostGate({
    path: AiCallPath.AI_INLINE_REPLY,
    spendCapAllowed: spendCap.allowed,
  });
  if (!gate.allowed) {
    // Quota was already consumed above; spend/gate denial must not burn it
    // for a reply that will never be generated. Best-effort refund (mirror
    // the enqueue-failure paths below). Not reached on success/clientStreams.
    await refundAiInlineQuota({
      userId: args.userId,
      threadId: args.threadId,
      messageId: args.messageId,
      quotaRefund: args.quotaRefund,
    });
    return { ...LIMITED };
  }

  // Quota above is already consumed, so a failed queue must be reported
  // honestly as not queued — otherwise the client polls forever for a reply
  // that will never arrive — and the consumed quota is refunded best-effort
  // (refundDailyQuota never throws; see refundAiInlineQuota). The port now
  // durably writes an outbox row (infra adapter) instead of enqueueing
  // directly; it throws when that write fails. Also honour an explicit
  // false/{ok:false} if the port ever reports a drop that way.
  let enqueueResult: unknown;
  try {
    enqueueResult = await args.sideEffects.enqueueAiInline({
      messageId: args.messageId,
      threadId: args.threadId,
      query: aiQuery,
      userId: args.userId,
    });
  } catch (error) {
    logger.warn('[ai-inline] @sai enqueue failed — reporting not queued (refunding consumed quota best-effort)', {
      error,
      messageId: args.messageId,
      threadId: args.threadId,
    });
    await refundAiInlineQuota({
      userId: args.userId,
      threadId: args.threadId,
      messageId: args.messageId,
      quotaRefund: args.quotaRefund,
    });
    return { aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false };
  }
  const reportedDropped =
    enqueueResult === false ||
    (typeof enqueueResult === 'object' &&
      enqueueResult !== null &&
      (enqueueResult as { ok?: unknown }).ok === false);
  if (reportedDropped) {
    logger.warn('[ai-inline] @sai enqueue reported dropped — reporting not queued (refunding consumed quota best-effort)', {
      messageId: args.messageId,
      threadId: args.threadId,
    });
    await refundAiInlineQuota({
      userId: args.userId,
      threadId: args.threadId,
      messageId: args.messageId,
      quotaRefund: args.quotaRefund,
    });
    return { aiInlineQueued: false, aiInlineLimited: false, aiInlineStreaming: false };
  }

  return { aiInlineQueued: true, aiInlineLimited: false, aiInlineStreaming: false };
}
