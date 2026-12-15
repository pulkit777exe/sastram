// text-embedding-004 was shut down 2026-01-14. gemini-embedding-001 is the
// drop-in replacement: same embedContent API, taskType + outputDimensionality
// supported, 768-dim truncation; announced shutdown 2028-05-14.
export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_MODEL_VERSION = '1';
export const EMBEDDING_MODEL_ID = `${EMBEDDING_MODEL}:${EMBEDDING_MODEL_VERSION}`;
export const EMBEDDING_DIMENSIONS = 768;

// Caps to stay within Neon/Upstash/Gemini free quotas.
// Total vectors = THREAD_EMBEDDING_CAP + KNOWLEDGE_EMBEDDING_CAP.
export const THREAD_EMBEDDING_CAP = 2000;
export const KNOWLEDGE_EMBEDDING_CAP = 500;
export const TOTAL_EMBEDDING_CAP = THREAD_EMBEDDING_CAP + KNOWLEDGE_EMBEDDING_CAP;

// Backfill batch sizing (kept small to respect daily AI/cron budgets).
// Default per-job batch when a payload omits batchSize; the embeddings
// worker clamps any payload value to at most 25.
export const EMBEDDING_BACKFILL_BATCH_SIZE = 10;
// Per-target ceiling enforced by runEmbeddingBackfill on every invocation.
// The update-threads cron enqueues 4 thread jobs of 25 (= 100/day), so this
// cap sits above the worker's per-job clamp as a safety bound, not the pace.
export const EMBEDDING_BACKFILL_MAX_PER_RUN = 100;
