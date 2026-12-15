'use server';

import { z } from 'zod';
import { getSession, requireSessionOrThrow, assertAdminOrThrow } from '@/modules/auth';
import { revalidatePath } from 'next/cache';
import { buildThreadSlug } from '@/modules/threads/slug';
import { createThread, deleteThread, updateThreadVerified } from './write';
import {
  carryOverModeSchema,
  decideSupersedeDomain,
  forkKindSchema,
  forkThreadDomain,
  proposeSupersedeDomain,
  threadVisibilitySchema,
  updateThreadDomain,
} from './mutations';
import { validatePollExpiry } from '@/modules/polls/validate';
import { infraThreadSideEffects } from './infra-effects';
import { buildThreadDTO } from './service';
import { getThreadMessagesPaginated } from './read';
import { createPoll } from '@/modules/polls';
import { createServerAction } from '@/lib/utils/server-action';
import { actionSuccess } from '@/lib/utils/server-action';
import { threadIdSchema } from '@/lib/utils/validation-common';
import { AppError } from '@/lib/utils/errors';
import {
  requireReadOrThrow,
  requireWriteOrThrow,
  requireManageOrThrow,
} from '@/lib/thread-access';
import { sanitizeUserContent } from '@/lib/services/content-safety';
import { moderateThreadContent } from '@/lib/services/moderation';
import { rateLimit } from '@/lib/services/rate-limit';
import { prisma } from '@/lib/infrastructure/prisma';
import { enforceNewAccountWriteLimitOrThrow } from '@/lib/services/new-account-limits';
import { createThreadSchema } from './schemas';
import { buildClaimRowsFromEvidence, computeClaimStatus, toClaimSummary } from '@/modules/claims';
import { getKnowledgePromotionDiagnostic, reconcileKnowledgePageForThread } from '@/lib/services/knowledge-promotion';
import { parseAiSearchEvidence, parseAiSearchSources } from '@/modules/ai-search/schemas';

const PAGE_SIZE = 50;
const BACKFILL_LIMIT = 100;

// NOTE: error handling (AppError pass-through, redirect re-throw, sanitized
// logging) is done once by createServerAction — handlers just throw.

const threadIdOnly = z.object({ threadId: z.string().cuid() });

// Server cursors are `${createdAt.toISOString()}|${id}` (see read.ts
// formatMessageCursor); a bare cuid is the legacy fallback read.ts accepts.
// Validate by splitting on the last `|` and checking both parts.
const threadMessageCursorSchema = z.string().refine(
  (value) => {
    const sepIndex = value.lastIndexOf('|');
    if (sepIndex === -1) {
      return z.string().cuid().safeParse(value).success;
    }
    const datePart = value.slice(0, sepIndex);
    const idPart = value.slice(sepIndex + 1);
    if (!z.string().cuid().safeParse(idPart).success) return false;
    return !Number.isNaN(new Date(datePart).getTime());
  },
  { message: 'Invalid cursor' }
);

function splitPollOptions(raw: string): string[] {
  const result: string[] = [];
  const lines = raw.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      result.push(trimmed);
    }
  }
  return result;
}

// Server schema extends the shared base (schemas.ts) with the transforms
// that must not run on the client: newline-splitting poll options and
// date coercion for the expiry. All other fields keep the base semantics.
const createThreadInput = createThreadSchema.extend({
  // Poll options arrive as a newline-separated textarea value from the form.
  pollOptions: z.string().transform(splitPollOptions).optional().or(z.literal('')),
  pollExpiresAt: z
    .coerce.date()
    .refine((d) => validatePollExpiry(d) === null, { message: 'Poll expiry must be in the future' })
    .optional()
    .or(z.literal('')),
});

