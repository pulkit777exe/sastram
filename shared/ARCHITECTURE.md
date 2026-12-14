# Sastram Architecture

Sastram is an AI-powered community forum where questions get **resolved**, not just answered. It combines traditional forum features with a live knowledge resolution engine — AI searches across the web, synthesizes results, detects conflicts, and assigns AI-estimated resolution scores (human-verified where marked). The community validates and challenges AI output; confidence in a score's freshness decays separately. Knowledge compounds over time through verified resolutions, workspace collections, deep research, and community jury appeals.

This is the single canonical architecture reference. Counts are intentionally not hard-coded here; inspect `prisma/schema.prisma`, `modules/`, `app/api/`, and `test/` for the current inventory.

Core moat capabilities (deep research and challenge mode remain user-gated where applicable; collections, graph, source provenance, and verified resolution/trust decay are always available):
- **Verified Resolution** (`Thread.verifiedAt/By`) — thread creator, MODERATOR, or ADMIN `markThreadVerified` server action confirms AI score; cron skips high-confidence verified threads
- **Source Provenance 2.0** (`StreamingText` drawer) — tier, confidence, freshness, provider, contentFetched all visible
- **Collections** (`Collection` + `CollectionItem`) — save threads + searches to workspaces, export as Markdown with `[n]` footnotes (always available)
- **Graph Explorer** (`/dashboard/graph`) — `ThreadRelation` similarity ≥ 0.7 visualized via `force-graph` canvas (dynamic import, 360–560px, drag/zoom)
- **Canvas** (`/dashboard/canvas?left=&right=`) — side-by-side compare via `crossReference` tier sort + conflict detection (AI-estimated diff signals)
- **Deep Research** (`GENERATE_DEEP_RESEARCH` job) — async multi-source advanced research (Tavily `research` + Exa; QStash inline in dev, async in prod), user-gated via `deepResearchEnabled`
- **Memory** (`User.preferences.expertiseLevel`) — weekly inference from `threadDna` + `AiSearchSession`, injected in `synthesis` prompt (AI-estimated/inferred personalization)
- **KnowledgePage** — PUBLIC, non-deleted, non-outdated, human-verified threads with `resolutionScore > 85`, a real `aiSummary`, and no `DISPUTED`/`CONTESTED` claims on non-deleted messages are auto-promoted; pages whose thread stops meeting those rules (including claim-driven ineligibility) are demoted/unserved (partial read-time guard; no score/summary recheck + cron/global reconciliation, with targeted best-effort per-thread reconciliation on claim/verification/summary/score/outdated-relevant changes) (see `docs/PROMOTION_SYSTEM.md`)
- **Community Jury** (`AppealVote` + 3 random `MODERATOR` 2/3 majority) — replaces single-admin appeal
- **Code Runner** (`code-runner.tsx`) — fenced JS/TS blocks run client-side in an iframe served from `/code-sandbox` and sandboxed with `sandbox="allow-scripts"` only, so execution has an opaque origin with no app DOM/cookies/storage (`connect-src 'none'`, 3s timeout). Python is placeholder-only because Pyodide's network-loaded runtime cannot meet the sandbox CSP.
- **Fact-Check Badge** (`Message.factCheckStatus`) — shown on messages whose status is `VERIFIED` or `DISPUTED` as an AI-estimated signal (not authoritative)

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript (strict) |
| UI | React 19, Tailwind CSS 4, shadcn/ui |
| Database | PostgreSQL via Prisma ORM (Neon serverless) |
| Auth | Better Auth (email + password, email OTP, Google/GitHub OAuth) |
| Queue | Upstash QStash (webhook to `/api/jobs`) |
| Cache / Rate Limit | Upstash Redis (REST) |
| AI | Google Gemini (env-configured Flash/Pro/Lite/Search model names), OpenAI GPT |
| AI Search | Sastram + Exa + Tavily + free public APIs (Hacker News, Stack Exchange, GitHub, arXiv, Wikipedia, Wikidata), behind `modules/ai-search/adapters.ts` |
| File Storage | Vercel Blob |
| Email | Resend |
| Validation | Zod |
| State Management | React hooks + `@tanstack/react-virtual` for long lists (no global store) |
| Monitoring | Sentry, Vercel Analytics |
| Testing | Mocha + Chai + Sinon, Playwright (E2E, run in CI's e2e job) |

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
│   │   └── terms/                        # Terms of service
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
│   │   │   ├── settings/                 # Account settings + profile (with Research Personalization + Resolution Engine toggles)
│   │   │   ├── collections/             # Workspace collections (saved threads + searches)
│   │   │   ├── graph/                    # Thread relation graph (similarity ≥ 0.7)
│   │   │   ├── canvas/                   # Research canvas (side-by-side compare)
│   │   │   └── admin/                    # Admin (tags, moderation, reports, appeals, health, spend)
│   │   └── user/[userId]/                # Public user profile
│   ├── banned/                           # Banned user page
│   ├── code-sandbox/                     # Opaque-origin iframe document for the Code Runner
│   ├── invitations/                      # Invitation accept page
│   ├── q/[slug]/                         # Public thread (ISR, canonical, noindex rules)
│   ├── k/[slug]/                         # Public KnowledgePage (ISR)
│   ├── sitemap.ts                        # Paginated sitemap
│   ├── robots.ts                         # Crawl policy
│   └── api/
│       ├── auth/[...all]/                # Better Auth catch-all
│       ├── health/                       # Public health check
│       ├── admin/
│       │   ├── health/                   # Admin detailed health
│       │   └── sla/                      # Moderation SLA stats
│       ├── bootstrap/                    # App init (user + notifications + activity)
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
│       ├── jobs/                         # QStash webhook (background jobs)
│       ├── csp-report/                   # CSP violation collector
│       └── cron/
│           ├── update-threads/           # Daily AI metadata refresh
│           ├── daily-digest/             # Email digest trigger
│           ├── cleanup-blobs/            # Blob cleanup
│           ├── promote-knowledge/        # KnowledgePage auto-promote
│           └── relay-outbox/             # Publish pending outbox rows to QStash (every 5 min)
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
│   │   └── resend.ts                     # Resend email client
│   ├── infrastructure/
│   │   ├── prisma.ts                     # Prisma Client (Neon adapter on Neon hosts, PrismaPg otherwise; global singleton)
│   │   ├── logger.ts                     # Structured logging with scrub()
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
│   │   └── text.ts                       # Raw-text seam (Gemini→OpenAI failover)
│   ├── queue/
│   │   ├── config.ts                     # AIJobType enum
│   │   ├── types.ts                      # Job data interfaces (incl. EmailJobData)
│   │   ├── registry.ts                   # jobHandlers map (AI jobs + email)
│   │   └── workers/
│   │       ├── ai-jobs.ts                # Coalesced AI job handlers
│   │       ├── ai-inline.worker.ts       # Streaming @sai handler
│   │       ├── email.worker.ts           # Email job handler
│   │       ├── _shared.ts                # Spend-cap + validation helpers
│   │       └── index.ts                  # Handler re-exports
│   ├── schemas/
│   │   ├── api.ts                        # API request/response schemas
│   │   ├── thread-dna.ts                 # ThreadDNA Zod schema
│   │   └── user-preferences.ts           # User preference schema
│   ├── services/
│   │   ├── ai-langchain.ts               # Hand-rolled map-reduce summarization (filename/exports kept; LangChain removed)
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
│   │   ├── user-memory.ts                 # Weekly expertiseLevel inference from threadDna + AiSearchSession.queryType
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
│   │   └── view-transitions.ts           # View-transition flag + support check
│   ├── db/
│   │   └── pagination.ts                 # Cursor-based pagination
│   ├── thread-access.ts                  # Thread authorization primitive (Policy + client.ts views)
│   └── ai/guard.ts                       # checkAiGuards/runGuardedAi/checkCronSpendCaps
│
├── prisma/
│   ├── schema.prisma                     # Prisma schema (FactCheckStatus enum, Bounty, fork lineage/forkKind/carry-over/supersede, isMarket)
│   └── seed.ts                           # Database seed script
│
├── test/                                 # Mocha tests + Playwright e2e (e2e in CI)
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
│   ├── bookmarks/                        # BookmarksFilter (client filter + highlight)
│   ├── user/                             # follow-button, profile-header, UserStats (rounded-card)
│   └── ui/                               # shadcn/ui + TimeAgo, ErrorBoundary, etc.
│
├── hooks/                                # React hooks (no stores/ directory)
│   ├── useAIReplyStream.ts               # SSE consumer for @sai streaming
│   ├── use-user-preferences.ts           # Preferences loader (deep research/challenge; legacy keys ignored)
│   ├── chat/                             # use-message-composer, use-message-draft, use-mentions, use-toolbar
│   └── thread/                           # use-thread-messages, use-thread-polling, use-thread-read-receipts
```

---

## Data Model

Prisma models are defined in `prisma/schema.prisma`. Minimal claim-level trust loop (no schema changes in this slice beyond existing Phase 3 models): `AiSearchResult.evidence` persists synthesis claim-source mappings, and `Claim`/`ClaimVote` rows attach verifiable claims to a verification thread's initial `Message` (status derived from votes). Owners can explicitly regenerate AI search answers (`forceRefresh` on forum search) appending a fresh result and superseding the previous result in one transaction on the owned session; regeneration does not edit/propagate to existing materialized claims while disputed/contested claims show derived “needs correction/review” signaling in thread claim UI. Topic-scoped credibility is derived/read-only and on-demand (request-cached per render context plus short in-process TTL cache) on dashboard tag pages from existing visible thread/claim signals (heuristic, not user expertise). Claim-driven promotion/public `/k` eligibility blocks disputed/contested claims on non-deleted messages, with read-time guards plus targeted best-effort per-thread reconciliation on claim-relevant changes and cron/global reconciliation. Public claim reads expose only safe source fields (internal Sastram sources redacted). Basic in-app new-account write limits fail closed when account-age checks are unavailable (best-effort hardening; not absolute security).

### Core Content

| Model | Purpose | Key Fields |
|-------|---------|------------|
| User | User accounts | `role` (USER/MODERATOR/ADMIN), `status` (ACTIVE/SUSPENDED/BANNED), `profilePrivacy`, `preferences` (JSON), `deletedAt` |
| Thread | Discussion threads | `visibility` (PUBLIC/PRIVATE/RESTRICTED), `resolutionScore`, `threadDna` (JSON), `aiSummary`, `isOutdated`, lineage via `forkedFromId` (self-FK) + `forkKind` (ASSUMPTION/CONTINUE/REMIX_AI/EXTERNAL), carry-over snapshot/metadata, external source payload, supersede state (`supersedeStatus` proposed/accepted/declined), `verifiedAt/By`, `deletedAt` |
| Message | Thread messages | `parentId` (tree), `depth` (0-4), `isAiResponse`, `isEdited`, `isPinned`, `likeCount`, `replyCount`, nullable `senderId`, `factCheckStatus` (`FactCheckStatus` enum), `deletedAt` |
| MessageEdit | Edit history | Content snapshot per edit |
| MessageMention | @mentions | `messageId`, `userId` |
| Attachment | File attachments | Typed (IMAGE/GIF/VIDEO/FILE/PDF) via `AttachmentType` enum; PDF uploads map to `PDF` |
| Reaction | Emoji reactions | Unique on `[messageId, userId, emoji]` |

### Access Control

| Model | Purpose |
|-------|---------|
| Account | Better Auth provider accounts (OAuth, password) |
| Session | Better Auth sessions (token-based) |
| Verification | Better Auth OTP verification codes |
| UserBan | Thread-scoped or site-wide bans with optional expiry |
| UserFollow | Social graph (self-referential) |
| ThreadInvitation | Token-based invites with expiry and status |

### Engagement

| Model | Purpose |
|-------|---------|
| Poll / PollVote | Polls with voting, `isMarket` prediction market, `resolvedOptionIndex`. Message-level polls (`Poll.messageId` unique, set) exist alongside legacy thread-level polls (`messageId` null) |
| Bounty | Thread bounties (`amount`, `isClaimed`) |
| UserBookmark | Saved threads |
| ReadReceipt | Per-thread read tracking |
| ThreadSubscription | Email digest frequency (DAILY/WEEKLY/MONTHLY/NEVER) |
| ThreadTag / ThreadTagRelation | Tagging system |
| Notification | Typed notifications (REPLY/MENTION/INVITATION/SYSTEM/AI_INSIGHT) with JSON `data` payload |
| UserActivity | Activity audit trail (type, entityType, entityId, metadata) |

### Moderation

| Model | Purpose |
|-------|---------|
| ModerationRule | DB-driven regex content rules |
| Report | Content reports with typed categories (SPAM/HARASSMENT/MISINFORMATION/ADULT_CONTENT/OTHER) |
| Appeal | Appeal pipeline (submitter → moderator review, `AppealVote` 2/3 jury) |

### AI / Analytics

| Model | Purpose |
|-------|---------|
| AiSearchSession | AI search history with query classification, timing metadata, threading (parent/child) |
| AiSearchResult | Cached synthesis per query hash (TTL-based expiry) |
| AiUsageLog | Per-request token counts and cost estimates |
| ThreadRelation | Semantic similarity between threads (0.0–1.0 cosine), derived from embedding kNN where available |
| KnowledgePage | One-to-one synthesized public page for an eligible verified thread (versioned content) |
| Feedback | User feedback (BUG/SUGGESTION/OTHER) |
| OutboxEvent | Transactional outbox rows (`outbox_events`); pending until relayed to QStash (`publishedAt` null = pending, `attempts`/`lastError` for retries) |

`Thread` and `KnowledgePage` also carry nullable 768-dimension pgvector columns
(`embedding`) plus the model identifier (`embeddingModel`) for hybrid search and
kNN relations.

---

## Module Architecture

Domain modules live under `modules/` (flat, one directory per feature). Each follows a consistent pattern:

```
modules/{feature}/
├── actions.ts      — Server Actions (called from UI).
│                     Always returns: { data, error, ok, errorCode } (+ optional
│                     fieldErrors: Record<string,string[]> for validation failures)
│                     Never throws. Always wraps in try/catch.
├── repository.ts   — DB queries via Prisma. Typed returns, never `any`.
├── service.ts      — Business logic, AI calls, orchestration (optional)
├── types.ts        — Module-specific types (optional)
├── schemas.ts      — Zod validation schemas (present in most)
├── index.ts        — Public exports (optional)
└── ...             — Module-specific files
```

Validation failures additionally carry `fieldErrors` (`lib/utils/server-action.ts`): dotted Zod paths mapped to messages, root errors under `_root`; the legacy top-level `error` string is preserved. Converted forms (create-thread, settings profile, account cards/danger-zone, feedback) render these inline per-field; other forms still surface errors via toast (inventory in `docs/DOC-MISMATCHES.md`).

### Module Categories

| Category | Modules |
|----------|---------|
| Auth & Identity | `auth/`, `users/` |
| Content | `threads/`, `messages/` |
| Social | `follows/`, `bookmarks/`, `notifications/`, `invitations/` |
| Engagement | `polls/`, `tags/`, `activity/`, `reactions/`, `read-receipts/`, `bounties/`, `collections/` |
| Moderation | `moderation/`, `reports/`, `appeals/` |
| AI | `ai-search/`, `ai-reply/` |
| Automation | `newsletter/`, `search/`, `feedback/`, `policy/` |

---

## Authorization Model

**Thread access is the primary authorization primitive.** There is no membership table; access is derived from thread `visibility`, `createdBy`, and accepted `ThreadInvitation` rows.

| Guard | Purpose |
|-------|---------|
| `requireSession()` / `auth.api.getSession()` | Authentication only (does NOT check access) |
| `requireReadOrThrow(threadId, userId, role?)` | Thread read access; resolves the thread once and returns `ThreadAccessContext` (404 missing / 403 denied) |
| `requireWriteOrThrow(threadId, userId, role?)` | Thread write access; an active ban blocks writes even for the creator (MODERATOR/ADMIN bypass) |
| `requireManageOrThrow(threadId, userId, role?)` | Creator or MODERATOR/ADMIN |
| `requireReadOrRedirect(threadId, userId, role?)` | Page/server-component variant — redirects to `/dashboard` on access failure |
| `ThreadAccessPolicy` / `createThreadAccessPolicy(store)` | Injectable policy seam (`canRead`/`canWrite`/`canManage` + `require*` gates); Prisma store by default, fake store in tests |
| `canAccessThread` / `canWriteToThread` (`canReadThread` / `canWriteThread` aliases) | Boolean checks (no throw) |
| `canManageThread(thread, userId, role)`, `visibilityFilter(userId, role)` | Creator/admin check; Prisma where clause for visible threads |
| `assertAdmin(user)` / `requireAdmin()` / `requireModerator()` | Role-based guards |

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
- `/api/search` — Local full-text search (tokenized, typo-tolerant, ranked); user results are limited to self, PUBLIC profiles, and followed FOLLOWERS_ONLY profiles. Thread totals come from lex + vec − overlap COUNT queries reusing the shared leg SQL (`hasMore` derived from the total; COUNT failure falls back to the window-union total); messages/users fetch up to a 5000-candidate cap (`SEARCH_CANDIDATE_CAP`) and report pre-slice totals. The COUNT SQL is not yet executed against a live DB locally (DB-gated tests skip).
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
- `/api/cron/relay-outbox` — Relay pending transactional-outbox rows to QStash (every 5 minutes; `verifyCronAuth`, `maxDuration` 60)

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
- `/api/bootstrap` — App init (user + notifications + activity)
- `/api/jobs` — QStash webhook (background jobs)
- `/api/csp-report` — CSP violation collector

---

## AI Architecture

### AI Service (`lib/ai/`)

`createAiService()` in `lib/ai/index.ts` selects Gemini, OpenAI, or NoOp from `AI_PROVIDER` + the matching key:

| Method | Purpose | Provider |
|--------|---------|----------|
| `generateSummary()` | Quick content summary | Gemini Flash |
| `generateThreadSummary()` | Thread-level summary (hand-rolled map-reduce in `lib/services/ai-langchain.ts`; LangChain itself removed, filename/exports kept) | Gemini Flash |
| `generateThreadDNA()` | Metadata analysis (questionType, expertiseLevel, topics) | Gemini Flash |
| `calculateResolutionScore()` | 0–100 resolution score (freshness/confidence decays separately) | Gemini Flash |
| `detectConflicts()` | Contradiction detection | Gemini Flash |
| `generateDailyDigest()` | HTML email digest | Gemini Pro |
| `generateStreamingResponse()` | Real-time token streaming | Gemini Flash / OpenAI |
| `classifyToxicity()` | Toxicity score for the moderation pipeline; unparseable/failed output returns the 0.7 review-equivalent sentinel (`TOXICITY_PARSE_FAILURE_SCORE`, incl. NoOp) | Gemini / OpenAI / NoOp |
| `moderateImageContent()` | Image NSFW classification (SAFE/NSFW/UNKNOWN) for the upload path | Gemini / OpenAI / NoOp |

Gemini structured-output calls (DNA, resolution score, conflicts, toxicity, image moderation) pass a `responseSchema` so responses arrive as constrained JSON. The OpenAI provider likewise uses strict `json_schema` structured output (`response_format`) for DNA, resolution score, conflict detection, and toxicity; OpenAI image moderation stays plain because the Moderations API has a fixed output shape, and summary/digest/streaming are plain text by design on both providers. AI-search pipeline stages use the Lite/Search models (`GEMINI_LITE_MODEL` for classify/cross-reference, `GEMINI_SEARCH_MODEL` for synthesis), not Flash/Pro.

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
5. Global spend cap (`enforceAiSpendCap`, routes consume; workers skip via `alreadyBilled`)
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

Public Sai verification and discussions require a saved answer with server-recorded
public provenance. Synthesis that used an internal Sastram source or conversation
history can be copied to a private thread. Legacy results start without public
provenance. Human verification uses the displayed Thread revision, and changes to
the summary, score, or active ClaimSet require fresh approval.

### @sai Inline Response Flow

```
User posts "@sai How do I fix X?"
│
├─ Message saved to DB
├─ Side effects adapter detects @sai mention
├─ QStash job enqueued (generate-ai-inline)
│
├─ Worker picks up job:
│  1. Find or reuse existing AI message for parent — idempotent per parent message (a retry replays instead of duplicating or re-billing)
│  2. Create empty placeholder message in DB
│  3. Stream AI response, flushing to DB every 500ms
│  4. On failure: write placeholder error message, return 200 (no QStash retry)
│
└─ Client receives streaming tokens → renders incrementally
```

---

## Background Jobs

### QStash Jobs (`lib/queue/config.ts` + `lib/queue/registry.ts`)

Handlers are registered in the `jobHandlers` map (`lib/queue/registry.ts`); `runJobInline` (`lib/services/queue.ts`) executes them inline when QStash is unconfigured or `QSTASH_DEV=true`. Jobs retry 1x (3x for `email`); the free-tier daily publish cap (450) drops non-critical jobs but never `email`. Publish calls carry a stable business-key dedup id (QStash 10-minute window; no stable id → no dedup id), the daily publish counter fails closed when Redis is configured but unreachable, and `/api/jobs` Zod-validates each job payload before dispatch. With no QStash credentials configured, production jobs are **dropped** (loud per-job error log, `{ status: 'dropped', ok: false }`) unless `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION=true` explicitly restores the degraded inline run (`lib/services/queue.ts`; default `false`; half-configured signing keys still fail boot in `lib/config/env.ts`).

| Job Type | Trigger | Handler | Stores Result In |
|----------|---------|---------|-----------------|
| `generate-thread-summary` | Manual only (`POST /api/ai/thread-summary`, ≥20 messages eligibility precheck) | `handleThreadSummaryJob` | `Thread.aiSummary` |
| `generate-thread-dna` | Thread creation (transactional outbox, relayed) + daily `update-threads` cron | `handleThreadDnaJob` | `Thread.threadDna` |
| `calculate-resolution-score` | Thread creation (transactional outbox, relayed) + daily `update-threads` cron + challenge route | `handleResolutionScoreJob` | `Thread.resolutionScore` |
| `detect-conflicts` | Challenge route + daily `update-threads` cron only (never on message post) | `handleConflictDetectionJob` | `Thread.isOutdated` + Notification |
| `generate-deep-research` | User-initiated async research | `handleDeepResearchJob` | `Notification` (AI_INSIGHT) + DB persist |
| `generate-daily-digest` | Daily cron | `handleDailyDigestJob` | Email via Resend |
| `send-ai-insight-notifications` | Score change / conflict | `handleAIInsightNotificationsJob` | Notification table |
| `generate-ai-inline` | @sai mention (fallback path) | `handleAIInlineJob` | Message (streamed via SSE) |
| `staleness-check` | Daily cron | `handleStalenessCheckJob` | `Thread.isOutdated` flag |
| `generate-embeddings-backfill` | Daily `update-threads` cron (bounded batches under the spend cap) | embeddings worker | `Thread`/`KnowledgePage` `embedding` + `embeddingModel` |
| `email` | OTP / invitation / digest sends | `handleEmailJob` | Resend |

**Common patterns in workers:**
- `runGuardedWorker()` pre-checks spend+gate and returns `{ ok: false, skipped: true }` instead of throwing (prevents QStash retry amplification)
- All job payloads validated at boundary (untrusted JSON from QStash)

### Transactional Outbox (`lib/services/outbox.ts`)

`enqueueOutbox(tx, jobType, payload)` writes an `OutboxEvent` row inside the caller's Prisma transaction; `relayPendingOutbox` (driven by `GET /api/cron/relay-outbox` every 5 minutes) publishes pending rows via `enqueueJob` and stamps `publishedAt`, tracking `attempts` (skipped at `maxAttempts=10`) and a truncated `lastError`. **Currently integrated only for thread creation**: `createThread` (`modules/threads/write.ts`) writes the DNA + resolution-score rows atomically with the thread (payloads identical to the former post-commit enqueues; `enqueueInitialAiJobs` is now a documented no-op). **The message `@sai` path is not integrated** — it still enqueues directly and consumes quota pre-enqueue in `modules/messages/ai-inline.ts` (moving it needs an owner decision on where quota/spend bill; see `docs/DOC-MISMATCHES.md`). The outbox table's migration (`20261214180000_add_outbox_events`) must be applied before deploying the thread-creation transaction code (see `docs/MIGRATION-RUNBOOK.md`).

### Vercel Cron Jobs

| Endpoint | Schedule | Purpose |
|----------|----------|---------|
| `/api/cron/update-threads` | Daily 03:00 UTC | Batch AI metadata refresh (DNA, score, conflicts, digest), update thread relations, prewarm follow-up queries, purge soft-deleted rows, reconcile counters |
| `/api/cron/daily-digest` | Daily 09:00 UTC | Process subscriptions by frequency, resolve current access from one bounded thread snapshot per page (exact per-recipient check), generate AI summaries, send via Resend. Checkpointed (`lastAttemptedAt`) and paged (100 subscriptions, 45s budget); remaining pages resume on the next day's run. Hobby-compatible single daily run. |
| `/api/cron/cleanup-blobs` | Daily 04:00 UTC | Find attachments from soft-deleted messages, delete Vercel Blob, delete DB records |
| `/api/cron/promote-knowledge` | Daily 05:00 UTC | Promote PUBLIC, verified, non-outdated `Thread.resolutionScore > 85` rows with a real `aiSummary` and no disputed/contested claims on non-deleted messages into `KnowledgePage`; demote/unpublish pages whose thread no longer qualifies (best-effort, never throws, cron-convergent) |
| `/api/cron/relay-outbox` | Every 5 minutes (`*/5 * * * *`) | Publish pending transactional-outbox rows to QStash (oldest first, limit 25/run, `maxDuration` 60); rows that fail stay pending with incremented `attempts`/`lastError` |

**Security:** All cron endpoints use `verifyCronAuth()` with timing-safe Bearer token comparison (`crypto.timingSafeEqual`).

`vercel.json` also caps every `app/api/**/*.ts` function at `maxDuration` 60 (the relay route declares its own 60).

---

## Real-time Architecture

This is a serverless, forum-style platform. There are no persistent WebSocket connections.

- **AI reply streaming**: GET endpoint at `/api/threads/[threadId]/ai-reply/stream` uses Server-Sent Events. Events: `token`, `done`, `error`.
- **Message updates**: Clients poll for new messages (20s normal, 3s during @sai pending).
- **No Redis Pub/Sub**: Upstash REST only (quotas, rate limits, spend cap). No `lib/infrastructure/redis.ts`, no `publishUserEvent` — removed with the WebSocket layer.

---

## Security

### Authentication
- Better Auth with email + password, email OTP, and OAuth (Google, GitHub). When Upstash Redis is configured, sessions/verifications use it as Better Auth `SecondaryStorage` (DB rows still stored) and Better Auth rate limiting uses `secondary-storage`; the `@better-auth/infra` `dash`/`sentinel` plugins load only when `BETTER_AUTH_API_KEY` is set. App-owned OTP routes add per-email rate limits on top of the per-IP checks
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
- `scrub()` in logger masks emails, bearer tokens, secrets, and serializes `Error` values (name/message/stack/cause, redacted — they are non-enumerable and would otherwise vanish); a Pino swap remains deferred for format stability

---

## Redis Usage

One Redis client (Upstash REST over HTTP, serverless-safe):

| Client | Transport | Used For |
|--------|-----------|----------|
| Upstash REST (`lib/infrastructure/redis-upstash.ts`) | HTTP | Quotas, rate limits, idempotency, job dedup, spend cap |
| _(removed)_ `lib/infrastructure/redis.ts` (ioredis TCP) | — | Removed; Upstash REST only |

**Lua scripts** (atomic operations):
- `ATOMIC_INCR_EXPIRE_LUA`: INCR + EXPIRE in one round trip
- `CHECK_AND_INCR_EXPIRE_LUA`: Check limit before increment (quotas)
- `CHECK_AND_INCRBY_FLOAT_EXPIRE_LUA`: Float variant for dollar spend cap

**TTL strategy:** All daily quotas/spend caps use `getSecondsUntilUtcMidnight()` for TTL, resetting on UTC day boundary rather than 24h after first use.

**Quota refunds:** `refundDailyQuota` (`lib/services/daily-quota.ts`) decrements a consumed daily counter floored at 0 (Lua `DECRBY` + floor correction, TTL-preserving) and never throws; error policies mirror `consumeQuota`. Wired into the `@sai` inline path (`modules/messages/ai-inline.ts`) on both enqueue-failure paths. Known loss: Redis dropping between consume and refund drops the refund (logged).

---

## Testing

### Unit Tests

| Area | Files |
|------|-------|
| AI | `ai-cost-classification`, `ai-inline-client-stream`, `ai-inline-counter-increment`, `ai-not-configured`, `ai-search-quota`, `ai-search-route-helpers`, `ai-toxicity-classification`, `ai-truncation`, `ai-search/*` (abort, citation-sources, citations, failover, pipeline-ctx, streaming-tokens, synthesize) |
| API routes | `api/ai/*` (deep-research, forum-search + cache-preflight + deadline + sse, guard-route, resolution-score, search-history, thread-dna, thread-summary), `api/cron/*`, `api/threads*` (routes, ai-reply-stream, challenge, fork), `api/admin/health`, `api/auth`, `api/health`, `api/messages`, `api/search`, `api/upload`, `api/v1/moderation/rules`, `api-routes` |
| Moderation / security | `moderation-regex`, `content-safety`, `ssrf`, `code-runner-sandbox` |
| Rate limiting / queue | `rate-limit`, `redis-upstash`, `queue-enqueue`, `jobs-route-retry`, `cron-spend-caps` |
| Actions / search | `actions`, `bookmarks.action`, `search-fts`, `similarity-check-quota` |
| Guards / seams | `guard`, `exactly-once`, `thread-access`, `collections-handler`, `collections-cache`, `collections-metadata`, `notifications-dispatcher`, `pagination-integration` |
| Components / hooks | `components`, `thread-components`, `thread-details-panel`, `chat-message-list`, `overflow-menu`, `search-input-bar`, `thread-sync`, `use-now`, `view-transition`, `use-search-conversation` |
| Utilities | `utils`, `errors`, `retry`, `slug`, `logger`, `api-response`, `proxy-csp` |
| Other | `draft-autosave`, `email-template`, `appeals-jury`, `appeals-repository`, `reactions-toggle`, `thread-ai-inline-status`, `thread-merge-messages`, `thread-routes` |

**Patterns:** Sinon stubs for Prisma/Redis/AI, injected fakes (`test/support/fake-prisma.ts`, `createFakeThreadAccessStore`, `setGuardDepsForTests`), `resetRateLimiters()` for isolation.

**Lint-enforced a11y:** `eslint-plugin-jsx-a11y` recommended rules run at `error` (plus `anchor-ambiguous-text`, `control-has-associated-label`, `no-aria-hidden-on-focusable`, `lang`, `react/button-has-type`); `prefer-tag-over-role` (21) and `no-onchange` (1) remain warnings as redesign debt. A Vitest spike (temp dir only: 20/20 converted tests passed on Bun, v8 coverage works, jsdom pinned 29.x) concluded conditional-GO for a pilot gated on an owner AGENTS.md amendment + CI runtime decision — **Vitest is not adopted**; Mocha remains the runner (see `docs/DOC-MISMATCHES.md`).

### E2E Tests (Playwright, `test/e2e/`) — run in CI
- `smoke.spec.mjs` — Auth + thread creation + reply + AI search smoke
- `collections.spec.mjs` — Workspace collections flow
- `thread-edit.spec.mjs` — Thread/message edit, tags, reactions, AI status polling
- `ux-fixes.spec.mjs` — Regression coverage for UX fixes
- `public-launch.spec.mjs` — Public launch surface coverage
- `global-setup.mjs` — Deterministic fixtures (pins `DATABASE_URL` to test DB, seeds the fixture thread + test user, signs in, warms the first routes)
- Axe checks (`@axe-core/playwright`, wcag2a/wcag2aa) are embedded in `smoke.spec.mjs` and `public-launch.spec.mjs`; `color-contrast` is explicitly excluded pending a design-token audit. **Not yet executed** — the first CI e2e run is their real test.

### CI (GitHub Actions)
Five jobs: `secrets` (gitleaks), `audit` (`bun run audit:gate`), `check` (PostgreSQL 16 service): `bun install` → `bun run db:deploy` → `bun run db:extensions` → `typecheck` → `lint` → `build` → `bun run test` (Mocha), `docker` (image build), and `e2e` (PostgreSQL 16 service): `db:deploy` → `db:extensions` → Chromium → `bun run test:e2e` against a Playwright-managed `bun run dev:next` (`E2E_MANAGE_SERVER`, `E2E_SERVER_COMMAND`). `format:check` is not run in CI. Note the version skew: CI services still run pgvector PG16 while Docker Compose runs `pgvector/pgvector:pg17` (see `docs/DEPLOYMENT.md`).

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
bun run test       # Mocha suite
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

Validated by `lib/config/env.ts` (single seam) except `CSP_REPORT_ONLY`, which is read directly in `proxy.ts`; `.env.example` is the annotated list.

### Required (setup)

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection (Neon; keep the pooled `-pooler`/`pgbouncer=true` endpoint for app traffic) |
| `DATABASE_URL_UNPOOLED` | Neon **direct** endpoint for Prisma CLI migrations. Optional in the schema — derived from `DATABASE_URL` by stripping `-pooler`/`pgbouncer=true` when unset |
| `BETTER_AUTH_SECRET` | Auth secret (32+ chars) |
| `BETTER_AUTH_URL` | Auth base URL |
| `NEXT_PUBLIC_APP_URL` | Public URL |
| `RESEND_API_KEY` | Resend API key |
| `RESEND_FROM` | From address (defaults to `Sastram <noreply@example.com>`) |
| `RESEND_TEMPLATE_OTP` / `RESEND_TEMPLATE_INVITATION` / `RESEND_TEMPLATE_THREAD_SUMMARY` / `RESEND_TEMPLATE_WELCOME` | Resend template IDs (all required; password reset mail uses the OTP template — there is no separate password-reset template var) |
| `CRON_SECRET` | Bearer token for cron endpoints (32+ chars; required in production, optional locally) |

### Optional

| Variable | Purpose |
|----------|---------|
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash REST Redis (rate limits, quotas, spend cap, idempotency; in-memory fallback without it). No TCP client — `REDIS_URL` has zero code readers |
| `QSTASH_URL` / `QSTASH_TOKEN` / `QSTASH_CURRENT_SIGNING_KEY` / `QSTASH_NEXT_SIGNING_KEY` | Upstash QStash; with none configured, production jobs are dropped loudly by default (see next row; half-configured pairs/signing keys fail boot) |
| `QSTASH_DEV` | `true` runs jobs inline locally (set by `bun dev`) |
| `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION` | Default `false`: production jobs with QStash unconfigured are dropped (loud error) instead of running inline. Set `true` only to deliberately restore degraded inline execution. `check:prod` requires either QStash credentials or this variable explicitly present (`true`/`false`) |
| `AI_PROVIDER` | "gemini" (default) or "openai" |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | Provider key — AI features are disabled without one |
| `BETTER_AUTH_API_KEY` | Enables the `@better-auth/infra` `dash()` + `sentinel()` server plugins |
| `BETTER_AUTH_API_URL` / `BETTER_AUTH_KV_URL` / `BETTER_AUTH_IDENTIFY_URL` | Override Better Auth Infra API and identify/ingestion bases (identify is the project-scoped URL; hosted defaults when unset) |
| `NEXT_PUBLIC_BETTER_AUTH_IDENTIFY_URL` | Browser copy of the project identify URL; Sentinel fingerprinting is disabled when unset |
| `BLOB_READ_WRITE_TOKEN` / `BLOB_URL` | Vercel Blob uploads + image-validation origin |
| `RATE_LIMIT_ENABLED` | Set to "false" to disable |
| `CONTENT_MODERATION_ENABLED` | Enable AI moderation |
| `CSP_REPORT_ONLY` | `true` sends the CSP as Report-Only in production (dev is report-only unless set to "false") |
| `NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED` | View transitions (default true) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | GitHub/Google OAuth |
| `SENTRY_DSN` | Sentry error tracking |
| `SASTRAM_EXA_KEY` / `SASTRAM_TAVILY_KEY` / `SASTRAM_GEMINI_KEY` | AI search fallback keys, read server-side (per-user keys win) |
| `LOG_LEVEL`, `AI_ANALYSIS_MESSAGE_LIMIT`, `MODERATION_CONFIDENCE_THRESHOLD`, `HOSTNAME`, `PORT` | Logging, AI-analysis message cap, moderation threshold, `server.ts` tuning (upload size is the hardcoded `FILE_LIMITS` cap in `lib/config/constants.ts`, not an env var) |
| `ABUSE_CONTACT_EMAIL` / `ABUSE_CONTACT_URL` | Optional abuse/legal intake contact shown on `/dmca` when set (no SLA/guarantee) |
