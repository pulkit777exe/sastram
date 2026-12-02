import { z } from 'zod';

const reportCategoryValues = [
  'SPAM',
  'HARASSMENT',
  'MISINFORMATION',
  'ADULT_CONTENT',
  'OTHER',
] as const;

export const createReportSchema = z.object({
  messageId: z.string().cuid('Invalid message ID'),
  category: z.enum(reportCategoryValues),
  details: z.string().max(500, 'Details must be less than 500 characters').optional(),
});



export const getReportDetailsSchema = z.object({
  reportId: z.string().cuid('Invalid report ID'),
});

const suspensionDurationValues = ['1h', '6h', '24h', '3d', '7d', '30d'] as const;

const resolveActionValues = ['DISMISS', 'REMOVE_MESSAGE', 'WARN_USER', 'SUSPEND_USER', 'BAN_USER'] as const;
const reporterOutcomeValues = ['NO_VIOLATION', 'ACTION_TAKEN', 'INSUFFICIENT_EVIDENCE', 'WRONG_CHANNEL', 'ALREADY_RESOLVED'] as const;

export const resolveReportSchema = z
  .object({
    reportId: z.string().cuid('Invalid report ID'),
    action: z.enum(resolveActionValues),
    note: z.string().trim().max(500, 'Please keep the note under 500 characters').optional().default(''),
    notifyReporter: z.boolean().default(true),
    duration: z.enum(suspensionDurationValues).optional(),
    reporterOutcomeCategory: z.enum(reporterOutcomeValues).optional(),
  })
  .superRefine((value, ctx) => {
    const isDismiss = value.action === 'DISMISS';
    if (isDismiss) {
      return;
    }
    const noteLength = value.note.trim().length;
    const needsNote = noteLength < 10;
    if (needsNote) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['note'],
        message: 'Please provide a resolution note',
      });
    }
  });

export const myReportsFiltersSchema = z.object({
  limit: z.number().int().positive().max(50).optional().default(20),
  offset: z.number().int().nonnegative().optional().default(0),
});

export const createReportAppealSchema = z.object({
  reportId: z.string().cuid('Invalid report ID'),
  reason: z.string().trim().min(10, 'Please provide at least 10 characters').max(1000, 'Reason must be less than 1000 characters'),
});

export const resolveReportAppealSchema = z.object({
  reportId: z.string().cuid('Invalid report ID'),
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(500).optional().default(''),
});

export type CreateReportInput = z.infer<typeof createReportSchema>;
export type ResolveReportInput = z.infer<typeof resolveReportSchema>;
export type MyReportsFiltersInput = z.infer<typeof myReportsFiltersSchema>;
export type CreateReportAppealInput = z.infer<typeof createReportAppealSchema>;
export type ResolveReportAppealInput = z.infer<typeof resolveReportAppealSchema>;