export const createThreadAction = createServerAction(
  { schema: createThreadInput, actionName: 'createThreadAction' },
  async ({ title, visibility, description, initialMessage, pollQuestion, pollOptions, pollExpiresAt }) => {
    const session = await requireSessionOrThrow();
    await enforceNewAccountWriteLimitOrThrow({ userId: session.user.id, role: session.user.role, action: 'thread' });
    const rl = await rateLimit({ key: `create-thread:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many threads, slow down', 'RATE_LIMITED', 429);
    const safeTitle = sanitizeUserContent(title).sanitized.trim().slice(0, 120);
    const safeDesc = description ? sanitizeUserContent(description).sanitized.trim().slice(0, 480) : description;
    const safeInitial = initialMessage ? sanitizeUserContent(initialMessage).sanitized : initialMessage;
    const safePollQ = pollQuestion ? sanitizeUserContent(pollQuestion).sanitized : pollQuestion;
    const safePollOpts = pollOptions ? pollOptions.map((o) => sanitizeUserContent(o).sanitized) : pollOptions;

    const moderation = await moderateThreadContent({
      content: [safeTitle, safeDesc, safeInitial, safePollQ, ...(safePollOpts ?? [])]
        .filter(Boolean)
        .join('\n\n'),
      userId: session.user.id,
    });
    if (!moderation.success) {
      throw new AppError(moderation.reason ?? 'Thread blocked by content filter', 'FORBIDDEN', 403);
    }

    const expiryError =
      pollExpiresAt instanceof Date
        ? validatePollExpiry(pollExpiresAt)
        : null;
    if (expiryError) throw new AppError(expiryError, 'VALIDATION_ERROR', 400);

    const result = await createThread({
      name: safeTitle,
      description: safeDesc,
      slug: buildThreadSlug(safeTitle),
      createdBy: session.user.id,
      initialMessage: safeInitial,
      visibility,
    });

    infraThreadSideEffects.refreshExpertise(session.user.id);

    if (safePollQ && safePollOpts && safePollOpts.length >= 2) {
      const summary = buildThreadDTO(result.thread, result.messageCount, 0);
      await createPoll(summary.id, safePollQ, safePollOpts, pollExpiresAt || undefined);
    }

    infraThreadSideEffects.revalidateDashboard();
    return actionSuccess({ slug: result.thread.slug });
  }
);

export const deleteThreadAction = createServerAction(
  { schema: threadIdSchema, actionName: 'deleteThreadAction' },
  async ({ threadId }) => {
    const session = await requireSessionOrThrow();
    assertAdminOrThrow(session.user);

    await deleteThread(threadId);
    infraThreadSideEffects.revalidateDashboard();
    return actionSuccess(null);
  }
);

export const getKnowledgePromotionDiagnosticAction = createServerAction(
  { schema: threadIdSchema, actionName: 'getKnowledgePromotionDiagnosticAction' },
  async ({ threadId }) => {
    const session = await requireSessionOrThrow();
    assertAdminOrThrow(session.user);

    const diagnostic = await getKnowledgePromotionDiagnostic(threadId);
    if (!diagnostic) throw new AppError('Thread not found', 'NOT_FOUND', 404);
    return actionSuccess(diagnostic);
  }
);

const updateThreadSchema = z.object({
  threadId: z.string().cuid(),
  title: z.string().min(3).max(120),
  description: z.string().max(480).optional().or(z.literal('')),
});

/**
 * Rename a thread / edit its description. OP or moderator only.
 * The slug is intentionally left untouched so existing links keep working.
 */
export const updateThreadAction = createServerAction(
  { schema: updateThreadSchema, actionName: 'updateThreadAction' },
  async ({ threadId, title, description }) => {
    const session = await requireSessionOrThrow();
    const rl = await rateLimit({ key: `edit-thread:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many edits, slow down', 'RATE_LIMITED', 429);

    const ctx = await requireManageOrThrow(threadId, session.user.id, session.user.role);
    void ctx;

    const safeTitle = sanitizeUserContent(title).sanitized.trim().slice(0, 120);
    const safeDesc = description ? sanitizeUserContent(description).sanitized.trim().slice(0, 480) : null;

    // Reduced-context history for the shared pipeline (ML prompt + contextual
    // escalation): last 10 message contents, chronological.
    const recentRows = await prisma.message.findMany({
      where: { threadId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { content: true },
    });
    const recentHistory = recentRows.reverse().map((m) => m.content);

    const moderation = await moderateThreadContent({
      content: [safeTitle, safeDesc].filter(Boolean).join('\n\n'),
      userId: session.user.id,
      threadId,
      recentHistory,
    });
    if (!moderation.success) {
      throw new AppError(moderation.reason ?? 'Thread blocked by content filter', 'FORBIDDEN', 403);
    }

    const updated = await updateThreadDomain({
      threadId,
      name: safeTitle,
      description: safeDesc,
      sideEffects: infraThreadSideEffects,
    });

    return actionSuccess({ title: updated.title, description: updated.description });
  }
);

export const loadThreadMessages = createServerAction(
  {
    schema: threadIdOnly.extend({ cursor: threadMessageCursorSchema.optional() }),
    actionName: 'loadThreadMessages',
  },
  async ({ threadId, cursor }) => {
    const session = await requireSessionOrThrow();
    await requireReadOrThrow(threadId, session.user.id, session.user.role);

    return actionSuccess(await getThreadMessagesPaginated(threadId, cursor, PAGE_SIZE, session.user.id));
  }
);

export const markThreadVerified = createServerAction(
  { schema: threadIdOnly.extend({ revision: z.iso.datetime() }), actionName: 'markThreadVerified' },
  async ({ threadId, revision }) => {
    const session = await requireSessionOrThrow();
    const rl = await rateLimit({ key: `verify-thread:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many requests. Please slow down.', 'RATE_LIMITED', 429);
    await requireManageOrThrow(threadId, session.user.id, session.user.role);

    if (!(await updateThreadVerified(threadId, session.user.id, new Date(revision)))) {
      throw new AppError('This thread changed. Refresh it and review the latest version before verifying.', 'CONFLICT', 409);
    }
    await reconcileKnowledgePageForThread(threadId);

    return actionSuccess({ ok: true });
  }
);

export const forkThreadAction = createServerAction(
  {
    schema: z.object({
      threadId: z.string().cuid(),
      title: z.string().min(3).max(120).optional(),
      visibility: threadVisibilitySchema.optional(),
      forkKind: forkKindSchema.optional(),
      premise: z.string().max(500).optional().or(z.literal('')),
      carryOverMode: carryOverModeSchema.optional(),
      selectedMessageIds: z.array(z.string().cuid()).max(10).optional(),
    }),
    actionName: 'forkThreadAction',
  },
  async ({ threadId, title, visibility, forkKind, premise, carryOverMode, selectedMessageIds }) => {
    const session = await requireSessionOrThrow();
    await enforceNewAccountWriteLimitOrThrow({ userId: session.user.id, role: session.user.role, action: 'thread' });
    const rl = await rateLimit({ key: `fork:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many forks, slow down', 'RATE_LIMITED', 429);
    await requireWriteOrThrow(threadId, session.user.id, session.user.role);

    const rawTitle = title?.trim() ? title.trim() : undefined;
    const newTitle = rawTitle
      ? sanitizeUserContent(rawTitle).sanitized.trim().slice(0, 120) || rawTitle.slice(0, 120)
      : undefined;
    const safePremise = premise ? sanitizeUserContent(premise).sanitized.trim().slice(0, 500) : undefined;

    const forked = await forkThreadDomain({
      sourceThreadId: threadId,
      title: newTitle,
      visibility,
      userId: session.user.id,
      forkKind: forkKind ?? 'CONTINUE',
      forkPremise: safePremise,
      carryOverMode: carryOverMode ?? 'SUMMARY',
      selectedMessageIds,
      sideEffects: infraThreadSideEffects,
    });

    infraThreadSideEffects.revalidateDashboard();
    return actionSuccess({ slug: forked.slug, id: forked.id });
  }
);

export const proposeSupersedeAction = createServerAction(
  {
    schema: z.object({
      forkThreadId: z.string().cuid(),
      reason: z.string().max(500).optional().or(z.literal('')),
    }),
    actionName: 'proposeSupersedeAction',
  },
  async ({ forkThreadId, reason }) => {
    const session = await requireSessionOrThrow();
    await requireWriteOrThrow(forkThreadId, session.user.id, session.user.role);
    await proposeSupersedeDomain({
      forkThreadId,
      userId: session.user.id,
      reason: reason ? sanitizeUserContent(reason).sanitized : reason,
    });
    return actionSuccess({ ok: true });
  }
);

export const decideSupersedeAction = createServerAction(
  {
    schema: z.object({
      forkThreadId: z.string().cuid(),
      decision: z.enum(['ACCEPTED', 'DECLINED']),
      reason: z.string().max(500).optional().or(z.literal('')),
    }),
    actionName: 'decideSupersedeAction',
  },
  async ({ forkThreadId, decision, reason }) => {
    const session = await requireSessionOrThrow();
    // Decide acts on the parent thread: resolve its id from the fork so the
    // write gate (ban check; parent OP passes as creator, moderators bypass)
    // runs on the parent, matching the domain's OP/moderator identity check.
    const fork = await prisma.thread.findUnique({
      where: { id: forkThreadId, deletedAt: null },
      select: { forkedFromId: true },
    });
    if (!fork?.forkedFromId) throw new AppError('Fork not found', 'NOT_FOUND', 404);
    await requireWriteOrThrow(fork.forkedFromId, session.user.id, session.user.role);
    await decideSupersedeDomain({
      forkThreadId,
      userId: session.user.id,
      userRole: session.user.role,
      decision,
      reason: reason ? sanitizeUserContent(reason).sanitized : reason,
    });
    return actionSuccess({ ok: true });
  }
);

// Used by the live wrapper to recover messages missed while the stream was down.
export const backfillThreadMessages = createServerAction(
  {
    schema: threadIdOnly.extend({ since: z.string().datetime() }),
    actionName: 'backfillThreadMessages',
  },
  async ({ threadId, since }) => {
    const session = await requireSessionOrThrow();
    await requireReadOrThrow(threadId, session.user.id, session.user.role);

    // Single canonical read path: read.ts owns the row→DTO mapping
    // (reactions, polls, attachments included). The since filter runs in SQL
    // (updatedAt, so in-place-updated AI placeholders are caught — a
    // createdAt-only window never sees that content). Bounded to the newest
    // BACKFILL_LIMIT matching rows: if more than that updated since, the
    // middle is skipped (same bound as the previous latest-100 load).
    const sinceDate = new Date(since);
    const page = await getThreadMessagesPaginated(threadId, undefined, BACKFILL_LIMIT, session.user.id, {
      since: sinceDate,
      skipCount: true,
    });
    const messages = page.messages.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );

    return actionSuccess({ messages });
  }
);

const createVerificationThreadInput = z.object({
  sessionId: z.union([z.string().uuid(), z.string().cuid()]),
  resultId: z.string().cuid(),
  purpose: z.enum(['verify', 'discussion']).default('verify'),
  title: z.string().min(3).max(120).optional().or(z.literal('')),
});

function buildVerificationInitialMessage(query: string, synthesis: string): string {
  const q = query.trim();
  const s = synthesis.trim();
  const body = s || 'No synthesized answer available.';
  const content = q ? `AI search: ${q}\n\n${body}` : body;
  return content.slice(0, 10000);
}

export const createVerificationThreadAction = createServerAction(
  { schema: createVerificationThreadInput, actionName: 'createVerificationThreadAction' },
  async ({ sessionId, resultId, purpose, title }) => {
    const session = await requireSessionOrThrow();
    await enforceNewAccountWriteLimitOrThrow({ userId: session.user.id, role: session.user.role, action: 'thread' });
    const rl = await rateLimit({ key: `create-verify-thread:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many threads, slow down', 'RATE_LIMITED', 429);

    const aiSession = await prisma.aiSearchSession.findFirst({
      where: { id: sessionId, userId: session.user.id, deletedAt: null },
      include: {
        results: {
          where: { id: resultId },
          take: 1,
        },
      },
    });
    if (!aiSession) {
      throw new AppError('AI search session not found', 'NOT_FOUND', 404);
    }

    const result = aiSession.results[0];
    if (!result) {
      throw new AppError('This saved answer is no longer available. Run the search again to verify a fresh answer.', 'VALIDATION_ERROR', 400);
    }

    if (!result.publicSourceOnly) {
      throw new AppError('This answer is only available for a private discussion.', 'FORBIDDEN', 403);
    }

    const evidence = parseAiSearchEvidence(result.evidence);
    const sources = parseAiSearchSources(result.sources);
    const claimRows = purpose === 'verify' ? buildClaimRowsFromEvidence(evidence, sources) : [];
    if (purpose === 'verify' && claimRows.length === 0) {
      throw new AppError('No claimable evidence available for this answer. Start a plain verification thread instead.', 'VALIDATION_ERROR', 400);
    }

    const rawTitle = title?.trim() || (aiSession.title?.trim() ? `Verify: ${aiSession.title.trim()}` : `Verify: ${aiSession.query.trim()}`);
    const safeTitle = sanitizeUserContent(rawTitle).sanitized.trim().slice(0, 120) || 'Verification thread';
    const initialMessage = buildVerificationInitialMessage(aiSession.query, result.synthesis ?? '');
    const safeInitial = sanitizeUserContent(initialMessage).sanitized;

    const moderation = await moderateThreadContent({
      content: [safeTitle, safeInitial].filter(Boolean).join('\n\n'),
      userId: session.user.id,
    });
    if (!moderation.success) {
      throw new AppError(moderation.reason ?? 'Thread blocked by content filter', 'FORBIDDEN', 403);
    }

    const created = await prisma.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: {
          name: safeTitle,
          description: null,
          slug: buildThreadSlug(safeTitle),
          createdBy: session.user.id,
          visibility: 'PUBLIC',
          verificationSessionId: purpose === 'verify' ? sessionId : null,
          messageCount: 1,
          messages: {
            create: {
              content: safeInitial,
              senderId: session.user.id,
            },
          },
        },
        include: {
          messages: {
            select: { id: true },
            orderBy: { createdAt: 'asc' },
            take: 1,
          },
        },
      });

      const messageId = thread.messages[0]?.id ?? null;
      if (!messageId) return { thread, messageId: null };

      const claimSet = await tx.claimSet.create({
        data: {
          messageId,
          version: 1,
          status: 'ACTIVE',
          sourceSessionId: sessionId,
          sourceResultId: result.id,
          createdById: session.user.id,
        },
        select: { id: true },
      });

      if (claimRows.length > 0) {
        await tx.claim.createMany({
          data: claimRows.map((c) => ({
            claimSetId: claimSet.id,
            messageId,
            position: c.position,
            text: c.text,
            status: c.status,
            sourceId: c.sourceId,
            sourceLabel: c.sourceLabel,
            sourceUrl: c.sourceUrl,
            excerpt: c.excerpt,
            confidence: c.confidence,
            confirmCount: 0,
            disputeCount: 0,
          })),
        });
      }

      return { thread, messageId };
    });

    if (!created.messageId) {
      throw new AppError('Failed to create verification message', 'INTERNAL_ERROR', 500);
    }

    infraThreadSideEffects.revalidateDashboard();
    return actionSuccess({ slug: created.thread.slug, threadId: created.thread.id, messageId: created.messageId });
  }
);

const rematerializeClaimSetInput = z.object({
  threadId: z.string().cuid(),
});

export const rematerializeClaimSetAction = createServerAction(
  { schema: rematerializeClaimSetInput, actionName: 'rematerializeClaimSetAction' },
  async ({ threadId }) => {
    const session = await requireSessionOrThrow();
    const rl = await rateLimit({ key: `rematerialize-claims:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many requests. Please slow down.', 'RATE_LIMITED', 429);
    await requireManageOrThrow(threadId, session.user.id, session.user.role);

    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: {
        id: true,
        slug: true,
        visibility: true,
        verificationSessionId: true,
        messages: {
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { id: true },
        },
      },
    });
    if (!thread) throw new AppError('Thread not found', 'NOT_FOUND', 404);
    if (!thread.verificationSessionId) {
      throw new AppError('This thread is not linked to an AI search session', 'VALIDATION_ERROR', 400);
    }
    const messageId = thread.messages[0]?.id;
    if (!messageId) throw new AppError('Verification message not found', 'NOT_FOUND', 404);

    const aiSession = await prisma.aiSearchSession.findFirst({
      where: { id: thread.verificationSessionId, userId: session.user.id, deletedAt: null },
      include: { results: { where: { supersededAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    // Allow moderators/admins to rematerialize even if they don't own session? 2B says owner+mods/admins.
    // If session owner differs, moderators/admins should still be able to use latest result if accessible.
    const aiSessionAny = aiSession ?? await prisma.aiSearchSession.findFirst({
      where: { id: thread.verificationSessionId, deletedAt: null },
      include: { results: { where: { supersededAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    if (!aiSessionAny || !aiSessionAny.results[0]) {
      throw new AppError('No AI search result available for re-materialization', 'NOT_FOUND', 404);
    }
    const latestResult = aiSessionAny.results[0];
    if (thread.visibility === 'PUBLIC' && !latestResult.publicSourceOnly) {
      throw new AppError('The latest answer is only available for private discussion.', 'FORBIDDEN', 403);
    }
    const evidence = parseAiSearchEvidence(latestResult.evidence);
    const sources = parseAiSearchSources(latestResult.sources);
    const claimRows = buildClaimRowsFromEvidence(evidence, sources);
    if (claimRows.length === 0) {
      throw new AppError('No claimable evidence available in the latest AI result', 'VALIDATION_ERROR', 400);
    }

    const rematerialized = await prisma.$transaction(async (tx) => {
      const activeSet = await tx.claimSet.findFirst({
        where: { messageId, status: 'ACTIVE' },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, sourceResultId: true },
      });

      if (activeSet?.sourceResultId && activeSet.sourceResultId === latestResult.id) {
        throw new AppError('Claims are already based on the latest AI answer', 'CONFLICT', 409);
      }

      const nextVersion = (activeSet?.version ?? 0) + 1;

      if (activeSet) {
        await tx.claimSet.update({
          where: { id: activeSet.id },
          data: { status: 'SUPERSEDED', supersededAt: new Date() },
        });
      }

      const newSet = await tx.claimSet.create({
        data: {
          messageId,
          version: nextVersion,
          status: 'ACTIVE',
          sourceSessionId: thread.verificationSessionId,
          sourceResultId: latestResult.id,
          createdById: session.user.id,
          supersedesClaimSetId: activeSet?.id ?? null,
        },
        select: { id: true, version: true },
      });

      await tx.claim.createMany({
        data: claimRows.map((c) => ({
          claimSetId: newSet.id,
          messageId,
          position: c.position,
          text: c.text,
          status: c.status,
          sourceId: c.sourceId,
          sourceLabel: c.sourceLabel,
          sourceUrl: c.sourceUrl,
          excerpt: c.excerpt,
          confidence: c.confidence,
          confirmCount: 0,
          disputeCount: 0,
        })),
      });

      await tx.thread.update({
        where: { id: threadId },
        data: { verifiedAt: null, verifiedBy: null },
      });

      return newSet;
    });

    try {
      const { recordActivity } = await import('@/modules/activity/repository');
      await recordActivity({
        userId: session.user.id,
        type: 'CLAIM_SET_REMATERIALIZED',
        entityType: 'Thread',
        entityId: threadId,
        metadata: { claimSetVersion: rematerialized.version, sourceResultId: latestResult.id },
      });
    } catch { /* best-effort audit */ }

    revalidatePath(`/q/${thread.slug}`);
    revalidatePath(`/k/${thread.slug}`);
    revalidatePath(`/dashboard/threads/${thread.slug}`);
    void reconcileKnowledgePageForThread(threadId).catch(() => undefined);

    return actionSuccess({ claimSetId: rematerialized.id, version: rematerialized.version });
  }
);

const claimSetHistoryInput = z.object({
  threadId: z.string().cuid(),
});

async function assertThreadReadableForClaimHistory(threadId: string) {
  const session = await getSession();
  const thread = await prisma.thread.findUnique({
    where: { id: threadId },
    select: { id: true, visibility: true, deletedAt: true },
  });
  if (!thread || thread.deletedAt) throw new AppError('Thread not found', 'NOT_FOUND', 404);
  if (thread.visibility !== 'PUBLIC') {
    if (!session?.user?.id) throw new AppError('Unauthorized', 'UNAUTHORIZED', 401);
    await requireReadOrThrow(threadId, session.user.id, session.user.role);
  }
}

export const getClaimSetHistoryAction = createServerAction(
  { schema: claimSetHistoryInput, actionName: 'getClaimSetHistoryAction' },
  async ({ threadId }) => {
    await assertThreadReadableForClaimHistory(threadId);

    const sets = await prisma.claimSet.findMany({
      where: { message: { threadId, deletedAt: null } },
      select: {
        id: true,
        version: true,
        status: true,
        sourceSessionId: true,
        sourceResultId: true,
        createdAt: true,
        supersededAt: true,
        _count: { select: { claims: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
      take: 20,
    });

    return actionSuccess({ claimSets: sets });
  }
);

const claimSetClaimsInput = z.object({
  threadId: z.string().cuid(),
  claimSetId: z.string().min(1),
});

export const getClaimSetClaimsAction = createServerAction(
  { schema: claimSetClaimsInput, actionName: 'getClaimSetClaimsAction' },
  async ({ threadId, claimSetId }) => {
    await assertThreadReadableForClaimHistory(threadId);

    const claimSet = await prisma.claimSet.findFirst({
      where: { id: claimSetId, message: { threadId, deletedAt: null } },
      select: {
        id: true,
        version: true,
        status: true,
        createdAt: true,
        supersededAt: true,
        claims: {
          select: {
            id: true,
            position: true,
            text: true,
            status: true,
            sourceLabel: true,
            sourceUrl: true,
            excerpt: true,
            confidence: true,
          },
          orderBy: { position: 'asc' },
          take: 50,
        },
      },
    });
    if (!claimSet) throw new AppError('Claim set not found', 'NOT_FOUND', 404);
    return actionSuccess({ claimSet });
  }
);

const voteClaimInput = z.object({
  claimId: z.string().cuid(),
  type: z.enum(['CONFIRM', 'DISPUTE']),
});

export const voteClaimAction = createServerAction(
  { schema: voteClaimInput, actionName: 'voteClaimAction' },
  async ({ claimId, type }) => {
    const session = await requireSessionOrThrow();
    const rl = await rateLimit({ key: `vote-claim:${session.user.id}`, type: 'message' });
    if (!rl.success) throw new AppError('Too many votes, slow down', 'RATE_LIMITED', 429);

    const claim = await prisma.claim.findFirst({
      where: { id: claimId, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] },
      select: { id: true, message: { select: { threadId: true, thread: { select: { slug: true } } } } },
    });
    if (!claim || !claim.message) {
      throw new AppError('Claim not found', 'NOT_FOUND', 404);
    }

    await requireWriteOrThrow(claim.message.threadId, session.user.id, session.user.role);

    const updated = await prisma.$transaction(async (tx) => {
      // Serialize concurrent votes on the same claim to avoid lost count/status updates.
      await tx.$queryRaw`SELECT id FROM "claims" WHERE id = ${claimId} FOR UPDATE`;

      const existing = await tx.claimVote.findUnique({
        where: { claimId_userId: { claimId, userId: session.user.id } },
        select: { type: true },
      });
      const current = await tx.claim.findFirst({
        where: { id: claimId, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] },
        select: {
          confirmCount: true,
          disputeCount: true,
          message: { select: { deletedAt: true } },
        },
      });
      if (!current) throw new AppError('Claim not found', 'NOT_FOUND', 404);
      if (current.message?.deletedAt) throw new AppError('Claim not found', 'NOT_FOUND', 404);

      let confirmCount = current.confirmCount;
      let disputeCount = current.disputeCount;

      if (!existing) {
        await tx.claimVote.create({ data: { claimId, userId: session.user.id, type } });
        if (type === 'CONFIRM') confirmCount += 1;
        else disputeCount += 1;
      } else if (existing.type !== type) {
        await tx.claimVote.update({
          where: { claimId_userId: { claimId, userId: session.user.id } },
          data: { type },
        });
        if (existing.type === 'CONFIRM') confirmCount -= 1;
        else disputeCount -= 1;
        if (type === 'CONFIRM') confirmCount += 1;
        else disputeCount += 1;
      }

      const status = computeClaimStatus(confirmCount, disputeCount);
      const saved = await tx.claim.update({
        where: { id: claimId },
        data: { confirmCount, disputeCount, status },
        select: {
          id: true,
          messageId: true,
          position: true,
          text: true,
          status: true,
          sourceLabel: true,
          sourceUrl: true,
          excerpt: true,
          confidence: true,
          confirmCount: true,
          disputeCount: true,
        },
      });
      return saved;
    });

    const threadId = claim.message.threadId;
    const threadSlug = claim.message.thread?.slug;
    void reconcileKnowledgePageForThread(threadId).catch(() => undefined);
    if (threadSlug) {
      revalidatePath(`/q/${threadSlug}`);
      revalidatePath(`/k/${threadSlug}`);
      revalidatePath(`/dashboard/threads/${threadSlug}`);
    }

    return actionSuccess({ claim: toClaimSummary(updated) });
  }
);
