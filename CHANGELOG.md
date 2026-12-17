# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] — Architecture Refactor (Rounds 1–4)

### Fixed (2026-12-17)

- **Vercel Hobby deploy:** `vercel.json` scheduled the outbox relay every 5 minutes (`*/5 * * * *`), which Hobby plans reject (daily crons only). Entry removed (four daily crons remain); the relay is now scheduled on QStash via `bun run jobs:schedule` (`scripts/setup-qstash-schedules.ts`, idempotent, `--list`/`--delete`). Docs updated in `docs/DEPLOYMENT.md` and `shared/ARCHITECTURE.md`.

### Added/Fixed (2026-12-15 waves 7–8)

- **Wave-7 primary atomic `@sai` outbox:** moderation processor writes an unstamped `generate-ai-inline` row `{messageId, threadId, userId, query}` in the message transaction on ALLOW when `@sai` is detected && `!clientStreams` (`clientStreams` threaded post → moderation-hooks → processor); post-time quota/enqueue removed for the background path (`ai-inline.ts` streaming-only gate; `infra-effects` port member now a documented no-op). Worker reuse-checks first, then bills quota (`consumeQuota('inline')`) before spend when unstamped; quota denial persists the terminal limit reply `AI_REPLY_LIMIT_CONTENT` (`modules/ai-reply/failure.ts`); spend/gate denial refunds quota; legacy `alreadyBilled` payloads skip both. Residual quota→placeholder double-consume window bounded by the reuse check. Supersedes the wave-5 fallback.
- **Wave-7 RHF settings + god extractions:** `profileUpdateSchema` extracted verbatim into `modules/users/schemas.ts` (trim-only transforms; server handler unchanged, sanitization server-only); settings profile fields RHF (toggles/uploads manual). `modules/threads/claim-set-service.ts` (vote+rematerialize domain, thin action wrappers) and `modules/reports/stats.ts` (pure stats/trust; unreachable `critical` bucket preserved verbatim + test-pinned).
- **Wave-7 axe first run + gitleaks:** disposable Podman pg17 — full e2e 20/20, axe 3/3 with NO exclusions (`color-contrast` fixed at call sites with brand-hover `#2159cd` after the computed-token claim failed for brand-as-text; footer bg → `#2159cd`, `white/60`→`/80`); CI e2e green on `ed275003`. Gitleaks local detect over 1075 commits → 6 historical false positives (deleted e2e env samples) allowlisted narrowly → no leaks; CI secrets job passed on `ed275003`. `prefer-tag-over-role` 21→10.
- **Wave-7 coverage gate:** baseline measured lines 50.37 / functions 47.26 / branches 37.89 / statements 48.6 (Bun 1.4.4 local); thresholds floor−1 in `vitest.config.mts` (49/46/36/47) with ratchet-policy comment; CI `check` job runs the coverage step.
- **Wave-8 message-list split + RHF admin:** `hooks/thread/use-message-list.ts` (derived memos, scroll/virtualizer, popover trap, edit draft) + `components/thread/message-row.tsx` (`MessageRow`+`CompactTimestamp`, 6-prop surface); `message-list.tsx` 866→85L composition + re-export shim (zero importer changes; reactions/popover state machines deliberately inside `MessageRow`). Admin create-thread RHF on the same `createThreadAction` (strict subset of shared schema, no `schemas.ts` change, wave-5 error ids + success reset preserved); delete section untouched.
- **Wave-8 prefer-tag completion + bootstrap consolidation:** `SearchInputBar` native radios (peer-checked pills, native roving/arrows, re-click no-op); justified disables kept (moderation-queue nesting, poll-display focus-only arrows, sai/thread-details `<dialog>` impossible in jsdom 29, mention combobox, message-row report popover); rule warn→error — final lint 0 errors / 1 warning (`no-onchange`, message-row select). Bootstrap: `useBootstrap` deleted, single notification context, route returns `{unreadNotificationCount}` via `ok()` only, `getUserBootstrapProfile` removed, `account-tab` `useSession` eliminated (navbar keeps it by design); **pre-existing bug fixed** — provider now unwraps `body.data ?? body` (count was silently `undefined`→0 until the list mounted).
- **Wave-8 strict indexing + CI fix:** `noUncheckedIndexedAccess` ENABLED (169 baseline → 0, guards not assertions, net-new `!` = 0); `exactOptionalPropertyTypes` deferred. CI: Bun pinned `1.4.4` in all jobs + `bun run --bun test:coverage` — CI run 49527274747 on `ed275003` failed 4 logger tests because Node-on-PATH made Pino's fd destination bypass the stdout spy (coverage itself passed, `--bun` re-measure lines 50.69); first confirming CI run pending (durable fix: explicit logger stream destination or fd capture in tests — future). Fresh suite at reconciliation: **1060 passed | 12 skipped (1072), 140 files**; toast recount **79 calls / 27 files**.

### Added/Fixed (2026-12-15 wave-6)

