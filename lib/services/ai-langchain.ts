import { GoogleGenAI } from '@google/genai';
import { withRetry } from '@/lib/utils/retry';
import { logger } from '@/lib/infrastructure/logger';
import { getEnv } from '@/lib/config/env';
import { logAiUsage } from '@/lib/services/ai-usage-logger';
import type { MessageInput } from '@/lib/ai';

// Map-reduce thread summarizer over the direct provider calls (same shapes
// as lib/ai/gemini.ts / openai.ts). The module/export names are retained for
// existing importers; LangChain itself is no longer used — chunking is a
// small hand-rolled splitter with the same size/overlap budget as before.

const MAX_CHUNK_CHARS = 8000; // fits within Gemini 8k context window with headroom
const CHUNK_OVERLAP_CHARS = 500; // preserves sentence continuity across boundaries
const MAX_CHUNKS = 20;

function formatMessage(message: MessageInput): string {
  let timestampPrefix = '';
  if (message.createdAt !== undefined && message.createdAt !== null) {
    timestampPrefix = `[${new Date(message.createdAt).toISOString()}] `;
  }
  let replyIndent = '';
  if (message.depth !== undefined && message.depth !== null && message.depth > 0) {
    replyIndent = '  (reply) ';
  }
  const senderName = message.sender?.name ?? 'Unknown';
  const formattedContent = `${timestampPrefix}${replyIndent}${senderName}: ${message.content}`;
  return formattedContent.substring(0, MAX_CHUNK_CHARS);
}

const SPLIT_SEPARATORS = ['\n\n', '\n', '. ', ' '] as const;

function splitText(text: string): string[] {
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const windowEnd = Math.min(start + MAX_CHUNK_CHARS, text.length);
    if (windowEnd === text.length) {
      chunks.push(text.slice(start));
      break;
    }
    // Prefer a separator break in the second half of the window so chunks
    // stay reasonably full; fall back to a hard cut mid-text.
    const searchFrom = start + Math.floor(MAX_CHUNK_CHARS / 2);
    let end = windowEnd;
    for (const separator of SPLIT_SEPARATORS) {
      const separatorIndex = text.lastIndexOf(separator, windowEnd);
      if (separatorIndex >= searchFrom) {
        end = separatorIndex + separator.length;
        break;
      }
    }
    chunks.push(text.slice(start, end));
    // Slide back by the overlap for continuity, always making progress.
    start = Math.max(end - CHUNK_OVERLAP_CHARS, start + 1);
  }
  return chunks;
}

function splitIntoChunks(messages: MessageInput[]): string[] {
  const chunks: string[] = [];
  for (const message of messages) {
    chunks.push(...splitText(formatMessage(message)));
  }
  return chunks;
}

const MAP_PROMPT_PREFIX =
  'Summarize the following discussion messages concisely. Focus on key points, decisions, and important information:\n\n';
const MAP_PROMPT_SUFFIX = '\n\nConcise summary:';
const REDUCE_PROMPT_PREFIX =
  'Combine these partial summaries into a comprehensive summary of the discussion. Focus on key themes, decisions, and important information. Keep it concise but comprehensive (200-400 words):\n\n';
const REDUCE_PROMPT_SUFFIX = '\n\nFinal summary:';

function buildMapPrompt(context: string): string {
  return MAP_PROMPT_PREFIX + context + MAP_PROMPT_SUFFIX;
}

function buildReducePrompt(context: string): string {
  return REDUCE_PROMPT_PREFIX + context + REDUCE_PROMPT_SUFFIX;
}

interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
}

type InvokeModel = (prompt: string, usage: UsageTotals) => Promise<string>;

function createGeminiInvoker(apiKey: string, model: string): InvokeModel {
  const ai = new GoogleGenAI({ apiKey });
  return async (prompt, usage) => {
    const result = await withRetry(
      (signal) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: { abortSignal: signal, maxOutputTokens: 2048, temperature: 0.3 },
        }),
      3,
      300,
      15_000
    );
    usage.inputTokens += result.usageMetadata?.promptTokenCount ?? 0;
    usage.outputTokens += result.usageMetadata?.candidatesTokenCount ?? 0;
    return result.text ?? '';
  };
}

function createOpenAiInvoker(apiKey: string, model: string): InvokeModel {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  return async (prompt, usage) => {
    const data = await withRetry(
      async (signal) => {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 2048,
            temperature: 0.3,
          }),
          signal,
        });
        if (!response.ok) {
          const errorText = await response.text().catch(() => response.statusText);
          throw new Error(`OpenAI ${response.status}: ${errorText}`);
        }
        return response.json();
      },
      3,
      300,
      15_000
    );
    usage.inputTokens += data.usage?.prompt_tokens ?? 0;
    usage.outputTokens += data.usage?.completion_tokens ?? 0;
    return data.choices?.[0]?.message?.content ?? '';
  };
}

export interface LangChainAIService {
  generateThreadSummary(messages: MessageInput[]): Promise<string>;
}

function createThreadSummaryService(
  invoke: InvokeModel,
  usageProvider: string,
  usageModel: string
): LangChainAIService {
  return {
    async generateThreadSummary(messages: MessageInput[]): Promise<string> {
      if (messages.length === 0) {
        return 'No messages to summarize.';
      }

      const limitedChunks = splitIntoChunks(messages).slice(0, MAX_CHUNKS);

      logger.info(`[thread-summarizer] Summarizing ${messages.length} messages in ${limitedChunks.length} chunks`);

      const usage: UsageTotals = { inputTokens: 0, outputTokens: 0 };
      const start = Date.now();

      const summaries = await Promise.all(
        limitedChunks.map((chunk) => invoke(buildMapPrompt(chunk), usage))
      );

      const combinedSummary = await invoke(buildReducePrompt(summaries.join('\n\n')), usage);

      logAiUsage({
        operation: 'thread-summary',
        provider: usageProvider,
        model: usageModel,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        latencyMs: Date.now() - start,
      }).catch((loggingError) => logger.warn('[thread-summarizer] usage log failed', { error: loggingError }));

      return combinedSummary;
    },
  };
}

let summarizerService: LangChainAIService | null = null;

export function getLangChainService(): LangChainAIService {
  if (summarizerService !== null) return summarizerService;

  const envConfig = getEnv();
  const providerName = envConfig.AI_PROVIDER;
  let apiKey: string | undefined = undefined;
  if (providerName === 'gemini') {
    apiKey = envConfig.GEMINI_API_KEY;
  } else {
    apiKey = envConfig.OPENAI_API_KEY;
  }

  if (apiKey === undefined || apiKey.length === 0) {
    logger.warn('[thread-summarizer] AI provider not configured');
    throw new Error('AI provider not configured');
  }

  if (providerName === 'gemini') {
    const model = envConfig.GEMINI_FLASH_MODEL;
    summarizerService = createThreadSummaryService(createGeminiInvoker(apiKey, model), 'gemini', model);
  } else {
    const model = envConfig.OPENAI_MODEL;
    summarizerService = createThreadSummaryService(createOpenAiInvoker(apiKey, model), 'openai', model);
  }

  return summarizerService;
}
