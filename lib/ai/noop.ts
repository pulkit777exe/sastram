import type { AIService, ImageModerationResult } from './types';
import { DEFAULT_THREAD_DNA, DEFAULT_CONFLICT } from './types';
import { TOXICITY_PARSE_FAILURE_SCORE } from './helpers';
import { AI_NOT_CONFIGURED_SENTINEL } from '@/lib/services/ai-sentinel';

export class NoOpAIService implements AIService {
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
  async classifyToxicity() {
    // Aligned with the parse-failure sentinel (REVIEW-equivalent, not ALLOW):
    // MLClassifier already short-circuits a missing provider key to REVIEW
    // before calling this, so no-AI deployments are unaffected — this only
    // keeps direct callers fail-closed, like moderateImageContent below.
    return TOXICITY_PARSE_FAILURE_SCORE;
  }
  async moderateImageContent(): Promise<ImageModerationResult> {
    // Moderation is fail-closed: no provider means the image is unverified, not
    // safe. The upload path deletes the blob when it sees UNKNOWN.
    return { classification: 'UNKNOWN', confidence: 0, reason: 'AI service not configured' };
  }
}
