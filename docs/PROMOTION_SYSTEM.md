# Knowledge Promotion System

Threads with `resolutionScore > 85`, `verifiedAt != null`, `visibility = PUBLIC`,
`isOutdated = false`, `deletedAt = null`, non-blank trimmed `aiSummary`, and no
blocking claims are auto-promoted to `KnowledgePage`. The scheduled global
reconciler is `GET /api/cron/promote-knowledge` (daily 05:00 UTC); this is the
only scheduled global promotion trigger. Targeted per-thread reconciliation
(`reconcileKnowledgePageForThread`) also runs on claim/promotion-relevant
changes. `update-threads` does not run full promotion.

## Eligibility

A thread is promoted only while **all** of these are true:

- `visibility = PUBLIC` — private/restricted threads never become public pages.
- `deletedAt = null` — deleted threads are never promoted.
- `isOutdated = false` — stale answers are not published as current knowledge.
- `verifiedAt != null` — a human (thread creator, MODERATOR, or ADMIN) confirmed the resolution.
- `resolutionScore > 85` — above `KNOWLEDGE_PROMOTION_THRESHOLD`.
- `aiSummary` is non-blank after trimming. The thread name and description are
  never used as fallbacks; a page without a real synthesized answer is skipped.
- No `DISPUTED` or `CONTESTED` claims on non-deleted messages (minimal claim-driven promotion gate).

## Flow

1. `lib/services/knowledge-promotion.ts` `promoteThreadsToKnowledgePages()` first
   soft-demotes ineligible pages: sets `status=DEMOTED`, `demotedAt`, and
   `demotedReason`; preserves rows/history; does not delete ineligible pages.
   Ineligible threads include those that turned private, were deleted,
   were marked outdated, lost verification, dropped to/below the threshold,
   have missing or blank `aiSummary` after trimming, or have disputed/contested
   claims on non-deleted messages.
   Public rendering (`getPublicKnowledgeBySlug`, `lib/public-content/thread.ts`)
   rechecks the full eligibility gate at read time: `status=ACTIVE` plus
   `knowledgeEligibleThreadWhere` (`resolutionScore > 85`, `verifiedAt != null`,
   not outdated, `visibility=PUBLIC`, not deleted, no `DISPUTED`/`CONTESTED`
   claims on non-deleted messages in `ACTIVE` claim sets or legacy
   `claimSetId=null`), and additionally requires the thread's current trimmed
   `aiSummary` to equal the page's `synthesizedContent`.
2. It then queries `prisma.thread.findMany` with cursor batches of 100, ordered
   by `id`, using the promotion eligibility predicates (claim-ineligible threads
   excluded); blank/missing `aiSummary` candidates are skipped.
3. For each candidate, `synthesizedContent = aiSummary.trim()`. Missing/blank
   summaries are skipped.
4. An existing `ACTIVE` page with identical content is left untouched
   (`unchanged`). An existing `DEMOTED` page with identical content is
   reactivated: `status=ACTIVE`, `demotedAt` and `demotedReason` are cleared,
   no version increment is applied, and the result counts as `updated`.
   `statusChanged` triggers reactivation; only `contentChanged` triggers
   `version: { increment: 1 }`. Identical content on a `DEMOTED` page therefore
   does not bump `version`.
5. New pages are created with `version: 1`; pages with changed content are
   updated with `version: { increment: 1 }`. Content-changed reactivations also
   increment `version`; identical-content reactivations do not.
6. Per-thread `try/catch` ensures one failure never blocks others; the outer
   `try/catch` never throws (cron best-effort). Demotion failures are logged and
   do not prevent promotion.

The result reports `candidates`, `created`, `updated`, `unchanged`, `demoted`,
`skipped`, and `failed`.

## Scheduling

- `vercel.json` schedules `/api/cron/promote-knowledge` at `0 5 * * *` (daily 05:00 UTC).
- Vercel invokes cron paths with `GET`; the route exports `GET`.
- The standalone cron is the primary/global reconciler; targeted best-effort reconciliation also runs for claim/promotion-relevant thread changes (e.g. claim votes, verification, summary/score updates, outdated transitions) to reduce convergence latency for affected threads.
- `update-threads` does not run full promotion.
- `verifyCronAuth` with `CRON_SECRET` Bearer `timingSafeEqual`.

## Thresholds

- `KNOWLEDGE_PROMOTION_THRESHOLD = 85` (`lib/services/knowledge-promotion.ts`).
- `verifiedAt` required. The `markThreadVerified` server action in `modules/threads`
  uses `requireManageOrThrow`, which permits the thread creator, `MODERATOR`, or
  `ADMIN`. It calls `updateThreadVerified`, which sets `verifiedAt`, `verifiedBy`,
  and `isOutdated=false`.
- `visibility: PUBLIC`, `isOutdated: false`, `deletedAt: null` required.

## Manual

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://sastram.wtfpulkit.dev/api/cron/promote-knowledge
```

## Model

`KnowledgePageStatus` is `ACTIVE | DEMOTED`.
`prisma/schema.prisma` `model KnowledgePage { id, threadId @unique, status, version, synthesizedContent, embedding, embeddingModel, demotedAt, demotedReason, createdAt, updatedAt }` FK `threadId → Thread` `onDelete: Cascade`.

Ineligibility uses `status=DEMOTED`, not row deletion. Public rendering checks
`status=ACTIVE` plus the full `knowledgeEligibleThreadWhere` gate (including
`resolutionScore > 85` and no blocking claims) and that the current `aiSummary`
still equals `synthesizedContent`, as described in Flow step 1.
Public/sitemap/embedding reads filter `status=ACTIVE`. Ineligibility does not
delete a row or lose history; `onDelete: Cascade` applies only if the parent
thread itself is hard-deleted.
