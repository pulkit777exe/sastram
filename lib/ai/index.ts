export type { AIService, MessageInput, ImageModerationResult, GenerateTextOptions } from './types';
export { DEFAULT_THREAD_DNA, DEFAULT_CONFLICT } from './types';
export { AI_NOT_CONFIGURED_SENTINEL, isAiNotConfigured } from '@/lib/services/ai-sentinel';

// Re-export classes for direct instantiation in tests
export { GeminiService } from './gemini';
export { OpenAIService } from './openai';
export { NoOpAIService } from './noop';

import { logger } from '@/lib/infrastructure/logger';
import { getEnv } from '@/lib/config/env';
import type { AIService } from './types';
import { GeminiService } from './gemini';
import { OpenAIService } from './openai';
import { NoOpAIService } from './noop';

export function createAiService(): AIService {
  const envConfig = getEnv();
  const provider = envConfig.AI_PROVIDER;
  let key: string | undefined;
  if (provider === 'gemini') {
    key = envConfig.GEMINI_API_KEY;
  } else {
    key = envConfig.OPENAI_API_KEY;
  }

  if (!key) {
    let expectedKeyName = 'OPENAI_API_KEY';
    if (provider === 'gemini') expectedKeyName = 'GEMINI_API_KEY';
    logger.warn(
      `[AI Service] ${expectedKeyName} not set. AI features disabled.`
    );
    return new NoOpAIService();
  }

  logger.info(`[AI Service] Initializing with provider: ${provider}`);
  if (provider === 'gemini') {
    return new GeminiService(key);
  }
  return new OpenAIService(key);
}

let cachedAiService: AIService | null = null;

/** Lazy singleton accessor — construction (env read + provider client) is deferred to first use. */
export function getAiService(): AIService {
  if (cachedAiService === null) {
    cachedAiService = createAiService();
  }
  return cachedAiService;
}

/**
 * Lazy `aiService` singleton (same exported name/shape as before): a Proxy
 * that constructs the real service on first property access and delegates
 * every get/set to it (methods bound to the real instance; assignments such
 * as test stubs land on the instance).
 */
export const aiService: AIService = new Proxy({} as AIService, {
  get(_target, prop) {
    const service = getAiService();
    const value = Reflect.get(service, prop, service);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(service) : value;
  },
  set(_target, prop, value) {
    return Reflect.set(getAiService(), prop, value);
  },
  has(_target, prop) {
    return prop in getAiService();
  },
  ownKeys() {
    return Reflect.ownKeys(getAiService());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getAiService(), prop);
  },
});