- **Boundary typing:** AiSearch `Json` fields Zod-parsed at read-back (`modules/ai-search/schemas.ts` helpers, element-filtered in cache + repository; writes still cast `InputJsonValue`, typed in memory only). Jobs: keyed `JobPayloadMap` + generic `enqueueJob<T>`, `'email'` in the `JobType` union, `/api/jobs` hands handlers the parsed payload (loose schemas preserve `alreadyBilled`), payloads slimmed to ids (`messageIds`/`messageId`, workers refetch; challenge `extraMessages` synthetic preserved). Session DTO: role validated against the enum (fallback `USER` + warn), preferences via `parseUserPreferences` (`UserPreferences`); every `role as never` site removed. Sai history: scalar-only `listThreadedSessionsLite` + fetch-on-select.
- **Threads core:** `moderateThreadContent` delegates to the full `MessageModerationPipeline` (author rate-limit, contextual escalation with real history on update, degraded fail-open as messages; fork-external inherits). Backfill filters `updatedAt>=since` in SQL (+`skipCount`). `poll`/`factCheckStatus` wired through `read.ts`→`service.ts` DTO — **factCheckStatus has no writer; the badge stays unreachable** until a producer exists. Claim votes reject deleted-message claims. Thread-create outbox payload `{threadId,messageId}`.
- **State machines:** NEW migration `20261215101121_claimset_active_unique_and_pin_unique` (**NOT APPLIED** — one ACTIVE ClaimSet per message, `(messageId,version)` unique, one live pin per thread; dedupe pre-checks in the migration header; apply before deploying code relying on the invariants; schema `@@unique([messageId,version])` added, partials DB-only). Invitation accept: ACCEPTED terminal/idempotent past expiry, conditional transitions. Unified expiry-aware `activeBanWhere`/`hasActiveBan` (appeals/moderation/stats); appeal approval lifts site-wide bans only. Deleted-message guards (reactions, poll-on-message, AI worker parent, claim votes). Conditional knowledge upsert (no resurrection); conditional edit/pin with pin `P2002`→`CONFLICT`.
- **Transfer:** admin reports DTO (select + 160-char excerpt in list, full fetch on select via `getReportWithContext`, `createServerAction` envelope with `fieldErrors`); bootstrap split (`recentActivity` gone from route/provider, `UserActivity` out of the client, zero-consumer `useBootstrap` noted, notification-count context unchanged); thread-page dedup (`aiSummary`→summary card only, `_count`→live wrapper, per-message `thread{}` removed/`Message.thread` optional); URL state (threads `?page=` server pagination + `?q=` client-filter over current page — limitation documented; bookmarks `?filter=` server-side).
- **Badly-done pack:** provider dedup (`lib/ai/transport.ts`, `lib/ai/schemas.ts` + format converters; gemini 347→297L, openai 470→397L; `text.ts` and `ai-langchain.ts` deleted → `aiService.generateText`/`keyed-llm` and `lib/ai/summarize.ts` with per-chunk usage rows; lazy `aiService` Proxy; ai-search `llm.ts` shim). Envelope unification (invitations/appeals/polls/reports on `createServerAction`, shared `toActionErrorCode`, polls `fail()` deleted; pagination constants adopted, `MS_PER_DAY` constants removed). Client wedges (composer try/finally, ai-inline queued/streaming expiry + fast-poll, read-receipt increment, pure `mergeBackfill` + extended patches, claim-list vote-clobber guard + shared `STATUS_META`). Dead weight (`scroll-area` deleted, `popover` kept with 1 live importer, `tsconfig-paths` dep removed, `enqueueInitialAiJobs` port member removed, single `MAX_CONTENT_LENGTH=10000`). Layering (eslint `app/**` repository/Prisma ban with allowlist + 20-route transitional Prisma allowance).
- **Docs:** deep-pass corrections (glossary Report message-only, KnowledgePage blocking-claims, enum vocabulary incl. dead `NEEDS_REVIEW` and writer-less `FactCheckStatus`, claim/toxicity thresholds, pagination/quota contracts, honest env-seam catalogue) and still-open list rewritten to true open items. Fresh suite at reconciliation: **1046 passed | 12 skipped (1058), 137 files**; toast recount **79 calls / 26 files**.

### Added/Fixed (2026-12-15 wave-5)

