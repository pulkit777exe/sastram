# Sastram Architecture

Sastram is an AI-powered community forum where questions get **resolved**, not just answered. It combines traditional forum features with a live knowledge resolution engine — AI searches across the web, synthesizes results, detects conflicts, and assigns AI-estimated resolution scores (human-verified where marked). The community validates and challenges AI output; confidence in a score's freshness decays separately. Knowledge compounds over time through verified resolutions, workspace collections, deep research, and community jury appeals.

This is the single canonical architecture reference. Counts are intentionally not hard-coded here; inspect `prisma/schema.prisma`, `modules/`, `app/api/`, and `test/` for the current inventory.

Core moat capabilities (deep research and challenge mode remain user-gated where applicable; collections, graph, source provenance, and verified resolution/trust decay are always available):

- **Verified Resolution** (`Thread.verifiedAt/By`) — thread creator, MODERATOR, or ADMIN `markThreadVerified` server action confirms AI score; cron skips high-confidence verified threads. **`verifiedAt` clearing rules:** a changed AI summary clears `verifiedAt`/`verifiedBy`; a new resolution score clears them **only when the score value changed** (same-value re-scores preserve verification); claim-set rematerialization clears them unconditionally
- **Source Provenance 2.0** (`StreamingText` drawer) — tier, confidence, freshness, provider, contentFetched all visible
- **Collections** (`Collection` + `CollectionItem`) — save threads + searches to workspaces, export as Markdown with `[n]` footnotes (always available)
- **Graph Explorer** (`/dashboard/graph`) — `ThreadRelation` similarity ≥ 0.7 visualized via `force-graph` canvas (dynamic import, 360–560px, drag/zoom)
- **Canvas** (`/dashboard/canvas?left=&right=`) — side-by-side compare via `crossReference` tier sort + conflict detection (AI-estimated diff signals)
- **Deep Research** (`GENERATE_DEEP_RESEARCH` job) — async multi-source advanced research (Tavily `research` + Exa; QStash inline in dev, async in prod), user-gated via `deepResearchEnabled`
- **Memory** (`User.preferences.expertiseLevel`) — daily inference (the `update-threads` cron refreshes up to 50 recently-active users, plus on-demand refresh on forum-search/thread creation) from `threadDna` + `AiSearchSession`, injected in `synthesis` prompt (AI-estimated/inferred personalization)
- **KnowledgePage** — PUBLIC, non-deleted, non-outdated, human-verified threads with `resolutionScore > 85`, a real `aiSummary`, and no `DISPUTED`/`CONTESTED` claims on non-deleted messages are auto-promoted; pages whose thread stops meeting those rules (including claim-driven ineligibility) are demoted/unserved. Public rendering rechecks the full gate (`knowledgeEligibleThreadWhere` in `lib/public-content/thread.ts:getPublicKnowledgeBySlug`, including score > 85 / verified / not-outdated / no blocking claims) and requires current `aiSummary === synthesizedContent`, in addition to cron/global reconciliation and targeted best-effort per-thread reconciliation (see `docs/PROMOTION_SYSTEM.md`)
- **Community Jury** (`AppealVote` + 3 random `MODERATOR` 2/3 majority) — replaces single-admin appeal
- **Code Runner** (`code-runner.tsx`) — fenced JS/TS blocks run client-side in an iframe served from `/code-sandbox` and sandboxed with `sandbox="allow-scripts"` only, so execution has an opaque origin with no app DOM/cookies/storage (`connect-src 'none'`, 3s timeout). Python is placeholder-only because Pyodide's network-loaded runtime cannot meet the sandbox CSP.
- **Fact-Check Badge** (`Message.factCheckStatus`) — shown on messages whose status is `VERIFIED` or `DISPUTED` as an AI-estimated signal (not authoritative). **Wave-6 caveat:** `factCheckStatus` is now wired through the message DTO (`modules/threads/read.ts` → `service.ts:toClientMessage`), but **no code writes `Message.factCheckStatus`** (no fact-check producer exists), so the badge remains unreachable until a producer lands — do not claim it works

---

## Tech Stack

