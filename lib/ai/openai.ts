import { withRetry } from '@/lib/utils/retry';
import { logger } from '@/lib/infrastructure/logger';
import { getEnv } from '@/lib/config/env';
import type { ThreadDNA } from '@/lib/schemas/thread-dna';
import { wrapUserContent, DATA_ONLY_INSTRUCTION } from '@/lib/ai/prompt-boundary';
import type { AIService, MessageInput, ImageModerationResult, GenerateTextOptions } from './types';
import {
  threadDnaOperationSchema,
  resolutionScoreSchema,
  conflictSchema,
  toxicitySchema,
  openAiFormat,
  type StructuredOutputFormat,
} from './schemas';
import { formatStreamError, logAiUsageSafe, readOpenAiSseStream } from './transport';
import { generateThreadSummaryWithService } from './summarize';
import {
  MAX_CONTENT_CHARS,
  buildMessageContent,
  buildIndexedContent,
  stripHtmlFences,
  makeStreamAbortController,
  parseThreadDNA,
  parseConflict,
  parseToxicityStrict,
  parseResolutionScore,
} from './helpers';
import { THREAD_DNA_SYSTEM_PROMPT, CONFLICT_SYSTEM_PROMPT } from './prompts';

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

// Derived from the shared zod operation schemas (lib/ai/schemas.ts) via the
// OpenAI strict converter: additionalProperties:false, ALL properties
// required, optional fields as nullable unions. The zod/manual parsers in
// helpers.ts still run on the returned text afterwards as belt-and-suspenders.
// Free-text callsites (summary, daily digest, streaming) and the
// Moderations-API image call below take no schema.
const THREAD_DNA_RESPONSE_FORMAT: StructuredOutputFormat = openAiFormat('thread_dna', threadDnaOperationSchema);
const RESOLUTION_SCORE_RESPONSE_FORMAT: StructuredOutputFormat = openAiFormat('resolution_score', resolutionScoreSchema);
const CONFLICT_RESPONSE_FORMAT: StructuredOutputFormat = openAiFormat('conflict_detection', conflictSchema);
const TOXICITY_RESPONSE_FORMAT: StructuredOutputFormat = openAiFormat('toxicity_classification', toxicitySchema);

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
    maxTokens: number | undefined,
    operation: string = 'openai-call',
    signal?: AbortSignal,
    structured?: StructuredOutputFormat,
    jsonMode?: boolean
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
            ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
            temperature: 0.4,
            ...(structured
              ? {
                  response_format: {
                    type: 'json_schema',
                    json_schema: { name: structured.name, strict: true, schema: structured.schema },
                  },
                }
              : jsonMode
                ? { response_format: { type: 'json_object' } }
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
    logAiUsageSafe(
      {
        operation,
        provider: 'openai',
        model: this.model,
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        latencyMs,
      },
      '[OpenAIService] usage log failed'
    );

    return data.choices[0]?.message?.content ?? '';
  }

  async generateText(prompt: string, opts?: GenerateTextOptions): Promise<string> {
    // Single configured model: opts.model is a Gemini-side concept (the
    // keyed-LLM failover always pairs a Gemini model request with this
    // service's configured OpenAI model, matching the old text.ts seam).
    const text = await this.callOpenAI(
      '',
      prompt,
      undefined,
      opts?.operation ?? 'generate-text',
      opts?.signal,
      undefined,
      opts?.jsonMode
    );
    return text.trim();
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

      await readOpenAiSseStream(streamingResponse.body, onChunk, { resetStall });
    } catch (streamError) {
      logger.error('[OpenAIService.generateStreamingResponse]', formatStreamError(streamError));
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
      return await generateThreadSummaryWithService(this, messages, signal);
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
    // Contract: throw on AI-call failure or unparseable output. MLClassifier
    // catches throws as degraded REVIEW (fail-open past regex), so failures
    // are never disguised as a toxicity score.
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
    const score = parseToxicityStrict(text);
    if (score === null) {
      throw new Error('unparseable-toxicity-response');
    }
    return score;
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
