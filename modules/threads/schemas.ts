import { z } from 'zod';
import { validatePollExpiry } from '@/modules/polls/validate';

/**
 * Base create-thread shape shared by the client form and the server action.
 *
 * No transforms or coercion here: that keeps RHF's input type identical to
 * its output type and leaves the poll-options split / date coercion to the
 * server schema in `actions.ts`. The expiry refine is client-safe because
 * `validatePollExpiry` is a pure function.
 */
export const createThreadSchema = z.object({
  title: z.string().min(3).max(120),
  visibility: z.literal('PRIVATE').optional(),
  description: z.string().max(480).optional().or(z.literal('')),
  initialMessage: z
    .string()
    .max(10000, 'Initial message must be 10000 characters or fewer')
    .optional(),
  pollQuestion: z.string().min(1).max(500).optional().or(z.literal('')),
  // Poll options arrive as a newline-separated textarea value; the server
  // schema transforms this string into `string[]` (see actions.ts).
  pollOptions: z.string().optional().or(z.literal('')),
  pollExpiresAt: z
    .string()
    .refine((value) => validatePollExpiry(value) === null, {
      message: 'Poll expiry must be in the future',
    })
    .optional()
    .or(z.literal('')),
});

export type CreateThreadInput = z.infer<typeof createThreadSchema>;
