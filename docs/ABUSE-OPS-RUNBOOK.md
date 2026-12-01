# Abuse Ops Runbook (Template)

> **Status:** Operational template. **Not legal advice. Not a policy commitment.**  
> Requires review/ownership by Legal, Trust & Safety/Ops, and Engineering before use.

## Purpose

Provide a minimal, auditable process for handling abuse, copyright/DMCA, privacy, and safety reports. This template is designed to reduce ambiguity while avoiding public guarantees.

## Principles

- **No public guarantees:** do not promise removal, account action, or response timeframe.
- **Private by default for sensitive reports:** do not route sensitive personal data through public GitHub issues.
- **Least data necessary:** collect only information needed to triage and act.
- **Auditability:** record who did what, when, why, and what notification was sent.
- **Safety first:** if there is immediate danger, direct reporter to local emergency services/appropriate authorities. Platform is not an emergency service.

## Intake channels

| Channel | Use for | Not for | Notes |
|---|---|---|---|
| In-app report | Content/behavior reports on platform | Sensitive PII dumps, emergencies | Preferred when available |
| Private abuse contact (TBD) | Abuse, privacy, sensitive DMCA/copyright details | Vulnerability reports | Requires legal/ops-owned mailbox/form |
| Security channel (`SECURITY.md`) | Vulnerabilities only | Abuse/copyright/privacy | Keep scope strict |
| Public GitHub issues | Non-sensitive bugs/docs | Sensitive reports, private data | Warn users not to post sensitive data |

## Case record (minimum fields)

- Case ID
- Received at / channel / reporter contact (if provided)
- Category: abuse/harassment, copyright/DMCA, privacy, safety, spam, other
- Affected object: URL, thread/message ID, user ID, screenshot/ref
- Allegation summary
- Severity: low / medium / high / urgent
- Owner / assignee
- Status: new, triaged, waiting-on-reporter, actioned, closed, escalated
- Actions taken (timestamped)
- Reporter notification (timestamped, template used)
- Retention/deletion date (per approved policy)

## Severity guide (internal only)

- **Urgent:** immediate safety risk, child safety concern, credible threat, active exploit - escalate immediately per legal/ops playbook.
- **High:** credible copyright/legal claim, doxxing/private data exposure, targeted harassment.
- **Medium:** repeat abuse/spam, likely policy violation needing review.
- **Low:** ambiguous or low-impact report.

## Triage workflow

1. **Acknowledge receipt** (template, no guarantee/time promise).
2. **Validate scope:** is it abuse, security, privacy, DMCA, or out-of-scope?
3. **Preserve evidence:** minimum necessary; access-controlled.
4. **Assign owner and severity.**
5. **Take interim safety action if needed:** restrict visibility, rate-limit, suspend, escalate - per approved policy.
6. **Decide and record:** action, rationale, policy basis, actor, timestamp.
7. **Notify reporter/appellant** using approved template.
8. **Close or escalate:** include reason and follow-up date.

## DMCA/copyright (process template - legal review required)

> Do not treat this as legal advice. Counsel must confirm applicability, jurisdiction, and required notice/counter-notice handling.

- Confirm intake includes required notice elements per counsel-approved checklist.
- Log notice, affected material, claimant contact, and decision timeline.
- If removing/restricting, record basis and notification.
- If counter-notice process applies, follow counsel-approved workflow and deadlines.
- Maintain repeat-infringer handling per counsel-approved policy.

## Reporter communication templates (neutral)

- **Received:** "We received your report. It will be reviewed according to our policies. We cannot guarantee a specific outcome or response timeframe."
- **Action taken:** "Your report was reviewed and action was taken where appropriate."
- **No violation found:** "Your report was reviewed. Based on available information, we did not find a policy violation."
- **Need more info:** "We need more information to review your report. Please provide [specific details], avoiding sensitive personal information."

## Metrics (internal)

- Time to first human triage
- Time to decision
- Backlog by severity/category
- Repeat reporter/target patterns (abuse simulation)
- Appeal/reversal rate
- False-positive suppression incidents

## Ownership checklist

- [ ] Legal owner assigned
- [ ] Trust & Safety/Ops owner assigned
- [ ] Engineering owner assigned
- [ ] Private intake channel implemented
- [ ] Case storage/access controls approved
- [ ] Retention/deletion policy approved
- [ ] DMCA/counter-notice workflow counsel-reviewed
- [ ] Tabletop exercise scheduled
