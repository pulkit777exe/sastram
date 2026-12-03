# Legal/Ops Intake & Case Workflow Scaffold

> **Status:** Engineering scaffold/template. **Not legal advice, not a compliance program, not a public commitment.** Counsel review required before adopting as policy or external process.

## Ownership (user-confirmed 2026-12-02)

| Role | Owner | Status |
|---|---|---|
| Legal | TBD (external counsel) | Required before DMCA/counter-notice/retention/DSAR/public commitments |
| Ops / Trust & Safety | TBD (named human operator) | Required before internal SLOs and case handling commitments |
| Engineering | Project owner | Can scaffold tooling/docs; cannot provide legal sign-off |

## Intake channels

| Channel | Status | Notes |
|---|---|---|
| Dedicated abuse email/form (external) | **A now** - decision made | Set up external mailbox/form; link from app/docs/policy pages. No PII in public issue tracker. |
| In-app private abuse/DMCA form + admin case queue | **B later** | Requires schema/product/auth/privacy review; build after A is operational. |

## Case categories

- Abuse/harassment/safety
- Copyright/DMCA takedown
- Counter-notice (counsel-reviewed process only)
- Privacy/DSAR
- Security vulnerability (separate from abuse; see SECURITY.md)
- Child safety / urgent harm (escalate per emergency policy; no SLA guarantee)

## Minimum case record (if/when built)

- Case ID, category, intake channel, received timestamp
- Reporter contact (private), affected content/user IDs
- Allegation summary, evidence attachments/links
- Triage owner, status, internal notes (private)
- Action taken, legal hold/retention flags
- Resolution, communication log, audit trail

## Non-goals / constraints

- No public SLA/response-time guarantees before counsel/ops approval (Decision 4A).
- No DMCA/counter-notice automation or guarantees before counsel review (Decision 4A).
- No moderator identity/private note exposure to reporters.
- No sensitive PII in GitHub issues/logs.
- Retention/DSAR workflow requires legal/privacy review.

## Implementation checklist (later, B)

- [ ] Counsel review of categories, notices, retention, DSAR, counter-notice
- [ ] Private intake form with auth/rate limit/spam controls
- [ ] Admin case queue with RBAC/audit log
- [ ] Data retention/deletion workflow
- [ ] Runbook for emergency escalation
- [ ] Public policy page updates only after counsel approval
