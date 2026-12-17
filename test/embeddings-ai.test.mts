import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '@/lib/config/env';

type EmbedHandler = (args: unknown) => Promise<unknown>;

const genaiState = vi.hoisted(() => ({
  handler: null as EmbedHandler | null,
  constructedKeys: [] as string[],
  calls: [] as unknown[],
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      embedContent: async (args: unknown) => {
        genaiState.calls.push(args);
        if (!genaiState.handler) throw new Error('no fake embedContent handler installed');
        return genaiState.handler(args);
      },
    };
    constructor(opts: { apiKey?: string }) {
      genaiState.constructedKeys.push(opts?.apiKey ?? '');
    }
  },
}));

import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  embedText,
  embedTexts,
  isEmbeddingConfigured,
  knowledgePageEmbeddingSource,
  threadEmbeddingSource,
  toVectorLiteral,
} from '@/lib/ai/embeddings';

const vec = (value = 0.1, length = EMBEDDING_DIMENSIONS): number[] =>
  Array.from({ length }, () => value);

const okResult = () => ({ embeddings: [{ values: vec() }] });

function setKeys(gemini?: string, sastram?: string): void {
  if (gemini === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = gemini;
  if (sastram === undefined) delete process.env.SASTRAM_GEMINI_KEY;
  else process.env.SASTRAM_GEMINI_KEY = sastram;
  resetEnvCache();
}

const savedGemini = process.env.GEMINI_API_KEY;
const savedSastram = process.env.SASTRAM_GEMINI_KEY;

describe('lib/ai/embeddings', () => {
  beforeEach(() => {
    genaiState.calls.length = 0;
    genaiState.handler = async () => okResult();
    setKeys('test-gemini-key');
  });

  afterEach(() => {
    setKeys(savedGemini, savedSastram);
  });

  describe('configuration', () => {
    it('reports configured when a Gemini key is present', () => {
      expect(isEmbeddingConfigured()).toBe(true);
    });

    it('reports unconfigured with no keys and embedText resolves null without an API call', async () => {
      setKeys(undefined, undefined);
      expect(isEmbeddingConfigured()).toBe(false);
      await expect(embedText('hello')).resolves.toBeNull();
      expect(genaiState.calls).toHaveLength(0);
    });

    it('prefers SASTRAM_GEMINI_KEY and rebuilds the client when the key changes', async () => {
      const before = genaiState.constructedKeys.length;
      setKeys(undefined, 'sastram-key');
      await embedText('hello');
      expect(genaiState.constructedKeys.slice(before)).toContain('sastram-key');

      const mid = genaiState.constructedKeys.length;
      setKeys('rotated-gemini-key', undefined);
      await embedText('hello again');
      expect(genaiState.constructedKeys.slice(mid)).toContain('rotated-gemini-key');
    });
  });

  describe('embedText', () => {
    it('normalizes whitespace and sends model + dimensionality config', async () => {
      const result = await embedText('  hello\n\t  world  ');
      expect(result?.model).toBe('gemini-embedding-001:1');
      expect(result?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
      const call = genaiState.calls[0] as {
        model: string;
        contents: string;
        config: Record<string, unknown>;
      };
      expect(call.model).toBe(EMBEDDING_MODEL);
      expect(call.contents).toBe('hello world');
      expect(call.config.outputDimensionality).toBe(EMBEDDING_DIMENSIONS);
    });

    it('passes taskType through when supplied', async () => {
      await embedText('doc', undefined, 'RETRIEVAL_DOCUMENT');
      const call = genaiState.calls[0] as { config: Record<string, unknown> };
      expect(call.config.taskType).toBe('RETRIEVAL_DOCUMENT');
    });

    it('returns null for blank text without calling the API', async () => {
      await expect(embedText('   \n\t ')).resolves.toBeNull();
      expect(genaiState.calls).toHaveLength(0);
    });

    it('accepts the alternate single-embedding response shape', async () => {
      genaiState.handler = async () => ({ embedding: { values: vec(0.2) } });
      const result = await embedText('hello');
      expect(result?.embedding[0]).toBe(0.2);
    });

    it('returns null when the vector has the wrong dimensionality', async () => {
      genaiState.handler = async () => ({ embeddings: [{ values: vec(0.1, 3) }] });
      await expect(embedText('hello')).resolves.toBeNull();
    });

    it('returns null when the response carries no values at all', async () => {
      genaiState.handler = async () => ({ embeddings: [] });
      await expect(embedText('hello')).resolves.toBeNull();
    });

    it('returns null for non-finite values', async () => {
      const bad = vec();
      bad[10] = Number.NaN;
      genaiState.handler = async () => ({ embeddings: [{ values: bad }] });
      await expect(embedText('hello')).resolves.toBeNull();
    });

    it('returns null when the provider call keeps failing (after retry)', async () => {
      genaiState.handler = async () => {
        throw new Error('provider boom');
      };
      await expect(embedText('hello')).resolves.toBeNull();
      expect(genaiState.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('embedTexts', () => {
    it('embeds sequentially, yielding null for blank entries', async () => {
      const results = await embedTexts(['one', '   ', 'three']);
      expect(results).toHaveLength(3);
      expect(results[0]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
      expect(results[1]).toBeNull();
      expect(results[2]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
      expect(genaiState.calls).toHaveLength(2);
    });

    it('returns an empty array for empty input', async () => {
      await expect(embedTexts([])).resolves.toEqual([]);
    });
  });

  describe('toVectorLiteral', () => {
    it('formats a valid vector as a pgvector literal', () => {
      const v = vec(0);
      v[0] = 1;
      v[1] = -2.5;
      expect(toVectorLiteral(v)).toBe(`[${v.join(',')}]`);
      expect(toVectorLiteral(v).startsWith('[1,-2.5,0,')).toBe(true);
    });

    it('throws for wrong dimensionality', () => {
      expect(() => toVectorLiteral(vec(0.1, 3))).toThrow(/expected 768-dim vector, got 3/);
    });

    it('throws for non-array input', () => {
      expect(() => toVectorLiteral(null as unknown as number[])).toThrow(/non-array/);
    });

    it('throws for non-finite values', () => {
      const bad = vec();
      bad[5] = Number.POSITIVE_INFINITY;
      expect(() => toVectorLiteral(bad)).toThrow(/non-finite/);
    });
  });

  describe('source builders', () => {
    it('threadEmbeddingSource joins non-blank parts in name/summary/description order', () => {
      expect(threadEmbeddingSource('Title', 'Summary', 'Desc')).toBe('Title\nSummary\nDesc');
      expect(threadEmbeddingSource('Title', null, 'Desc')).toBe('Title\nDesc');
      expect(threadEmbeddingSource('Title', '   ', undefined)).toBe('Title');
      expect(threadEmbeddingSource('', null, null)).toBe('');
    });

    it('knowledgePageEmbeddingSource joins thread name and content', () => {
      expect(knowledgePageEmbeddingSource('Thread', 'Content')).toBe('Thread\nContent');
      expect(knowledgePageEmbeddingSource('', 'Content')).toBe('Content');
      expect(knowledgePageEmbeddingSource('Thread', '')).toBe('Thread');
    });
  });
});
