import { prisma } from '@/lib/infrastructure/prisma';
import { AppError } from '@/lib/utils/errors';
import { buildThreadSlug } from './slug';
import { sanitizeUserContent } from '@/lib/services/content-safety';
import { moderateThreadContent } from '@/lib/services/moderation';
import { buildClaimRowsFromEvidence } from '@/modules/claims';
import { parseAiSearchEvidence, parseAiSearchSources } from '@/modules/ai-search/schemas';
import { infraThreadSideEffects } from './infra-effects';

/**
 * Verification-thread domain op extracted from threads/actions.ts
 * (behavior-preserving). Auth, new-account, and rate-limit gates stay in
 * the action layer; this function assumes authorized input and preserves
 * the original AppErrors.
 */

export interface CreateVerificationThreadDomainArgs {
  sessionId: string;
  resultId: string;
  purpose: 'verify' | 'discussion';
  title?: string;
  userId: string;
}

function buildVerificationInitialMessage(query: string, synthesis: string): string {
  const q = query.trim();
  const s = synthesis.trim();
  const body = s || 'No synthesized answer available.';
  const content = q ? `AI search: ${q}\n\n${body}` : body;
  return content.slice(0, 10000);
}

export async function createVerificationThreadDomain({ sessionId, resultId, purpose, title, userId }: CreateVerificationThreadDomainArgs) {
  const aiSession = await prisma.aiSearchSession.findFirst({
    where: { id: sessionId, userId: userId, deletedAt: null },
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
    userId: userId,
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
        createdBy: userId,
        visibility: 'PUBLIC',
        verificationSessionId: purpose === 'verify' ? sessionId : null,
        messageCount: 1,
        messages: {
          create: {
            content: safeInitial,
            senderId: userId,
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
        createdById: userId,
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
  return { slug: created.thread.slug, threadId: created.thread.id, messageId: created.messageId };
}
