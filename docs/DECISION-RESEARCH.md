# Decision Research: Correction, Promotion, Moderation, Legal/Ops

> **Status:** Research/options memo. **Not a product decision, not a legal opinion, not a commitment.**  
> **Updated:** 2026-12-01 (deeper research pass)  
> **Grounding:** `main` codebase + read-only explore passes + external research (W3C PROV, Copyright Office, trust & safety transparency sources).

This document supports explicit decisions. It does not approve behavior, schema, or policy changes. Any schema change must be forward-only, idempotent, and never edit applied migrations.

## 0. Current code hooks (already shipped / 2026-12-02)

- **Claim vote integrity:** `modules/threads/actions.ts` uses `FOR UPDATE` row lock in `voteClaimAction` to prevent lost count/status updates.
- **Report resolution invariant:** dead `updateReportStatusAction` bypass removed; `resolveReport` service path remains the real resolution path.
- **Suppression policy decision:** `lib/public-content/thread.ts` sets `SUPPRESSION_EXCLUDED_REPORTER_EMAILS = ['system@sastram.com']` (retained for legacy/system reports). Auto-mod no longer creates `Report` rows or a system user — blocked attempts are log-only in `modules/messages/moderation-processor.ts` — so human/community reports drive the noindex/soft-hide thresholds; threshold logic is unchanged. Revisit if severity-weighted suppression is introduced.
- **Promotion diagnostic:** `lib/services/knowledge-promotion.ts` exports `getKnowledgePromotionDiagnostic(threadId)` and `modules/threads/actions.ts` exposes admin-only `getKnowledgePromotionDiagnosticAction` for read-only eligibility reasoning; admin-only dashboard UI added.
- **Correction lineage (Option B, additive start):** `AiSearchResult.supersededAt/supersededByResultId` added (forward-only migration `20261201120000_add_ai_search_result_supersession`); `appendSearchResultToSession` marks prior session results superseded when a regenerated result is appended. `Thread.verificationSessionId` added (forward-only migration `20261201120002_add_thread_verification_session_id`) and set by verification thread creation for lineage.
- **Claim-set versioning (decided 2026-12-02, 1A/B/C):** `ClaimSet`/`ClaimSetStatus` + `Claim.claimSetId` added (forward-only migration `20261202120000_add_claim_sets`) with legacy backfill. Verification thread creation creates an ACTIVE claim set. Reads/blocking checks filter ACTIVE claim sets (legacy null treated active). `rematerializeClaimSetAction` is an explicit, authorized, auditable action (owner+moderator+admin); it supersedes the old active set and creates a fresh ACTIVE set with fresh votes/status. Old claims/votes are preserved. No automatic rewrite of materialized claims.
- **Knowledge page soft-demote (decided 2026-12-01):** `KnowledgePage.status` (`ACTIVE`/`DEMOTED`), `demotedAt`, `demotedReason` added (forward-only migration `20261201120001_soft_demote_knowledge_pages`). Promotion/reconcile demote by status transition instead of deleting rows; public/sitemap/embedding reads filter `ACTIVE`.
- **Report outcome + appeal (decided 2026-12-02, 3B/B/A):** `Report.reporterOutcomeCategory` and `ReportAppeal` added (forward-only migration `20261202120001_add_report_outcome_and_appeal`). Moderators set templated reporter-facing outcome category; reporter sees category/templated label, never moderator identity/private notes. One rate-limited reporter appeal/reopen request for resolved/dismissed reports; moderator/admin reviews; approved appeal reopens report to PENDING for re-review. Suppression thresholds unchanged.

## 0.1 User-confirmed decisions (2026-12-02)