- **Message `@sai` outbox (fallback design):** `moderation-processor.ts` unchanged; ai-inline quota/spend still consumed at post time, then `infra-effects` writes `OutboxEvent{generate-ai-inline, payload incl. top-level messageId + alreadyBilled}` in a small transaction; relay publishes (QStash dedup by `messageId`); worker unchanged. Worker-billing primary design rejected with evidence (worker bills spend only when unstamped; quota only at post; `LIMITED` is an immediate post flag/toast with no persisted reply). Residual quota→row crash window documented. Dev/inline replies now wait for the relay (≤5 min) like thread creation. Primary atomic design remains an open decision. _(Superseded 2026-12-15 wave-7: primary atomic outbox shipped — see waves 7–8 above.)_
- **Vitest migration shipped:** `bun run test` = `vitest run` (serial, `fileParallelism:false`, forks; `vitest.config.mts`); Chai chains kept verbatim; sinon→`vi`; global mocks in `test/vitest.setup.ts` + `test/support/mock-*-state.ts`; helpers rewritten; jsdom pinned `29.1.1`; `server-only` alias (preload deleted); `mocha`/`chai`/`sinon`/`global-jsdom` direct deps removed (Chai transitive via Vitest); `diff@8.0.3` added as a real dep (phantom dep in claim-list); `test:coverage` exists (smoke-verified single file; no thresholds/CI gate yet); `AGENTS.md` amended. Fresh suite at reconciliation: 1028 passed | 12 skipped (1040). _(Superseded 2026-12-15 wave-6: 1046 passed | 12 skipped (1058).)_
- **RHF pilot (create-thread-dialog only):** shared schema `modules/threads/schemas.ts` (server extends with `splitPollOptions` transform + coerced date), `zodResolver`, `useWatch` similarity, server `fieldErrors` via `setError`, wave-2 error ids preserved. Other forms remain plain by design.
- **Pino shipped:** logger facade preserved (`scrub`/`safeContext`/ALS requestId); output is now JSON lines (bare `Error` under `err` key); sync stdout, no transports; level logic unchanged.
- **Toast sweep:** more surfaces converted to inline errors (admin forms, moderation-dashboard, SearchBox/SearchInputBar validation, collections dropdown/save, newsletter-management, preferences/settings toggles, claim-list, ForkRelationCard, thread-summary-card, notification-list, thread load-more banner). Recount: 78 error-toast calls / 26 files (transient toggles — bookmark/follow/reaction/pin/poll-vote, subscribe `iconOnly`, polling — acceptable). _(Superseded 2026-12-15 wave-6 recount: 79 calls / 26 files.)_
- **A11y completion:** Sai drawer + thread-details hand-fixed focus trap/restore/initial-focus (Sheet migration tried and rejected with jsdom evidence); StreamingText menu semantics, mention combobox `tabIndex={-1}`, roving-tabindex radios, skeleton `aria-hidden`, global `:where(:focus-visible)` ring, nested `<main>` removed (5 pages), panel `h2`s, `'en-US'` locale dates, LogoLoader mounted gate, spend-table overflow wrapper, graph canvas Enter-to-open + visible link list, message-list delete inline error. `prefer-tag-over-role` warnings (21) + `no-onchange` (1) remain documented debt. _(Superseded waves 7–8: rule is now error; sole warning is `no-onchange` — see above.)_
- **Search Design A completion:** messages/users totals from `COUNT` over the identical `where`; window `clamp(offset+limit+1,5000,20000)`; cache `srch:messages/users:v4` (threads v3); ranking-truncation residual documented (total honest). DB verification 2026-12-15 on disposable Podman `pgvector:pg17`: all migrations+extensions fresh, DB-gated suites 11/11, 19-check probe passed; staging re-verification still recommended once.

### Added/Fixed (2026-12-15 wave-4)

- **Outbox relay redesign:** query-level exhausted exclusion (counted for ops visibility, no dead-letter column), dropped enqueues deferred without burning attempts, conditional `publishedAt` stamp, 45s relay deadline, best-effort Redis lock in the relay cron; summary fields `deferred`/`exhausted`/`deferredRemaining`.
- **Session revocation cache-aware:** revoke + account deletion now purge `ba:<token>` and active-sessions cache entries (previously DB-only deletes left cached sessions authenticating until TTL); Better Auth secondary storage is fail-soft with 4s timeouts/degradation (DB fallback on read failure, fail-open increment).
- **De-registered server actions:** `lib/**` has zero `'use server'` files (`email.ts`, moderation middleware de-registered); `createMentionsForMessage` moved to `mentions-internal.ts`; `searchMentionUsers` is the sole action in `mentions.ts`.
- **Moderation degraded policy (replaces the toxicity sentinel):** `classifyToxicity` throws on failure/unparseable output (all providers incl. NoOp); `MLClassifier` `degraded` REVIEWs (missing key / spend cap / classifier throw) now allow through regex-only with a warn log instead of blocking; evidence REVIEW/BLOCK/FLAG still reject pre-persist; user-facing blocked errors are generic (internal reasons log-only). Thread-content path unchanged.
- **Producer honesty:** ai-reply/thread-summary/challenge routes return 503 + quota refund on dropped enqueue (challenge partial-service rule when only the second job drops); ai-inline refunds quota on spend/gate denial; fork action, bounty claim, and reactions are write-gated; supersede is a strict atomic state machine (`NONE`/`DECLINED → PROPOSED → ACCEPTED`/`DECLINED`, parent write gate on decide); external forks are atomic nested creates behind parent read gate + moderation + new-account limit.
- **Contrast + inline errors:** light tokens darkened to measured ≥4.5:1 pairs (muted-foreground/ink-2 0.535, ink-3 0.545, thread-muted `#6E6E6E`, fixed-shade badge variants, dark claim/audit chips, password rules `emerald-700` + icons); more forms surface inline/`fieldErrors` errors instead of toast-only (axe `color-contrast` exclusion remains in e2e specs pending the first CI run). _(Superseded wave-7: axe first run executed with no exclusions — see above.)_
- **Cron budgets / embedding pace:** update-threads 45s deadline phases + embeddings-first + scan break; promotion deadline + batching; counter-reconciliation streaming single-pass users; transactional `mergeTags`; embedding pace 100/day/target (4×25 jobs, `MAX_PER_RUN` wired, oldest-first) with KnowledgePage embeds stopped in cron; relations deadline; dummy-URL fallback removed (missing `DATABASE_URL` throws); `@@index([embeddingModel])` declared in schema (no new migration).
- **Tooling batch:** fail-closed seed guards (localhost + `*_test` + non-prod, token print removed, e2e global-setup fatal); husky wired; `prettier-plugin-tailwindcss` registered (`format:check` still unenforced); gitleaks `[extend] useDefault` + resend/openai rules (first real scan = CI); gitignore env variants; backfill-metadata-hash dry-run by default; eval-ai-search `onDemandGate` wording; Dockerfile bun 1.4.3 / node 22.24.0 pins; `@testing-library/dom` direct dep removed (transitive via RTL).

