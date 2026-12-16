# Modules Directory

## Overview

Domain modules implementing business logic, organized by feature (one directory per module). Each module contains **flat files only — no subdirectories**. Dub-style layout: `actions.ts` (or `<verb>.ts` files for focused actions), `repository.ts` (DB access), `service.ts` (business logic), `types.ts`, `schemas.ts` (Zod), named after their concern. Test seams are single flat files (`store.ts`, `effects.ts`, `infra-effects.ts`, `side-effects.ts`) instead of `ports/`/`adapters/` nesting. Barrel `index.ts` files only where consumers import the package root.

## Module List

### Authentication

- `modules/auth/` - Session management, OAuth (`session.ts`)

### Core Features

- `modules/users/` - User CRUD, profiles, account actions (`actions.ts`, `account-actions.ts`)
- `modules/threads/` - Thread CRUD, slug routing, relations, confidence decay (flat: `list.ts` queries, `read.ts` SQL read models, `write.ts` mutations, `relations.ts` relation graph, `mutations.ts` domain ops, `service.ts` DTOs, `claim-set-service.ts` claim-vote/rematerialize domain — actions are thin wrappers)
- `modules/messages/` - Messages with tree threading (post, edit, delete, mentions, AI inline, moderation processor; `side-effects.ts` / `infra-effects.ts` seams)
- `modules/claims/` - Claim/ClaimVote/ClaimSet trust loop (`service.ts` builds claim rows from AI-search evidence, `status.ts` derives vote status, `actions.ts` voting/rematerialization)
- `modules/search/` - Full-text thread/message/user search (visibility- and privacy-filtered; `index.ts` barrel for app-layer consumers)
- `modules/ai-search/` - AI search: source registry (`source-registry.ts`, `adapters.ts`), reciprocal-rank fusion, cache, citations, query warming, LLM (`llm.ts` shim → `lib/ai/keyed-llm.ts`), synthesis, legacy search providers, boundary parse helpers (`schemas.ts`, Zod-parsed at read-back)
- `modules/ai-reply/` - @sai inline reply service

### Social Features

- `modules/reactions/` - Emoji reactions
- `modules/follows/` - User following
- `modules/bookmarks/` - Saved threads
- `modules/notifications/` - In-app notifications (`repository` + `dispatcher` single-port dispatch)
- `modules/read-receipts/` - Per-user thread read state
- `modules/invitations/` - Thread invitations (sole owner; `members/` folded in, `getThreadRole` lives here)

### Engagement

- `modules/polls/` - Embedded polls (incl. prediction markets `isMarket`)
- `modules/tags/` - Thread tags
- `modules/activity/` - Activity tracking (sole `UserActivity` writer; `audit/` folded in)
- `modules/feedback/` - User feedback submissions
- `modules/collections/` - Workspace collections (always enabled; `enabled.ts` only keeps a compatibility check; `index.ts` barrel for app-layer consumers)
- `modules/bounties/` - Thread bounties

### Communication

- `modules/newsletter/` - Email digests

### Moderation

- `modules/moderation/` - Moderation rules, policy, executors, dashboard
- `modules/appeals/` - Moderation appeals (3-jury votes)
- `modules/reports/` - Report management (actions + service for transactional logic; `stats.ts` pure stats/trust — unreachable `critical` bucket preserved verbatim)
- `modules/policy/` - Policy lookups

## Removed Modules

The following modules no longer exist (removed during refactor):

- `modules/ws/` - WebSocket layer (removed; replaced by SSE streaming)
- `modules/chat/` - Chat module (removed; functionality in `components/chat/` and `modules/messages/`)
- `modules/topics/` - Duplicate thread-creation path (removed; canonical flow is `CreateThreadDialog` → `createThreadAction`)
- `modules/members/` - Folded into `invitations/` (D9)
- `modules/audit/` - Folded into `activity/` (D9)
- `modules/reputation/` - Reputation system as a module (removed; the former `lib/services/reputation.ts` service was deleted as well — no reputation scoring remains)
- `modules/badges/` - Badge system (removed)

Note: there is no `modules/admin/` — admin UI lives in `components/admin/` + `app/(protected)/dashboard/admin/` backed by existing domain modules.

## Key Patterns

### Actions Pattern

```typescript
// modules/[feature]/actions.ts
'use server'
import { prisma } from '@/lib/infrastructure/prisma'
import { createServerAction } from '@/lib/utils/server-action'

export const actionName = createServerAction(...)
```

### Repository Pattern

```typescript
// modules/[feature]/repository.ts
export const findById = async (id: string) => prisma.xxx.findUnique(...)
```

### Types Pattern

```typescript
// modules/[feature]/types.ts
export type FeatureType = { ... }
```

### Action Envelope

All server actions return a standardized envelope (`ActionEnvelope<T>` in `lib/utils/server-action.ts`):

```typescript
{ ok: boolean, data: T | null, error: string | null, errorCode: ActionErrorCode | null, fieldErrors?: Record<string, string[]> }
```

`ok`/`data`/`error`/`errorCode` are **always present** (`data` is null on failure, `error`/`errorCode` are null on success); `fieldErrors` is present **only on Zod validation failure**. Use `actionSuccess(data)` and `actionFailure(errorCode, message)` from `lib/utils/server-action.ts` (the `lib/actions/result.ts` shim was removed; `toActionErrorCode` is likewise exported there — do not copy it locally). `fieldErrors` carries per-field validation messages (dotted Zod paths; `_root` for root errors) while the legacy top-level `error` string is preserved.

## Testing Notes

Unit tests use Vitest (Chai-compatible `expect` chains kept verbatim) and run with `bun run test`. Tests live in `test/`, including `test/bookmarks.action.test.mts` and API route tests.
