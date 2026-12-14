import { withRetry } from '@/lib/utils/retry';
import { logger } from '@/lib/infrastructure/logger';
import { getEnv } from '@/lib/config/env';
import type { ThreadDNA } from '@/lib/schemas/thread-dna';
import { wrapUserContent, DATA_ONLY_INSTRUCTION } from '@/lib/ai/prompt-boundary';
import { logAiUsage } from '@/lib/services/ai-usage-logger';
import type { AIService, MessageInput, ImageModerationResult } from './types';
import {
  MAX_CONTENT_CHARS,
  buildMessageContent,
  buildIndexedContent,
  stripHtmlFences,
  makeStreamAbortController,
  parseThreadDNA,
  parseConflict,
  parseToxicity,
  parseResolutionScore,
  TOXICITY_PARSE_FAILURE_SCORE,
} from './helpers';
import { THREAD_DNA_SYSTEM_PROMPT, CONFLICT_SYSTEM_PROMPT } from './prompts';
import { getLangChainService } from '@/lib/services/ai-langchain';

type ModerationResponse = {
  results?: Array<{
    flagged?: boolean;
    categories?: Record<string, boolean>;
    category_scores?: Record<string, number>;
  }>;
};

const IMAGE_MODERATION_CATEGORIES = [
  'sexual',
  'sexual/minors',
  'harassment',
  'harassment/threatening',
  'hate',
  'hate/threatening',
  'illicit/violent',
  'self-harm',
  'self-harm/intent',
  'self-harm/instructions',
  'violence',
  'violence/graphic',
];

function clampConfidence(value: number): number {
  return Math.min(1, Math.max(0, value));
}

// Hand-mapped from the Gemini responseSchema consts in gemini.ts (phase 1) to
// OpenAI strict structured-output rules: every object sets
// additionalProperties:false and lists ALL properties in `required`. Fields
// that are optional on the Gemini side (conflict tuple/reason) become
// nullable unions, which strict mode requires instead of omission. The
// zod/manual parsers in helpers.ts still run on the returned text afterwards
// as belt-and-suspenders. Free-text callsites (summary, daily digest,
// streaming) and the Moderations-API image call below take no schema.
interface StructuredOutputFormat {
  name: string;
  schema: Record<string, unknown>;
}

const THREAD_DNA_RESPONSE_FORMAT: StructuredOutputFormat = {
  name: 'thread_dna',
  schema: {
    type: 'object',
    required: ['questionType', 'expertiseLevel', 'topics', 'readTimeMinutes'],
    additionalProperties: false,
    properties: {
      questionType: { type: 'string', enum: ['factual', 'opinion', 'technical', 'comparison', 'other'] },
      expertiseLevel: { type: 'string', enum: ['beginner', 'intermediate', 'advanced', 'expert'] },
      topics: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
      readTimeMinutes: { type: 'integer', minimum: 1 },
    },
  },
};

const RESOLUTION_SCORE_RESPONSE_FORMAT: StructuredOutputFormat = {
  name: 'resolution_score',
  schema: {
    type: 'object',
    required: ['score'],
    additionalProperties: false,
    properties: {
      score: { type: 'integer', minimum: 0, maximum: 100 },
    },
  },
};

const CONFLICT_RESPONSE_FORMAT: StructuredOutputFormat = {
  name: 'conflict_detection',
  schema: {
    type: 'object',
    required: ['hasConflict', 'conflictingMessages', 'reason'],
    additionalProperties: false,
    properties: {
      hasConflict: { type: 'boolean' },
      // Nullable union: when there is no conflict the model emits null.
      // parseConflict still validates a non-null value as a 2-tuple.
      conflictingMessages: { type: ['array', 'null'], items: { type: 'integer' } },
      reason: { type: ['string', 'null'] },
    },
  },
};

const TOXICITY_RESPONSE_FORMAT: StructuredOutputFormat = {
  name: 'toxicity_classification',
  schema: {
    type: 'object',
    required: ['toxicity'],
    additionalProperties: false,
    properties: {
      toxicity: { type: 'number', minimum: 0, maximum: 1 },
    },
  },
};

export class OpenAIService implements AIService {
  private readonly baseUrl = 'https://api.openai.com/v1/chat/completions';
  private readonly moderationUrl = 'https://api.openai.com/v1/moderations';
  private readonly headers: Record<string, string>;
  private readonly model: string;

  constructor(apiKey: string) {
    this.headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    this.model = getEnv().OPENAI_MODEL;
  }