- **1. Lineage (A,B,C):** A - marker-only stale banner now; B - owner+moderator+admin can re-materialize; C - preserve historical claim sets/votes; new claim sets start fresh. No automatic rewriting of materialized claims. Re-materialization is explicit, authorized, auditable.
- **2. Promotion (A,B,B):** A - any DISPUTED/CONTESTED active claim blocks promotion/active knowledge; B - promotion thresholds documented and owned, not runtime-admin-configurable yet; B - admin-only "why not promoted" diagnostics UI.
- **3. Moderation (B,B,A):** B - templated reporter outcome category visible to reporter (no moderator identity/private note); B - one reporter appeal/reopen request for dismissed/resolved reports, rate-limited, moderator-reviewed; A - keep current suppression thresholds until abuse simulation and evidence justify change.
- **4. Legal/ops (TBD/TBD/project owner, A now + B later, A, A):** Legal owner TBD (external counsel), Ops/T&S owner TBD (named human operator), Engineering owner project owner. Intake: dedicated abuse email/form now, in-app private abuse/DMCA form + admin case queue later. No public legal assurances/SLA/DMCA guarantees before counsel review. DMCA/counter-notice remains draft/manual until counsel review. Scaffolds/templates: `docs/LEGAL-OPS-INTAKE.md`, `docs/ABUSE-SIMULATION.md`, `docs/PROMOTION-POLICY.md`. Canonical migration safety: `docs/MIGRATION-RUNBOOK.md`.

## 1. Correction lineage / propagation & synthesis claim-linkage

### Current codebase state

- **Correction model/lineage (claim-set versioning shipped; formal correction events not).** `prisma/schema.prisma` has `Claim`, `ClaimVote`, `AiSearchSession`, `AiSearchResult`, `ClaimSet`, `ClaimSetStatus`, `Claim.claimSetId`, `ClaimSet.supersedesClaimSetId`, `ClaimSet.supersededAt`, `ClaimSet.supersededByClaimSet`, `AiSearchResult.supersededAt`, `AiSearchResult.supersededByResultId`; legacy claims are backfilled into legacy claim sets. No `CorrectionEvent`, mandatory reason/diff metadata, or complete actor/reason transition log.
- **Claim linkage is snapshot-at-creation.** `createVerificationThreadAction` (`modules/threads/actions.ts`) materializes `Claim` rows from `AiSearchResult.evidence + sources` via `modules/claims/service.ts:buildClaimRowsFromEvidence`. Claims store denormalized source label/url/excerpt/confidence and start `OPEN`.
- **Regeneration vs rematerialization.** `/api/ai/forum-search` supports `forceRefresh`; `modules/ai-search/service.ts` bypasses cache; `repository.appendSearchResultToSession` appends a new result to the same owned session. Forced regen is not written to shared query cache. Reads take latest result (`take: 1`); ordinary regeneration does not automatically rewrite materialized claims. `rematerializeClaimSetAction` explicitly creates a fresh active claim set from the latest AI result, supersedes the old active set, preserves old claims/votes, resets votes/status, and logs `CLAIM_SET_REMATERIALIZED`.
- **UI is honest.** `components/thread/claim-list.tsx` warns regeneration does not update materialized claims; shows “needs correction/review” when disputed/contested claims exist; offers authorized rematerialization when a newer AI result exists; shows claim-set history and word-level comparison.
- **Propagation is narrow.** Claim votes update status (`modules/claims/status.ts`) and best-effort reconcile knowledge page. Knowledge reconciliation blocks/demotes on disputed/contested claims; it does not rewrite claims from newer evidence.

### Observed risks

- **Stale/divergent truth:** regenerated synthesis can improve while materialized claims remain stale; explicit rematerialization can create a fresh claim-set version but is not automatic.
- **Partial auditability:** old→new claim-set linkage, supersession state, claim history/diff, `CLAIM_SET_REMATERIALIZED`, and promotion diagnostic claim-set history shipped; no formal `CorrectionEvent`, mandatory reason/diff metadata, or complete actor/reason transition log.
- **LLM evidence compliance:** evidence/citations can be incomplete; creation rejects when no claimable evidence exists.
- **Denormalized source snapshots:** claim source fields are not canonical source records.

### Research (external patterns)

