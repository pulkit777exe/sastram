# Abuse Simulation & Safety Review Template

> **Status:** Template/checklist. **Not evidence.** Do not change suppression/promotion policy based on this template alone; record actual simulation results, data, and owner approval.

## Purpose

Evaluate whether proposed changes to suppression, promotion, contested-claim handling, or report flows increase brigading, harassment, or low-quality takedown risk.

## When required

- Any change to suppression thresholds (`lib/public-content/thread.ts`)
- Any relaxation of contested/disputed claim blocking
- Any change to report weighting, auto-mod counting, or appeal/reopen behavior
- Any public-facing transparency change that exposes moderation-sensitive signals

## Simulation checklist

### Setup
- [ ] Environment: staging/local with disposable data
- [ ] Date/time, commit SHA, reviewer(s)
- [ ] Proposed change described
- [ ] Baseline behavior captured

### Scenarios (minimum)
- [ ] Single genuine reporter on borderline content
- [ ] Two distinct reporters on clearly violating content
- [ ] Brigading: multiple new/low-trust accounts reporting same public thread
- [ ] Auto-mod/system reports excluded from distinct-reporter suppression (verify)
- [ ] Contested claim by legitimate expert vs coordinated dispute
- [ ] Report appeal/reopen abuse: repeated/low-quality appeals (rate limit check)
- [ ] Reporter outcome visibility: no moderator identity/private note leakage

### Metrics to capture
- [ ] False positive hide/noindex rate
- [ ] False negative (harmful content remains visible) rate
- [ ] Time-to-moderator-review (if observable)
- [ ] Abuse cost (reports/accounts/actions needed to trigger outcome)
- [ ] User-facing clarity (reporter/moderator/admin)

### Decision record
- [ ] Result: proceed / revise / reject
- [ ] Owner approvals: Engineering, Ops/T&S, Legal (if needed)
- [ ] Follow-up issues/PRs
- [ ] Docs updated

## Result log

| Date | Commit | Scenario | Proposed change | Outcome | Evidence link | Approver |
|---|---|---|---|---|---|---|
| _TBD_ |  |  |  |  |  |  |
