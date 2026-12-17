import { logger } from '@/lib/infrastructure/logger';
import { prisma } from '@/lib/infrastructure/prisma';
import { dispatch } from '@/modules/notifications/dispatcher';
import { AiCallPath } from '@/lib/services/ai-cost-classification';
import { z } from 'zod';
import { AppError } from '@/lib/utils/errors';
import { readAlreadyBilled, runGuardedWorker } from './_shared';
import type { DeepResearchJobData } from '../types';

export async function handleDeepResearchJob(data: DeepResearchJobData) {
  // zod validation for QStash payload — prevents injection / overlong queries
  const deepResearchJobSchema = z.object({
    query: z.string().min(3).max(500),
    userId: z.string().cuid(),
    collectionId: z.string().cuid().optional(),
    sessionId: z.string().cuid().optional(),
  });
  const parsed = deepResearchJobSchema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]?.message || 'Invalid deep research payload', 'VALIDATION_ERROR', 400);
  }
  const validated = parsed.data;
  if (validated.collectionId) {
    const owned = await prisma.collection.findFirst({ where: { id: validated.collectionId, userId: validated.userId } });
    if (!owned) {
      throw new AppError('Collection not found', 'NOT_FOUND', 404);
    }
  }
  logger.info('[worker:ai] deep-research job', { query: validated.query, userId: validated.userId });
  let expertiseLevel: string | undefined;
  try {
    const u = await prisma.user.findUnique({ where: { id: validated.userId }, select: { preferences: true } });
    expertiseLevel = (u?.preferences as unknown as { expertiseLevel?: string })?.expertiseLevel;
  } catch (err) {
    logger.debug('[deep-research] failed to load expertiseLevel', { error: err });
  }
  const { executeAISearch } = await import('@/modules/ai-search/service');
  const { createKeyedLlm } = await import('@/lib/ai/keyed-llm');
  const { searchWithExa, searchWithTavily } = await import('@/modules/ai-search/search-providers');
  const { prismaSearchStore } = await import('@/modules/ai-search/cache');
  const deepKeys = {
    exa: process.env.SASTRAM_EXA_KEY ?? '',
    tavily: process.env.SASTRAM_TAVILY_KEY ?? '',
    gemini: process.env.SASTRAM_GEMINI_KEY ?? process.env.GEMINI_API_KEY ?? '',
  };
  const result = await runGuardedWorker('deep-research', AiCallPath.FORUM_SEARCH_SYNTHESIZE, validated.query, () =>
    executeAISearch(
      validated.query,
      { exaMode: 'agentic', tavilyMode: 'research', sourceFilter: 'all', searchMode: 'advanced' },
      {
        llm: createKeyedLlm({ gemini: deepKeys.gemini }),
        search: {
          exa: (query, classification, config) => searchWithExa(query, classification, deepKeys.exa, config),
          tavily: async (query, classification, config) => {
            const { sources, answer } = await searchWithTavily(query, classification, deepKeys.tavily, config);
            return { sources, answer };
          },
        },
        store: prismaSearchStore(),
        expertise: expertiseLevel,
      }
    ),
    { alreadyBilled: readAlreadyBilled(data) }
  );
  if (!result.ok) return { skipped: true };

  await dispatch({
    recipients: { userIds: [validated.userId] },
    category: 'AI_INSIGHT',
    title: 'Deep research ready',
    message: `Your deep research for "${validated.query.slice(0, 60)}" is ready.`,
    data: { query: validated.query, sessionId: validated.sessionId, collectionId: validated.collectionId },
  });

  return { query: validated.query, done: true };
}