- **W3C PROV model:** PROV represents provenance through Entities, Activities, and Agents, with relations such as derivation, generation, use, attribution, and association. PROV-O is the OWL ontology; PROV-DM/PROV-CONSTRAINTS define the model/constraints. For corrections, provenance models commonly represent a revised entity as derived from a prior entity (revision/supersession), rather than mutating history in place. Sources: [PROV-O](https://www.w3.org/TR/prov-o/), [PROV-DM](https://www.w3.org/TR/prov-dm/), [PROV Primer](https://www.w3.org/TR/prov-primer/).
- **Corrections/retractions as events:** audit systems benefit from first-class correction/retraction events with their own provenance, enabling downstream invalidation and traceability. Source: [Provenance-Native Audit Infrastructure for LLM-Maintained Wiki Knowledge Systems](https://media.sciltp.com/articles/2608004851/2608004851.pdf).
- **Multi-step traceability:** final-output checking is insufficient; provenance and error localization are needed. Source: [Microsoft Research VeriTrail](https://www.microsoft.com/en-us/research/blog/veritrail-detecting-hallucination-and-tracing-provenance-in-multi-step-ai-workflows/).
- **Versioned evidence:** mutable links are insufficient for historical tracing; retain version IDs, retrieved passages/hashes, and transformation metadata where auditability matters. Source: [Tracing an Agent Answer Back to a Source Version](https://dnotitia.com/blog/tracing-agent-answer-back-to-source-version).
- **Correction workflow separation:** distinguish AI answer record from authoritative/corrected source; verify by re-asking and recording outcome. Source: [Ones.com](https://ones.com/blog/how-to-track-and-verify-source-document-corrections-for-conflicting-ai-knowledge-answers).

### Decision options

| Option                                         | Description                                                                                                                                                 | Pros                                           | Cons / risks                                                                              | Schema       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------ |
| **A. Correction event + claim-set versioning** | Add immutable correction event and claim-set versions; link old->new result/claims; store actor, reason, diff summary, status. Old claims remain auditable. | Auditable, rollback-friendly, supports review. | Most complexity; migration/backfill/UI needed.                                            | Yes          |
| **B. Superseded marker, no rewrite**           | Mark materialized claim set as superseded when newer regeneration exists; link to session/result; require explicit re-materialization.                      | Low risk, honest, no destructive overwrite.    | Stale claims remain until action; UX needs clarity.                                       | Small/medium |
| **C. Manual re-materialize flow**              | Authorized user creates new claim set/version from regenerated evidence with diff/review.                                                                   | Human control, preserves history.              | Operational burden; may lag.                                                              | Yes          |
| **D. Auto-rewrite claims**                     | Regeneration overwrites claims in place.                                                                                                                    | Fast convergence.                              | **High risk:** destroys audit trail, can overwrite community verification, hard rollback. | Maybe        |

### Proposed schema sketch (PROPOSAL ONLY — not a migration)

```prisma
// PROPOSAL ONLY - do not apply without product/schema decision.
enum ClaimSetStatus {
  ACTIVE
  SUPERSEDED
  NEEDS_REVIEW
  ARCHIVED
}

model ClaimSet {
  id              String         @id @default(cuid())
  threadId        String
  messageId       String
  sourceSessionId String?
  sourceResultId  String?
  status          ClaimSetStatus @default(ACTIVE)
  version         Int            @default(1)
  supersededById  String?
  createdById     String?
  createdAt       DateTime       @default(now())
  // claims Claim[]
}

model CorrectionEvent {
  id               String   @id @default(cuid())
  threadId         String
  claimSetId       String?
  fromResultId     String?
  toResultId       String?
  actorUserId      String?
  actorType        String   // user | system | ai_regen
  reason           String?
  diffSummary      String?
  createdAt        DateTime @default(now())
}
```

**Design constraints if adopted:**

- Never overwrite historical claim rows in place; create new version or mark superseded.
- Store actor type/id, reason, timestamp, and source/result IDs.
- Expose “current / superseded / needs review” in UI with links to evidence.
- Keep re-materialization permissioned (owner/moderator/admin - product decision).

### Recommendation

- **Reject D** as default. Prefer **B** as low-risk first step, **A/C** when ready for schema-backed lineage.
- Add explicit state: `ACTIVE | SUPERSEDED | NEEDS_REVIEW` before any propagation.

## 2. Promotion / credibility convergence

### Current codebase state

- **Promotion gate** (`lib/services/knowledge-promotion.ts`): PUBLIC, not deleted, not outdated, `verifiedAt != null`, `resolutionScore > 85`, non-blank trimmed `aiSummary`, no blocking `DISPUTED/CONTESTED` claims on non-deleted messages.
- **Demotion is now soft (decided 2026-12-01):** ineligible knowledge pages transition to `DEMOTED` with timestamp/reason; public/sitemap/embedding reads filter `ACTIVE`. History is preserved.
- **Reconciliation:** targeted `reconcileKnowledgePageForThread` on relevant changes; cron global promote/demote. Best-effort error handling.
- **Read guard:** `getPublicKnowledgeBySlug` rechecks the full gate at read time via `knowledgeEligibleThreadWhere` (PUBLIC/live/not outdated/verified/`resolutionScore > 85`/no blocking claims) and requires current trimmed `aiSummary === synthesizedContent`. This is defense-in-depth in addition to lifecycle + reconcile/cron.
- **Credibility signals:** AI resolution score is AI-estimated; confidence decays by provenance age (`modules/threads/confidence-decay.ts`, 30d grace, 90d half-life, min 0.05). Human verification is separate. Claim status from vote net/total. Topic credibility is heuristic, request-cached, explicitly not user expertise.
- **Diagnostic hook + UI added:** `getKnowledgePromotionDiagnostic(threadId)` returns eligibility/reasons/signals; admin-only `getKnowledgePromotionDiagnosticAction` powers shipped `KnowledgePromotionDiagnostic`, rendered on thread pages for admins; claim-set history included.

### Observed risks

- **Policy encoded as constants.** Thresholds/heuristics have product impact without explicit policy owner/change log.
- **Audit detail on demotion.** Rows/history are preserved; `demotedAt` and `demotedReason` are set on `DEMOTED`, and reactivation clears them. Actor-level reason history and reappearance audit trails are not separately tracked.
- **Brigading sensitivity.** One contested claim can block promotion.
- **Eligibility drift.** Similar but not identical predicates in promotion vs public read.

### Research patterns

- **Soft-delete/demotion auditability:** content lifecycle systems benefit from explicit state transitions (active/demoted/archived), reason codes, actor, and timestamps over destructive deletes when auditability matters.
- **Signal separation:** provenance, quality, safety, and human review should be labeled distinctly; collapsing them into one score hides tradeoffs.
- **Defense-in-depth:** read guards should be equal or stricter than promotion criteria for public exposure; differences must be intentional and documented.

### Decision options

| Option                               | Description                                                                                       | Pros                              | Cons / risks                          | Schema   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------- | -------- |
| **A. Policy registry + diagnostics** | Centralize thresholds, signal meanings, owners; expose admin “why not promoted” using diagnostic. | Low risk, high clarity.           | No behavior change.                   | No/Small |
| **B. Soft-demote knowledge pages**   | Add lifecycle state, demotion reason, timestamps, last eligibility snapshot.                      | Auditability, restore, analytics. | Migration/read/write/sitemap updates. | Yes      |
| **C. Weighted blocking**             | Require N contested claims or weighted trust/safety signal before blocking.                       | Less brigading sensitivity.       | Can weaken safety; gaming risk.       | Maybe    |
| **D. Provenance-first labels**       | Keep gate; improve UI labels (human verified, AI-estimated, claim-contested, stale provenance).   | Honest, low risk.                 | No eligibility change.                | No       |

### Proposed soft-demote sketch (PROPOSAL ONLY)

```prisma
// PROPOSAL ONLY
enum KnowledgePageStatus {
  ACTIVE
  DEMOTED
  ARCHIVED
}

model KnowledgePage {
  // existing fields...
  status         KnowledgePageStatus @default(ACTIVE)
  demotedAt      DateTime?
  demotedReason  String?
  lastEligibleAt DateTime?
}
```

**If adopted:** sitemap/public read should serve only `ACTIVE`; cron/reconcile should set status/reason instead of deleting; admin should see reason history.

### Recommendation

- Start with **A + D** now. Do **B** before threshold experiments. Treat C as policy experiment only after abuse simulation.

## 3. Report / moderation policy

### Current codebase state

- **Creation:** auth, rate limit `report` 5/15m, dedup `(messageId, reporterId)`, thread read access required, no self-report, creates PENDING report, logs activity, notifies moderators/admins.
- **Auto-mod:** no longer creates a `Report` row or system user. Blocked attempts are log-only (`modules/messages/moderation-processor.ts`: action/reason/threadId/authorId logged, nothing persisted — a `Report` needs a persisted message and blocked content must never persist). Degraded-REVIEW attempts that fail open past regex are likewise warn-logged, not reported.
- **Suppression:** distinct pending (human/community) reporters, null reporterId excluded; `>=1` noindex, `>=2` soft-hide; applied to `/q`, `/k`, sitemap. The `system@sastram.com` exclusion list is retained for any legacy/system reports but is no longer fed by auto-mod; thresholds/noindex logic unchanged.
- **Policy hook:** `SUPPRESSION_EXCLUDED_REPORTER_EMAILS` currently `['system@sastram.com']`; not runtime-admin-configurable; changing it requires code review, `docs/ABUSE-SIMULATION`, actual evidence, and owner approval.
- **My Reports:** reporter-owned, limited status/timestamps/excerpt; templated `reporterOutcomeCategory` + appeal state when applicable; no moderator identity/private note/raw moderator action/PII. Neutral status labels; separate outcome badge.
- **Resolution:** `resolveReport` is canonical; note required for non-dismiss; firstResponseAt set on first response; message removal/bans/user notifications as applicable; optional generic reporter notification. Dead status-only bypass removed.
- **Roles:** report review MODERATOR+ADMIN; admin dashboard pages ADMIN-only; rules/config/admin health/SLA ADMIN-only.

### Observed risks

- **Brigading/suppression tradeoff.** Low thresholds favor rapid harm reduction but can suppress legitimate content.
- **Auto-mod weighting ambiguity.** Auto-mod attempts create no reports (log-only), so weighting is moot for new attempts; the retained system-email exclusion covers only legacy rows. Reconsider only with actual abuse-simulation evidence and owner approval.
- **Transparency vs privacy/gaming.** Reporter gets generic status; good privacy, limited feedback.
- **Report-decision appeal.** One rate-limited reporter appeal/reopen request exists for resolved/dismissed reports; moderator/admin reviews; approved appeal reopens to PENDING; no guaranteed reversal. Separate ban appeal also exists.
- **Escalation incomplete.** `Report.escalatedAt` exists, no app path observed; separate child-safety escalation wording is not proof of an approved legal/ops playbook.

### Research (trust & safety / transparency patterns)

- **Reporter acknowledgment and closure:** good reporting UX acknowledges receipt, sets expectations, and provides outcome updates where safe. Avoid promising timelines or outcomes. Sources: [ActivityPub T&S reporting UX issue](https://github.com/swicg/activitypub-trust-and-safety/issues/71), [LillyTech reporter notification](https://lillytechsystems.com/ai-content-moderation/user-reporting/reporter-notification.html).
- **Transparency reporting:** periodic aggregate reporting can improve accountability (counts, categories, actions, appeals/outcomes), but should avoid exposing personal data or enabling gaming. Sources: [Santa Clara Principles / transparency reporting discussions](https://www.lawfaremedia.org/article/toward-greater-content-moderation-transparency-reporting), [Mandatory Transparency Reporting Regulation paper](https://papers.ssrn.com/sol3/Delivery.cfm?abstractid=5227491).
- **Appeals/oversight:** separate enforcement from appeal review where possible; document criteria and preserve audit trail. Appeal channels should be accessible but abuse-resistant.
- **Safety-by-default:** for high-risk content, temporary restriction can be appropriate, but thresholds should be reviewed for false positives/brigading.

### Decision options

| Option                                   | Description                                                                                   | Pros                                          | Cons / risks                                 | Schema |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------- | ------ |
| **A. Keep unified resolution invariant** | All report status changes go through canonical service.                                       | Audit/SLA consistency.                        | Less ad-hoc.                                 | No     |
| **B. Auto-mod as signal**                | Exclude system/auto-mod emails from distinct-reporter suppression count or weight separately. | Clear semantics; less accidental suppression. | May delay response to severe auto-mod flags. | No     |
| **C. Tiered suppression**                | Category/severity/trust-aware thresholds.                                                     | Better precision.                             | Complex; false negatives dangerous.          | Maybe  |
| **D. Reporter resolution templates**     | Templated reason classes visible to reporter (no moderator identity/freeform note).           | Better transparency.                          | Gaming/info leakage.                         | Maybe  |
| **E. Moderator workspace scope**         | Give MODERATOR scoped report UI or align capabilities to ADMIN-only UI.                       | Operational clarity.                          | Product/permission decision.                 | No     |

### Recommendation

- Keep **A**. **B decided (2026-12-01, updated 2026-12-15):** the system reporter (`system@sastram.com`) is excluded from distinct-reporter suppression counting via `SUPPRESSION_EXCLUDED_REPORTER_EMAILS`, and auto-mod attempts are now log-only with no `Report`/system user at all; human/community reports drive thresholds. Revisit with severity weighting/abuse simulation.
- Before C/D, run abuse simulation (brigading, self-report loops, malicious mass reports, auto-mod false positives).
- For reporter transparency, prefer templated outcome categories over freeform moderator notes.

## 4. Formal legal / abuse-ops maturity

### Current codebase state

- Draft/not-legal-advice policy pages: Terms, Privacy, Cookies, DMCA, AI Use.
- `SECURITY.md` covers vulnerabilities; now excludes abuse/content/privacy/copyright reports.
- In-app reports, My Reports, ban appeals, admin moderation exist. DMCA page includes no-guarantee, emergency boundary, sensitive-data caution.
- No private auditable abuse case workflow; public GitHub issue routing is unsuitable for sensitive reports.

### Research (public, high-level; not legal advice)

- **DMCA 512 safe harbor (general):** U.S. Copyright Office describes Section 512 safe harbor conditions and notice/counter-notice process. Service providers generally need designated agent registration, repeat infringer policy, and expeditious response processes; specific notice/counter-notice elements are statutory. Sources: [U.S. Copyright Office DMCA](https://www.copyright.gov/dmca/), [Section 512 resources](https://www.copyright.gov/512/).
- **Notice/counter-notice basics (general):** valid notices/counter-notices require specific elements; providers should have clear processes and avoid making legal determinations beyond process requirements. Counsel must confirm applicability and jurisdiction. Sources: [Copyright Alliance DMCA overview](https://copyrightalliance.org/education/copyright-law-explained/the-digital-millennium-copyright-act-dmca/), [LegalClarity 512 overview](https://legalclarity.org/dmca-512-safe-harbor-and-takedown-procedure).
- **Trust & safety ops:** private intake, case IDs, audit trail, role-based access, data minimization, escalation runbooks, and periodic tabletop exercises are standard operational controls.
- **Transparency boundary:** do not promise removal/action/timeframes publicly; internal SLOs can exist as operational targets.

### Gaps

- No counsel-reviewed legal text/ownership.
- No private DMCA/abuse intake and case management.
- No retention/deletion/DSAR/counter-notice runbook approved by legal/privacy owner.
- No emergency escalation playbook beyond generic “contact local authorities”.

### Decision options

| Option                            | Description                                                                                                                   | Pros                            | Cons / risks                                    | Owner              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------- | ------------------ |
| **A. Counsel + policy ownership** | Legal review of Terms/Privacy/DMCA/AI Use; define jurisdiction, controller/contact, retention, DSAR, takedown/counter-notice. | Real compliance posture.        | Time/cost; requires owner.                      | Legal/Product      |
| **B. Private abuse intake**       | Private form/email/ticketing with case IDs, sensitive-data handling, role-based access.                                       | Safer for reporters; auditable. | Ops burden.                                     | Ops/Engineering    |
| **C. Internal runbook/SLOs**      | Internal-only targets, severity matrix, escalation, tabletop drills.                                                          | Operational readiness.          | Must not become public promise.                 | Ops/Trust & Safety |
| **D. Public transparency report** | Periodic aggregate metrics.                                                                                                   | Accountability.                 | Privacy/gaming risk; needs careful aggregation. | Product/Legal/Ops  |

### Proposed DMCA/abuse case intake checklist (PROPOSAL - ops template, not legal advice)

- [ ] Private intake channel (not public GitHub issues for sensitive reports).
- [ ] Case ID, received timestamp, channel, reporter contact, affected URLs/content IDs.
- [ ] Category: copyright/DMCA, abuse, privacy, safety, other.
- [ ] Triage severity and emergency escalation (if immediate danger, direct to local emergency services).
- [ ] Evidence preservation (minimal necessary; access-controlled).
- [ ] Action log: reviewer, decision, timestamp, rationale, user/content action.
- [ ] Reporter/appellant notification template (no guarantees, no sensitive internal details).
- [ ] Retention/deletion schedule approved by legal/privacy owner.
- [ ] Counsel-reviewed DMCA notice/counter-notice workflow before external claims.

### Recommendation

- Treat as a **program**, not copy changes. Engineering can build private intake/case audit hooks; legal/ops must own policy and commitments.

## Suggested decision order

1. **Auto-mod suppression weighting** - explicit policy decision; code hook already exists.
2. **Correction lineage model** - choose B or A; never D by default.
3. **Promotion lifecycle/auditability** - add diagnostics UI/admin reason visibility; evaluate soft-demote.
4. **Report transparency/moderator scope** - templated reporter outcomes and moderator workspace scope.
5. **Legal/abuse ops program** - counsel review + private intake + runbook.

## Research sources

- W3C PROV-O: https://www.w3.org/TR/prov-o/
- W3C PROV-DM: https://www.w3.org/TR/prov-dm/
- W3C PROV Primer: https://www.w3.org/TR/prov-primer/
- Microsoft Research VeriTrail: https://www.microsoft.com/en-us/research/blog/veritrail-detecting-hallucination-and-tracing-provenance-in-multi-step-ai-workflows/
- Provenance-Native Audit Infrastructure (claim-level provenance/retraction): https://media.sciltp.com/articles/2608004851/2608004851.pdf
- Versioned tracing: https://dnotitia.com/blog/tracing-agent-answer-back-to-source-version
- U.S. Copyright Office DMCA: https://www.copyright.gov/dmca/
- U.S. Copyright Office Section 512 resources: https://www.copyright.gov/512/
- Copyright Alliance DMCA overview: https://copyrightalliance.org/education/copyright-law-explained/the-digital-millennium-copyright-act-dmca/
- Transparency/moderation reporting discussion: https://www.lawfaremedia.org/article/toward-greater-content-moderation-transparency-reporting
- Reporting UX / reporter notification patterns: https://github.com/swicg/activitypub-trust-and-safety/issues/71

_External sources are informational and may change; verify before making policy/legal decisions._
