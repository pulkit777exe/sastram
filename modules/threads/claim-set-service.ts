import { prisma } from '@/lib/infrastructure/prisma';
import { AppError } from '@/lib/utils/errors';
import { buildClaimRowsFromEvidence, computeClaimStatus } from '@/modules/claims';
import { parseAiSearchEvidence, parseAiSearchSources } from '@/modules/ai-search/schemas';

/**
 * Claim-set domain ops extracted from threads/actions.ts (behavior-preserving).
 * Auth, rate-limit, and thread-access gates stay in the action layer; these
 * functions assume authorized input and preserve the original AppErrors.
 */

export interface VoteClaimDomainArgs {
  claimId: string;
  userId: string;
  type: 'CONFIRM' | 'DISPUTE';
}

export async function voteClaimDomain({ claimId, userId, type }: VoteClaimDomainArgs) {
  return prisma.$transaction(async (tx) => {
    // Serialize concurrent votes on the same claim to avoid lost count/status updates.
    await tx.$queryRaw`SELECT id FROM "claims" WHERE id = ${claimId} FOR UPDATE`;

    const existing = await tx.claimVote.findUnique({
      where: { claimId_userId: { claimId, userId } },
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
      await tx.claimVote.create({ data: { claimId, userId, type } });
      if (type === 'CONFIRM') confirmCount += 1;
      else disputeCount += 1;
    } else if (existing.type !== type) {
      await tx.claimVote.update({
        where: { claimId_userId: { claimId, userId } },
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
}

export interface RematerializeClaimSetDomainArgs {
  threadId: string;
  userId: string;
}

export interface RematerializeClaimSetDomainResult {
  claimSetId: string;
  version: number;
  slug: string;
}

export async function rematerializeClaimSetDomain({
  threadId,
  userId,
}: RematerializeClaimSetDomainArgs): Promise<RematerializeClaimSetDomainResult> {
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
    where: { id: thread.verificationSessionId, userId, deletedAt: null },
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
        createdById: userId,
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
      userId,
      type: 'CLAIM_SET_REMATERIALIZED',
      entityType: 'Thread',
      entityId: threadId,
      metadata: { claimSetVersion: rematerialized.version, sourceResultId: latestResult.id },
    });
  } catch { /* best-effort audit */ }

  return { claimSetId: rematerialized.id, version: rematerialized.version, slug: thread.slug };
}
