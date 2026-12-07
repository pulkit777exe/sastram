## Summary

<!-- One-line summary of the change. -->

## Scope

<!-- What changed and why. Keep this PR focused and single-purpose. -->

## Related issues

<!-- Closes #... or Relates to #... -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor
- [ ] Documentation
- [ ] Test
- [ ] CI / Chore

## Risk / rollout

<!-- What could break? Any rollback note or operator step? If low risk, say why. -->

## Checklist

- [ ] Scope is focused; no unrelated changes.
- [ ] Gates run (paste real output / note what ran). Minimum local convenience: `bun run verify:fast` (not CI-equivalent). Run broader gates as relevant (`bun run verify`, `bun run audit:gate`, `bun run check:prod`, `bun run test:e2e`); CI enforces additional checks.
- [ ] New/updated tests for behavior changes, or reason not needed.
- [ ] Migration/schema impact: **none** (or justified below; forward-only + idempotent; never edit applied migrations; follow `docs/MIGRATION-RUNBOOK.md`).
- [ ] Docs updated, or mismatch logged in `docs/DOC-MISMATCHES.md` (if behavior/docs diverge).
- [ ] Env vars documented in `.env.example` (if applicable).
- [ ] UI changes (if any): checked mobile layout, keyboard/a11y, and inline error states (not toast-only).
- [ ] No fake evidence, no fake passing claims, and no security/legal/compliance guarantees.

## Module conventions

<!-- If this change adds or modifies a module in `modules/`, confirm: -->
- [ ] Barrel export (`index.ts`) updated
- [ ] Types exported from `types.ts`
- [ ] Actions use `createServerAction` from `lib/utils/server-action.ts`
- [ ] No deep imports across modules (use `@/modules/<name>` barrel)

## Authorization

<!-- If this change touches thread data or API routes: -->
- [ ] Thread access checks present (`requireReadOrThrow` / `requireWriteOrThrow` from `lib/thread-access.ts`)
- [ ] Admin-only routes use `requireAdmin()` / `requireModerator()`
- [ ] No `as any` casts added