### Added/Fixed (2026-12-14 phases 2–3)

- **Search honesty:** thread totals from lex + vec − overlap COUNT queries (shared SQL fragments, visibility unchanged; `hasMore` from total); messages/users capped at 5000 candidates (`SEARCH_CANDIDATE_CAP`) with pre-slice totals. COUNT SQL not yet run against a live DB locally — needs a staging/disposable run with embeddings.
- **`fieldErrors` envelope:** server actions can return per-field validation errors (`Record<string,string[]>`, dotted Zod paths, `_root` for root; legacy `error` preserved). Converted: create-thread dialog, settings profile form, account cards + danger zone, feedback widget. RHF pilot skipped with evidence (private server schema, imperative form action, controlled state). Remaining toast-only error surfaces inventoried in `docs/DOC-MISMATCHES.md`.
- **Quota refund:** `refundDailyQuota` (floor-0 Lua, never throws) wired into `@sai` inline enqueue-failure paths; Redis loss between consume and refund remains a known best-effort gap.
- **Prod inline flag:** `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION` (default `false`) — unconfigured-QStash production jobs are dropped loudly instead of running inline; `check:prod` now requires an explicit QStash decision (credentials or the flag present).
- **OpenAI structured output:** strict `json_schema` for DNA/score/conflict/toxicity (image moderation stays on the fixed-shape Moderations API by design).
- **Logger:** `Error` serialization (name/message/stack/cause, redacted) in `scrub`/`safeContext`; `server.ts` `prepare().catch`; collections-enabled simplified to always-true; email send site already returns the real Resend id.
- **`check:prod` denylist:** fails when `BETTER_AUTH_SECRET`/`CRON_SECRET` match committed `.env.test` values (names only).
- **Transactional outbox (thread creation only):** `OutboxEvent` + migration `20261214180000_add_outbox_events` (**not applied** — apply before deploying the thread-transaction code; see `docs/MIGRATION-RUNBOOK.md`); relay cron every 5 minutes (`/api/cron/relay-outbox`). Message `@sai` path deliberately not integrated pending an owner billing-point decision.
- **A11y tooling:** `jsx-a11y` recommended enforced at error in ESLint (22 warnings of redesign debt remain); axe (wcag2a/aa, contrast excluded pending token audit) added to e2e specs — not yet executed, first CI e2e run is its real test. Vitest spike (temp only, not adopted): conditional-GO pilot recommendation gated on AGENTS amendment + CI runtime decision. _(Superseded 2026-12-15 wave-5: Vitest migration shipped and `AGENTS.md` amended — see wave-5 above.)_

### Fixed/Changed (2026-12-14 correctness & hardening wave)

