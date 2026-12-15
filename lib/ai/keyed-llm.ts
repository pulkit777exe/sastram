import { getEnv } from '@/lib/config/env';
import { logger } from '@/lib/infrastructure/logger';
import { isQuotaError } from '@/lib/utils/errors';
import type { LlmAdapter } from '@/modules/ai-search/ports';
import { GeminiService } from './gemini';
import { OpenAIService } from './openai';

/** Keyed options for generateText — kept so existing callers/tests keep compiling. */
export interface GenOptions {
  geminiKey: string;
  openaiKey?: string;
  model: string;
  jsonMode?: boolean;
  signal?: AbortSignal;
}

export interface KeyedLlmKeys {
  gemini: string;
  openai?: string;
}

/**
 * Gemini-first text generation with OpenAI failover on quota errors only.
 * Thin over the provider services (formerly lib/ai/text.ts raw-fetch seam);
 * the OpenAI fallback always uses the configured OPENAI_MODEL, as before.
 */
export async function generateText(prompt: string, opts: GenOptions): Promise<string> {
  const gemini = new GeminiService(opts.geminiKey);
  try {
    return await gemini.generateText(prompt, {
      model: opts.model,
      jsonMode: opts.jsonMode,
      signal: opts.signal,
    });
  } catch (err) {
    if (opts.openaiKey && isQuotaError(err)) {
      logger.warn('[ai-search] Gemini over quota, failing over to OpenAI', { error: err instanceof Error ? err.message : String(err) });
      const openai = new OpenAIService(opts.openaiKey);
      return openai.generateText(prompt, {
        model: getEnv().OPENAI_MODEL,
        jsonMode: opts.jsonMode,
        signal: opts.signal,
      });
    }
    throw err;
  }
}

/**
 * Build the pipeline LLM adapter from raw keys. The OpenAI key falls back to
 * env at call time, matching the old per-phase `openaiKey ?? getEnv()` default.
 */
export function createKeyedLlm(keys: KeyedLlmKeys): LlmAdapter {
  return {
    generateText: (prompt, opts) =>
      generateText(prompt, {
        geminiKey: keys.gemini,
        openaiKey: keys.openai ?? getEnv().OPENAI_API_KEY,
        model: opts?.model ?? getEnv().GEMINI_LITE_MODEL,
        jsonMode: opts?.jsonMode,
        signal: opts?.signal,
      }),
  };
}
