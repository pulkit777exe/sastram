import type { AIService, ImageModerationResult } from './types';
import { DEFAULT_THREAD_DNA, DEFAULT_CONFLICT } from './types';
import { AI_NOT_CONFIGURED_SENTINEL } from '@/lib/services/ai-sentinel';

export class NoOpAIService implements AIService {
  async generateText() {
    return AI_NOT_CONFIGURED_SENTINEL;
  }
  async generateSummary() {
    return AI_NOT_CONFIGURED_SENTINEL;
  }
  async generateThreadSummary() {
    return AI_NOT_CONFIGURED_SENTINEL;
  }
  async generateDailyDigest() {
    return AI_NOT_CONFIGURED_SENTINEL;
  }
  async generateThreadDNA() {
    return DEFAULT_THREAD_DNA;
  }
  async calculateResolutionScore() {
    return null;
  }
  async detectConflicts() {
    return DEFAULT_CONFLICT;
  }
  async generateStreamingResponse(unusedPrompt: string, onChunk: (chunk: string) => void) {
    onChunk(AI_NOT_CONFIGURED_SENTINEL);
  }
  async classifyToxicity(_content?: string, _signal?: AbortSignal): Promise<number> {
    // Throw for contract consistency: MLClassifier short-circuits a missing
    // provider key before calling this, and catches throws as degraded REVIEW.
    throw new Error('ai-not-configured');
  }
  async moderateImageContent(): Promise<ImageModerationResult> {
    // Moderation is fail-closed: no provider means the image is unverified, not
    // safe. The upload path deletes the blob when it sees UNKNOWN.
    return { classification: 'UNKNOWN', confidence: 0, reason: 'AI service not configured' };
  }
}