- **Moderation gate-then-write:** pipeline verdicts (BLOCK/REVIEW/FLAG) now gate before any persistence — blocked content is never written (no duplicate message/poll/counters on edit, no half-written post); blocked attempts are logged with reason/thread/author instead of creating a Report row (a Report needs a persisted message). Tradeoff: blocked attempts are auditable in logs only, not in the moderation queue.
- **Atomicity/races:** thread message cursor schema fixed to the server `${createdAt}|${id}` format; poll votes/closes, reactions, and follows are transactional/idempotent (`createMany` + `skipDuplicates`, counter increments only by the inserting/removing transaction) so concurrent double-actions cannot double-count.
- **Profile partial update:** omitted fields are left unchanged instead of being wiped to null.
- **Attachments:** PDF uploads now map to the `PDF` attachment type instead of falling back to `IMAGE`.
- **Write gates:** `guardAiRoute` gained an `access: 'write'` option (thread access before quota/spend) for thread-dna, resolution-score, thread-summary, challenge, and ai-reply/stream; fork and bounties routes require a session; newsletter subscribe/update and account actions require a session. ai-reply/stream replay of a completed reply no longer burns quota. AI guard order corrected in docs: auth → rate limit → thread access → precheck → quota → spend → gate.
- **Local search:** offset capped at 1000; vector leg requires similarity ≥ 0.3 and the current `embeddingModel`; lexical ILIKE now matches all effective tokens; trgm floor 0.3; cache keys bumped to `srch:*:v3`.
- **Embeddings:** model moved from shut-down `text-embedding-004` to `gemini-embedding-001` @768 with `taskType`; backfill re-embeds rows whose `embeddingModel` is stale (refilters on model id instead of only null embeddings).
- **QStash:** stable business-key dedup ids on publish; daily publish counter fails closed when Redis is configured but unreachable; `/api/jobs` Zod-validates payloads; the no-credentials production inline fallback now logs a loud per-job error (later gated by `ALLOW_INLINE_JOB_FALLBACK_IN_PRODUCTION` — see phases 2–3 above).
- **LangChain removed:** `lib/services/ai-langchain.ts` rewritten hand-rolled; filename and exports kept, no LangChain dependency.
- **Gemini structured output:** `responseSchema` for DNA, resolution score, conflict detection, toxicity, and image moderation. Toxicity parse failure returns the 0.7 review-equivalent sentinel (including the NoOp provider) instead of treated-as-safe values. _(Superseded 2026-12-15: `classifyToxicity` throws on failure/unparseable output — see wave-4 above.)_
- **Dependencies:** direct `uuid`, `@testing-library/user-event`, and `@next/bundle-analyzer` removed; security `overrides` (incl. `tar`, `fast-uri`) kept. Better Auth uses Upstash `SecondaryStorage` + secondary-storage rate limiting when Redis is configured (DB session/verification rows still stored); the dash/sentinel infra plugins load only when `BETTER_AUTH_API_KEY` is set. OTP routes gained per-email rate limits in addition to per-IP limits.
- **UI/a11y:** `Button` defaults to `type="button"`; theme-toggle, moderation-queue, and reply keyboard fixes; composer shows inline errors; thread page has a single `<h1>`; `TimeAgo` renders an absolute date during SSR instead of a relative string.
- **Deleted components:** `components/deep-research/` subtree, `ModeDropdown`, `inline-poll-button`, `profile-tabs`, `access-management-modal`, `dashboard/stats-card`, dead audit-log button (deep-research API/job remain).
- **Infra/schema:** Compose (incl. e2e) now `pgvector/pgvector:pg17` (CI services still PG16 — skew noted); schema indexes added (`expiresAt` ×3, `targetThreadId`, `PollVote.userId`, `Reaction.userId`, `ReportAppeal.reviewedBy`), 3 redundant singles dropped; new migration `20261214162356_fix_schema_drift_indexes_and_activity_check` (**not applied anywhere yet** — see `docs/MIGRATION-RUNBOOK.md`); `prisma.config.ts`/`scripts/apply-extensions.ts` pooler-strip fixed (hostname-only `-pooler` removal).
- **Env cleanup:** dead schema vars removed (`MAX_FILE_UPLOAD_MB`, `MAX_MESSAGES_PER_HOUR`, `MAX_MESSAGES_PER_MINUTE`, `GOOGLE_ADMIN_ID`, `GOOGLE_ADMIN_SECRET`, `RESEND_TEMPLATE_PASSWORD_RESET` — password reset mail uses the OTP template); `.env.example` now documents `ABUSE_CONTACT_EMAIL/URL`, `LOG_LEVEL`, `MODERATION_CONFIDENCE_THRESHOLD`, `AI_ANALYSIS_MESSAGE_LIMIT`, `HOSTNAME`, `PORT`.
- **Docs:** canonical docs updated to the post-fix tree; superseded phase docs deleted (`docs/PHASE-5-PREREQUISITES.md`, `docs/plans/resolution-moat-v1.md`, `docs/plans/2026-11-11-phase-3-retrieval-foundation.md`); see `docs/DOC-MISMATCHES.md` (2026-12-14 section) for fixes, deferred items, and migration status. New migration NOT applied; `20261210123000_add_search_public_provenance` still unverified in any environment.

### Fixed (Phase 2: security and correctness hardening)

- **Single scheduled global trigger:** removed the knowledge-promotion call from `update-threads`; the standalone daily `GET /api/cron/promote-knowledge` is the only scheduled global trigger, with route tests and a source guard. Targeted per-thread `reconcileKnowledgePageForThread` reconciliation still runs on claim/promotion-relevant changes.
- **Digest access N+1:** the daily digest now loads one bounded thread/invitation snapshot per subscription page and makes exact per-recipient decisions via `canReadFromSnapshot`; `user.findMany` / `threadInvitation.findMany` are gone from the digest path.
- **Password-reset truth:** documented that email + password is a supported sign-in method, kept the reset modal/API, marked the orphaned standalone pages noindex, and moved the wrapper to Better Auth `requestPasswordResetEmailOTP`.
- **Prisma adapter trust:** `pgbouncer=true` is appended only for Neon/pooler URLs in production; startup now logs `PrismaNeon` vs `PrismaPg`; added adapter-selection unit tests and a CI readiness assertion for `"database":"ok"`.
- **Deployment runbook:** corrected the Compose + Neon override (literal `environment:` values), documented the Docker socket prerequisite and Neon cold-start retry, and added `"database":"ok"` to the Docker CI probe.

