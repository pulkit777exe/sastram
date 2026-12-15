import { Type, type Schema } from '@google/genai';
import { z } from 'zod';
import { threadDnaSchema } from '@/lib/schemas/thread-dna';

/**
 * Single source for the structured-output operation shapes. Each operation is
 * defined ONCE as a zod schema; provider wire formats are derived here:
 *  - toGeminiSchema: GoogleGenAI responseSchema (Type enum, string item bounds)
 *  - toOpenAIStrictSchema: OpenAI strict json_schema (additionalProperties:false,
 *    every property required, optional fields as nullable unions)
 * The hand parsers in helpers.ts still validate returned text afterwards.
 */
export const threadDnaOperationSchema = threadDnaSchema;

export const resolutionScoreSchema = z.object({
  score: z.number().int().min(0).max(100),
});

export const conflictSchema = z.object({
  hasConflict: z.boolean(),
  conflictingMessages: z.tuple([z.number().int(), z.number().int()]).optional(),
  reason: z.string().optional(),
});

export const toxicitySchema = z.object({
  toxicity: z.number().min(0).max(1),
});

export const imageModerationSchema = z.object({
  classification: z.enum(['SAFE', 'NSFW', 'UNKNOWN']),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
});

type JsonSchema = Record<string, unknown>;

function asRecord(value: unknown): JsonSchema {
  return value !== null && typeof value === 'object' ? (value as JsonSchema) : {};
}

// z.number().int() emits safe-integer bounds in JSON Schema; provider schema
// subsets reject/absorb them poorly, so drop the sentinel bounds only.
function cleanBounds(node: JsonSchema): { minimum?: number; maximum?: number } {
  const out: { minimum?: number; maximum?: number } = {};
  if (typeof node.minimum === 'number' && node.minimum !== Number.MIN_SAFE_INTEGER) out.minimum = node.minimum;
  if (typeof node.maximum === 'number' && node.maximum !== Number.MAX_SAFE_INTEGER) out.maximum = node.maximum;
  return out;
}

function toJsonSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema) as JsonSchema;
  delete json.$schema;
  return json;
}

function tupleItems(node: JsonSchema): JsonSchema | undefined {
  const prefixItems = node.prefixItems;
  if (Array.isArray(prefixItems) && prefixItems.length > 0) {
    return asRecord(prefixItems[0]);
  }
  return undefined;
}

// --- Gemini converter -------------------------------------------------------

const GEMINI_TYPE: Record<string, Type> = {
  object: Type.OBJECT,
  array: Type.ARRAY,
  string: Type.STRING,
  integer: Type.INTEGER,
  number: Type.NUMBER,
  boolean: Type.BOOLEAN,
};

function toGeminiNode(node: JsonSchema): Schema {
  const out: Schema = {};
  const rawTypes = Array.isArray(node.type) ? node.type : [node.type];
  const primaryType = rawTypes.find((t) => t !== 'null') ?? rawTypes[0];
  if (typeof primaryType === 'string') {
    out.type = GEMINI_TYPE[primaryType];
  }
  if (rawTypes.includes('null')) {
    out.nullable = true;
  }
  if (Array.isArray(node.enum)) {
    out.enum = node.enum.filter((v): v is string => typeof v === 'string');
    out.format = 'enum';
  }
  const geminiBounds = cleanBounds(node);
  if (geminiBounds.minimum !== undefined) out.minimum = geminiBounds.minimum;
  if (geminiBounds.maximum !== undefined) out.maximum = geminiBounds.maximum;
  if (typeof node.minItems === 'number') out.minItems = String(node.minItems);
  if (typeof node.maxItems === 'number') out.maxItems = String(node.maxItems);
  if (node.properties !== null && typeof node.properties === 'object') {
    const props: Record<string, Schema> = {};
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>)) {
      props[key] = toGeminiNode(asRecord(value));
    }
    out.properties = props;
  }
  if (Array.isArray(node.required)) {
    out.required = node.required.filter((v): v is string => typeof v === 'string');
  }
  const items = asRecord(node.items);
  const tupleItem = tupleItems(node);
  if (Object.keys(items).length > 0 && items !== undefined && node.items !== false) {
    out.items = toGeminiNode(items);
  } else if (tupleItem) {
    out.items = toGeminiNode(tupleItem);
  }
  return out;
}

export function toGeminiSchema(schema: z.ZodType): Schema {
  return toGeminiNode(toJsonSchema(schema));
}

// --- OpenAI strict converter --------------------------------------------------

function toOpenAINode(node: JsonSchema, forceRequired?: boolean): JsonSchema {
  const out: JsonSchema = {};
  const rawTypes = Array.isArray(node.type) ? node.type : [node.type];
  const primaryType = rawTypes.find((t) => t !== 'null') ?? rawTypes[0];
  const nullable = forceRequired === false || rawTypes.includes('null');

  if (primaryType !== undefined) {
    out.type = nullable ? [primaryType, 'null'] : primaryType;
  }
  if (Array.isArray(node.enum)) {
    out.enum = node.enum;
    if (nullable && typeof primaryType === 'string') {
      out.type = [primaryType, 'null'];
    }
  }
  const openAiBounds = cleanBounds(node);
  if (openAiBounds.minimum !== undefined) out.minimum = openAiBounds.minimum;
  if (openAiBounds.maximum !== undefined) out.maximum = openAiBounds.maximum;
  if (typeof node.minItems === 'number') out.minItems = node.minItems;
  if (typeof node.maxItems === 'number') out.maxItems = node.maxItems;

  if (node.properties !== null && typeof node.properties === 'object') {
    const requiredList = Array.isArray(node.required) ? (node.required as string[]) : [];
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>)) {
      // Strict mode: every property is required; non-required (optional in
      // zod) fields become nullable unions instead of being omittable.
      props[key] = toOpenAINode(asRecord(value), requiredList.includes(key));
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }

  const items = asRecord(node.items);
  const tupleItem = tupleItems(node);
  if (node.items !== undefined && node.items !== false && Object.keys(items).length > 0) {
    out.items = toOpenAINode(items);
  } else if (tupleItem) {
    out.items = toOpenAINode(tupleItem);
  }
  return out;
}

export function toOpenAIStrictSchema(schema: z.ZodType): Record<string, unknown> {
  return toOpenAINode(toJsonSchema(schema));
}

export interface StructuredOutputFormat {
  name: string;
  schema: Record<string, unknown>;
}

export function openAiFormat(name: string, schema: z.ZodType): StructuredOutputFormat {
  return { name, schema: toOpenAIStrictSchema(schema) };
}