| Layer              | Technology                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework          | Next.js 16 (App Router)                                                                                                                             |
| Language           | TypeScript (strict + `noUncheckedIndexedAccess`, wave-8)                                                                                            |
| UI                 | React 19, Tailwind CSS 4, shadcn/ui                                                                                                                 |
| Database           | PostgreSQL via Prisma ORM (Neon serverless)                                                                                                         |
| Auth               | Better Auth (email + password, email OTP, Google/GitHub OAuth)                                                                                      |
| Queue              | Upstash QStash (webhook to `/api/jobs`)                                                                                                             |
| Cache / Rate Limit | Upstash Redis (REST)                                                                                                                                |
| AI                 | Google Gemini (env-configured Flash/Pro/Lite/Search model names), OpenAI GPT                                                                        |
| AI Search          | Sastram + Exa + Tavily + free public APIs (Hacker News, Stack Exchange, GitHub, arXiv, Wikipedia, Wikidata), behind `modules/ai-search/adapters.ts` |
| File Storage       | Vercel Blob                                                                                                                                         |
| Email              | Resend                                                                                                                                              |
| Validation         | Zod                                                                                                                                                 |
| State Management   | React hooks + `@tanstack/react-virtual` for long lists (no global store)                                                                            |
| Monitoring         | Sentry, Vercel Analytics                                                                                                                            |
| Testing            | Vitest (Chai-compatible `expect` chains kept verbatim; Sinon replaced by `vi`), Playwright (E2E, run in CI's e2e job)                               |

---

## System Architecture

```
Browser Client
│
├── HTTP / Server Actions → Next.js App Router (Vercel Serverless)
│   ├── modules/ (domain modules)
│   │   ├── Prisma → PostgreSQL (Neon)
│   │   ├── Upstash Redis (quotas, rate limits, spend cap, idempotency)
│   │   ├── QStash → background jobs (/api/jobs webhook)
│   │   ├── Vercel Cron → scheduled tasks (/api/cron/*; schedules in vercel.json)
│   │   ├── Vercel Blob (file storage)
│   │   ├── Gemini / Exa / Tavily (AI, multi-source deep research)
│   │   └── Resend (email)
│   └── API Routes (inventory below)
│
└── SSE → AI reply streaming (/api/threads/[threadId]/ai-reply/stream)
```

Vercel runs the App Router serverless. The repo-root `server.ts` is a self-hosted custom server only (`bun dev:server` / `bun run start:server`); the Docker standalone image instead runs the generated `.next/standalone/server.js` (`node server.js` in the Dockerfile), not repo `server.ts`. There is no WebSocket layer; real-time is SSE-only for AI streaming, and all other updates use client polling.

---

## Directory Structure

```
sastram/
├── app/
│   ├── page.tsx                          # Landing page
│   ├── layout.tsx                        # Root layout
│   ├── error.tsx                         # Root error boundary
│   ├── global-error.tsx                  # Global error boundary
│   ├── not-found.tsx                     # 404 page
│   ├── loading.tsx                       # Root loading state
│   ├── (public)/
│   │   ├── login/                        # Login page
│   │   ├── forgot-password/              # Forgot password (email → verify → reset)
│   │   ├── pricing/                      # Pricing page
│   │   ├── privacy/                      # Privacy policy (draft pending legal review)
│   │   ├── terms/                        # Terms of service
│   │   ├── cookies/                      # Cookie policy (draft pending legal review)
│   │   ├── dmca/                         # Copyright/DMCA intake page (draft; no SLA/guarantee)
│   │   └── ai-use/                       # AI-use policy page (draft pending legal review)
│   ├── (protected)/
│   │   ├── dashboard/
│   │   │   ├── page.tsx                  # Main dashboard
│   │   │   ├── threads/                  # Thread list + detail (by slug)
│   │   │   ├── messages/                 # Messages/inbox
│   │   │   ├── notifications/            # Notifications page
│   │   │   ├── bookmarks/                # Bookmarked threads
│   │   │   ├── search/                   # Local search
│   │   │   ├── sai-search/               # AI-powered search (brand: Sai)
│   │   │   ├── activity/                 # User activity feed
│   │   │   ├── tags/                     # Tags browser ([slug])
│   │   │   ├── settings/                 # Account settings (profile tab + preferences tab with Deep Research + Challenge Mode toggles)
│   │   │   │   └── profile/              # Profile settings sub-page
│   │   │   ├── reports/                  # Reporter-owned reports (My Reports)
│   │   │   ├── collections/             # Workspace collections (saved threads + searches)
│   │   │   │   └── [id]/                 # Single collection detail
│   │   │   ├── graph/                    # Thread relation graph (similarity ≥ 0.7)
│   │   │   ├── canvas/                   # Research canvas (side-by-side compare)
│   │   │   └── admin/                    # Admin (tags, moderation, reports, appeals, health, spend)
│   │   └── user/[userId]/                # Public user profile
│   ├── banned/                           # Banned user page
│   ├── code-sandbox/                     # Opaque-origin iframe document for the Code Runner
│   ├── invitations/                      # Invitation accept page
│   ├── q/[slug]/                         # Public thread (ISR, canonical, noindex rules)
│   ├── k/[slug]/                         # Public KnowledgePage (ISR)
│   ├── manifest.ts                       # Web app manifest
│   ├── sitemap.ts                        # Paginated sitemap
│   ├── sitemap-index.xml/                # Sitemap index route
│   ├── robots.ts                         # Crawl policy
│   └── api/
│       ├── auth/[...all]/                # Better Auth catch-all
│       ├── health/                       # Public health check
│       ├── admin/
│       │   ├── health/                   # Admin detailed health
│       │   └── sla/                      # Moderation SLA stats
│       ├── bootstrap/                    # Unread notification count only (wave-8; recentActivity removed wave-6)
│       ├── ai/
│       │   ├── forum-search/             # AI search pipeline (Exa+Tavily+Gemini)
│       │   ├── thread-summary/           # Thread summary generation
│       │   ├── thread-dna/               # Thread DNA analysis
│       │   ├── resolution-score/         # Resolution score calculation
│       │   ├── search-history/           # Search history retrieval
│       │   ├── deep-research/            # Async multi-source research (QStash)
│       │   └── spend/                    # AI spend usage (admin)
│       ├── threads/
│       │   ├── route.ts                  # Thread CRUD
│       │   ├── similar/                  # Similar thread lookup
│       │   ├── fork-external/            # External URL fork (SSRF-safe)
│       │   └── [threadId]/
│       │       ├── ai-reply/
│       │       │   ├── route.ts          # AI reply trigger
│       │       │   └── stream/           # SSE streaming endpoint
│       │       ├── challenge/             # Counter-source + re-score (enqueue CALCULATE_RESOLUTION_SCORE + DETECT_CONFLICTS)
│       │       └── fork/                 # Thread fork + lineage
│       │           └── tree/            # Fork lineage tree (forkedFromId edges, access-filtered)
│       ├── messages/                     # Message CRUD
│       ├── collections/                  # Workspace collections API
│       │   ├── route.ts                  # List/create collection
│       │   ├── saved/                    # Check saved collections for item
│       │   └── [id]/
│       │       ├── route.ts              # Get/delete collection
│       │       ├── items/                # Add/remove items
│       │       ├── bulk/                 # All-or-nothing bulk add (max 50)
│       │       └── export/              # Markdown export with [n] footnotes
│       ├── user/
│       │   └── preferences/              # Read user preferences (expertiseLevel + legacy moat keys; deep research/challenge toggles)
│       ├── search/                       # Full-text search (threads, messages, users)
│       ├── upload/                       # File upload (Vercel Blob)
│       ├── sign-in/email-otp/            # Email OTP sign-in
│       ├── email-otp/
│       │   ├── send-verification-otp/    # Send OTP
│       │   ├── check-verification-otp/   # Check OTP
│       │   └── reset-otp/               # Reset password with OTP
│       ├── forget-password/email-otp/    # Password reset request (compatibility wrapper for the login modal)
│       ├── invitations/accept/           # Accept thread invitation
│       ├── bounties/                     # Bounty create/list + claim
│       ├── v1/moderation/                # Moderation queue/rules/stats/appeals (v1 API)
│       ├── link-preview/                 # Link preview (OG + Exa fallback)
│       ├── polls/[pollId]/resolve/       # Market poll resolve
│       ├── jobs/                         # QStash webhook (background jobs)
│       ├── csp-report/                   # CSP violation collector
│       └── cron/
│           ├── update-threads/           # Daily AI metadata refresh
│           ├── daily-digest/             # Email digest trigger
│           ├── cleanup-blobs/            # Blob cleanup
│           ├── promote-knowledge/        # KnowledgePage auto-promote
│           └── relay-outbox/             # Publish pending outbox rows to QStash (every 5 min via QStash Schedule)
│
 ├── modules/                              # Domain logic (flat modules)
│   ├── auth/                             # Session management, OAuth
│   ├── users/                            # User CRUD, profiles, avatar/banner upload
│   ├── threads/                          # Thread CRUD, slug routing, relations, confidence decay
│   ├── messages/                         # Post, edit, pin, delete, mentions, AI inline
│   ├── ai-search/                        # Exa + Tavily + Gemini pipeline, caching, query warming
│   ├── claims/                           # Claim/ClaimVote/ClaimSet trust loop (evidence materialization, vote status)
│   ├── collections/                     # Workspace collections (handler+policy+schemas+metadata)
│   ├── bounties/                         # Thread bounties (amount, isClaimed)
│   ├── moderation/                       # Regex rules, content filtering, AI inline moderation
│   ├── reports/                          # Report creation, resolution
│   ├── appeals/                          # Ban appeal submission, 3-random-MODERATOR jury vote, 2/3 majority
│   ├── notifications/                    # In-app notifications, bulk creation
│   ├── newsletter/                       # Email digest subscriptions, processing
│   ├── follows/                          # User follow/unfollow
│   ├── bookmarks/                        # Thread bookmarking
│   ├── reactions/                        # Emoji reactions on messages
│   ├── read-receipts/                    # Thread read tracking
│   ├── tags/                             # Tag CRUD, thread-tag associations
│   ├── ai-reply/                         # @sai inline reply service
│   ├── polls/                            # Poll creation, voting, results + prediction markets (isMarket)
│   ├── invitations/                      # Thread invitations
│   ├── activity/                         # User activity logging
│   ├── search/                           # Local full-text search (ranked, typo-tolerant)
│   ├── policy/                           # Policy enforcement
│   └── feedback/                         # In-app feedback widget submissions
│
├── lib/
│   ├── config/
│   │   ├── env.ts                        # Zod-validated environment variables
│   │   ├── constants.ts                  # File limits, magic numbers
│   │   ├── permissions.ts                # Role-based access control
│   │   ├── routes.ts                     # Route constants
│   │   ├── app-version.ts                # App version constant
│   │   ├── code-sandbox.ts               # Code Runner sandbox config
│   │   └── resend.ts                     # Resend email client
│   ├── infrastructure/
│   │   ├── prisma.ts                     # Prisma Client (Neon adapter on Neon hosts, PrismaPg otherwise; global singleton)
│   │   ├── logger.ts                     # Pino JSON-lines logging behind the scrub()/safeContext facade (ALS requestId)
│   │   └── redis-upstash.ts              # Upstash REST Redis (quotas, rate limits, spend cap)
│   ├── ai/
│   │   ├── index.ts                      # createAiService() provider selection + barrel exports
│   │   ├── gemini.ts                     # Gemini provider
│   │   ├── openai.ts                     # OpenAI provider
│   │   ├── noop.ts                       # NoOp provider (no API key)
│   │   ├── types.ts                      # AI types
│   │   ├── prompts.ts                    # Prompt templates
│   │   ├── prompt-boundary.ts            # Prompt injection defense delimiters
│   │   ├── helpers.ts                    # AI helpers
│   │   ├── embedding-config.ts           # Embedding model/caps + backfill pacing constants
│   │   ├── embeddings.ts                 # Embedding helpers (embedText, configured check)
│   │   ├── transport.ts                  # Shared SSE/error/usage plumbing (both providers)
│   │   ├── schemas.ts                    # Single Zod source + Gemini/OpenAI format converters
│   │   ├── keyed-llm.ts                  # Keyed raw-text seam over aiService (Gemini→OpenAI failover)
│   │   └── summarize.ts                  # Map-reduce thread summarizer (was lib/services/ai-langchain.ts)
│   ├── queue/
│   │   ├── config.ts                     # AIJobType enum
│   │   ├── types.ts                      # Job data interfaces (incl. EmailJobData)
│   │   ├── registry.ts                   # jobHandlers map (AI jobs + email)
│   │   └── workers/
│   │       ├── ai-jobs.ts                # Coalesced AI job handlers
│   │       ├── ai-inline.worker.ts       # Streaming @sai handler
│   │       ├── email.worker.ts           # Email job handler
│   │       ├── embeddings.worker.ts      # Embedding backfill worker
│   │       ├── _shared.ts                # Spend-cap + validation helpers
│   │       └── index.ts                  # Handler re-exports
│   ├── schemas/
│   │   ├── api.ts                        # API request/response schemas
│   │   ├── thread-dna.ts                 # ThreadDNA Zod schema
│   │   └── user-preferences.ts           # User preference schema
│   ├── services/
│   │   ├── ai-langchain.ts               # DELETED in wave-6 → lib/ai/summarize.ts (AIService param)
│   │   ├── ai-spend-cap.ts               # Dollar-based daily AI spend limit
│   │   ├── ai-usage-logger.ts            # Per-request token/cost logging
│   │   ├── ai-cost-classification.ts     # Request cost tiering (CHEAP/EXPENSIVE)
│   │   ├── ai-sentinel.ts                # AI-not-configured guard
│   │   ├── daily-quota.ts                # consumeQuota(kind) factory + QUOTAS table + refundDailyQuota
│   │   ├── outbox.ts                     # Transactional outbox: enqueueOutbox + relayPendingOutbox
│   │   ├── auth.ts                       # Better Auth configuration
│   │   ├── auth-client.ts                # Client-side auth helpers
│   │   ├── email.ts                      # Resend email sending
│   │   ├── moderation.ts                 # Content moderation pipeline
│   │   ├── image-moderation.ts           # Shared image NSFW moderation
│   │   ├── moderation-sla.ts             # SLA metrics (pending 24h/72h, avg first response)
│   │   ├── content-safety.ts             # HTML sanitization, file validation
│   │   ├── rate-limit.ts                 # Redis rate limiting + in-memory fallback
│   │   ├── queue.ts                      # QStash enqueueing + runJobInline (1 retry; 3 for email)
│   │   ├── job-dedup.ts                  # Job deduplication
│   │   ├── idempotency.ts                # Idempotency keys
│   │   ├── counter-reconciliation.ts     # Denormalized counter repair
│   │   ├── soft-delete-purge.ts          # Purges soft-deleted users after 30 days
│   │   ├── usage-check.ts                # Usage limit checks
│   │   ├── user-memory.ts                 # Daily expertiseLevel inference (cron + on-demand) from threadDna + AiSearchSession.queryType
│   │   ├── data-retention.ts             # Retention purge helpers
│   │   ├── digest.ts                     # Email digest generation/sending (daily-digest cron)
│   │   ├── embeddings.ts                 # Thread/KnowledgePage embedding backfill + relations
│   │   ├── new-account-limits.ts         # New-account write limits
│   │   ├── safe-fetch.ts                 # SSRF-safe fetch helper
│   │   └── knowledge-promotion.ts         # Auto-promotes score>85+verified threads to KnowledgePage
│   ├── middleware/
│   │   ├── moderation.ts                 # requireModerator(), requireAdmin()
│   │   ├── cron-auth.ts                  # Cron Bearer token verification
│   │   └── ai-guard-route.ts            # guardAiRoute (session→rate→thread access→precheck→guards, SSE-aware)
│   ├── types/
│   │   └── index.ts                      # Shared client-side types
│   ├── utils/
│   │   ├── server-action.ts              # createServerAction, withValidation
│   │   ├── api-response.ts               # ok(), fail() API response helpers
│   │   ├── errors.ts                     # AppError, handleError
│   │   ├── slug.ts                       # Generic slugify()
│   │   ├── file-upload.ts                # Upload helpers
│   │   ├── password-validation.ts        # Password rules
│   │   ├── retry.ts                      # withRetry() exponential backoff
│   │   ├── cn.ts                         # Tailwind class merging
│   │   ├── toast.ts                      # Client-side toast notifications
│   │   ├── client-logger.ts              # Client-side logging
│   │   ├── api-interceptor.ts            # Client API interceptor
│   │   ├── validation-common.ts          # Shared Zod fragments (pagination)
│   │   ├── format.ts                     # History labels, notification grouping
│   │   ├── request-ip.ts                 # getRequestIp for rate-limit keys
│   │   ├── sse.ts                        # SSE helpers (server + client)
│   │   ├── resolution-explanation.ts     # Resolution-score explanation helpers
│   │   ├── safe-redirect.ts              # Safe redirect/URL helpers
│   │   ├── sql-statements.ts             # Shared SQL statement fragments
│   │   └── view-transitions.ts           # View-transition flag + support check
│   ├── db/
│   │   └── pagination.ts                 # Cursor-based pagination
│   ├── attachments/                      # Blob storage port/adapters (service, ports, adapters/)
│   ├── observability/                    # Request context + Sentry helpers
│   ├── public-content/                   # Public thread/knowledge reads + suppression logic
│   ├── thread-access/                    # Client thread-access views (client.ts)
│   ├── thread-access.ts                  # Thread authorization primitive (Policy + client.ts views)
│   └── ai/guard.ts                       # checkAiGuards/runGuardedAi/checkCronSpendCaps
│
├── prisma/
│   ├── schema.prisma                     # Prisma schema (FactCheckStatus enum, Bounty, fork lineage/forkKind/carry-over/supersede, isMarket)
│   ├── seed.ts                           # Database seed script
│   └── extensions/                       # Out-of-migration SQL (pg-trgm GIN indexes, apply-via-sql-editor.sql)
│
├── test/                                 # Vitest tests (vitest.config.mts) + Playwright e2e (e2e in CI)
│   └── e2e/                              # Playwright end-to-end tests
│
├── components/                           # React components
│   ├── ai-search/                        # SearchBox, Sidebar, SynthesisCard, etc.
│   ├── thread/                           # comment-tree, message-list, poll-*, etc.
│   │   └── code-runner.tsx               # Sandboxed-iframe JS runner (opaque origin, 3s timeout); Python placeholder
│   ├── chat/                             # post-message-form, mention-suggest
│   ├── dashboard/                        # sidebar, settings-form, etc. (stats-card deleted)
│   ├── panels/                           # ThreadResolutionCard (verified+decay+effectiveScore), RelatedThreadsCard, ParticipantsCard
│   ├── notifications/                    # notification-list (icon+description+CTA empty state)
│   ├── landing/                          # LandingPage
│   ├── layout/                           # Layout components
│   ├── auth/                             # LoginForm, ForgotPasswordModal
│   ├── admin/                            # Admin components
│   ├── appeals/                          # Appeal components + jury UI
│   ├── collections/                      # CollectionSaveButton + CollectionsClient filter/create + Markdown export
│   ├── reports/                          # Report appeal form (reporter appeal/reopen UI)
│   ├── feedback/                         # Feedback widget (lazy + main)
│   ├── bookmarks/                        # BookmarksFilter (client filter + highlight)
│   ├── user/                             # follow-button, profile-header, UserStats (rounded-card)
│   └── ui/                               # shadcn/ui + TimeAgo, ErrorBoundary, etc.
│
├── hooks/                                # React hooks (no stores/ directory)
│   ├── useAIReplyStream.ts               # SSE consumer for @sai streaming
│   ├── use-user-preferences.ts           # Preferences loader (deep research/challenge; legacy keys ignored)
│   ├── chat/                             # use-message-composer, use-message-draft, use-mentions, use-toolbar
│   └── thread/                           # use-thread-messages, use-message-list (derived memos/scroll/virtualizer/popover trap/edit draft), use-thread-polling, use-thread-read-receipts, use-thread-sync, use-poll-refresh, ai-inline-status
```

---

## Data Model

Prisma models are defined in `prisma/schema.prisma`. Minimal claim-level trust loop (no schema changes in this slice beyond existing Phase 3 models): `AiSearchResult.evidence` persists synthesis claim-source mappings, and `Claim`/`ClaimVote` rows attach verifiable claims to a verification thread's initial `Message` (status derived from votes). Owners can explicitly regenerate AI search answers (`forceRefresh` on forum search) appending a fresh result and superseding the previous result in one transaction on the owned session; regeneration does not edit/propagate to existing materialized claims while disputed/contested claims show derived “needs correction/review” signaling in thread claim UI. Topic-scoped credibility is derived/read-only and on-demand (request-cached per render context plus short in-process TTL cache) on dashboard tag pages from existing visible thread/claim signals (heuristic, not user expertise). Claim-driven promotion/public `/k` eligibility blocks disputed/contested claims on non-deleted messages, with read-time guards plus targeted best-effort per-thread reconciliation on claim-relevant changes and cron/global reconciliation. Public claim reads expose only safe source fields (internal Sastram sources redacted). Basic in-app new-account write limits fail closed when account-age checks are unavailable (best-effort hardening; not absolute security). **Thread read DTO (wave-6):** `getThreadMessagesPaginated` (`modules/threads/read.ts`) filters backfill by `updatedAt >= since` **in SQL** (`buildMessageWhereClause`) with an optional `skipCount` to skip the per-page count query, and carries `poll` + `factCheckStatus` through to `toClientMessage` in `modules/threads/service.ts` (see the fact-check writer caveat at the top of this file). Thread-page data is single-sourced: `aiSummary` seeds only the summary card, the message count comes from the live wrapper, and server-mapped client messages no longer embed a per-message `thread{}` object (`Message.thread` is optional in `lib/types`).

### Core Content

| Model          | Purpose                                                            | Key Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User           | User accounts                                                      | `role` (USER/MODERATOR/ADMIN), `status` (ACTIVE/SUSPENDED/BANNED), `profilePrivacy`, `preferences` (JSON), `deletedAt`                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Thread         | Discussion threads                                                 | `visibility` (PUBLIC/PRIVATE/RESTRICTED), `resolutionScore`, `threadDna` (JSON), `aiSummary`, `isOutdated`, lineage via `forkedFromId` (self-FK) + `forkKind` (ASSUMPTION/CONTINUE/REMIX_AI/EXTERNAL), carry-over snapshot/metadata, external source payload, supersede state (`supersedeStatus` proposed/accepted/declined), `verifiedAt/By`, `deletedAt`                                                                                                                                                                                                   |
| Message        | Thread messages                                                    | `parentId` (tree), `depth` (0-4), `isAiResponse`, `isEdited`, `isPinned`, `likeCount`, `replyCount`, nullable `senderId`, `factCheckStatus` (`FactCheckStatus` enum), `deletedAt`                                                                                                                                                                                                                                                                                                                                                                            |
| MessageEdit    | Edit history                                                       | Content snapshot per edit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| MessageMention | @mentions                                                          | `messageId`, `userId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Attachment     | File attachments                                                   | Typed (IMAGE/GIF/VIDEO/FILE/PDF) via `AttachmentType` enum; PDF uploads map to `PDF`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Reaction       | Emoji reactions                                                    | Unique on `[messageId, userId, emoji]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Claim          | Verifiable claim on a message (claim-set trust loop)               | `messageId`, `position`, `text`, `status` (OPEN/CONFIRMED/DISPUTED/CONTESTED — derived in `modules/claims/status.ts`: `total<2` → OPEN, `net>=2` → CONFIRMED, `net<=-2` → DISPUTED, else CONTESTED, `net = confirmCount − disputeCount`), source label/url/excerpt/confidence, `confirmCount`/`disputeCount`, optional `claimSetId`                                                                                                                                                                                                                          |
| ClaimVote      | Confirm/dispute vote on a claim                                    | Unique on `[claimId, userId]`, `type` (`ClaimVoteType`: CONFIRM/DISPUTE). Voting on a claim whose message is soft-deleted is rejected (wave-6 guard in `voteClaimAction`, re-checked inside the vote transaction)                                                                                                                                                                                                                                                                                                                                            |
| ClaimSet       | Versioned set of claims for a message; ACTIVE set is read-filtered | `messageId`, `version`, `status` (`ClaimSetStatus`: ACTIVE/SUPERSEDED/NEEDS_REVIEW — **NEEDS_REVIEW is never assigned by any writer; dead value**), source session/result, supersession link. Schema carries `@@unique([messageId, version], map: "claim_sets_message_version_uidx")` (wave-6); one-ACTIVE-per-message and one-live-pin-per-thread partial uniques are **DB-only** (migration `20261215101121_claimset_active_unique_and_pin_unique`, **applied to the configured dev DB 2026-12-15; other envs pending** — see `docs/MIGRATION-RUNBOOK.md`) |

### Access Control

| Model            | Purpose                                              |
| ---------------- | ---------------------------------------------------- |
| Account          | Better Auth provider accounts (OAuth, password)      |
| Session          | Better Auth sessions (token-based)                   |
| Verification     | Better Auth OTP verification codes                   |
| UserBan          | Thread-scoped or site-wide bans with optional expiry |
| UserFollow       | Social graph (self-referential)                      |
| ThreadInvitation | Token-based invites with expiry and status           |

### Engagement

| Model                         | Purpose                                                                                                                                                                                                                                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Poll / PollVote               | Polls with voting, `isMarket` prediction market, `resolvedOptionIndex`. Message-level polls (`Poll.messageId` unique, set) exist alongside legacy thread-level polls (`messageId` null). Market resolve transition (`modules/polls/repository.ts`): sets `resolvedOptionIndex` + `marketResolvedAt` and `isActive=false` in one update |
| Bounty                        | Thread bounties (`amount`, `isClaimed`)                                                                                                                                                                                                                                                                                                |
| UserBookmark                  | Saved threads                                                                                                                                                                                                                                                                                                                          |
| ReadReceipt                   | Per-thread read tracking                                                                                                                                                                                                                                                                                                               |
| ThreadSubscription            | Email digest frequency (DAILY/WEEKLY/MONTHLY/NEVER)                                                                                                                                                                                                                                                                                    |
| ThreadTag / ThreadTagRelation | Tagging system                                                                                                                                                                                                                                                                                                                         |
| Collection                    | Workspace collection of saved items                                                                                                                                                                                                                                                                                                    | `userId`, `title`                                                                                       |
| CollectionItem                | Saved thread/session/message (+metadata) in a collection                                                                                                                                                                                                                                                                               | `collectionId`, optional `threadId`/`sessionId`/`messageId`, `metadata` JSON, `metadataHash` dedupe key |
| Notification                  | Typed notifications (REPLY/MENTION/INVITATION/SYSTEM/AI_INSIGHT) with JSON `data` payload                                                                                                                                                                                                                                              |
| UserActivity                  | Activity audit trail (type, entityType, entityId, metadata)                                                                                                                                                                                                                                                                            |

### Moderation

| Model          | Purpose                                                                                                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ModerationRule | DB-driven regex content rules                                                                                                                                                                                                                                                                                              |
| Report         | Content reports with typed categories (SPAM/HARASSMENT/MISINFORMATION/ADULT_CONTENT/OTHER). Admin list DTO (wave-6): explicit `select` with a 160-char message excerpt in the list; full context is fetched on select via `getReportWithContext`. All report actions run on `createServerAction` (automatic `fieldErrors`) |
| Appeal         | Ban/message appeal pipeline (submitter → moderator review, `AppealVote` 2/3 jury) — **distinct from `ReportAppeal`**                                                                                                                                                                                                       |
| ReportAppeal   | Reporter appeal/reopen request on a resolved/dismissed report (one per report)                                                                                                                                                                                                                                             | `reportId` unique, `reporterId`, `reason`, `status`, `reviewedBy`/`reviewNote`/`resolvedAt` |

### AI / Analytics

| Model           | Purpose                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| AiSearchSession | AI search history with query classification, timing metadata, threading (parent/child)                                                          |
| AiSearchResult  | Cached synthesis per query hash (TTL-based expiry)                                                                                              |
| AiUsageLog      | Per-request token counts and cost estimates                                                                                                     |
| ThreadRelation  | Semantic similarity between threads (0.0–1.0 cosine), derived from embedding kNN where available                                                |
| KnowledgePage   | One-to-one synthesized public page for an eligible verified thread (versioned content)                                                          |
| Feedback        | User feedback (BUG/SUGGESTION/OTHER)                                                                                                            |
| OutboxEvent     | Transactional outbox rows (`outbox_events`); pending until relayed to QStash (`publishedAt` null = pending, `attempts`/`lastError` for retries) |

`Thread` and `KnowledgePage` also carry nullable 768-dimension pgvector columns
(`embedding`) plus the model identifier (`embeddingModel`) for hybrid search and
kNN relations.

---

## Module Architecture

Domain modules live under `modules/` (flat, one directory per feature). Each follows a consistent pattern:

```
modules/{feature}/
├── actions.ts      — Server Actions (called from UI).
│                     Always returns the envelope { ok, data, error, errorCode }
│                     with data/error/errorCode always present (data/error are
│                     null on the opposite side); fieldErrors is present ONLY on
│                     Zod validation failures. Never throws.
├── repository.ts   — DB queries via Prisma. Typed returns, never `any`.
├── service.ts      — Business logic, AI calls, orchestration (optional)
├── types.ts        — Module-specific types (optional)
├── schemas.ts      — Zod validation schemas (present in most)
├── index.ts        — Public exports (optional)
└── ...             — Module-specific files
```

Validation failures additionally carry `fieldErrors` (`lib/utils/server-action.ts`): dotted Zod paths mapped to messages, root errors under `_root`; the legacy top-level `error` string is preserved. Converted forms (create-thread dialog, settings profile, admin create-thread, account cards/danger-zone, feedback) render these inline per-field; other forms still surface errors via toast (inventory in `docs/DOC-MISMATCHES.md`). **Envelope optionality (canonical):** `ok`/`data`/`error`/`errorCode` are always present (`ActionEnvelope<T>`: `data: T | null`, `error: string | null`, `errorCode: ActionErrorCode | null`, `actionSuccess` nulls error/errorCode, `actionFailure` nulls data); `fieldErrors?: FieldErrors` appears only on validation failure. Wave-6 unified invitations/appeals/polls/reports onto `createServerAction` (reports also gained automatic `fieldErrors`), exported the shared `toActionErrorCode` from `server-action.ts`, and deleted the polls-local reversed `fail()` copy.

**App-layer import layering (wave-6, `eslint.config.mjs`):** `app/**` must not import `modules/*/repository` or `lib/infrastructure/prisma` — routes/pages consume module actions/services/barrels (new barrels `modules/collections/index.ts` and `modules/search/index.ts` were added for this). Direct-fetch pages are allowlisted by file in the config (canvas, graph, settings, threads list/detail, admin moderation, bookmarks, banned, `k/[slug]`, sitemap, bootstrap route); components/hooks likewise must not import repositories or infrastructure. A **transitional** allowance lets the 20 existing API routes enumerated in the config comment still import Prisma directly (repository imports remain banned for them); migrating those routes to module seams is tracked still-open work — new routes must not add Prisma imports to `app/**`.

**Pagination contracts:** thread-message cursor is `${createdAt.toISOString()}|${id}` (`formatMessageCursor`/`parseMessageCursor` in `modules/threads/read.ts`; bare-id cursors still accepted as a legacy fallback); message lists clamp limit to 1–100. Local search (`/api/search` + search actions) caps `offset` at **1000** (offset sizes a downstream `offset+limit+1` window) and limit at 100. Threads list page uses server `?page=` pagination (30/page) with `?q=` applied as a **client-side filter over the current page only** (limitation — matches outside the loaded page stay hidden); bookmarks use server-side `?filter=` via the repository `search` parameter instead.

**RHF forms (shipped waves 5+7+8 — create-thread-dialog, settings profile, admin create-thread):** `components/create-thread-dialog.tsx` uses react-hook-form + `@hookform/resolvers/zod` against the shared base schema `createThreadSchema` (`modules/threads/schemas.ts` — base shape only, no transforms/coercion so RHF input type = output type); the server schema in `modules/threads/actions.ts` extends it with `splitPollOptions` transform + coerced `pollExpiresAt` date. Similarity checks watch RHF values via `useWatch`; server `fieldErrors` are mapped back with `setError`; wave-2 error element ids (`thread-title-error`, `poll-options-error`, …) are preserved. **Settings profile (wave-7):** `profileUpdateSchema` was extracted verbatim into `modules/users/schemas.ts` (trim-only transforms, so RHF input = output type with no server `.extend()` split); the server handler in `modules/users/actions.ts` is unchanged and sanitization remains server-only; `settings-form` profile fields are RHF while toggles/uploads stay manual. **Admin create-thread (wave-8):** same `createThreadAction`, fields a strict subset of the shared schema (no `schemas.ts` change), wave-5 error ids preserved, success `reset` preserved; the delete section is untouched. All remaining forms deliberately remain on the plain pattern — RHF adoption beyond these three surfaces is optional future work, not a migration in progress.

**God-file extractions (wave-7):** `modules/threads/claim-set-service.ts` now owns the claim-vote + claim-set rematerialization domain (`voteClaimDomain`/`rematerializeClaimSetDomain`); `modules/threads/actions.ts` keeps auth/rate/access gates as thin wrappers (claim-set history/readers stayed in actions). `modules/reports/stats.ts` owns the pure report stats/trust computations (`buildReportStats`/`buildSeverityBreakdown`/`calculateTrustScore`); the unreachable `critical` severity bucket (no category maps to it) is preserved verbatim and test-pinned — do not "fix" it without a product decision. Accepted large-file debt remains: `lib/queue/workers/ai-jobs.ts` (649L), `components/ai-search/StreamingText.tsx` (650L), `app/api/cron/update-threads/route.ts` (477L), `modules/reports/actions.ts` (746L), `modules/threads/actions.ts` (649L) — follow-ups only if a change touches them anyway.

**Server-action registration note (2026-12-15):** `lib/**` now contains zero `'use server'` files — `lib/services/email.ts` and `lib/middleware/moderation.ts` were de-registered (plain server-only modules imported by actions/routes). Likewise `createMentionsForMessage` moved out of the actions file to `modules/messages/mentions-internal.ts` (internal helper, no action export); `searchMentionUsers` remains the sole server action in `modules/messages/mentions.ts`.

### Module Categories

| Category        | Modules                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------- |
| Auth & Identity | `auth/`, `users/`                                                                           |
| Content         | `threads/`, `messages/`                                                                     |
| Social          | `follows/`, `bookmarks/`, `notifications/`, `invitations/`                                  |
| Engagement      | `polls/`, `tags/`, `activity/`, `reactions/`, `read-receipts/`, `bounties/`, `collections/` |
| Moderation      | `moderation/`, `reports/`, `appeals/`                                                       |
| AI              | `ai-search/`, `ai-reply/`                                                                   |
| Automation      | `newsletter/`, `search/`, `feedback/`, `policy/`                                            |

---

## Authorization Model

**Thread access is the primary authorization primitive.** There is no membership table; access is derived from thread `visibility`, `createdBy`, and accepted `ThreadInvitation` rows.

| Guard                                                                               | Purpose                                                                                                                    |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `requireSession()` / `auth.api.getSession()`                                        | Authentication only (does NOT check access)                                                                                |
| `requireReadOrThrow(threadId, userId, role?)`                                       | Thread read access; resolves the thread once and returns `ThreadAccessContext` (404 missing / 403 denied)                  |
| `requireWriteOrThrow(threadId, userId, role?)`                                      | Thread write access; an active ban blocks writes even for the creator (MODERATOR/ADMIN bypass)                             |
| `requireManageOrThrow(threadId, userId, role?)`                                     | Creator or MODERATOR/ADMIN                                                                                                 |
| `requireReadOrRedirect(threadId, userId, role?)`                                    | Page/server-component variant — redirects to `/dashboard` on access failure                                                |
| `ThreadAccessPolicy` / `createThreadAccessPolicy(store)`                            | Injectable policy seam (`canRead`/`canWrite`/`canManage` + `require*` gates); Prisma store by default, fake store in tests |
| `canAccessThread` / `canWriteToThread` (`canReadThread` / `canWriteThread` aliases) | Boolean checks (no throw)                                                                                                  |
| `canManageThread(thread, userId, role)`, `visibilityFilter(userId, role)`           | Creator/admin check; Prisma where clause for visible threads                                                               |
| `assertAdmin(user)` / `requireAdmin()` / `requireModerator()`                       | Role-based guards                                                                                                          |

**Visibility rule (private/restricted threads):** creator OR accepted `ThreadInvitation` OR global MODERATOR/ADMIN. Public threads are readable by anyone; writes still require a session.

**Moderation/report role boundaries:** **My Reports** is reporter-owned. Report review queue, report context, and report resolution require **MODERATOR+ADMIN**. Moderation rules/config writes, admin health, and SLA require **ADMIN** only (rules `GET` is moderator-readable; writes are admin). Moderator pages exist: the admin reports/moderation/appeals pages gate via `assertCanModerate` (MODERATOR+ADMIN); the admin dashboard home and tags pages gate via `assertAdmin` (ADMIN only).

```typescript
// Correct pattern (every action/route):
const session = await requireSession();
await requireWriteOrThrow(threadId, session.user.id, session.user.role);
```

---

## API Routes

### Authentication

- `/api/auth/[...all]` — Better Auth catch-all (email + password, email OTP, Google/GitHub OAuth)
- `/api/sign-in/email-otp` — Email OTP sign-in
- `/api/email-otp/send-verification-otp` — Send OTP
- `/api/email-otp/check-verification-otp` — Check OTP
- `/api/email-otp/reset-otp` — Reset password with OTP
- `/api/forget-password/email-otp` — Password reset request (compatibility wrapper used by the login modal; delegates to Better Auth `requestPasswordResetEmailOTP`)

### AI Features

- `/api/ai/forum-search` — Full AI search pipeline (Exa + Tavily + Gemini, multi-source advanced)
- `/api/ai/thread-summary` — Generate AI thread summary (POST); poll current summary (GET)
- `/api/ai/thread-dna` — Generate thread DNA analysis
- `/api/ai/resolution-score` — Calculate resolution score (POST); poll current score (GET)
- `/api/ai/search-history` — Get search history
- `/api/ai/spend` — Get AI spend usage (admin)
- `/api/ai/deep-research` — Async multi-source research (QStash)

### Core Resources

- `/api/threads` — Thread CRUD
- `/api/threads/similar` — Similar thread lookup
- `/api/threads/fork-external` — External URL fork (SSRF-safe, user-provided title/excerpt/attribution/link only; no full mirroring)
- `/api/threads/[threadId]/ai-reply` — AI reply trigger
- `/api/threads/[threadId]/ai-reply/stream` — SSE streaming endpoint
- `/api/threads/[threadId]/challenge` — Counter-source challenge
- `/api/threads/[threadId]/fork` — Unified thread fork (kind, carry-over snapshot, visibility constraints, lineage) + fork list
- `/api/threads/[threadId]/fork/tree` — Access-filtered fork lineage tree for graph view
- `/api/messages` — Message CRUD
- `/api/search` — Local full-text search (tokenized, typo-tolerant, ranked; `offset` capped at 1000, `limit` at 100 — see Pagination contracts); user results are limited to self, PUBLIC profiles, and followed FOLLOWERS_ONLY profiles. **Design A totals (2026-12-15):** thread totals come from lex + vec − overlap COUNT queries reusing the shared leg SQL (`hasMore` derived from the total; COUNT failure falls back to the window-union total); messages/users totals come from `COUNT` over the _identical_ Prisma `where` object used for the candidate fetch (`prisma.message.count` / `prisma.user.count` in `modules/search/repository.ts`), so totals stay honest past the candidate window. The in-memory scoring window is `clamp(offset+limit+1, 5000, 20000)` (`SEARCH_CANDIDATE_CAP`/`SEARCH_CANDIDATE_CAP_MAX` via `searchCandidateTake`). Cache keys: `srch:messages:v4:…`, `srch:users:v4:…` (threads remain `srch:threads:v3:…`). **Residual ranking truncation:** ranking is computed only over the fetched window — a match older (messages) or with fewer followers (users) than the window cannot outrank window rows, and a page can be short/empty once offset passes the window's scored rows even though `total`/`hasMore` say more matches exist; the total itself is honest. **DB verification done 2026-12-15:** disposable Podman `pgvector:pg17` (Docker daemon unusable locally), all migrations + extensions applied fresh, DB-gated suites 11/11 pass, 19-check probe (anon/viewer totals, privacy, bio-strip, vector threshold with synthetic 768-dim embeddings). One staging re-verification is still recommended once (see `docs/DOC-MISMATCHES.md`).
- `/api/bounties` — Bounty create/list
- `/api/bounties/claim` — Claim unclaimed bounties (thread creator only)
- `/api/polls/[pollId]/resolve` — Market poll resolve
- `/api/link-preview` — Link preview (OG + Exa fallback, SSRF-safe manual redirect)

### File & Invitations

- `/api/upload` — File upload (Vercel Blob, MIME sniff + moderation)
- `/api/invitations/accept` — Accept thread invitation

### Collections

- `/api/collections` — List/create (always enabled; legacy `collectionsEnabled` preference is ignored, `?light=1` for dropdown, `private max-age 10`)
- `/api/collections/[id]` — Get/delete (ownership, `rateLimit:api`)
- `/api/collections/[id]/items` — Add/remove items (policy + cuid, `rateLimit:api`)
- `/api/collections/[id]/bulk` — All-or-nothing bulk add (max 50, duplicates skip)
- `/api/collections/[id]/export` — Markdown export with [n] footnotes (`rateLimit:api`)
- `/api/collections/saved` — Check saved collections for item (threadId|sessionId|messageId|metadata, `rateLimit:api`)

### User

- `/api/user/preferences` — Read preferences (GET); updates go through the `updateUserPreferencesAction` server action. Deep research/challenge toggles remain meaningful; legacy moat keys are accepted for parsing only.

### Cron / Scheduled

- `/api/cron/update-threads` — Batch AI metadata refresh + relations + expertise refresh
- `/api/cron/daily-digest` — Email digest trigger
- `/api/cron/cleanup-blobs` — Blob cleanup (paginated 50×20 batches)
- `/api/cron/promote-knowledge` — KnowledgePage auto-promote/demote (claim-aware eligibility, cron-convergent)
- `/api/cron/relay-outbox` — Relay pending transactional-outbox rows to QStash (every 5 minutes via QStash Schedule, not `vercel.json`; `verifyCronAuth`, `maxDuration` 60)

### Admin / Moderation

- `/api/admin/health` — Admin health check
- `/api/admin/sla` — Moderation SLA stats
- `/api/v1/moderation/queue` — Moderation queue
- `/api/v1/moderation/rules` — Moderation rules
- `/api/v1/moderation/stats` — Moderation stats
- `/api/v1/moderation/appeals/submit` — Submit appeal
- `/api/v1/moderation/appeals/review/[id]` — Review appeal

### Other

- `/api/health/live` — Liveness probe (no DB/Redis calls)
- `/api/health` — Public readiness check (Postgres + Redis + AI config)
- `/api/bootstrap` — Returns `{ unreadNotificationCount }` only, wrapped via the `ok()` envelope (`{ success, data }`). Wave-8 consolidation: `useBootstrap`/bootstrap `data` deleted (zero consumers), `getUserBootstrapProfile` + `USER_BOOTSTRAP_SELECT` removed (repository + barrel); the provider now exposes a single notification context whose shape is unchanged for `sidebar`/`notification-list`. **Bug fixed (pre-existing, found wave-8):** the provider read `payload.unreadNotificationCount` off the envelope root while the route wraps via `ok()` — the count was silently `undefined`→0 until the notifications list mounted; it now unwraps `body.data ?? body`. `account-tab`'s unused `useSession` token was eliminated (server computes `isCurrent`); `session-aware-navbar` deliberately KEEPS `useSession` (public mount outside the provider). Wave-6 had already removed `recentActivity` (the Prisma `UserActivity` type no longer reaches the client bundle)
- `/api/jobs` — QStash webhook (background jobs)
- `/api/csp-report` — CSP violation collector

---

## AI Architecture

### AI Service (`lib/ai/`)

`createAiService()` in `lib/ai/index.ts` selects Gemini, OpenAI, or NoOp from `AI_PROVIDER` + the matching key:

| Method                        | Purpose                                                                                                                                                                                                                                                                                              | Provider               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `generateSummary()`           | Quick content summary                                                                                                                                                                                                                                                                                | Gemini Flash           |
| `generateThreadSummary()`     | Thread-level summary (hand-rolled map-reduce in `lib/ai/summarize.ts` — `generateThreadSummaryWithService(service, messages)`, moved from the deleted `lib/services/ai-langchain.ts` in wave-6; usage rows are now per-chunk via `generateText(..., {operation:'thread-summary'})`, label preserved) | Gemini Flash           |
| `generateThreadDNA()`         | Metadata analysis (questionType, expertiseLevel, topics)                                                                                                                                                                                                                                             | Gemini Flash           |
| `calculateResolutionScore()`  | 0–100 resolution score (freshness/confidence decays separately)                                                                                                                                                                                                                                      | Gemini Flash           |
| `detectConflicts()`           | Contradiction detection                                                                                                                                                                                                                                                                              | Gemini Flash           |
| `generateDailyDigest()`       | HTML email digest                                                                                                                                                                                                                                                                                    | Gemini Pro             |
| `generateStreamingResponse()` | Real-time token streaming                                                                                                                                                                                                                                                                            | Gemini Flash / OpenAI  |
| `classifyToxicity()`          | Toxicity score for the moderation pipeline; **throws** on provider failure or unparseable output (no sentinel score — incl. NoOp, which throws `ai-not-configured`)                                                                                                                                  | Gemini / OpenAI / NoOp |
| `moderateImageContent()`      | Image NSFW classification (SAFE/NSFW/UNKNOWN) for the upload path                                                                                                                                                                                                                                    | Gemini / OpenAI / NoOp |

**Moderation degraded policy (`lib/services/moderation.ts`, `modules/messages/moderation-processor.ts`):** `MLClassifier` sets `degraded: true` on REVIEW verdicts caused by degradation (missing provider key, spend cap unavailable/reached, classifier throw/unparseable output, or other ML errors) and surfaces `degradedMl` on the pipeline result. A degraded REVIEW **fails open** past the already-passed regex cheap-path (warn-logged server-side with the reason — `moderation degraded: …` / processor `logger.warn`) so AI health never gates posting; it never masks a regex FLAG/REVIEW verdict, and cheap contextual escalation still blocks over it. Evidence verdicts are different: toxicity-threshold REVIEW/FLAG/BLOCK still reject **before any write** (no message/poll/counter side effects). User-facing blocked errors on the message path are generic (`Message blocked by content filter` in `modules/messages/post.ts`/`edit.ts`) — internal verdicts/reason codes stay in server logs only. **Toxicity thresholds (`MLClassifier` in `lib/services/moderation.ts`):** confidence `>= 0.9` (`TOXICITY_BLOCK_THRESHOLD`) → BLOCK; `>= MODERATION_CONFIDENCE_THRESHOLD` (env, default **0.7**) → REVIEW; `>= 0.5` (`TOXICITY_FLAG_THRESHOLD`) → FLAG; otherwise ALLOW (checks run BLOCK → REVIEW → FLAG in that order). **Thread-content path (wave-6):** `moderateThreadContent` now **delegates to the full `MessageModerationPipeline`** (rate-limit by author → regex → ML → contextual escalation; on update callers pass real recent history, create/edit/fork-external all inherit it via the delegation, and degraded ML REVIEWs fail open exactly as on the message path). Residual inconsistency: thread create/edit/fork paths still surface the internal `moderation.reason` to the client while the message path returns generic copy — surfacing unification remains deferred (see `docs/DOC-MISMATCHES.md`).

Gemini structured-output calls (DNA, resolution score, conflicts, toxicity, image moderation) pass a `responseSchema` so responses arrive as constrained JSON. The OpenAI provider likewise uses strict `json_schema` structured output (`response_format`) for DNA, resolution score, conflict detection, and toxicity; OpenAI image moderation stays plain because the Moderations API has a fixed output shape, and summary/digest/streaming are plain text by design on both providers. AI-search pipeline stages use the Lite/Search models (`GEMINI_LITE_MODEL` for classify/cross-reference, `GEMINI_SEARCH_MODEL` for synthesis), not Flash/Pro.

**Provider dedup (wave-6):** `lib/ai/transport.ts` is the shared plumbing (OpenAI SSE reading, stream-error formatting, fire-and-forget usage logging, error-status extraction); `lib/ai/schemas.ts` is the single Zod source for DNA/score/conflict/toxicity/image schemas plus converters to both provider formats (`toGeminiSchema`, `toOpenAIStrictSchema`/`openAiFormat`). The extraction shrank `gemini.ts` 347→297 lines and `openai.ts` 470→397 lines. `lib/ai/text.ts` was **deleted** (callers migrated to `aiService.generateText` / `lib/ai/keyed-llm.ts`), `lib/services/ai-langchain.ts` was **deleted** → `lib/ai/summarize.ts` (takes the caller's `AIService`; per-chunk usage rows, `thread-summary` operation label preserved), `modules/ai-search/llm.ts` is now a shim re-exporting `lib/ai/keyed-llm.ts`, and `lib/ai/index.ts` exports a lazy `aiService` Proxy (constructs the real provider on first access; `createAiService()`/`getAiService()` semantics unchanged).

**Robustness patterns:**

- `withRetry(fn, 3, 300)` — Exponential backoff on all external calls
- `AbortController` with 15s timeout (streaming uses 30s stall-based timeout)
- Zod validation on all AI outputs with fallback defaults
- Content capped at 12,000 characters to control token usage
- `cleanJsonText()` strips markdown fences before JSON parsing

### AI Guard (`lib/ai/guard.ts` + `lib/middleware/ai-guard-route.ts`)

Single guarded-execution seam for all AI routes, workers, and crons — fixed order in the route adapter (`guardAiRoute`):

1. Authentication (`requireSessionOrThrow`; route adapter also does per-scope rate limiting)
2. Thread access (optional, via `requireReadOrThrow` by default, or `requireWriteOrThrow` when the route passes `access: 'write'`) — runs **before** quota/spend, so a missing/forbidden/banned thread costs no quota and its 404/403 survives the guard. `access: 'write'` is used by thread-dna, resolution-score, thread-summary, challenge, and ai-reply/stream (handlers that mutate thread/AI state)
3. Optional route `precheck` eligibility/validation (also before quota/spend)
4. Per-user daily quota (`consumeQuota(kind)`)
5. Global spend cap (`enforceAiSpendCap`, routes consume; unstamped `@sai` outbox jobs bill spend in the worker, legacy `alreadyBilled` jobs skip)
6. Cost gate (`evaluateAiCostGate`)

Guard failures preserve `AppError` statuses (404 stays 404, 403 stays 403, 400 stays 400) in both JSON and SSE variants; unexpected errors fail closed as 500. The forum-search SSE route adds its own ~25s deadline (`AI_SEARCH_DEADLINE_MS`) below the route's 30s `maxDuration`, aborting remaining paid phases on client disconnect too.

### AI Search Pipeline (`modules/ai-search/service.ts`)

Pipeline stages (parallel where noted):

```
User query → POST /api/ai/forum-search
│
├─ Classify (Gemini Lite model)
│  → type: factual | opinion | technical | comparison
│  → suggested sources, search terms, controversy signal
│
├─ Source fan-out (Promise.allSettled, per-source timeout)
│  → Sastram threads + messages (visibility-filtered for the viewer)
│  → Exa and Tavily web search when keys are configured
│  → Hacker News, Stack Exchange, GitHub, arXiv, Wikipedia, Wikidata
│    (enabled per mode/query type)
│  → canonical-URL dedupe + reciprocal-rank fusion (k=60)
│
├─ Cross-reference + conflict detection (Gemini Lite model)
│  → tier/confidence/freshness, isOutdated flag, contradiction prompt
│
├─ Synthesis (Gemini Search model)
│  → numbered inline citations; confidence score; honest evidence gap
│  → follow-up questions in Pro/Deep modes
│
└─ Save an owned result before emitting its session and result IDs
   → verification targets the displayed result ID
   → if persistence fails, the answer remains visible with an unsaved status
```

The source list is illustrative; `modules/ai-search/adapters.ts` is the current
registry. Quick/Pro/Deep modes control which sources run and the synthesis
budget. All fetched content is treated as hostile and kept behind
prompt-boundary delimiters. Interactive search bypasses the legacy shared query
cache. The background query store uses a versioned namespace scoped to the
system account. Cache expiry applies only to that account's results. User-owned
results remain with their history until the session is purged. Follow-ups shown in
the active conversation remain ephemeral.

**Boundary typing (wave-6):** stored `Json` fields on `AiSearchResult` (citations, sources, followUps, evidence, conflictData) are **Zod-parsed at read-back** via `modules/ai-search/schemas.ts` (`parseAiSearchCitations`/`Sources`/`FollowUps`/`Evidence`/`ConflictData`). Parsing is **element-filtered**: invalid array items are dropped instead of failing the whole field, and cache read-back (`modules/ai-search/cache.ts`) runs the same helpers after unwrapping stringified/native JSON. Residual: **writes still cast to `Prisma.InputJsonValue`** in `modules/ai-search/repository.ts`/`cache.ts` (values are typed in memory, not re-parsed at write), so the guarantee is read-side shape safety, not write-side validation. **Session DTO:** `modules/auth/session.ts` validates the DB role against the Role enum (unrecognized → fallback `USER` + warn log; no `role as never` casts remain anywhere) and types `preferences` via `parseUserPreferences` → `UserPreferences`. **Sai history lite list:** the drawer list uses `listThreadedSessionsLite` (scalar-only select — ids/titles/counts/timestamps, no synthesis or stored Json bodies) and fetches the full session detail on select (fetch-on-select in `sai-search-layout.tsx`).

Public Sai verification and discussions require a saved answer with server-recorded
public provenance. Synthesis that used an internal Sastram source or conversation
history can be copied to a private thread. Legacy results start without public
provenance. Human verification uses the displayed Thread revision, and changes to
the summary, score, or active ClaimSet require fresh approval.

### @sai Inline Response Flow

```
User posts "@sai How do I fix X?"  (modules/messages/post.ts → moderation-hooks → moderation-processor; clientStreams='1' from the composer, threaded post → hooks → processor)
│
├─ PRIMARY atomic path (background, !clientStreams — wave-7): on ALLOW (incl. degraded-allow)
│    the moderation processor writes the message AND an unstamped
│    `OutboxEvent{generate-ai-inline, payload: {messageId, threadId, userId, query}}`
│    (no `alreadyBilled` stamp) in the SAME transaction. No post-time quota/spend/enqueue:
│    `queueAiInlineIfRequested` (`ai-inline.ts`) is now a streaming-only gate and the
│    `infra-effects` `enqueueAiInline` port member is a documented no-op. The relay cron
│    (≤5 min) publishes the row; QStash dedup keys on `messageId`.
│    └─ Worker bills at generation time: existing-reply reuse-check FIRST (redelivery
│       must not re-bill), then for unstamped jobs consume inline quota
│       (`consumeQuota('inline')`) BEFORE spend (`runGuardedWorker`); quota denial
│       persists the terminal limit reply `AI_REPLY_LIMIT_CONTENT`
│       (`modules/ai-reply/failure.ts`); spend/gate denial refunds the quota just
│       consumed; generation failures persist a failure reply and keep quota consumed.
├─ Streaming path (clientStreams): the browser opens the SSE stream itself
│    (GET /api/threads/[threadId]/ai-reply/stream) — `ai-inline.ts` still consumes
│    inline quota as a spam gate and spend is charged once on the stream route;
│    the processor writes no outbox row (`clientStreams` skips the background job
│    so the reply is never generated twice)
│
└─ Client receives streaming tokens over SSE → renders incrementally

Residual crash windows (documented in the worker): a crash between worker quota
consumption and placeholder/limit-reply persistence can double-consume on redelivery
before a reusable AI row exists — bounded by the reuse-check-first ordering. Legacy
`alreadyBilled` in-flight payloads still skip quota+spend exactly as before.
(The wave-5 fallback billed at post time then wrote the row via `infra-effects`;
it was superseded because its primary-design objection — no persisted limit-reply
UX for worker billing — is now solved by `AI_REPLY_LIMIT_CONTENT`.)
```

---

## Background Jobs

### QStash Jobs (`lib/queue/config.ts` + `lib/queue/registry.ts`)

Handlers are registered in the `jobHandlers` map (`lib/queue/registry.ts`). `enqueueJob` (`lib/services/queue.ts`) is generic over the keyed `JobPayloadMap` (`lib/queue/types.ts`): `enqueueJob<T extends JobType>(jobType: T, payload: JobPayloadMap[T])`, where `JobType = keyof JobPayloadMap` includes `'email'` (`EmailJobData`) alongside the ten `AIJobType` values; the untyped overload exists only for the outbox relay's dynamic publish. When QStash is unconfigured, `enqueueJob` falls back to `runJobInline` — non-production runs the handler inline in-request, while production **drops** the job (loud per-job error log, `{ status: 'dropped', ok: false }`) unless `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true` (default `false`; half-configured signing keys still fail boot in `lib/config/env.ts`). Jobs retry 1x (3x for `email`); the free-tier daily publish cap (450) drops non-critical jobs but never `email`. Publish calls carry a stable business-key dedup id (QStash 10-minute window; no stable id → no dedup id), the daily publish counter fails closed when Redis is configured but unreachable, and `/api/jobs` Zod-validates each job payload before dispatch — the route hands the handler the **parsed** payload, and the per-job schemas are loose objects so unnamed producer fields (e.g. `alreadyBilled` stamps) survive instead of being stripped. **Payloads are slimmed to ids (wave-6):** producers send `messageIds`/`messageId` (thread-create outbox payload is `{ threadId, messageId }`), never message bodies; workers refetch rows by id (`fetchJobMessages`), and the challenge route's synthetic counter-source messages travel via `extraMessages` and are expanded worker-side. Legacy in-flight payloads carrying full `messages` rows are normalized to ids at the jobs-route boundary.

| Job Type                        | Trigger                                                                                                                                                          | Handler                           | Stores Result In                                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generate-thread-summary`       | Manual only (`POST /api/ai/thread-summary`, ≥20 messages eligibility precheck)                                                                                   | `handleThreadSummaryJob`          | `Thread.aiSummary`                                                                                                                                                                          |
| `generate-thread-dna`           | Thread creation (transactional outbox, relayed) + daily `update-threads` cron                                                                                    | `handleThreadDnaJob`              | `Thread.threadDna`                                                                                                                                                                          |
| `calculate-resolution-score`    | Thread creation (transactional outbox, relayed) + daily `update-threads` cron + challenge route                                                                  | `handleResolutionScoreJob`        | `Thread.resolutionScore`                                                                                                                                                                    |
| `detect-conflicts`              | Challenge route + daily `update-threads` cron only (never on message post)                                                                                       | `handleConflictDetectionJob`      | `Thread.isOutdated` + Notification                                                                                                                                                          |
| `generate-deep-research`        | User-initiated async research                                                                                                                                    | `handleDeepResearchJob`           | `Notification` (AI_INSIGHT) + DB persist                                                                                                                                                    |
| `generate-daily-digest`         | Per-thread when the thread has subscribers (enqueued by `update-threads` when `subscriberIds.length > 0` and digest spend allows)                                | `handleDailyDigestJob`            | In-app `AI_INSIGHT` notification (`Daily Digest`) via the notifications dispatcher — **not email** (the email digest is the `/api/cron/daily-digest` cron route / `lib/services/digest.ts`) |
| `send-ai-insight-notifications` | Score change (≥20) / conflict detected / `update-threads` outdated path (`isOutdated` with subscribers)                                                          | `handleAIInsightNotificationsJob` | Notification table                                                                                                                                                                          |
| `generate-ai-inline`            | @sai mention without client streaming (primary atomic outbox row written in-tx by the moderation processor, relayed; worker bills quota+spend when unstamped)    | `handleAIInlineJob`               | Message (streamed via SSE); quota denial persists the `AI_REPLY_LIMIT_CONTENT` limit reply                                                                                                  |
| `staleness-check`               | Daily cron                                                                                                                                                       | `handleStalenessCheckJob`         | `Thread.isOutdated` flag                                                                                                                                                                    |
| `generate-embeddings-backfill`  | Daily `update-threads` cron (threads only in cron: 4 jobs × 25 = 100/day, oldest-first, under the spend cap; `KnowledgePage` target stopped in cron — no reader) | embeddings worker                 | `Thread` `embedding` + `embeddingModel` (KnowledgePage worker capability retained, unused by cron)                                                                                          |
| `email`                         | OTP / invitation / digest sends                                                                                                                                  | `handleEmailJob`                  | Resend                                                                                                                                                                                      |

**Common patterns in workers:**

- `runGuardedWorker()` pre-checks spend+gate and returns `{ ok: false, skipped: true }` instead of throwing (prevents QStash retry amplification)
- All job payloads validated at boundary (untrusted JSON from QStash)

### Transactional Outbox (`lib/services/outbox.ts`)

`enqueueOutbox(tx, jobType, payload)` writes an `OutboxEvent` row inside the caller's Prisma transaction; `relayPendingOutbox` (driven by `GET /api/cron/relay-outbox`, scheduled every 5 minutes on QStash because Vercel Hobby only allows daily crons, limit 25/run) publishes pending rows oldest-first via `enqueueJob` and stamps `publishedAt` with a **conditional** `updateMany` (`where: { id, publishedAt: null }`, so a concurrent stamp is absorbed, count 0 still counts published). Relay redesign (2026-12-15): exhausted rows (`attempts >= maxAttempts=10`) are **excluded in the query** (`attempts: { lt: maxAttempts }`) so they can never fill the window and wedge newer events — they are counted separately for ops visibility (no dead-letter column; inspect `publishedAt=null AND attempts>=maxAttempts`); **deferred ≠ attempt-burn** — a dropped enqueue (daily cap, Redis-counter fail-closed, prod-inline refusal) returns `deferred` and leaves the row untouched (attempts/lastError unchanged), while a thrown publish failure (e.g. QStash network error) burns an attempt; the loop stops at a **45s deadline** (`deadlineMs`, default 45000) well under the route's 60s `maxDuration`, reporting unprocessed selected rows as `deferredRemaining`; and the cron route takes a best-effort **Redis lock** (`outbox:relay:lock`, NX + 55s PX, owner-checked release) so overlapping invocations skip (`skipped: 'locked'`) instead of double-publishing. Summary fields: `published`/`failed`/`deferred`/`exhausted`/`deferredRemaining` (plus legacy `skipped` alias of `exhausted`). **Integrated for thread creation and for the message `@sai` BACKGROUND path (primary atomic design, wave-7)**: `createThread` (`modules/threads/write.ts`) writes the DNA + resolution-score rows atomically with the thread (payloads identical to the former post-commit enqueues; `enqueueInitialAiJobs` is now a documented no-op). For `@sai`, the moderation processor (`modules/messages/moderation-processor.ts`, ALLOW incl. degraded-allow, `@sai` detected && `!clientStreams` — `clientStreams` threaded post → `moderation-hooks.ts` → processor) writes an **unstamped** `OutboxEvent{jobType: generate-ai-inline, payload: {messageId, threadId, userId, query}}` inside the message transaction; there is no post-time quota/spend consumption or enqueue for the background path (`modules/messages/ai-inline.ts` is a streaming-only gate now; the `infra-effects` `enqueueAiInline` port member is a documented no-op retained for compatibility — enqueueing there would double-generate and double-bill). The relay publishes via `enqueueJob` (QStash dedup id keys on `messageId` first); dev/inline (non-client-stream) replies wait for the relay (≤5 min cadence), exactly like thread-creation jobs, and the message+outbox row commit or roll back together. **Worker billing (`lib/queue/workers/ai-inline.worker.ts`):** existing-reply reuse-check FIRST (idempotent redelivery must not re-bill); for unstamped jobs `consumeQuota('inline')` runs BEFORE spend (`runGuardedWorker`); quota denial persists the terminal limit reply (`AI_REPLY_LIMIT_CONTENT`, `modules/ai-reply/failure.ts`); spend/gate denial refunds the just-consumed quota; generation failures persist a failure reply and keep quota consumed. Legacy `alreadyBilled`-stamped in-flight payloads skip quota+spend as before. **Residual crash window:** a crash between worker quota consumption and placeholder/limit-reply persistence can double-consume on redelivery before a reusable AI row exists — bounded by the reuse-check-first ordering (documented in the worker). Superseded wave-5 fallback (post-time billing, then `infra-effects` row, worker unchanged) is history: its rejection rationale for worker billing was that `LIMITED` was an immediate post-time flag/toast with no persisted reply — wave-7 solves exactly that with the persisted limit reply. The outbox table's migration (`20261214180000_add_outbox_events`, applied to the configured dev DB 2026-12-15; other envs pending) must land before deploying the outbox-transaction code (see `docs/MIGRATION-RUNBOOK.md`).

**State machines & conditional writes (wave-6):** invitation accept (`POST /api/invitations/accept`) treats `ACCEPTED` as **terminal and idempotent regardless of expiry** (status wins over the clock) and performs expire/accept as conditional `updateMany(where status='PENDING')` transitions, re-reading current state when a race is lost. Ban checks are unified behind the expiry-aware `activeBanWhere`/`hasActiveBan` helpers in `lib/thread-access.ts`, adopted by appeals, moderation stats, and thread access; **appeal approval lifts only site-wide bans** (`threadId: null`) — thread-scoped bans survive. Soft-deleted-message write guards reject reactions, poll-on-message creation, the AI-inline worker parent, and claim votes (see ClaimVote above). Knowledge promotion writes are conditional (`writePromotedPage` updates only on the status read at eligibility time — a concurrent demote makes the write a no-op race-skip, so demoted pages are never silently resurrected). Message edit/pin are conditional writes; pinning surfaces the pin-unique-index `P2002` as a `CONFLICT` error. The pin/claim-set invariants behind those conditional writes live in migration `20261215101121_claimset_active_unique_and_pin_unique` (**applied to the configured dev DB 2026-12-15; other envs pending** — apply it **before** deploying code that relies on the invariants there; see `docs/MIGRATION-RUNBOOK.md`); the verified-sound atomic transitions (supersede propose/decide, poll resolve, report resolution transactions) are unchanged.

**Producer honesty & fork gates (2026-12-15):** `POST /api/ai/thread-summary`, `/api/threads/[threadId]/ai-reply`, and `/[threadId]/challenge` honour the enqueue result — a dropped/thrown enqueue returns **503** and refunds the guard's consumed `analysis` quota (best-effort) instead of reporting `pending`/`queued`. Challenge has a partial-service rule: the refund (and abort before the second job) applies only when the stamped conflict job drops; if the conflict job queued but the score job drops, it returns 503 **without** a refund (partial service delivered; the score worker bills itself when it runs). `@sai` background inline now bills in the worker and refunds inline quota on spend/gate denial there (wave-7; the streaming gate in `ai-inline.ts` keeps its post-time `LIMITED` flag). Write gates: fork action (`forkThreadAction` requires write access + new-account limit), bounty claim (`POST /api/bounties/claim` switched read→write), and reactions (`toggleReaction` read→write; banned users rejected). Supersede is a strict state machine — propose only `NONE`/`DECLINED → PROPOSED`, decide only `PROPOSED → ACCEPTED`/`DECLINED` (409 otherwise), both via atomic conditional `updateMany` + count check, with a parent-thread write gate on decide (and on propose). External forks (`createExternalForkDomain`) are now a single atomic nested create (thread + initial message + `messageCount` in one statement — no orphan thread), behind a parent read gate (`requireReadOrThrow` on `parentThreadId` when given), `moderateThreadContent` over all caller text, and the new-account write limit.

### Vercel Cron Jobs

| Endpoint                      | Schedule                                                          | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/cron/update-threads`    | Daily 03:00 UTC                                                   | Batch AI metadata refresh (DNA, score, conflicts, digest), update thread relations, prewarm follow-up queries, purge soft-deleted rows, reconcile counters. **Budgets (2026-12-15):** 45s internal deadline (`TIME_BUDGET_MS`) gating the scan loop (breaks mid-batch) and each tail phase (relations/prewarm/expertise skipped deliberately past deadline); embedding backfill enqueued **first**, reserved from the 150/run enqueue cap (4 thread jobs × 25 = 100/day — see embedding pace below); relations recompute takes the absolute deadline (`updateThreadRelationsFromEmbeddings(500, deadlineAt)`) |
| `/api/cron/daily-digest`      | Daily 09:00 UTC                                                   | Process subscriptions by frequency, resolve current access from one bounded thread snapshot per page (exact per-recipient check), generate AI summaries, send via Resend. Checkpointed (`lastAttemptedAt`) and paged (100 subscriptions, 45s budget); remaining pages resume on the next day's run. Hobby-compatible single daily run.                                                                                                                                                                                                                                                                        |
| `/api/cron/cleanup-blobs`     | Daily 04:00 UTC                                                   | Find attachments from soft-deleted messages, delete Vercel Blob, delete DB records                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `/api/cron/promote-knowledge` | Daily 05:00 UTC                                                   | Promote PUBLIC, verified, non-outdated `Thread.resolutionScore > 85` rows with a real `aiSummary` and no disputed/contested claims on non-deleted messages into `KnowledgePage`; demote/unpublish pages whose thread no longer qualifies (best-effort, never throws, cron-convergent). **Budgets (2026-12-15):** 40s internal deadline (`KNOWLEDGE_PROMOTION_TIME_BUDGET_MS`) checked per batch in both passes; cursor-batched demote (500/page) and promotion (100/page) with one batch fetch of existing pages instead of per-candidate lookups                                                             |
| `/api/cron/relay-outbox`      | Every 5 minutes via **QStash Schedule** (`bun run jobs:schedule`) | Publish pending transactional-outbox rows to QStash (oldest first, limit 25/run, `maxDuration` 60, 45s relay deadline, Redis lock; see Transactional Outbox). Not in `vercel.json` — Vercel Hobby only allows daily crons; register via `scripts/setup-qstash-schedules.ts` (idempotent; `--list`/`--delete`) or drive it from another scheduler.                                                                                                                                                                                                                                                             |

**Other cron budgets (2026-12-15):** counter reconciliation (`lib/services/counter-reconciliation.ts`, run from `update-threads`) is a streaming single-pass-per-family scan (1000-row cursor batches compared batch-by-batch; user follower/following counters share one `userFollow` walk + one user scan; families run sequentially to bound memory). `mergeTags` (`modules/tags/repository.ts`) is transactional (cursor-batched upserts + source delete inside one `$transaction`; `deleteTag` likewise). Embedding pace: `update-threads` enqueues 4 thread backfill jobs of 25/day (**100/day/target**; the worker clamps per-job `batchSize` to 25 and `EMBEDDING_BACKFILL_MAX_PER_RUN=100` is now wired as the per-invocation ceiling in `runEmbeddingBackfill`), candidates ordered oldest-first (`updatedAt ASC`, so the tail converges). `KnowledgePage` embeddings are **stopped in cron** (no query reads them — the search vector leg reads thread embeddings only; the worker capability remains for a future reader). `lib/infrastructure/prisma.ts` no longer falls back to a dummy `DATABASE_URL` — client creation throws loudly when it is missing/unresolvable. `@@index([embeddingModel])` is now declared on `Thread` + `KnowledgePage` in schema (aligning with the existing DB indexes; **no new migration** — see `docs/MIGRATION-RUNBOOK.md`).

**Security:** All cron endpoints use `verifyCronAuth()` with timing-safe Bearer token comparison (`crypto.timingSafeEqual`).

`vercel.json` also caps every `app/api/**/*.ts` function at `maxDuration` 60 (the relay route declares its own 60).

---

## Real-time Architecture

This is a serverless, forum-style platform. There are no persistent WebSocket connections.

- **AI reply streaming**: GET endpoint at `/api/threads/[threadId]/ai-reply/stream` uses Server-Sent Events. Events: `token`, `done`, `error`.
- **Message updates**: Clients poll for new messages (20s normal, 3s during @sai pending). **Message-list split (wave-8):** `components/thread/message-list.tsx` is now an 85-line composition + re-export shim (zero importer changes) over `hooks/thread/use-message-list.ts` (derived memos, scroll/virtualizer, popover focus trap, edit draft) and `components/thread/message-row.tsx` (`MessageRow` + `CompactTimestamp`, 6-prop surface); reactions/popover state machines deliberately remain inside `MessageRow` (shared `restoreFocusRef`). Wave-6 client-wedge fixes: the composer submits under `try/finally` so `isSubmitting` always releases (thrown posts and upload failures included); the ai-inline status reducer expires `queued`/`streaming`/`pending` alike on timeout and fast-poll mode includes queued/streaming (not just `pending`); read receipts increment on freshly arrived poll messages (`notifyNewMessages`); `mergeBackfill` is pure (computed outside the state updater) with extended patch fields (`reactions`, `poll`, `isLiked`, `sender`, `isAiResponse`, `factCheckStatus`, `truncated`); claim-list sync is guarded against stale-prop vote clobbering and shares `STATUS_META` from `components/thread/status-meta.ts` with the public claim summary.
- **No Redis Pub/Sub**: Upstash REST only (quotas, rate limits, spend cap). No `lib/infrastructure/redis.ts`, no `publishUserEvent` — removed with the WebSocket layer.

---

## Security

### Authentication

- Better Auth with email + password, email OTP, and OAuth (Google, GitHub). When Upstash Redis is configured, sessions/verifications use it as Better Auth `SecondaryStorage` (DB rows still stored) and Better Auth rate limiting uses `secondary-storage`; the `@better-auth/infra` `dash`/`sentinel` plugins load only when `BETTER_AUTH_API_KEY` is set. App-owned OTP routes add per-email rate limits on top of the per-IP checks. **Secondary-storage degradation (2026-12-15, `lib/services/auth.ts`):** every BA secondary-storage method is fail-soft with a 4s timeout (`withRedisTimeout`) — `get`/`getAndDelete` return null on error (BA falls back to the DB row, `storeSessionInDatabase: true`), `increment` fails open (returns 0, warn-logged), `set`/`delete` swallow + warn — so a Redis outage never 500s auth. **Cache-aware revocation:** `revokeSessionAction` (`modules/users/account-actions.ts`) deletes the DB row then best-effort deletes `ba:<token>` and filters the token out of `ba:active-sessions-<userId>` (mirroring BA's own delete, TTL reset to the furthest remaining expiry); account deletion (`modules/users/actions.ts`) captures tokens pre-transaction and deletes all `ba:<token>` keys + the active-sessions list. Without this, a DB-only delete would leave a cached session authenticating until TTL.
- Session cookie: `better-auth.session_token`, `__Secure-`-prefixed only when secure cookies are on — `useSecureCookies` follows the `NEXT_PUBLIC_APP_URL` scheme (HTTPS → `__Secure-` prefix; plain-HTTP localhost → no prefix, so local Compose login works)
- CRON_SECRET: Bearer token with min 32 characters

### Input Validation

- Zod validation at every boundary (env, API, actions, AI)
- Content sanitization via `sanitize-html` (XSS prevention)
- Prompt injection protection via `sanitizeSearchQuery()` and `prompt-boundary.ts`
- File upload: hardcoded per-file limit (`FILE_LIMITS` in `lib/config/constants.ts` — 4.5MB, the Vercel Blob free-tier cap; 5MB total multipart cap), MIME sniff + type whitelist, thread write-access check

### Rate Limiting

- Upstash Redis with sliding window
- In-memory fallback when Redis unavailable
- Buckets: auth(5/15min), api(100/min), upload(10/hr), message(20/min), newsletter(3/day), report(5/15min)

### Security Headers (`proxy.ts`)

- `Content-Security-Policy` — per-request nonce-based; Report-Only in dev, **enforced in production** unless `CSP_REPORT_ONLY=true` (`proxy.ts`). Includes `frame-src 'self'` for the code-runner iframe.
- **Code sandbox:** `/code-sandbox` is public and returns its own strict CSP (`connect-src 'none'`, `frame-ancestors 'self'`) plus `X-Frame-Options: SAMEORIGIN`; the runner embeds it with `sandbox="allow-scripts"` (opaque origin).
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY` (SAMEORIGIN only on `/code-sandbox`)
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Strict-Transport-Security` (HSTS)
- `Permissions-Policy` (no camera/mic/geo)

### Error Handling

- `AppError` with `code`, `statusCode`, user-facing `message`
- `handleError()` sanitizes unexpected errors (never leaks DB strings to client)
- `prismaErrorMessage()` converts Prisma codes to user-friendly messages
- `lib/infrastructure/logger.ts` is now backed by **Pino** (shipped): the `scrub`/`safeContext` facade and AsyncLocalStorage `requestId` injection are preserved, output is JSON lines to stdout (sync, no transports/worker threads — external log parsers must expect JSON), a bare `Error` lands under the `err` key (`serializeErr` → `scrub`), and level logic is unchanged (`LOG_LEVEL`, else debug in development / info otherwise). `scrub()` still masks emails, bearer tokens, and secrets and serializes `Error` values (name/message/stack/cause, redacted — they are non-enumerable and would otherwise vanish)

---

## Redis Usage

One Redis client (Upstash REST over HTTP, serverless-safe):

| Client                                                  | Transport | Used For                                               |
| ------------------------------------------------------- | --------- | ------------------------------------------------------ |
| Upstash REST (`lib/infrastructure/redis-upstash.ts`)    | HTTP      | Quotas, rate limits, idempotency, job dedup, spend cap |
| _(removed)_ `lib/infrastructure/redis.ts` (ioredis TCP) | —         | Removed; Upstash REST only                             |

**Lua scripts** (atomic operations):

- `ATOMIC_INCR_EXPIRE_LUA`: INCR + EXPIRE in one round trip
- `CHECK_AND_INCR_EXPIRE_LUA`: Check limit before increment (quotas)
- `CHECK_AND_INCRBY_FLOAT_EXPIRE_LUA`: Float variant for dollar spend cap

**TTL strategy:** All daily quotas/spend caps use `getSecondsUntilUtcMidnight()` for TTL, resetting on UTC day boundary rather than 24h after first use.

**Daily quota numbers (`QUOTAS` in `lib/services/daily-quota.ts`):** `inline` = **3 per user per thread per day** (key includes threadId), `analysis` = **30 per user per day**, `image` (image moderation) = **20 per user per day**, `search` = **20 per user per day**. The separately-scoped global spend cap is **$5.00/day**; **cheap-tier paths bypass the spend cap** (`evaluateAiCostGate`/`checkCronSpendCaps` in `lib/ai/guard.ts` + `lib/services/ai-cost-classification.ts` always allow CHEAP paths — toxicity/image moderation, classify, cross-reference, DNA, resolution score, conflict detection, embedding — without consulting the cap counter), while expensive paths require a passing spend-cap check.

**Quota refunds:** `refundDailyQuota` (`lib/services/daily-quota.ts`) decrements a consumed daily counter floored at 0 (Lua `DECRBY` + floor correction, TTL-preserving) and never throws; error policies mirror `consumeQuota`. Background `@sai` (wave-7 primary): the worker refunds inline quota on spend/gate denial after consuming quota at generation time; quota denial instead persists the terminal limit reply (no refund), and generation failures keep quota consumed. The client-streaming gate in `ai-inline.ts` does not refund (post-time `LIMITED` flag/toast only). Known loss: Redis dropping between consume and refund drops the refund (logged); residual crash window between worker quota consumption and placeholder persistence (see Transactional Outbox).

---

## Testing

### Unit Tests

| Area                                           | Files                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI                                             | `ai-cost-classification`, `ai-inline-client-stream`, `ai-inline-counter-increment`, `ai-not-configured`, `ai-search-quota`, `ai-search-route-helpers`, `ai-toxicity-classification`, `ai-truncation`, `ai-search/*` (abort, citation-sources, citations, failover, pipeline-ctx, streaming-tokens, synthesize)                                                     |
| API routes                                     | `api/ai/*` (deep-research, forum-search + cache-preflight + deadline + sse, guard-route, resolution-score, search-history, thread-dna, thread-summary), `api/cron/*`, `api/threads*` (routes, ai-reply-stream, challenge, fork), `api/admin/health`, `api/auth`, `api/health`, `api/messages`, `api/search`, `api/upload`, `api/v1/moderation/rules`, `api-routes` |
| Moderation / security                          | `moderation-regex`, `content-safety`, `ssrf`, `code-runner-sandbox`                                                                                                                                                                                                                                                                                                |
| Rate limiting / queue                          | `rate-limit`, `redis-upstash`, `queue-enqueue`, `jobs-route-retry`, `cron-spend-caps`                                                                                                                                                                                                                                                                              |
| Actions / search                               | `actions`, `bookmarks.action`, `search-fts`, `similarity-check-quota`                                                                                                                                                                                                                                                                                              |
| Guards / seams                                 | `guard`, `exactly-once`, `thread-access`, `collections-handler`, `collections-cache`, `collections-metadata`, `notifications-dispatcher`, `pagination-integration`                                                                                                                                                                                                 |
| Components / hooks                             | `components`, `thread-components`, `thread-details-panel`, `chat-message-list`, `overflow-menu`, `search-input-bar`, `thread-sync`, `use-now`, `view-transition`, `use-search-conversation`                                                                                                                                                                        |
| Utilities                                      | `utils`, `errors`, `retry`, `slug`, `logger`, `api-response`, `proxy-csp`                                                                                                                                                                                                                                                                                          |
| Other                                          | `draft-autosave`, `email-template`, `appeals-jury`, `appeals-repository`, `reactions-toggle`, `thread-ai-inline-status`, `thread-merge-messages`, `thread-routes`                                                                                                                                                                                                  |
| Outbox / quotas / moderation gate (2026-12-15) | `outbox-relay`, `threads/create-thread-outbox`, `daily-quota-refund`, `message-moderation-gate`, `thread-cursor.action`, `search-users-privacy`, `account-session-revoke`, `counter-reconciliation`                                                                                                                                                                |

**Patterns:** `vi` stubs/mocks for Prisma/Redis/AI (Sinon removed), injected fakes (`test/support/fake-prisma.ts`, `createFakeThreadAccessStore`, `setGuardDepsForTests`), `resetRateLimiters()` for isolation.

**Vitest migration shipped (2026-12-15):** `bun run test` is `vitest run` (serial: `fileParallelism: false`, `pool: 'forks'`, config `vitest.config.mts`). Chai assertion chains were kept verbatim (Vitest's `expect` is Chai-compatible for the chains in use); Sinon stubs converted to `vi`; global mocks live in `test/vitest.setup.ts` with mutable state in `test/support/mock-*-state.ts` (`mock-auth-state`, `mock-cache-state`, `mock-next-state`, `mock-queue-state`) and test helpers rewritten around them (`test/api/helpers.ts` `stubAuth` etc.). jsdom is pinned at `29.1.1`; `server-only` is aliased to its empty stub in `vitest.config.mts` (the old preload hack is deleted). Direct deps `mocha`, `chai`, `sinon`, and `global-jsdom` were removed (Chai survives only transitively via Vitest); `diff@8.0.3` was added as a real dependency (a phantom dep used by `components/thread/claim-list.tsx`). `bun run test:coverage` (`vitest run --coverage`, v8) now has a **ratchet coverage gate** (wave-7): baseline measured 2026-12-15 on Bun 1.4.4 locally — lines 50.37 / functions 47.26 / branches 37.89 / statements 48.6 — with thresholds floor(baseline)−1pp in `vitest.config.mts` (49/46/36/47) and a ratchet-policy comment (raise only when a run beats them, never lower to make red green); CI's `check` job runs it. **Wave-8 CI caveat:** CI run 49527274747 on `ed275003` failed 4 `test/logger.test.mts` tests because Node on PATH made Pino write via an fd destination bypassing the `process.stdout.write` spy (coverage itself passed, margins 1.5–2.2pp on the `--bun` re-measure: lines 50.69 etc.). Fix: Bun pinned `1.4.4` in all CI jobs and the coverage step is `bun run --bun test:coverage`; the first CI run confirming that fix is still pending. Durable fix (future): an explicit stream destination in the logger or fd capture in the logger tests. Raising thresholds over time remains open. `AGENTS.md` names Vitest as the suite runner. **Strict indexing (wave-8):** `noUncheckedIndexedAccess` is ENABLED in `tsconfig.json` (169 baseline errors — 60 prod / 106 test / 3 scripts — driven to 0 with guards, not assertions; net-new `!` = 0; two pre-existing `as number` casts removed via narrowing in `use-thread-messages`). `exactOptionalPropertyTypes` is NOT enabled (152 prod errors measured in wave-6; deferred).

**Lint-enforced a11y:** `eslint-plugin-jsx-a11y` recommended rules run at `error` (plus `anchor-ambiguous-text`, `control-has-associated-label`, `no-aria-hidden-on-focusable`, `lang`, `react/button-has-type`); `prefer-tag-over-role` is now **`error`** (wave-8 completion: wave-7 took it 21→10, wave-8 finished the conversions). Remaining sites carry justified per-line disables (moderation-queue card `<button>` nesting, poll-display focus-only radio arrows that must not vote, sai-search/thread-details native `<dialog>` impossible under jsdom 29 `showModal` undefined + test assertions, mention/composer combobox-listbox pattern, message-row report popover). Final lint: **0 errors / 1 warning** — the remaining `jsx-a11y/no-onchange` warning on the message-row `<select>` is documented debt, not a regression.

**A11y completion (2026-12-15):** the Sai search drawer (`sai-search-layout.tsx`) and thread-details panel hand-fix focus trap / restore / initial-focus — a Sheet migration was tried and **rejected** with jsdom evidence (Radix's deferred `Presence` restore lands on `BODY` with the `asChild` composition in use; rationale is in code comments). StreamingText source menus use `menu`/`menuitemradio` semantics with Escape-close + focus restore; mention-suggest options carry `tabIndex={-1}`; roving tabindex on radio groups (`SearchInputBar` mode selects on arrow keys; poll-display arrows are focus-only); `Skeleton` is `aria-hidden`; a global `:where(:focus-visible)` ring lives in `app/globals.css`; nested `<main>` landmarks were removed from 5 pages; thread panels use `h2` headings; date formatting pins the `'en-US'` locale (11 sites); `LogoLoader`/`logo.tsx` gates theme on a mounted flag; the admin spend table sits in an `overflow-x-auto` wrapper; the graph canvas is `aria-hidden` with Enter-to-open on nodes plus a visible link list as the keyboard/AT alternative; message-list delete failures render an inline error. Wave-7/8 completed the native-tag conversions (see Lint-enforced a11y above); `SearchInputBar` mode pills are now native radios (`peer-checked`, native roving/arrow behavior; re-click is a no-op nuance vs the old button).

### E2E Tests (Playwright, `test/e2e/`) — run in CI

- `smoke.spec.mjs` — Auth + thread creation + reply + AI search smoke
- `collections.spec.mjs` — Workspace collections flow
- `thread-edit.spec.mjs` — Thread/message edit, tags, reactions, AI status polling
- `ux-fixes.spec.mjs` — Regression coverage for UX fixes
- `public-launch.spec.mjs` — Public launch surface coverage
- `global-setup.mjs` — Deterministic fixtures (pins `DATABASE_URL` to test DB, seeds the fixture thread + test user, signs in, warms the first routes)
- Axe checks (`@axe-core/playwright`, wcag2a/wcag2aa) are embedded in `smoke.spec.mjs` and `public-launch.spec.mjs` with **no exclusions** — `color-contrast` included. **First run executed (wave-7, 2026-12-15):** disposable Podman `pgvector:pg17`, full e2e 20/20 pass, axe 3/3 pass. Contrast was fixed at the call sites with the brand-hover token `#2159cd` after a computed-token claim failed for brand-as-text (e.g. footer bg brand → `#2159cd`, `white/60` → `/80`); CI e2e was green on `ed275003`.

### CI (GitHub Actions)

Five jobs: `secrets` (gitleaks), `audit` (`bun run audit:gate`), `check` (PostgreSQL 16 service): `bun install` → `bun run db:deploy` → `bun run db:extensions` → `typecheck` → `lint` → `build` → `bun run --bun test:coverage` (ratchet thresholds in `vitest.config.mts`; plain `bun run test` would not fail on coverage regression), `docker` (image build), and `e2e` (PostgreSQL 16 service): `db:deploy` → `db:extensions` → Chromium → `bun run test:e2e` against a Playwright-managed `bun run dev:next` (`E2E_MANAGE_SERVER`, `E2E_SERVER_COMMAND`). Bun is pinned `1.4.4` in all jobs (wave-8: Node-on-PATH bypassed the logger test's stdout spy via Pino's fd destination — `--bun` forces the runtime the baseline was measured on; durable logger/test fix is future work, and the first CI run confirming the `--bun` fix is pending). `format:check` is not run in CI (still unenforced). Note the version skew: CI services still run pgvector PG16 while Docker Compose runs `pgvector/pgvector:pg17` (see `docs/DEPLOYMENT.md`).

**Tooling (2026-12-15):** seed guards fail closed on non-local/non-`*_test`/production databases (`scripts/seed-test-user.ts`, `scripts/seed-e2e-thread.ts`, `test/e2e/global-setup.mjs` — the latter now fatal on seed failure; the live session-token print was removed). Husky is wired (`prepare: husky` + `.husky/pre-commit`: gitleaks staged scan when available + lint-staged). `prettier-plugin-tailwindcss` is registered in `.prettierrc` (`format:check` still unenforced — see above). `.gitleaks.toml` uses `[extend] useDefault = true` plus resend/openai rules. **Local full-history run (wave-7):** `ghcr.io/gitleaks/gitleaks` detect over 1075 commits → 6 historical false positives (deleted e2e env samples: localhost `_test` URLs + placeholder shapes) allowlisted narrowly → no leaks; CI `secrets` job passed on `ed275003`. `.gitignore` covers `.env.production*`/`.env.staging*`/`.env.development*` variants. `scripts/backfill-metadata-hash.ts` is dry-run by default (`--apply` required for writes/deletes). `scripts/eval-ai-search.ts` wording is `onDemandGate` (no scheduled/nightly CI gate). `Dockerfile` pins `oven/bun:1.4.3-alpine` + `node:22.24.0-alpine`. `@testing-library/dom` direct dep removed (transitive via React Testing Library). **Wave-6 dead weight:** `components/ui/scroll-area.tsx` deleted (zero consumers); `components/ui/popover.tsx` is **kept** — it has one live importer (`emoji-picker-popover.tsx`) — correcting an earlier pass that listed it as dead; direct `tsconfig-paths` dep removed; the unused `enqueueInitialAiJobs` port member removed from the thread side-effects port; `MS_PER_DAY`/`MS_PER_WEEK` removed from `lib/config/constants.ts` (zero importers — call sites keep local copies; current `constants.ts` exports include `DEFAULT_PAGE_SIZE=50`/`MAX_PAGE_SIZE=100`, adopted by `lib/utils/validation-common.ts` and appeals actions); message content limit is the single `MAX_CONTENT_LENGTH = 10000` (`modules/messages/schemas.ts`, also imported by `/api/messages`).

---

## Deployment

- **Host:** Vercel (serverless) by default; Docker standalone runs the generated `.next/standalone/server.js` (`node server.js`), while repo `server.ts` is the separate self-hosted custom server (`bun run start:server`)
- **Database:** Neon PostgreSQL (serverless, connection pooling via `pgbouncer=true`). `lib/infrastructure/prisma.ts` selects `PrismaNeon` for `neon.tech`/`-pooler` hosts and `PrismaPg` otherwise, so local Docker Compose uses the standard `pg` adapter.
- **Redis:** Upstash (serverless)
- **Storage:** Vercel Blob
- **CI/CD:** Vercel Git integration (auto-deploy on main); GitHub Actions runs CI checks only

### Commands

```bash
bun dev            # Next.js dev server
bun run build      # Prisma generate + Next build (bare `bun build` is Bun's bundler)
bun start          # Production server
bun run test       # Vitest suite
bun test:e2e       # Playwright e2e (runs in CI's e2e job)
bun typecheck      # TypeScript check
bun lint           # ESLint
bun lint:fix       # ESLint fix
bun format         # Prettier
bun db:generate    # Prisma generate
bun db:push        # Prisma db push
bun db:migrate     # Prisma migrate dev
bun run db:extensions   # trgm search indexes (idempotent, outside migrations)
bun db:deploy:data-api  # migrate deploy via Neon's HTTPS Data API (5432-blocked networks)
bun db:studio      # Prisma studio
```

---

## Environment Variables

Most variables are validated by `lib/config/env.ts` (the preferred seam — new vars should go there), but direct `process.env` readers are widespread and known exceptions. **Catalogue (wave-6 recount):** 62 direct `process.env.X` occurrences across `app/`/`lib/`/`modules/`/`components/`/`hooks/` (55 outside `lib/config/env.ts` itself; 21 of the reads are `NODE_ENV`), covering 19 distinct variable names. Categories: runtime/build flags (`NODE_ENV` everywhere, `NEXT_PHASE` in env/jobs route); site URL + identify (`NEXT_PUBLIC_APP_URL` in layout, robots, sitemap, `/q`/`/k` pages, auth-client, invitation/mention/account-action link building; `NEXT_PUBLIC_BETTER_AUTH_IDENTIFY_URL` in auth-client); QStash (`QSTASH_CURRENT/NEXT_SIGNING_KEY` + `QSTASH_DEV` in `app/api/jobs/route.ts`); infra clients (`DATABASE_URL` in `lib/infrastructure/prisma.ts`, `UPSTASH_REDIS_REST_URL/TOKEN` in `redis-upstash.ts`); logging (`LOG_LEVEL` in `lib/infrastructure/logger.ts`); abuse intake (`ABUSE_CONTACT_EMAIL/URL` on the public `/dmca` page); provider/search keys read at point of use (`GEMINI_API_KEY`/`OPENAI_API_KEY`/`SASTRAM_GEMINI_KEY` on the canvas page, `SASTRAM_EXA_KEY`/`SASTRAM_TAVILY_KEY` in link-preview and worker code). `CSP_REPORT_ONLY` is also read directly in `proxy.ts`, and Sentry vars are read in `sentry.server/edge.config.ts` + `next.config.ts` (`SENTRY_AUTH_TOKEN`/`SENTRY_ORG`/`SENTRY_PROJECT`, build-time) with `instrumentation.ts` (`NEXT_RUNTIME`). This list is a pointer, not exhaustive by file — grep `process.env` for the current set. **Known inconsistency:** `AI_ANALYSIS_MESSAGE_LIMIT` has schema default **200** in `lib/config/env.ts`, but the resolution-score and thread-dna routes direct-read it with fallback **50** capped at 100, while thread-summary/daily-digest/update-threads use the env-schema value — the routes do not currently agree. `.env.example` is the annotated list.

### Required (setup)

| Variable                                                                                                            | Purpose                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                      | PostgreSQL connection (Neon; keep the pooled `-pooler`/`pgbouncer=true` endpoint for app traffic)                                                           |
| `DATABASE_URL_UNPOOLED`                                                                                             | Neon **direct** endpoint for Prisma CLI migrations. Optional in the schema — derived from `DATABASE_URL` by stripping `-pooler`/`pgbouncer=true` when unset |
| `BETTER_AUTH_SECRET`                                                                                                | Auth secret (32+ chars)                                                                                                                                     |
| `BETTER_AUTH_URL`                                                                                                   | Auth base URL                                                                                                                                               |
| `NEXT_PUBLIC_APP_URL`                                                                                               | Public URL                                                                                                                                                  |
| `RESEND_API_KEY`                                                                                                    | Resend API key                                                                                                                                              |
| `RESEND_FROM`                                                                                                       | From address (defaults to `Sastram <noreply@example.com>`)                                                                                                  |
| `RESEND_TEMPLATE_OTP` / `RESEND_TEMPLATE_INVITATION` / `RESEND_TEMPLATE_THREAD_SUMMARY` / `RESEND_TEMPLATE_WELCOME` | Resend template IDs (all required; password reset mail uses the OTP template — there is no separate password-reset template var)                            |
| `CRON_SECRET`                                                                                                       | Bearer token for cron endpoints (32+ chars; required in production, optional locally)                                                                       |

### Optional

| Variable                                                                                        | Purpose                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`                                           | Upstash REST Redis (rate limits, quotas, spend cap, idempotency; in-memory fallback without it). No TCP client — `REDIS_URL` has zero code readers                                                                                                                                    |
| `QSTASH_URL` / `QSTASH_TOKEN` / `QSTASH_CURRENT_SIGNING_KEY` / `QSTASH_NEXT_SIGNING_KEY`        | Upstash QStash; with none configured, production jobs are dropped loudly by default (see next row; half-configured pairs/signing keys fail boot)                                                                                                                                      |
| `QSTASH_DEV`                                                                                    | `true` runs jobs inline locally (set by `bun dev`)                                                                                                                                                                                                                                    |
| `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION`                                                       | Default `false`: production jobs with QStash unconfigured are dropped (loud error) instead of running inline. Set `true` only to deliberately restore degraded inline execution. `check:prod` requires either QStash credentials or this variable explicitly present (`true`/`false`) |
| `AI_PROVIDER`                                                                                   | "gemini" (default) or "openai"                                                                                                                                                                                                                                                        |
| `GEMINI_API_KEY` / `OPENAI_API_KEY`                                                             | Provider key — AI features are disabled without one                                                                                                                                                                                                                                   |
| `BETTER_AUTH_API_KEY`                                                                           | Enables the `@better-auth/infra` `dash()` + `sentinel()` server plugins                                                                                                                                                                                                               |
| `BETTER_AUTH_API_URL` / `BETTER_AUTH_KV_URL` / `BETTER_AUTH_IDENTIFY_URL`                       | Override Better Auth Infra API and identify/ingestion bases (identify is the project-scoped URL; hosted defaults when unset)                                                                                                                                                          |
| `NEXT_PUBLIC_BETTER_AUTH_IDENTIFY_URL`                                                          | Browser copy of the project identify URL; Sentinel fingerprinting is disabled when unset                                                                                                                                                                                              |
| `BLOB_READ_WRITE_TOKEN` / `BLOB_URL`                                                            | Vercel Blob uploads + image-validation origin                                                                                                                                                                                                                                         |
| `RATE_LIMIT_ENABLED`                                                                            | Set to "false" to disable                                                                                                                                                                                                                                                             |
| `CONTENT_MODERATION_ENABLED`                                                                    | Enable AI moderation                                                                                                                                                                                                                                                                  |
| `CSP_REPORT_ONLY`                                                                               | `true` sends the CSP as Report-Only in production (dev is report-only unless set to "false")                                                                                                                                                                                          |
| `NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED`                                                          | View transitions (default true)                                                                                                                                                                                                                                                       |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`        | GitHub/Google OAuth                                                                                                                                                                                                                                                                   |
| `SENTRY_DSN`                                                                                    | Sentry error tracking                                                                                                                                                                                                                                                                 |
| `SASTRAM_EXA_KEY` / `SASTRAM_TAVILY_KEY` / `SASTRAM_GEMINI_KEY`                                 | AI search fallback keys, read server-side (per-user keys win)                                                                                                                                                                                                                         |
| `LOG_LEVEL`, `AI_ANALYSIS_MESSAGE_LIMIT`, `MODERATION_CONFIDENCE_THRESHOLD`, `HOSTNAME`, `PORT` | Logging, AI-analysis message cap, moderation threshold, `server.ts` tuning (upload size is the hardcoded `FILE_LIMITS` cap in `lib/config/constants.ts`, not an env var)                                                                                                              |
| `ABUSE_CONTACT_EMAIL` / `ABUSE_CONTACT_URL`                                                     | Optional abuse/legal intake contact shown on `/dmca` when set (no SLA/guarantee)                                                                                                                                                                                                      |
| `QSTASH_DAILY_CAP`                                                                              | Daily QStash publish cap (default `450`; `email` never drops)                                                                                                                                                                                                                         |
| `QUERY_WARMING_ENABLED`                                                                         | Speculative follow-up search warming (default `false` — burns Exa/Tavily/Gemini credits)                                                                                                                                                                                              |
| `GEMINI_FLASH_MODEL`                                                                            | Gemini Flash model (default `gemini-3.6-flash`)                                                                                                                                                                                                                                       |
| `GEMINI_PRO_MODEL`                                                                              | Gemini Pro model (default `gemini-2.5-flash`)                                                                                                                                                                                                                                         |
| `GEMINI_LITE_MODEL`                                                                             | Gemini Lite model for classify/cross-reference (default `gemini-3.1-flash-lite`)                                                                                                                                                                                                      |
| `GEMINI_SEARCH_MODEL`                                                                           | Gemini Search model for synthesis (default `gemini-3.1-flash-lite`)                                                                                                                                                                                                                   |
| `OPENAI_MODEL`                                                                                  | OpenAI model (default `gpt-4o`)                                                                                                                                                                                                                                                       |
| `SENTRY_ORG` / `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN`                                           | Sentry release/sourcemap upload (build-time/CI; optional)                                                                                                                                                                                                                             |
| `NEXT_PUBLIC_SENTRY_DSN`                                                                        | Browser Sentry DSN (build-time; optional)                                                                                                                                                                                                                                             |
