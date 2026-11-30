# Decision Research: Correction, Promotion, Moderation, Legal/Ops

> **Status:** Research/options memo. **Not a product decision, not a legal opinion, not a commitment.**  
> **Date:** 2026-11-30  
> **Grounding:** current `main` codebase + read-only explore passes + targeted external research.

This document captures options and tradeoffs for the four residual decision areas in `ROADMAP.md` / `docs/DOC-MISMATCHES.md`. It is intended to support explicit decisions; it should not be treated as approval to change behavior, schema, or policy.

## 1. Correction lineage / propagation & synthesis claim-linkage

### Current codebase state

- **No correction model/lineage.** `prisma/schema.prisma` defines `Claim`, `ClaimVote`, `AiSearchSession`, `AiSearchResult`; there is no `MessageCorrection`, correction event, or claim-version model. `AiSearchResult` stores `synthesis` (text), `citations` (JSON), `evidence` (JSON), `sources` (JSON).
- **Claim linkage is snapshot-at-creation.** `modules/threads/actions.ts:createVerificationThreadAction` builds claims from `result.evidence + result.sources` via `modules/claims/service.ts:buildClaimRowsFromEvidence`, then creates a PUBLIC thread + initial message + claims in one transaction. Claims store denormalized source label/url/excerpt/confidence and start `OPEN`.
- **Regeneration is minimal, not propagating.** `/api/ai/forum-search` accepts `forceRefresh`; `modules/ai-search/service.ts` bypasses cache; `modules/ai-search/repository.ts:appendSearchResultToSession` appends a new result to the same owned session. Forced regen is not written to shared cache. Latest-result reads use `take: 1`.
- **UI is honest about the gap.** `components/thread/claim-list.tsx` shows “Some claims may need correction or review...” and states regenerating the source AI answer does not update materialized claims. `SynthesisCard` exposes regenerate when session/evidence exists.
- **Propagation today is narrow.** Claim votes update status (`modules/claims/status.ts`: total<2 OPEN; net>=2 CONFIRMED; net<=-2 DISPUTED; else CONTESTED) and best-effort reconcile knowledge page. Knowledge reconciliation demotes ineligible pages when blocking disputed/contested claims exist. It does not rewrite claims from newer evidence.

### Observed risks

- **Stale/divergent truth:** regenerated synthesis can improve while materialized claims remain stale.
- **No auditability:** users cannot see what changed, why, or which evidence superseded prior evidence.
- **Integrity risk:** vote updates were read-modify-write; a row-lock fix was applied in this pass (`modules/threads/actions.ts`, `FOR UPDATE` on `claims`) to prevent lost concurrent count/status updates. This fixes count integrity, not lineage.
- **LLM evidence compliance:** synthesis parsing can degrade when evidence/citations are malformed; claim creation rejects when no claimable evidence exists (good), but quality still depends on model output.
- **Denormalized source snapshots:** `Claim.sourceId/sourceUrl/sourceLabel` are not canonical FK-linked source records.

### External research patterns (informing, not prescriptive)

