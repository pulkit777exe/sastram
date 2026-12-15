import { z } from 'zod';
import { MAX_PAGE_SIZE } from '@/lib/config/constants';

export const userIdSchema = z.object({
  userId: z.string().cuid(),
});

export const threadIdSchema = z.object({
  threadId: z.string().cuid(),
});

export const messageIdSchema = z.object({
  messageId: z.string().cuid(),
});

// MAX_PAGE_SIZE (lib/config/constants) is the single source for the page-size cap.
const MAX_PAGINATION_LIMIT = MAX_PAGE_SIZE;

export const paginationSchema = z.object({
  limit: z.number().int().positive().max(MAX_PAGINATION_LIMIT).optional(),
  offset: z.number().int().nonnegative().optional(),
});
