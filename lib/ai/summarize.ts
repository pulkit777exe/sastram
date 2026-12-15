import { logger } from '@/lib/infrastructure/logger';
import type { AIService, MessageInput } from './types';

// Hand-rolled map-reduce thread summarizer (formerly lib/services/ai-langchain;
// LangChain itself was already removed). The invoker is the AIService instance
// the caller already holds (`this` in GeminiService/OpenAIService), so there is
// no provider singleton and no env-key re-read on this path.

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

export async function generateThreadSummaryWithService(
  service: AIService,
  messages: MessageInput[],
  signal?: AbortSignal
): Promise<string> {
  if (messages.length === 0) {
    return 'No messages to summarize.';
  }

  const limitedChunks = splitIntoChunks(messages).slice(0, MAX_CHUNKS);

  logger.info(`[thread-summarizer] Summarizing ${messages.length} messages in ${limitedChunks.length} chunks`);

  const invoke = (prompt: string): Promise<string> =>
    service.generateText(prompt, { signal, operation: 'thread-summary' });

  const summaries = await Promise.all(limitedChunks.map((chunk) => invoke(MAP_PROMPT_PREFIX + chunk + MAP_PROMPT_SUFFIX)));

  return invoke(REDUCE_PROMPT_PREFIX + summaries.join('\n\n') + REDUCE_PROMPT_SUFFIX);
}
