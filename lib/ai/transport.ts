import { logger } from '@/lib/infrastructure/logger';
import { logAiUsage, type LogAiUsageParams } from '@/lib/services/ai-usage-logger';

/**
 * Shared provider transport plumbing: streaming SSE reading, stream-error
 * formatting, fire-and-forget usage logging, and HTTP status extraction.
 * Provider classes keep their own SDK/fetch calls but share these mechanics.
 */

/** Read an HTTP-ish status off a thrown provider error (default 502). */
export function getErrorStatus(error: unknown, fallback = 502): number {
  if (error instanceof Error && 'status' in error) {
    const maybeStatus = (error as { status?: unknown }).status;
    if (typeof maybeStatus === 'number') {
      return maybeStatus;
    }
  }
  return fallback;
}

/** Compact error detail for streaming failure logs (shared by both providers). */
export function formatStreamError(streamError: unknown): Record<string, unknown> {
  if (streamError instanceof Error) {
    let stackPreview = '';
    if (streamError.stack !== undefined && streamError.stack !== null) {
      stackPreview = streamError.stack.split('\n').slice(0, 3).join(' | ');
    }
    return { message: streamError.message, name: streamError.name, stack: stackPreview };
  }
  let rawText: string;
  try {
    rawText = JSON.stringify(streamError) ?? String(streamError);
  } catch {
    rawText = String(streamError);
  }
  return { raw: rawText };
}

/** logAiUsage never throws by contract; still guard the fire-and-forget path. */
export function logAiUsageSafe(params: LogAiUsageParams, logLabel: string): void {
  logAiUsage(params).catch((e) => logger.warn(logLabel, { error: e }));
}

/**
 * Consume an OpenAI-style SSE stream: parse `data:` lines, skip [DONE] and
 * malformed chunks, emit delta content via onChunk. resetStall (optional) is
 * invoked per network read so stall timers track provider liveness.
 */
export async function readOpenAiSseStream(
  body: ReadableStream<Uint8Array> | null,
  onChunk: (chunk: string) => void,
  opts?: { resetStall?: () => void }
): Promise<void> {
  const streamReader = body?.getReader();
  if (streamReader === undefined || streamReader === null) throw new Error('No response body from OpenAI');

  const textDecoder = new TextDecoder();
  let sseBuffer = '';

  while (true) {
    const { done, value } = await streamReader.read();
    if (done) break;

    opts?.resetStall?.();
    sseBuffer += textDecoder.decode(value, { stream: true });
    const sseLines = sseBuffer.split('\n');
    sseBuffer = sseLines.pop() ?? '';

    for (const sseLine of sseLines) {
      const trimmedLine = sseLine.trim();
      if (!trimmedLine.startsWith('data: ')) continue;
      const jsonPayload = trimmedLine.slice(6).trim();
      if (jsonPayload === '[DONE]') continue;
      try {
        const parsedPayload = JSON.parse(jsonPayload);
        const deltaText = parsedPayload.choices[0]?.delta?.content;
        if (deltaText !== undefined && deltaText !== null && deltaText.length > 0) onChunk(deltaText);
      } catch {
        // Malformed SSE chunk — skip silently
      }
    }
  }
}
