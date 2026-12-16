# Lib Directory

## Overview

Core utilities, services, and infrastructure code. The backbone of the application.

## Top-level Files

- `thread-access.ts` - Thread authorization primitive (`requireReadOrThrow`, `requireWriteOrThrow`, `requireManageOrThrow`, `requireReadOrRedirect`, `ThreadAccessPolicy`; boolean views `canAccessThread`/`canManageThread`, `visibilityFilter`)

## Subdirectories

### `lib/config/`

Environment variables, permissions, routes, constants.

- `env.ts` - Zod-validated environment variables (`serverEnvSchema` + `fullyClientSafeSchema`)
- `permissions.ts` - Role-based access control single seam (`canModerate`, `isAdmin`, `requireAdmin`, `requireModerator`, `assertAdminOrThrow`)
- `routes.ts` - API route definitions (`ROUTES.THREAD(slug)` → `/dashboard/threads/${slug}`)
- `constants.ts` - Shared constants (`FILE_LIMITS`, `DEFAULT_PAGE_SIZE=50`, `MAX_PAGE_SIZE=100`; `MS_PER_DAY`/`MS_PER_WEEK` removed — zero importers)
- `resend.ts` - Resend email client

### `lib/services/`

Business logic services.

- `ai-langchain.ts` - **Deleted (wave-6)** → `lib/ai/summarize.ts` (hand-rolled map-reduce now takes the caller's `AIService`; no LangChain dependency remains)
- `ai-spend-cap.ts` - Dollar-based daily AI spend limit ($5.00 via Redis `INCRBYFLOAT`, `enforceAiSpendCap` checks AND increments)
- `ai-usage-logger.ts` - Per-request token/cost logging (`AiUsageLog`)
- `ai-cost-classification.ts` - Request cost tiering (CHEAP/EXPENSIVE)
- `ai-sentinel.ts` - AI-not-configured guard
- `daily-quota.ts` - `consumeQuota(kind)` + `refundDailyQuota` (floor-0, never throws) over the QUOTAS table: inline 3/user/thread/day, analysis 30/user/day, image_moderation 20/user/day, search 20/user/day
- `outbox.ts` - Transactional outbox (`enqueueOutbox` in-tx + `relayPendingOutbox`: query-level exhausted exclusion, deferred≠attempt-burn, conditional stamp, 45s deadline). Integrated for thread creation (in-tx rows) and the message `@sai` background path (wave-7 primary atomic: moderation processor writes the unstamped `generate-ai-inline` row in-tx; relay publishes ≤5 min, dedup by `messageId`; worker bills quota+spend when unstamped, persists limit reply on quota denial)
- `data-retention.ts` - Retention purge helpers
- `digest.ts` - Email digest generation/sending (daily-digest cron route)
- `embeddings.ts` - Thread/KnowledgePage embedding backfill (100/day pace wired via `EMBEDDING_BACKFILL_MAX_PER_RUN`) + thread relations
- `new-account-limits.ts` - New-account write limits (fail-closed when account-age evaluation unavailable)
- `safe-fetch.ts` - SSRF-safe fetch helper
- `auth.ts` - Better Auth configuration
- `auth-client.ts` - Client-side auth
- `email.ts` - Resend email sending
- `moderation.ts` - Content moderation pipeline (RateLimitFilter, RegexFilter, MLClassifier, ContextualAnalyzer, MessageModerationPipeline)
- `image-moderation.ts` - Shared image NSFW moderation for upload routes (quota + spend cap + AI check)
- `moderation-sla.ts` - SLA metrics only — pending report counts (24h/72h buckets) + average first-response time (`getSlaMetrics`)
- `content-safety.ts` - HTML sanitization, file validation, SSRF `isSafePublicUrl`
- `rate-limit.ts` - Redis rate limiting with in-memory fallback (buckets: auth, api, upload, message, newsletter, report)
- `queue.ts` - QStash job enqueueing (`CRITICAL_JOBS = email` → 3 retries, default 1); generic `enqueueJob<T extends JobType>(jobType, JobPayloadMap[T])`
- `job-dedup.ts` - Job deduplication
- `idempotency.ts` - Idempotency keys
- `counter-reconciliation.ts` - Denormalized counter repair (`likeCount`, `messageCount`)
- `soft-delete-purge.ts` - Purges soft-deleted users after 30 days
- `usage-check.ts` - Usage limit checks
- `user-memory.ts` - Daily expertiseLevel inference (update-threads cron refreshes up to 50 recently-active users + on-demand refresh on forum-search/thread creation; `threadDna` + `AiSearchSession.queryType`)
- `knowledge-promotion.ts` - Auto-promotes PUBLIC, verified, current threads with `resolutionScore > 85` and a real `aiSummary` into `KnowledgePage`; demotes pages whose thread stops qualifying and bumps `version` only on content change

### `lib/infrastructure/`

Database, cache, logging.

- `prisma.ts` - Prisma Client (Neon adapter on Neon hosts, PrismaPg otherwise; global singleton)
- `logger.ts` - Pino-backed structured logging (JSON lines to stdout) behind the preserved `logger` facade; `scrub()`/`safeContext()` still run before emit (masks emails, tokens, secrets; bare `Error` lands under `err`), ALS `requestId` injected
- `redis-upstash.ts` - Upstash REST Redis (quotas, rate limits, idempotency, spend cap, job dedup). Only Redis client — there is no ioredis/TCP client and no `redis.ts`.

### `lib/ai/`

Provider-agnostic AI layer (there is no `lib/services/ai.ts`).

- `embedding-config.ts` - Embedding model/caps + backfill pacing constants (`EMBEDDING_BACKFILL_MAX_PER_RUN=100`)
- `embeddings.ts` - Embedding helpers (`embedText`, `isEmbeddingConfigured`)
- `index.ts` - `createAiService()` provider selection (Gemini / OpenAI / NoOp) + barrel exports; `aiService` is a lazy Proxy singleton (constructs on first access)
- `gemini.ts` / `openai.ts` / `noop.ts` - Providers (summaries, DNA, resolution scores, conflicts, streaming, image NSFW)
- `prompts.ts` - Prompt templates
- `prompt-boundary.ts` - LLM prompt injection defense delimiters
- `helpers.ts` - AI helpers (`cleanJsonText`, `withRetry`, timeouts)
- `transport.ts` - Shared provider plumbing (SSE reading, stream-error formatting, usage logging, error status)
- `schemas.ts` - Single Zod source for structured-output schemas + converters to Gemini/OpenAI formats
- `summarize.ts` - Map-reduce thread summarizer (`generateThreadSummaryWithService(service, …)`; formerly `lib/services/ai-langchain.ts`)
- `keyed-llm.ts` - Keyed raw-text seam (`createKeyedLlm`/`generateText`, Gemini→OpenAI failover; replaces deleted `text.ts`)
- `guard.ts` - `checkAiGuards` / `runGuardedAi` / `checkCronSpendCaps` (quota→spend→gate, one order)
- `types.ts` - AI types

### `lib/utils/`

Genuinely shared utility functions.

- `server-action.ts` - `createServerAction`, `withValidation` wrappers (standard envelope: `ok`/`data`/`error`/`errorCode` always present; `fieldErrors` only on validation failure; shared `toActionErrorCode` exported here)
- `api-response.ts` - `ok()`, `fail()` API response helpers + `withErrorHandling`
- `errors.ts` - Error types (`AppError`, `handleError`, `prismaErrorMessage`)
- `slug.ts` - Generic `slugify()` (thread slugs live in `modules/threads/slug.ts`)
- `file-upload.ts` - Upload helpers (UUID keys, MIME sniff)
- `password-validation.ts` - Password rules
- `retry.ts` - Retry with backoff (`withRetry`)
- `cn.ts` - Tailwind class merging (`cn()`)
- `toast.ts` - User-facing toast notifications
- `client-logger.ts` - Client-side logging
- `api-interceptor.ts` - Client API interceptor
- `validation-common.ts` - Shared Zod fragments (pagination, `computeHasMore`)
- `format.ts` - Shared formatting helpers (history labels, notification grouping)
- `request-ip.ts` - Shared IP extraction (`getRequestIp`) for rate-limit keys
- `sse.ts` - SSE single owner (`sseChunk` / `sseEvent` / `createSSEStream` / `parseSSE`)
- `resolution-explanation.ts` - Resolution-score explanation helpers
- `safe-redirect.ts` - Safe redirect/URL helpers
- `sql-statements.ts` - Shared SQL statement fragments
- `view-transitions.ts` - `isViewTransitionsEnabled()` + `supportsViewTransitions()`

### `lib/schemas/`

Zod validation schemas.

- `api.ts` - API request/response schemas
- `thread-dna.ts` - Thread DNA output schema
- `user-preferences.ts` - User preference schema (expertise level + legacy moat keys accepted for compatibility)

### `lib/queue/`

Background job definitions and handlers (AI job types in `config.ts` plus the `email` job).

- `config.ts` - `AIJobType` enum (10 values)
- `types.ts` - Job data interfaces + keyed `JobPayloadMap` (incl. `email: EmailJobData`); `JobType = keyof JobPayloadMap`. Payloads carry ids (`messageIds`/`messageId`), workers refetch rows
- `registry.ts` - `jobHandlers` map — the single registration seam
- `workers/ai-jobs.ts` - Coalesced AI job handlers (summary, DNA, score, conflicts, digest, staleness, insight notifications, deep research)
- `workers/ai-inline.worker.ts` - Streaming @sai handler (reuse-check first; unstamped jobs bill inline quota before spend, quota denial → persisted `AI_REPLY_LIMIT_CONTENT` reply, spend denial → quota refund; legacy `alreadyBilled` skips both)
- `workers/email.worker.ts` - Email job handler
- `workers/embeddings.worker.ts` - Embedding backfill worker
- `workers/_shared.ts` - `runGuardedWorker` + `readAlreadyBilled` (spend+gate skip, warn-log)
- `workers/index.ts` - Handler re-exports
- Inline execution: `runJobInline` in `lib/services/queue.ts` (`QSTASH_DEV=true` only; in production with QStash unconfigured jobs are dropped unless `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true`)

### `lib/middleware/`

- `moderation.ts` - `requireModerator()`, `requireAdmin()`
- `cron-auth.ts` - Cron Bearer token verification (`verifyCronAuth`, timing-safe)
- `ai-guard-route.ts` - `guardAiRoute` (session→rate→thread access read/write→precheck→guards, SSE-aware; access runs before quota/spend)

### `lib/db/`

- `pagination.ts` - Cursor-based pagination (uses denormalized `thread.messageCount`, not `COUNT(*)`)

### `lib/observability/`

- `request-context.ts` + `sentry.ts` - Request context + Sentry helpers

### `lib/public-content/`

- `thread.ts` - Public thread/knowledge reads (`getPublicKnowledgeBySlug` full-gate recheck) + suppression thresholds

### `lib/thread-access/`

- `client.ts` - Client-side thread-access views (the server primitive remains `lib/thread-access.ts`)

### `lib/attachments/`

- `service.ts` + `ports.ts` + `adapters/vercel-blob.ts` + `adapters/ai-moderation.ts` - Vercel Blob storage port/adapters

### `lib/types/`

- `index.ts` - Shared client-side types (Message, Sender, Attachment, Poll, etc.)

## Removed Files

The following files no longer exist (removed during refactor):

- `lib/ai/text.ts` - Raw-text seam (deleted wave-6; callers migrated to `aiService.generateText` / `lib/ai/keyed-llm.ts`)
- `lib/services/ai-langchain.ts` - Map-reduce summarizer (deleted wave-6 → `lib/ai/summarize.ts`)
- `lib/services/blob.ts` - Vercel Blob wrapper (removed; see `lib/attachments/`)
- `lib/infrastructure/redis-connection.ts` + `redis-pubsub.ts` - Consolidated (only `redis-upstash.ts` remains; no TCP pub/sub)
- `lib/infrastructure/redis.ts` - Does not exist (Upstash REST only)
- `lib/services/ai.ts` - Does not exist (AI lives in `lib/ai/`)
- `lib/motion.ts` - Does not exist (framer-motion variants were inlined; no shared motion module)
- `lib/dedupe.ts` - Deleted (process-global cache) — replaced with React `cache()`; job dedup lives in `lib/services/job-dedup.ts`
- `lib/infrastructure/query-cache.ts` - Dead code (no consumers)
- `lib/utils/index.ts` - Unnecessary barrel export (consumers use direct imports)
- `lib/sanitize.ts` - Moved to `modules/ai-search/sanitize.ts` (single consumer)
- `lib/utils/mention-parser.ts` - Moved to `modules/messages/mention-parser.ts` (domain logic)
- `lib/utils/confidence-decay.ts` - Moved to `modules/threads/confidence-decay.ts` (domain logic)
- `lib/utils/prompt-boundary.ts` - Moved to `lib/ai/prompt-boundary.ts` (AI security)
- `lib/utils/cron-auth.ts` - Moved to `lib/middleware/cron-auth.ts` (infrastructure)
- `lib/utils/render-content.tsx` - Moved to `components/thread/render-content.tsx` (UI component)
- `lib/utils/slug.ts` - `buildThreadSlug` moved to `modules/threads/slug.ts` (domain logic)

## Testing Notes

Services have Vitest unit tests covering moderation, schemas, content safety, rate limiting, and AI quotas (run with `bun run test`).