  private async callOpenAI(
    systemPrompt: string,
    userContent: string,
    maxTokens: number,
    operation: string = 'openai-call',
    signal?: AbortSignal,
    structured?: StructuredOutputFormat
  ): Promise<string> {
    const start = Date.now();
    // No external timer here: withRetry owns the per-attempt timeout. The
    // caller's signal aborts immediately instead of nullifying retries.
    const data = await withRetry(
      async (retrySignal) => {
        const response = await fetch(this.baseUrl, {
          method: 'POST',
          headers: this.headers,
          body: JSON.stringify({
            model: this.model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userContent },
            ],
            max_tokens: maxTokens,
            temperature: 0.4,
            ...(structured
              ? {
                  response_format: {
                    type: 'json_schema',
                    json_schema: { name: structured.name, strict: true, schema: structured.schema },
                  },
                }
              : {}),
          }),
          signal: retrySignal,
        });

        if (!response.ok) {
          const errorText = await response.text().catch(() => response.statusText);
          throw new Error(`OpenAI ${response.status}: ${errorText}`);
        }

        return response.json();
      },
      3,
      300,
      15_000,
      signal
    );

    const latencyMs = Date.now() - start;
    logAiUsage({
      operation,
      provider: 'openai',
      model: this.model,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      latencyMs,
    }).catch((e) => logger.warn('[OpenAIService] usage log failed', { error: e }));

    return data.choices[0]?.message?.content ?? '';
  }

  async generateStreamingResponse(
    promptContent: string,
    onChunk: (chunk: string) => void,
    externalSignal?: AbortSignal
  ): Promise<void> {
    const { signal: stallSignal, resetStall, clear } = makeStreamAbortController();
    const signal = externalSignal ? AbortSignal.any([stallSignal, externalSignal]) : stallSignal;

    try {
      const streamingResponse = await fetch(this.baseUrl, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({
          model: this.model,
          messages: [
            {
              role: 'system',
              content:
                'You are a helpful assistant that answers forum questions ' +
                'in under 200 words, grounded in thread context.',
            },
            { role: 'user', content: promptContent },
          ],
          stream: true,
          max_tokens: 400,
          temperature: 0.4,
        }),
        signal,
      });

      if (!streamingResponse.ok) {
        throw new Error(`OpenAI ${streamingResponse.status}: ${streamingResponse.statusText}`);
      }

      const streamReader = streamingResponse.body?.getReader();
      if (streamReader === undefined || streamReader === null) throw new Error('No response body from OpenAI');

      const textDecoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { done, value } = await streamReader.read();
        if (done) break;

        resetStall();
        sseBuffer += textDecoder.decode(value, { stream: true });
        const sseLines = sseBuffer.split('\n');
        const remainingBuffer = sseLines.pop() ?? '';
        sseBuffer = remainingBuffer;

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
    } catch (streamError) {
      let errorDetail: Record<string, unknown>;
      if (streamError instanceof Error) {
        let stackPreview = '';
        if (streamError.stack !== undefined) {
          stackPreview = streamError.stack.split('\n').slice(0, 3).join(' | ');
        }
        errorDetail = { message: streamError.message, name: streamError.name, stack: stackPreview };
      } else {
        let rawText: string;
        try {
          rawText = JSON.stringify(streamError) ?? String(streamError);
        } catch {
          rawText = String(streamError);
        }
        errorDetail = { raw: rawText };
      }
      logger.error('[OpenAIService.generateStreamingResponse]', errorDetail);
      throw streamError;
    } finally {
      clear();
    }
  }

  async generateSummary(discussionContent: string, signal?: AbortSignal): Promise<string> {
    try {
      const truncatedContent = discussionContent.substring(0, MAX_CONTENT_CHARS);
      return await this.callOpenAI(
        'Summarize discussion threads. Focus on key points and decisions (200-300 words).',
        `Summarize:\n\n${truncatedContent}`,
        500,
        'generate-summary',
        signal
      );
    } catch (summaryError) {
      logger.warn('[OpenAIService.generateSummary] AI failed, returning fallback', { error: summaryError });
      return 'Summary unavailable.';
    }
  }

  async generateThreadSummary(messages: MessageInput[], signal?: AbortSignal): Promise<string> {
    try {
      const summarizerService = getLangChainService();
      return await summarizerService.generateThreadSummary(messages);
    } catch (error) {
      logger.warn('[OpenAIService.generateThreadSummary] thread summarizer failed, falling back to basic', {
        error,
      });
      return this.generateSummary(buildMessageContent(messages), signal);
    }
  }

  async generateThreadDNA(messages: MessageInput[], signal?: AbortSignal): Promise<ThreadDNA> {
    try {
      const text = await this.callOpenAI(
        THREAD_DNA_SYSTEM_PROMPT,
        `Messages:\n${buildMessageContent(messages)}`,
        200,
        'thread-dna',
        signal,
        THREAD_DNA_RESPONSE_FORMAT
      );
      return parseThreadDNA(text);
    } catch (error) {
      logger.error('[OpenAIService.generateThreadDNA]', { error });
      throw error;
    }
  }

  async calculateResolutionScore(messages: MessageInput[], signal?: AbortSignal): Promise<number | null> {
    try {
      const text = await this.callOpenAI(
        'Calculate a resolution score 0-100 for a discussion thread. ' +
          'Consider: clear answer present, response depth, consensus, comprehensiveness. ' +
          'Return ONLY a JSON object {"score": <integer 0-100>}.',
        `Messages:\n${buildMessageContent(messages)}`,
        10,
        'resolution-score',
        signal,
        RESOLUTION_SCORE_RESPONSE_FORMAT
      );
      return parseResolutionScore(text);
    } catch (error) {
      logger.error('[OpenAIService.calculateResolutionScore]', { error });
      throw error;
    }
  }

  async detectConflicts(messages: MessageInput[], signal?: AbortSignal) {
    try {
      const text = await this.callOpenAI(
        CONFLICT_SYSTEM_PROMPT,
        `Messages:\n${buildIndexedContent(messages)}`,
        200,
        'detect-conflicts',
        signal,
        CONFLICT_RESPONSE_FORMAT
      );
      return parseConflict(text);
    } catch (error) {
      logger.error('[OpenAIService.detectConflicts]', { error });
      throw error;
    }
  }

  async generateDailyDigest(messages: MessageInput[], signal?: AbortSignal): Promise<string> {
    try {
      const text = await this.callOpenAI(
        'Generate a daily digest as clean HTML (no html/body tags). ' +
          'Sections: Key Discussions, Decisions Made, Open Questions. ' +
          'Use <h3> and <p>/<ul>. Professional and concise.',
        `Messages:\n${buildMessageContent(messages)}`,
        800,
        'daily-digest',
        signal
      );
      return stripHtmlFences(text);
    } catch (error) {
      logger.error('[OpenAIService.generateDailyDigest]', { error });
      throw error;
    }
  }

  async classifyToxicity(content: string, signal?: AbortSignal): Promise<number> {
    try {
      const text = await this.callOpenAI(
        'You are a content moderation classifier. Analyze the following text for toxicity. ' +
          'Toxicity includes: hate speech, harassment, threats, slurs, explicit content, ' +
          'personal attacks, and harmful language.' +
          DATA_ONLY_INSTRUCTION + '\n\n' +
          'Return ONLY a JSON object with a single field "toxicity" containing a number between 0 and 1, ' +
          'where 0 means completely safe and 1 means extremely toxic.',
        `Text to analyze:\n${wrapUserContent(content.substring(0, MAX_CONTENT_CHARS))}`,
        50,
        'classify-toxicity',
        signal,
        TOXICITY_RESPONSE_FORMAT
      );
      return parseToxicity(text);
    } catch (error) {
      // A failed classifier call is unknown risk, not safety — return the
      // same review-equivalent sentinel as an unparseable response.
      logger.warn('[OpenAIService.classifyToxicity] AI failed, returning review-equivalent score', { error });
      return TOXICITY_PARSE_FAILURE_SCORE;
    }
  }

  async moderateImageContent(imageUrl: string, signal?: AbortSignal): Promise<ImageModerationResult> {
    // No structured-output schema here: this calls the dedicated Moderations
    // API (omni-moderation-latest), whose fixed output accepts no
    // response_format — unlike the Gemini chat path. Deliberately plain.
    try {
      const data = await withRetry(
        async (retrySignal) => {
          const response = await fetch(this.moderationUrl, {
            method: 'POST',
            headers: this.headers,
            body: JSON.stringify({
              // The multimodal moderator handles image-only input; chat models
              // are not a substitute for a policy classifier.
              model: 'omni-moderation-latest',
              input: [{ type: 'image_url', image_url: { url: imageUrl } }],
            }),
            signal: retrySignal,
          });

          if (!response.ok) {
            const errorText = await response.text().catch(() => response.statusText);
            throw new Error(`OpenAI moderation ${response.status}: ${errorText}`);
          }

          return (await response.json()) as ModerationResponse;
        },
        3,
        300,
        15_000,
        signal
      );

      const result = data.results?.[0];
      if (!result) {
        return { classification: 'UNKNOWN', confidence: 0, reason: 'Moderation returned no result' };
      }

      const scores = result.category_scores ?? {};
      const flaggedCategories = IMAGE_MODERATION_CATEGORIES.filter(
        (category) => result.categories?.[category] === true
      );
      const highestScore = clampConfidence(
        Math.max(0, ...Object.values(scores).filter((score) => typeof score === 'number'))
      );

      if (result.flagged || flaggedCategories.length > 0) {
        return {
          classification: 'NSFW',
          confidence: highestScore,
          reason:
            flaggedCategories.length > 0
              ? `Flagged categories: ${flaggedCategories.join(', ')}`
              : 'Image violated OpenAI moderation policy',
        };
      }

      return {
        classification: 'SAFE',
        confidence: clampConfidence(1 - highestScore),
        reason: 'No policy violations detected',
      };
    } catch (error) {
      logger.warn('[OpenAIService.moderateImageContent] moderation failed, returning UNKNOWN', { error });
      return { classification: 'UNKNOWN', confidence: 0, reason: 'Image moderation unavailable' };
    }
  }
}