- **Claim-level provenance / audit trails:** provenance systems model entities, activities, agents, and derivation/supersession relationships (W3C PROV concepts). For AI answers, traceability is stronger when claims map to evidence IDs and transformation/run versions, not only answer-to-document links. Sources: [W3C PROV overview concepts](https://www.w3.org/TR/prov-overview/), [CloudNala - Data lineage for AI answers](https://cloudnala.co.za/insights/data-lineage-for-ai-answers), [kgbuilder.dev - auditable AI answers with provenance](https://kgbuilder.dev/guides/provenance-auditable-ai-answers).
- **Correction/retraction as first-class events:** retractions/corrections should be represented as events/nodes with their own provenance, not silent status flips. This supports downstream invalidation and audit. Source: [Provenance-Native Audit Infrastructure for LLM-Maintained Wiki Knowledge Systems](https://media.sciltp.com/articles/2608004851/2608004851.pdf).
- **Traceability for multi-step generation:** final-output checking is insufficient; provenance and error localization matter. Source: [Microsoft Research VeriTrail](https://www.microsoft.com/en-us/research/blog/veritrail-detecting-hallucination-and-tracing-provenance-in-multi-step-ai-workflows/).
- **Versioned source references:** mutable links are insufficient for historical tracing; retain version identifiers, retrieved passages/hashes, and transformation metadata where auditability is required. Source: [Tracing an Agent Answer Back to a Source Version](https://dnotitia.com/blog/tracing-agent-answer-back-to-source-version).
- **Correction workflow separation:** distinguish the AI answer record from the authoritative/corrected source or approved guidance; verify by re-asking and recording outcome. Source: [Ones.com - track and verify source-document corrections](https://ones.com/blog/how-to-track-and-verify-source-document-corrections-for-conflicting-ai-knowledge-answers).

### Options

| Option | Description | Pros | Cons / risks | Schema |
|---|---|---|---|---|
| **A. Correction event + claim-set versioning** | Add `CorrectionEvent`/`ClaimSetVersion` (names TBD) linking prior result/claims to new result/claims; store actor, reason, timestamp, diff summary, status. Keep old claims immutable; mark superseded. | Auditable; supports review; avoids silent overwrite. | More model/UI complexity; migration + backfill policy needed. | Yes |
| **B. Superseded marker, no rewrite** | When regenerating, mark existing materialized claim set as “superseded by newer AI result” with link to session/result; require explicit human/community re-materialization. | Low risk; honest; no destructive rewrite. | Stale claims remain visible until acted on; UX can be noisy. | Small/medium |
| **C. Manual re-materialize flow** | Allow authorized user to create a new claim set/version from regenerated evidence, with diff/review screen. | Human control; preserves old record. | Operational burden; can lag. | Yes |
| **D. Auto-rewrite claims** | Regeneration replaces claim text/source/status in place. | Fast convergence. | **High risk**: destroys audit trail, can overwrite community verification, hard to rollback. | Maybe |

### Recommendation for decision

- **Do not choose D** without lineage, permissions, and rollback design.
- Prefer **A or B** as first step. B can be implemented before A if schema appetite is low, but B still needs a clear product semantics decision.
- Any implementation should preserve: immutable historical evidence, explicit actor/reason, old->new linkage, and a read path that can explain “current” vs “superseded”.

## 2. Promotion / credibility convergence

### Current codebase state

- **Promotion gate** (`lib/services/knowledge-promotion.ts`): `visibility===PUBLIC`, not deleted, not outdated, `verifiedAt!=null`, `resolutionScore > KNOWLEDGE_PROMOTION_THRESHOLD` (85), non-empty `aiSummary`, and no blocking claims (`DISPUTED|CONTESTED`) on non-deleted messages.
- **Demotion is destructive.** Ineligible knowledge pages are `deleteMany`'d; no `publishedAt/demotedAt/status/reason` history.
- **Reconciliation is best-effort.** `reconcileKnowledgePageForThread` is targeted; cron promotes/demotes globally (`app/api/cron/promote-knowledge/route.ts`). Many callers swallow errors.
- **Read-time defense in depth.** `lib/public-content/thread.ts:getPublicKnowledgeBySlug` only serves knowledge where thread is PUBLIC/live/not outdated/verified and has no blocking claims. It does not recheck score>85 or aiSummary; it assumes page lifecycle + cron/reconcile. This is close but not identical to promotion eligibility.
- **Credibility signals are separate.** AI resolution score (`resolutionScore`) is AI-estimated; confidence decays over provenance age (`modules/threads/confidence-decay.ts`, 30d grace, 90d half-life, min 0.05). Human verification is separate (`verifiedAt/verifiedBy`). Claim statuses come from vote net/total. Topic credibility is derived heuristic (`modules/tags/repository.ts`) and explicitly not user expertise.
- **Public trust UI** labels AI-estimated values and includes claim-aware hints (`lib/utils/resolution-explanation.ts`, `/q`, `/k`).

### Observed risks

- **Policy encoded as constants.** 85 threshold, vote thresholds, decay constants, topic-credibility heuristics are product policy with code-only visibility.
- **History loss on demotion.** Hard to audit why page disappeared/reappeared; version increments only while row exists.
- **Brigading sensitivity.** One contested claim on any non-deleted message blocks promotion/knowledge eligibility.
- **Eligibility drift.** Promotion and read guards are similar but not identical; safe refactor should extract shared invariants without changing intentional differences.
- **Summary quality dependency.** No aiSummary means no knowledge page, even if otherwise eligible.

### Options

| Option | Description | Pros | Cons / risks | Schema |
|---|---|---|---|---|
| **A. Policy registry / explicit thresholds** | Centralize signal meanings, thresholds, owners, and change log; expose admin “why not promoted”. | Low behavior risk; governance clarity. | Requires discipline; no immediate UX capability. | No/Small |
| **B. Soft-demote knowledge pages** | Add lifecycle state (`ACTIVE/DEMOTED`), reason, timestamps, last eligible snapshot. | Auditability, restore, analytics. | Schema/migration; read/write/sitemap changes. | Yes |
| **C. Weighted blocking** | Require N contested claims, or weight by reporter/trust/evidence; or separate “warning” vs “block”. | Less noisy blocking. | Can weaken safety; gaming risk; harder to explain. | Maybe |
| **D. Provenance-first labels** | Keep conservative gate; improve labels: “human verified”, “AI-estimated”, “claim-contested”, “stale provenance”. | Honest UX; low risk. | Doesn’t change eligibility. | No |

### Recommendation for decision

- Start with **A + D** (policy clarity, no behavior change). Consider **B** before changing eligibility rules because history/audit will be needed to evaluate any policy experiment.
- Any threshold change should define: signal purpose, owner, rollback, metrics, and abuse scenario.

## 3. Report / moderation policy

### Current codebase state

- **Creation path:** `modules/reports/actions.ts:createReport` requires auth, `rateLimit` `report` 5/15m, dedup `(messageId, reporterId)`, thread read access, no self-report. Creates PENDING report, records activity, notifies moderators/admins, revalidates public paths.
- **Auto-mod path:** `modules/messages/moderation-processor.ts` creates PENDING `OTHER` report as `system@sastram.com` user when moderation action != ALLOW.
- **Suppression:** `lib/public-content/thread.ts` counts distinct pending reporters, excluding null reporterId. `>=1` noindex, `>=2` soft-hide. Applied to `/q`, `/k`, sitemap. Auto-mod system reporter has real ID and can count.
- **My Reports:** reporter-owned, limited fields/status legend; no moderator identity/resolution note/action/PII.
- **Resolution:** `resolveReport` (service) is the real path - action enum, note required for non-dismiss, suspend duration, firstResponseAt on first response, message removal/bans, user notifications for warn/suspend/ban, optional generic reporter notification, activity log, revalidation. **Dead bypass removed in this pass:** unused `updateReportStatusAction`/schema/type removed.
- **Role boundaries:** report review/context/resolution MODERATOR+ADMIN by action guard; admin dashboard pages ADMIN-only; moderation rules config/admin health/SLA ADMIN-only; My Reports reporter-owned. Ban appeals are separate jury flow.

### Observed risks

- **Brigading/suppression tradeoff.** Low thresholds favor safety/SEO hygiene but can suppress legitimate content.
- **Auto-mod weighting ambiguity.** System auto-mod reports count as distinct reporters by current implementation; policy intent should be explicit.
- **Transparency vs privacy/gaming.** Reporter gets generic status only; good for privacy, limited feedback.
- **Moderator UX scope mismatch.** Capability exists beyond admin-only UI in places; needs explicit product decision.
- **No report-decision appeal.** Ban appeal exists, report outcome appeal does not.
- **Escalation incomplete.** `Report.escalatedAt` exists in schema; no app path observed. Treat as deferred, not silently meaningful.

### Options

| Option | Description | Pros | Cons / risks |
|---|---|---|---|
| **A. Keep unified resolution invariant** | All status transitions go through service invariant; no status-only bypass. | Audit/SLA/notification consistency. | Less ad-hoc flexibility. |
| **B. Auto-mod as signal, not reporter** | Exclude system/auto-mod from distinct-reporter suppression count, or weight separately. | Reduces accidental suppression; clearer semantics. | May reduce rapid response to severe auto-mod flags; product/policy choice. |
| **C. Tiered suppression** | Category/severity/trust-aware thresholds; e.g. immediate hide only for high-severity categories with confidence. | Better precision. | Complex; false negatives dangerous. |
| **D. Reporter resolution templates** | Expose templated reason class (“policy violation”, “insufficient evidence”, “wrong venue”) without moderator identity/freeform note. | More transparency. | Information leakage/gaming; needs careful taxonomy. |
| **E. Moderator workspace** | Either give MODERATOR a scoped report UI or narrow capabilities to match ADMIN-only UI. | Operational clarity. | Scope/permission product decision. |

### Recommendation for decision

- Keep **A** as invariant (already improved by removing dead bypass).
- Make an explicit decision on **B** before threshold tuning.
- Treat **C/D/E** as policy+UX decisions with abuse simulations and privacy review.

## 4. Formal legal / abuse-ops maturity

### Current codebase state

- Public draft pages exist: Terms, Privacy, Cookies, DMCA, AI Use. They include draft/not-legal-advice notices.
- `SECURITY.md` has vulnerability disclosure scope/timeline and now excludes abuse/content/privacy/copyright requests.
- In-app report flow, My Reports, ban appeals, admin moderation/reporting exist. DMCA page routes to in-app reporting where available and GitHub issues; warns against sensitive personal data in public issues; includes emergency boundary and no-guarantee language.
- Docs state legal/abuse hardening is partial (`ROADMAP.md`, `docs/DOC-MISMATCHES.md`).

### Gaps

- **No formal legal sign-off/ownership.** Draft copy is not counsel-reviewed policy.
- **No private auditable abuse case workflow.** Public GitHub issues are unsuitable for sensitive DMCA/privacy/safety reports.
- **No defined internal SLO/runbook published as commitment.** Correct to avoid public guarantees, but internal targets and escalation paths should exist.
- **Regulatory/process unknowns.** Jurisdiction, controller/contact details, retention/deletion windows, DSAR process, notice/counter-notice workflow, child-safety/escalation playbooks need legal/ops ownership.

### Research-informed ops checklist (not legal advice)

- **Intake:** private channel for copyright/privacy/safety reports; public channel only for non-sensitive issues. Preserve case ID, timestamp, reporter channel, affected content, action taken.
- **Triage:** severity categories, emergency escalation path (law enforcement/local emergency services - platform is not emergency service), SLA targets as internal objectives only.
- **Takedown/counter-notice:** counsel-defined workflow; auditable notices; avoid overpromising timelines; separate security from abuse.
- **Data handling:** minimize sensitive data in tickets; access controls; retention/deletion schedule approved by legal/privacy owner.
- **Transparency:** publish what the system can/can’t promise; keep reporter/moderator privacy boundaries explicit.
- **Verification:** periodic tabletop exercises for abuse report, DMCA, account compromise, and wrongful suppression scenarios.

### Recommendation for decision

- Treat as a **program**: legal owner + ops owner + engineering owner. Engineering can add private intake/case audit hooks, but should not invent legal policy.

## Suggested decision order

1. **Report resolution invariant** - done for dead bypass; decide any remaining status-mutation paths.
2. **Auto-mod suppression weighting** - explicit policy decision, small code change once decided.
3. **Correction lineage model** - decide B vs A; avoid auto-rewrite.
4. **Knowledge promotion history/eligibility semantics** - A+D now, B if schema work accepted.
5. **Legal/abuse ops program** - parallel non-code process with counsel/ops ownership.

## Appendix: code references

- Correction/claims: `prisma/schema.prisma`, `modules/claims/{status,service,types}.ts`, `modules/threads/actions.ts`, `modules/ai-search/{synthesis,citations,repository,service}.ts`, `app/api/ai/forum-search/route.ts`, `components/thread/claim-list.tsx`, `components/ai-search/SynthesisCard.tsx`.
- Promotion/credibility: `lib/services/knowledge-promotion.ts`, `lib/public-content/thread.ts`, `lib/utils/resolution-explanation.ts`, `modules/threads/confidence-decay.ts`, `modules/tags/repository.ts`, `app/api/cron/promote-knowledge/route.ts`, `app/k/[slug]/page.tsx`, `app/q/[slug]/page.tsx`.
- Reports/moderation: `modules/reports/{actions,service,schemas}.ts`, `modules/messages/moderation-processor.ts`, `lib/public-content/thread.ts`, `lib/services/rate-limit.ts`, `components/admin/report-action-dialog.tsx`, `app/(protected)/dashboard/reports/page.tsx`.
- Legal/abuse: `app/(public)/{terms,privacy,cookies,dmca,ai-use}/page.tsx`, `SECURITY.md`, `app/banned/page.tsx`, `modules/appeals/*`, `docs/DOC-MISMATCHES.md`, `ROADMAP.md`.
