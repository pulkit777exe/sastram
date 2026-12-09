# Knowledge Promotion System

Threads with `resolutionScore > 85`, `verifiedAt != null`, `visibility = PUBLIC`,
`isOutdated = false`, and `deletedAt = null` are auto-promoted to `KnowledgePage`
by `GET /api/cron/promote-knowledge` (daily 05:00 UTC). It is the only trigger.

## Eligibility

A thread is promoted only while **all** of these are true:

- `visibility = PUBLIC` — private/restricted threads never become public pages.
- `deletedAt = null` — deleted threads are never promoted.
- `isOutdated = false` — stale answers are not published as current knowledge.
- `verifiedAt != null` — a human (OP/admin) confirmed the resolution.
- `resolutionScore > 85` — above `KNOWLEDGE_PROMOTION_THRESHOLD`.
- `aiSummary` is non-empty after trimming. The thread name and description are
  never used as fallbacks; a page without a real synthesized answer is skipped.
- No `DISPUTED` or `CONTESTED` claims on non-deleted messages (minimal claim-driven promotion gate).

## Flow

1. `lib/services/knowledge-promotion.ts` `promoteThreadsToKnowledgePages()` first
   soft-demotes ineligible pages: sets `status=DEMOTED`, `demotedAt`, and
   `demotedReason`; preserves rows/history; does not delete ineligible pages.
   Ineligible threads include those that turned private, were deleted,
   were marked outdated, lost verification, dropped to/below the threshold, or have disputed/contested claims on non-deleted messages.
   Public reads require `status=ACTIVE` plus current thread eligibility.
2. It then queries `prisma.thread.findMany` with cursor batches of 100, ordered
   by `id`, using the same eligibility predicates (claim-ineligible threads excluded).
3. For each candidate, `synthesizedContent = aiSummary.trim()`. Missing/blank
   summaries are skipped.
4. An existing page with identical content is left untouched (`unchanged`), so
   `version` only advances when the content actually changes.
5. New pages are created with `version: 1`; changed pages are updated with
   `version: { increment: 1 }`.
6. Per-thread `try/catch` ensures one failure never blocks others; the outer
   `try/catch` never throws (cron best-effort). Demotion failures are logged and
   do not prevent promotion.

The result reports `candidates`, `created`, `updated`, `unchanged`, `demoted`,
and `skipped`.

## Scheduling

- `vercel.json` schedules `/api/cron/promote-knowledge` at `0 5 * * *` (daily 05:00 UTC).
- Vercel invokes cron paths with `GET`; the route exports `GET`.
- The standalone cron is the primary/global reconciler; targeted best-effort reconciliation also runs for claim/promotion-relevant thread changes (e.g. claim votes, verification, summary/score updates, outdated transitions) to reduce convergence latency for affected threads.
- `update-threads` does not run full promotion.
- `verifyCronAuth` with `CRON_SECRET` Bearer `timingSafeEqual`.

## Thresholds

- `KNOWLEDGE_PROMOTION_THRESHOLD = 85` (`lib/services/knowledge-promotion.ts`).
- `verifiedAt` required (OP/admin via the `markThreadVerified` server action in `modules/threads`).
- `visibility: PUBLIC`, `isOutdated: false`, `deletedAt: null` required.

## Manual

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://sastram.wtfpulkit.dev/api/cron/promote-knowledge
```

## Model

`KnowledgePageStatus` is `ACTIVE | DEMOTED`.
`prisma/schema.prisma` `model KnowledgePage { id, threadId @unique, status, version, synthesizedContent, embedding, embeddingModel, demotedAt, demotedReason, createdAt, updatedAt }` FK `threadId → Thread` `onDelete: Cascade`.

Ineligibility uses `status=DEMOTED`, not row deletion. Public/sitemap/embedding
reads filter `status=ACTIVE`; public rendering also re-checks current thread
eligibility. Ineligibility does not delete a row; `onDelete: Cascade` applies
only if the parent thread itself is hard-deleted.