### Added/Changed (Phase 7: cleanup, a11y, labeling)

- **Moat toggle/gating cleanup:** removed redundant always-on preference plumbing/gating for `collectionsEnabled`, `graphEnabled`, `sourceProvenanceEnabled`, `verifiedResolutionEnabled`, `confidenceDecayEnabled` while preserving backward-compatible parsing of legacy stored preference keys (ignored safely). Collections and graph routes/UI are always available; verified resolution/trust decay UI is always shown. `deepResearchEnabled` and `challengeModeEnabled` remain meaningful user gates.
- **Compare surfaces:** retained Canvas and fork lineage/compare flows; no low-risk consolidation identified that would not risk behavior changes (Canvas compares thread summaries/AI diff, fork lineage is parent-child compare/supersede).
- **AI-estimated labeling:** resolution scores, effective confidence/decay, provenance/source confidence, deep-research evidence confidence, and fact-check status badges now explicitly indicate AI-estimated/signal status unless human-verified.
- **Docs:** updated `shared/ARCHITECTURE.md` and `UBIQUITOUS_LANGUAGE.md` to reflect always-on core capabilities and AI-estimated labeling; canonical docs aligned with implementation.

### Added (Phase 5: Forking differentiator)

- **Unified forking model**: `forkKind` (ASSUMPTION/CONTINUE/REMIX_AI/EXTERNAL) on `Thread` with lineage reuse of `Thread.forkedFromId` (no parallel lineage table). Forward-only/idempotent migration adds fork metadata and backfills legacy forked rows to `CONTINUE`.
- **Carry-over snapshots**: fork-time `SUMMARY` (default), bounded `SELECTED_MESSAGES` (access-checked), or `NONE` stored as snapshot metadata; visibility never widens and carry-over is never live-synced.
- **External forks (SSRF-safe)**: user-provided URL + title/short excerpt/attribution/premise only (no full third-party mirroring), validated via `isSafePublicUrl` and sanitized as untrusted input; rate-limited.
- **Supersede flow**: fork-level propose/accept/decline state (parent OP or moderator/admin decides), surfaced in lineage/fork list with compare links; acceptance marks preferred continuation without merge/delete.
- **Fork UX**: lineage breadcrumb and enhanced fork relation card (kind/status, compare links, supersede actions), unified fork dialog with kind/premise/carry-over/visibility, external fork payload fields, and fork tree view reusing graph via `/api/threads/[threadId]/fork/tree`.
- **Safety/access**: read-access required to fork, server-side non-widening visibility enforcement, rate limits for fork creation/imports, single parent-OP notification per fork, moderation-consistent sanitization.

### Added

