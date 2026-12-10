# Promotion Policy (Knowledge Pages)

> **Status:** Operational policy record. Not legal advice. Thresholds are product/engineering policy, not runtime-admin-configurable (Decision 2B, 2026-12-02).

## Ownership

| Area | Owner | Backup | Notes |
|---|---|---|---|
| Promotion threshold/constants | Project owner (Engineering) | TBD | Any change requires code review + doc update + changelog entry |
| Contest/brigading response policy | Ops/Trust & Safety owner (TBD) | Project owner | Requires abuse simulation/evidence before relaxing contested-claim blocking |
| Legal/compliance review | Legal owner (TBD, external counsel) | N/A | No legal guarantees; counsel review before public commitments |

## Current constants (code-owned)

Source: `lib/services/knowledge-promotion.ts`

- `KNOWLEDGE_PROMOTION_THRESHOLD = 85` (`resolutionScore > 85` required)
- Blocking claim statuses: `DISPUTED`, `CONTESTED` (any active/legacy-active blocking claim prevents promotion and demotes active knowledge)
- Requires: PUBLIC, not deleted, not outdated, human `verifiedAt`, non-blank trimmed `aiSummary`, no blocking claims
- Demotion: soft-demote to `KnowledgePageStatus.DEMOTED` with `demotedAt`/`demotedReason`; KnowledgePage rows/history are preserved, not deleted, when a thread becomes ineligible

## Change process

1. Propose change in issue/PR with rationale, risk, and rollback.
2. Run abuse simulation/checklist (`docs/ABUSE-SIMULATION.md`) if change affects contested claims, suppression, or promotion safety.
3. Get owner approval (Engineering + Ops/T&S; Legal if public policy/compliance affected).
4. Implement as code/config change in repo (not runtime admin setting).
5. Update this doc, `DECISION-RESEARCH.md`, `PROMOTION_SYSTEM.md`, and `ROADMAP.md`/`CHANGELOG.md` as appropriate.
6. Deploy with forward-only migration if schema needed; verify gates and smoke checks.

## Change log

| Date | Change | Decision | Owner | PR/Commit |
|---|---|---|---|---|
| 2026-12-01 | Soft-demote knowledge pages instead of delete | 2A soft-demote | Engineering | `6fe88f75` |
| 2026-12-02 | Confirmed thresholds code-owned, not runtime-admin-configurable; admin diagnostic UI | 2A,B,B | User-confirmed | `1ac72df9` |
