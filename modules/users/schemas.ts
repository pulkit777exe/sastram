import { z } from 'zod';
import { isSafePublicUrl } from '@/lib/services/content-safety';

/**
 * Profile-update shape shared by the settings form and the server action.
 *
 * Field definitions are copied verbatim from the former inline server
 * schema in `actions.ts` (lengths, optional/empty unions, `.trim()`
 * transforms, and the website SSRF refine) so client and server
 * validation stay identical; the action handler's sanitization remains
 * server-only. Unlike threads, `.trim()` maps string->string, so RHF's
 * input and output types stay the same and no server-side `.extend()`
 * split is needed. `isSafePublicUrl` is pure (URL parsing only); its
 * module already ships to client components elsewhere.
 */
export const profileUpdateSchema = z.object({
  name: z.string().trim().max(50).optional().or(z.literal('')),
  bio: z.string().trim().max(500).optional().or(z.literal('')),
  location: z.string().trim().max(100).optional().or(z.literal('')),
  website: z.string().url().or(z.literal('')).optional().or(z.literal('')).refine((v) => !v || isSafePublicUrl(v), { message: 'Invalid or unsafe URL' }),
  twitter: z.string().trim().max(50).optional().or(z.literal('')),
  github: z.string().trim().max(50).optional().or(z.literal('')),
});

export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;