- **Thread editing**: OP/moderators can rename a thread and edit its description via a pencil dialog in the thread header (`updateThreadAction` — slug is kept stable so existing links don't break); title/description update in place with no page refresh
- **Header bookmark**: thread header now has an icon-only BookmarkButton seeded from the page's `isBookmarked` (no extra status round-trip)
- **Edit history viewer**: the "edited" label on messages is now clickable — prior versions load on demand in a small popover (the `getMessageEditHistory` action finally has a UI)
- **Thread tags visible**: the thread query already fetched user tags but nothing rendered them — they now show as clickable chips under the source preview (query extended with tag slugs; previously dead `TagChip` component now has its first importer)
- **Thread tag editing**: OP/moderators get inline attach/detach via `ThreadTagsManager` (search existing tags + attach, X to remove — optimistic with rollback, no refresh). New-tag creation stays admin-gated per existing server policy, and the picker says so
- **Contract tests**: `collections-cache` TTL/set/invalidate round-trips and `ROUTES.THREAD` shape now have unit tests (392 passing total)
- **E2E edit-flow spec**: `test/e2e/thread-edit.spec.ts` drives every new flow live against real Postgres — dialog create→navigate, message post→inline edit (URL unchanged), edit-history popover, title edit, tag attach/detach, reaction toggle, both AI status GETs — with zero page errors and no `Invalid input` toasts
- **Smoke spec repairs** (all 5 pre-existing failures fixed, full e2e 9/9 green): updated stale `Search with Sai` heading assertions to the current `Search across Sastram` UI, accepted the explicit missing-keys 400 on forum-search, seeded the long-missing fixture thread via new `scripts/seed-e2e-thread.ts` (wired into global-setup), and fixed the composer placeholder + icon-only send-button selectors
- **E2E safety fixes**: `global-setup` now pins `DATABASE_URL` to the test database for its seed steps (an unpinned run once wrote fixtures to the Neon dev DB — fully cleaned and verified empty); probe tag uses a valid cuid id; `TagChip` remove button gained an accessible name (also used by the spec for unambiguous targeting)

### Changed

- **Lighter reloads**: `ThreadSummaryCard` and `ThreadResolutionCard` poll new lightweight GET endpoints (`/api/ai/thread-summary`, `/api/ai/resolution-score`) instead of `router.refresh()` — waiting on AI jobs no longer re-renders the whole thread page every 3–4s
- **Correct route helper**: `ROUTES.THREAD(slug)` now returns `/dashboard/threads/${slug}` (the real route) instead of the `/thread/:slug` redirect — removes a redirect hop per thread link and makes tag/newsletter/polls revalidation hit the actual page
- **Deduped fork dialogs**: `ForkButton` + `ForkFromUrlButton` merged into `components/thread/fork-button.tsx` sharing one submit flow; both always navigate to the new thread instead of `router.refresh()`-ing into the old page
- **Deduped collections dropdown**: shared `useCollectionsDropdown()` hook (fetch + cache + dismissal + create) behind `CollectionSaveButton` and `BulkSaveButton`
- **Simplified thread actions**: removed the local `isRedirectError`/`failure()` copy in `modules/threads/actions.ts` — `createServerAction` already handles all of it
- **Simplified poll actions**: inlined single-use forwarder helpers (`fetchPollForVote`, `fetchPollForClose`, `applyVote`, `assertThreadAccess`) — bodies now call the repository / access check directly
- **Collection detail list**: `collection-item-actions.tsx` (per-row `router.refresh()`) replaced by client-owned `CollectionItemsList` — deletes filter local state instantly with rollback on failure, no page refresh
- **Dead code removal**: deleted unused `CreateTopicButton` + `modules/topics/actions.ts` (a duplicate thread-creation path nobody imported — canonical flow is `CreateThreadDialog` → `createThreadAction`)

### Fixed

- **No-op revalidations**: removed `revalidatePath` calls that targeted wrong paths — bookmarks (`/thread/<id>`), tags (`/thread/<id>`), `markThreadVerified` (`/dashboard/threads/<id>`), poll creation (id where slug expected); reactions/edit/pin/follow no longer invalidate broad trees (`/dashboard/threads`, `/dashboard`) per action — clients already reconcile optimistically
- **Like persistence**: `message.likeCount` is now maintained transactionally on toggle (it was only repaired by a periodic job, so likes vanished on reload); the clients' liked state is seeded from a single per-page query and the Like button shows a filled state when active
- **Reaction toggle truth**: `toggleReaction` now returns `{ hasReacted, likeCount }` so the optimistic like UI reconciles with the server instead of drifting on races

### Security

- **Dependency audit 16 → 8 (0 critical)**: bumped `next`/`eslint-config-next` to 16.4.0, `@sentry/nextjs` to 10.76.2, `concurrently` to 10.0.6 — clears the Next.js RCE/SSRF, shell-quote injection, and sentry-chain advisories. The remaining 8 are upstream-blocked (no fixed release from the owning packages) or dev/build-time-only exposure (mocha, eslint, webpack plugin, prisma dev chain)
- **Search visibility**: `searchThreads` and `searchMessages` now apply `visibilityFilter()` — private/restricted threads no longer leak to unauthenticated search
- **Search authentication**: All three search actions now call `requireSession()` — previously no auth check at all
- **Search email exposure**: Removed `email` from user search selects and creator/sender includes
- **QStash fail-close**: Job signature verification now returns 503 in production when signing key is missing (was silently allowing unauthenticated job execution)
- **Error leaking**: Removed raw error objects from API response bodies — non-AppError messages now return generic "An internal error occurred"
- **Thread access on upload**: `/api/upload` and `/api/messages` now enforce `requireThreadWriteOrThrow` before file processing — any authenticated user could previously upload with a fabricated threadId
- **System user role**: Changed from `ADMIN` to `USER` — the system actor for auto-mod reports doesn't need admin privileges
- **AI user identity**: Documented `ai@sastram.system` as a reserved service identity

### Fixed

- **Server action args**: ~20 call sites across components and hooks now pass typed objects (`{threadId, cursor}`) instead of positional args — previously all returned `VALIDATION_ERROR` silently
- **Spend cap enforcement**: Sync routes (forum-search, thread-dna, thread-summary, resolution-score, similar, ai-reply) now call `enforceAiSpendCap(path)` which atomically checks AND increments — previously read-only `checkAiSpendCap()` left the counter unchanged
- **Double-charging**: Removed duplicate `consumeSpendCap()` calls in daily-digest, upload, and messages routes — expensive paths were billed twice
- **Infinite scroll**: Fixed cursor direction (`gt` → `lt` for DESC feed) — pagination re-turned the same window
- **Private thread leakage**: `listThreads` now filters by visibility + membership — all threads were previously visible to any authenticated user
- **Job retries**: Expected failures (AppError) now return 200 to QStash so it doesn't retry permanent errors — previously all failures returned 500 and retried 3x
- **Error propagation**: `listThreads` and `getUserNotifications` no longer swallow DB errors and return empty arrays — errors now propagate to the UI
- **Stream rendering**: Markdown `**bold**` now renders correctly during streaming — partial markers are stripped until their closing pair arrives
- **Member role**: `getMemberRole` now correctly returns `OWNER` only for thread creators, `MODERATOR` for global mods/admins
- **Role check**: Replaced hardcoded `['ADMIN','MODERATOR','OWNER']` with `canModerate()` — `OWNER` was never a valid Role enum value

### Changed

- **Quota services**: Collapsed four near-identical files (`ai-inline-rate-limit`, `ai-analysis-quota`, `image-moderation-quota`, `ai-search-quota`) into a single `createDailyQuota()` factory with explicit per-policy failure semantics
- **Authorization**: Consolidated into `lib/config/permissions.ts` as the single seam — `canModerate`, `isAdmin`, `requireAdmin`, `requireModerator`
- **Realtime layer**: Removed entire `modules/ws/` directory, no-op WebSocket publisher, `useThreadWebSocket` hook, and all `emit*` calls across messages, moderation, reactions, and stream route
- **Redis clients**: Merged `redis-connection.ts` + `redis-pubsub.ts` into single `redis.ts`
- **Dedupe removal**: Deleted `lib/dedupe.ts` (process-global cache with cross-request leakage) — replaced with React's request-scoped `cache()`
- **Queue dispatch**: All 9 job types now handled in `runJobInline` — previously 7 of 9 were silently dropped
- **Action framework**: Migrated `postMessage` and `invitations` actions to `createServerAction` — eliminates hand-rolled FormData parsing and error envelopes
- **Error envelopes**: Standardized all action returns to `{data, error, ok, errorCode}` — 16 sites previously returned short form missing `ok`/`errorCode`
- **Auth helpers**: Added `assertAdminOrThrow()` for API routes (throws AppError instead of redirecting)
- **Gemini models**: Default flash model changed from `gemini-3-flash-preview` (invalid) to `gemini-2.0-flash`; pro model from `gemini-2.5-pro` (paid) to `gemini-2.5-flash`
- **Type safety**: Replaced `as unknown as Record<string, unknown>` casts in queue.ts and email.ts; `jobHandlers` now uses discriminated union instead of `unknown`
- **Member role**: `getMemberRole` derives from `thread.createdBy === userId` instead of global role

### Removed

- **Dead code**: 35+ unused files deleted (~2,400 lines) including component subtrees, unused modules, empty stubs, and barrel files
- **Dead exports**: `PERMISSIONS` object, `canManageThreadAsUser`, `hasPermission`, unused notification functions, `getUserActivityStats`, `getFollowedUsersActivity`, `getMyReports`, `ModerationDashboard.resolveCase`
- **Deprecated aliases**: `requireThreadMembership` and `requireThreadMembershipOrThrow` (replaced by `requireThreadAccessOrThrow`)
- **Stubs**: 14 empty `export {}` files removed from modules/

### Performance

- **Pagination**: Uses denormalized `thread.messageCount` instead of `COUNT(*)` query on every page
- **Similarity**: Early termination when topic Jaccard < 0.3 — skips 250K in-memory comparisons in cron
- **Notifications**: Batch unread counts via `createMany` + grouped query instead of N+1
- **Rate limiting**: `messageLimiter` now resolves lazily instead of at module load

### Refactor

- **Module simplification**: 25+ modules cleaned — removed unused types, collapsed redundant repositories, extracted shared helpers
- **Infrastructure**: Extracted `visibilityFilter()` to `lib/thread-access.ts`, `toClientMessage()` mapper for SQL→UI shape conversion
- **Error handling**: Standardized `withErrorHandling` across AI routes; `failure()` helper preserves AppError codes
- **Job typing**: `JobHandlerMap` discriminated union replaces `Record<string, unknown>`

---

### Earlier rounds (1–4) — consolidated under this single [Unreleased] heading

### Testing

- Add API route integration tests — 25 tests covering auth enforcement, input validation schemas, rate limiting configuration, CRON security, and moderation validation
- Add QStash job handler tests — 11 tests for input validation across 8 job handlers
- Add component tests — 10 tests using React Testing Library for ErrorBoundary and OtpInput
- Test count: 298 passing

### DRY

- Replace 12 duplicated `hasMore: offset + limit < total` expressions with `computeHasMore()` helper
- Extract duplicated framer-motion animation variants into shared `lib/motion.ts`
- Consolidate file size constants to `FILE_LIMITS` in `constants.ts`

### Security (earlier)

- Add membership scoping to search API
- Add Zod validation to email OTP endpoints
- Replace raw client-supplied filenames with UUID-based keys in blob uploads
- Add regex complexity validation at moderation rule creation
- Escape regex special characters in email template variable keys

### Fixed (earlier)

- Rewrite `/api/cron/worker` endpoint with Queue.add() drain
- Wrap message creation + replyCount increment in `$transaction`
- Consolidate Upstash Redis singleton
- Add Lua script for atomic Redis INCR+EXPIRE
- Batch cron update-threads with cursor pagination

### Accessibility

- Add `aria-label`, `role`, and `aria-pressed` to like/reply/edit/delete/pin buttons
- Add `role="dialog"`, `aria-modal` to ApiKeysModal
- Add `role="log"` and `aria-live="polite"` to thread message scroll container
- Guard keyboard shortcuts from firing when focus is in form fields

### Added

- `ErrorBoundary` component for graceful degradation
- `OtpInput` reusable component
- `requireSectionMembership()` / `requireSectionMembershipOrThrow()` utilities
