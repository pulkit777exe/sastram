import { z } from 'zod';
import type { Citation, ConflictInfo, ResearchEvidence, Source } from './types';

// Mirrors the interfaces in ./types.ts exactly. Read-back helpers drop invalid
// items instead of throwing: stored Json may predate a field, and one bad
// entry must not lose the whole array.
export const citationSchema = z.object({
  marker: z.number(),
  sourceId: z.string(),
});

const nullToUndefined = <T,>(schema: z.ZodType<T>) =>
  schema.nullish().transform((value) => value ?? undefined);

export const sourceSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  domain: z.string(),
  snippet: z.string(),
  text: z.string(),
  publishedDate: nullToUndefined(z.string()),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  confidence: z.number(),
  isOutdated: z.boolean(),
  provider: z.string(),
  sourceLabel: nullToUndefined(z.string()),
  tierLabel: nullToUndefined(z.string()),
  contentFetched: z.boolean(),
});

export const researchEvidenceSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  claim: z.string(),
  excerpt: nullToUndefined(z.string()),
  confidence: nullToUndefined(z.number()),
});

export const conflictDataSchema = z.object({
  detected: z.boolean(),
  description: z.string(),
  sideA: z.string(),
  sideB: z.string(),
});

function parseArrayItems<T>(schema: z.ZodType<T>, value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  const parsed: T[] = [];
  for (const item of value) {
    const result = schema.safeParse(item);
    if (result.success) parsed.push(result.data);
  }
  return parsed;
}

export function parseAiSearchCitations(value: unknown): Citation[] {
  return parseArrayItems(citationSchema, value);
}

export function parseAiSearchSources(value: unknown): Source[] {
  return parseArrayItems(sourceSchema, value);
}

export function parseAiSearchFollowUps(value: unknown): string[] {
  return parseArrayItems(z.string(), value);
}

export function parseAiSearchEvidence(value: unknown): ResearchEvidence[] {
  return parseArrayItems(researchEvidenceSchema, value);
}

export function parseAiSearchConflictData(value: unknown): ConflictInfo | null {
  const result = conflictDataSchema.safeParse(value);
  return result.success ? result.data : null;
}
