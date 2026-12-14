# Ubiquitous Language

Terms marked **planned** describe agreed product language that is not in the
schema or code yet. Do not treat a planned term as shipped behavior.

## Core entities

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Thread** | A discussion topic — the central unit of conversation. Created by a user. Has *Messages*, *Tags*, zero or more *Polls* (legacy thread-level or message-level), a *Resolution Score*, and *Thread DNA*. May be forked from another *Thread*. | Section |
| **Message** | A single post within a *Thread*. Can be threaded (reply to another *Message* via `parentId`), pinned, edited, or soft-deleted (via `deletedAt`). | Comment, post, reply |
| **User** | An authentication identity with a profile. Has a role (USER, MODERATOR, ADMIN), a status (ACTIVE, SUSPENDED, BANNED). | Account, member |
| **Tag** | A label assigned to a *Thread*. Has a name, slug, and color. Stored as `ThreadTag` in DB. | Label, category |

## Membership & access

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Member** | A *User*'s participation in a *Thread*. There is no membership table — access is derived from thread `visibility`, `createdBy`, and accepted `ThreadInvitation` rows. | Membership, SectionMember |
| **Invitation** | An invitation for a *User* to join a private/restricted *Thread*. Stored as `ThreadInvitation` in DB. | ThreadInvitation |
| **Ban** | A restriction preventing a *User* from participating in a specific *Thread*, or site-wide when `threadId` is null. Stored as `UserBan` in DB, with optional expiry. | UserBan |

## Content analysis

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Thread DNA** | An AI-generated classification of a *Thread*: question type, expertise level, topics, and estimated read time. | ThreadDna |
| **Resolution Score** | A stored numeric value (0–100) on `Thread.resolutionScore` indicating how resolved the discussion appeared when the AI last scored it (AI-estimated signal). It is a snapshot, not a live value: time does not rewrite the stored score. Trust in the score is expressed separately as *Confidence Decay* and optional human *Verification*. | Score, resolution, resolutionScore |
| **Confidence Decay** | A derived, time-based confidence in a *Resolution Score* — it is not a mutation of the stored score (AI-estimated effective confidence). It is computed from `verifiedAt` (human verification) when present, otherwise `lastVerifiedAt` (the last AI scoring run). The daily cron and staleness sweep use the decayed confidence to decide when a *Thread* needs re-scoring; the UI shows it as effective confidence. | Aging, decay, effective score |
| **Thread Summary** | An AI-generated plain-text summary of a *Thread*'s discussion. | AiSummary |
| **Stale Content** | A flagged state (`isOutdated`) indicating a *Thread* may contain outdated information. | Outdated |

## Verification & knowledge

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Verification** | A human (thread creator or MODERATOR/ADMIN) confirming that the AI-produced *Resolution Score* and synthesis are trustworthy. Stamps `Thread.verifiedAt`/`verifiedBy`, clears `isOutdated`, and raises the decay basis to the verification time. This is distinct from the Better Auth `Verification` table (OTP codes). | Verified Resolution, approval, sign-off |
| **Knowledge Page** | An auto-promoted, synthesized article for a **PUBLIC**, non-deleted, non-outdated, human-verified *Thread* above the resolution threshold (`Thread.resolutionScore > 85` and `verifiedAt != null`) with a real `aiSummary`. One-to-one with the *Thread* (`KnowledgePage.threadId` is unique) and versioned (`KnowledgePage.version`). Pages are demoted when their thread stops qualifying. | KnowledgePage, wiki, article |
| **Claim** | A single verifiable assertion extracted from an AI-search synthesis `evidence`, stored as a `Claim` row attached to a verification thread's initial `Message` (ordered by `position`, grouped by `ClaimSet`). Users can confirm or dispute claims; status is derived from vote counts (`OPEN`, `CONFIRMED`, `DISPUTED`, `CONTESTED`). Minimal correction/regeneration: ordinary regeneration does not automatically rewrite materialized claims; an authorized explicit rematerialization creates a fresh `ClaimSet` version with fresh votes/status while preserving old claims/votes. Disputed/contested claims show a derived “needs correction/review” signal and block promotion; no formal `CorrectionEvent` or mandatory reason/diff metadata is shipped. Topic-scoped credibility **is shipped**: derived, read-only per-tag credibility (`deriveTopicCredibility` in `modules/tags/repository.ts`) rendered on dashboard tag pages from visible thread/claim signals (heuristic, no schema, not user expertise). Public claims expose only safe source fields (internal Sastram sources are redacted). | Assertion, statement |
| **Fork** | A new *Thread* created from an existing *Thread* or external seed, linked by `Thread.forkedFromId` (self-FK) when parented in-app. Unified by `forkKind`: ASSUMPTION, CONTINUE, REMIX_AI, EXTERNAL. Only readable sources may be forked; visibility never widens implicitly. | Branch, copy, clone |
| **Fork Kind** | Intent of a fork: ASSUMPTION (changed premise), CONTINUE (revive/extend), REMIX_AI (edit sources/claims, explicit re-run later), EXTERNAL (user-provided URL seed). | Fork type, mode |
| **Carry-over** | Snapshot context copied at fork time: SUMMARY (AI summary), SELECTED_MESSAGES (bounded, access-checked), or NONE. Never live-synced and never copied into a wider visibility. | Fork context, seed snapshot |
| **External Fork Payload** | For EXTERNAL forks: user-provided title, short excerpt, source link, and attribution only (SSRF-safe). Full third-party content is never mirrored. | Imported seed, external source |
| **Supersede** | Fork-level proposal state (NONE/PROPOSED/ACCEPTED/DECLINED) where a fork may propose to supersede its parent. Parent OP or moderator/admin can decide; acceptance marks preferred continuation without merge/delete. | Preferred continuation proposal |
| **Lineage** | The ancestry/descendant chain formed via `Thread.forkedFromId` and fork metadata. One parent link per thread; trees are reconstructed by traversal (respecting viewer access). | Fork tree, ancestry, provenance |

## Thread relationships

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Thread Relation** | A stored similarity link between two *Threads* (`ThreadRelation.similarity`, 0.0–1.0 cosine). Used for the "Related threads" panel and graph. It does **not** currently store a relation kind (supersedes/references/duplicates); those are editorial concepts, not schema fields. | RelatedThreads, edge |
| **Thread Subscription** | A *User*'s (or email address's) digest subscription to a *Thread* at a frequency (DAILY/WEEKLY/MONTHLY/NEVER), delivered by the daily-digest cron. It is digest-driven email, not per-message notification triggers; in-app notifications are a separate mechanism. | Subscription, follow |
| **Bookmark** | A *User*'s saved reference to a *Thread* for later retrieval. | Saved, favorite |

## Moderation

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Moderation Rule** | A configurable regex pattern that filters prohibited content in *Messages* or *Thread* descriptions. | Filter, rule |
| **Report** | A *User*'s flagging of a *Message* or *Thread* for moderator review. Has a category and status. | Flag, complaint |
| **Appeal** | A *User*'s request to reverse a moderation action. Has a status (pending, approved, rejected). | Review request |
| **Appeal Vote** | A jury vote on an *Appeal* — 3 random MODERATORs, 2/3 majority decides. Stored as `AppealVote`. | Jury vote |

> **Role boundaries (moderation/report):** **My Reports** is reporter-owned (a user sees only their own reports). Report review queue, report context, and report resolution are **MODERATOR+ADMIN**. Moderation rules/config writes, admin health, and SLA surfaces are **ADMIN** only (rules `GET` is moderator-readable). Moderator UI exists: the admin reports, moderation-queue, and appeals pages gate via `assertCanModerate` (MODERATOR+ADMIN), while the admin dashboard home and tags pages gate via `assertAdmin` (ADMIN only).

## Knowledge & engagement

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **Collection** | A workspace of saved threads + searches (`Collection` + `CollectionItem`), exportable as Markdown with `[n]` footnotes. | Workspace, folder |
| **Bounty** | A reward attached to a *Thread* (`amount`, `isClaimed`). | Reward, prize |
| **Save Payload** | The validated shape for adding an item to a *Collection* (`threadId`/`sessionId`/`messageId`/`metadata`, one Zod schema). | Add schema, save body |
| **Metadata Kind** | The typed discriminant for collection item snapshots (`graph`/`canvas`/`summary`/`ai_synthesis`). | Metadata type |
| **Fact-Check Status** | A per-*Message* badge (`UNCHECKED` / `VERIFIED` / `DISPUTED`) shown as an AI-estimated signal, not an authoritative truth determination. | Fact check |
| **Poll Market** | A *Poll* with `isMarket` + `resolvedOptionIndex` — a resolvable prediction market. | Betting, market |

## Real-time & infrastructure

| Term | Definition | Aliases to avoid |
| ---- | ---------- | ---------------- |
| **AI Pipeline** | Background job queues (QStash) that process *Thread DNA*, *Resolution Score*, *Thread Summary*, conflict detection, daily digest, and AI inline suggestions. Jobs retry 1x by default (3x for `email`); a daily QStash publish cap (450) drops non-critical jobs past the limit, never `email`. | Job queue, worker |
| **Dashboard** | The user's personal landing page showing their *Threads*, recent activity, and relevant tags. | Home, feed |
| **Spend Cap** | Dollar-based daily limit ($5.00) for AI usage, enforced via Redis INCRBYFLOAT. | AI budget |
| **Daily Quota** | Per-user/day Redis quotas for AI inline, AI analysis, AI search, and image moderation. | Rate limit |

## Relationships

- A **Thread** has many **Messages**, **Tags** (via *ThreadTagRelation*), and zero or more **Polls** — message-level polls attach to a *Message* (`Poll.messageId` unique); thread-level polls are the legacy form (`messageId` null)
- A **Message** belongs to exactly one **Thread** and may have a `parentId` referencing another **Message** (reply tree)
- A **User** participates in many **Threads**; access is derived from thread visibility + invitations, not a join table
- A **Tag** is assigned to many **Threads** (via *ThreadTagRelation*)
- A **Thread** can relate to other **Threads** via **Thread Relations** (stored similarity, many-to-many)
- A **Thread** may be forked from one source **Thread** (`forkedFromId`); following those links forms its **Lineage**
- A **Thread** has at most one **Knowledge Page** (`threadId` unique), created only after **Verification**
- A **Resolution Score** belongs to exactly one **Thread**; its *Confidence Decay* is derived, not stored on the score
- A **Thread DNA** classification belongs to exactly one **Thread**

## Example dialogue

> **Dev:** "When a **User** creates a new **Thread**, how is access controlled?"
> **Domain expert:** "The thread has a `visibility` field. Public threads are readable by anyone. Private/restricted threads are accessible only by the creator, accepted invitees, or MODERATOR/ADMIN roles."

> **Dev:** "And when a **User** is BANNED from a **Thread**, how is that enforced?"
> **Domain expert:** "The `UserBan` record blocks their write operations. Thread access checks in `lib/thread-access.ts` verify bans before allowing posts."

> **Dev:** "What triggers **Confidence Decay** on a **Resolution Score**?"
> **Domain expert:** "Confidence ages from the resolution's provenance — `verifiedAt` when a human verified it, otherwise `lastVerifiedAt` when the **AI Pipeline** last scored it. The stored score itself never decays; the daily cron and the staleness sweep use the decayed confidence to decide when a thread needs re-scoring."

> **Dev:** "When does a **Thread** become a **Knowledge Page**?"
> **Domain expert:** "After **Verification** (`verifiedAt` set) and a **Resolution Score** above 85, the promotion cron creates the one-to-one **Knowledge Page** only if the thread is PUBLIC, not deleted, not outdated, and has a real AI summary. If any of those stop being true, the next promotion run soft-demotes the page (`status=DEMOTED` with `demotedAt`/`demotedReason`; the row and its history are preserved, not deleted)."

> **Dev:** "What is the difference between a **Fork** and a **Thread Relation**?"
> **Domain expert:** "A **Fork** is a new thread with a parent link (`forkedFromId`), so it has **Lineage**. A **Thread Relation** is only a stored similarity score between two existing threads — it does not imply copying, parentage, or a typed relationship."

## Flagged ambiguities

- **"Tag" vs "ThreadTag"** — The database model is `ThreadTag` but the domain concept is simply **Tag**. The "Thread" prefix is redundant since tags only apply to threads. Keep `ThreadTag` in the DB for disambiguation but refer to the concept as **Tag** in domain language.
- **"Member" vs "Membership"** — There is no membership table. Access is derived from thread visibility, creator, and invitations. The term **Member** is used loosely to describe a user's relationship to a thread, but it is not a database entity.
- **"Verification" overload** — Domain **Verification** means human confirmation of a resolution (`Thread.verifiedAt`/`verifiedBy`). The Better Auth `Verification` model stores OTP codes and is unrelated. Qualify the auth one as "OTP verification" in prose.
- **"Thread Relation" type** — Earlier docs claimed relation types (supersedes/references/duplicates), but `ThreadRelation` stores only `similarity`. Do not promise typed relations until the schema has a kind field.
- **"Knowledge Page" visibility** — Promotion and the knowledge route both require a PUBLIC, non-deleted, non-outdated, verified thread with a real AI summary. This is enforced in `lib/services/knowledge-promotion.ts` and `lib/public-content/thread.ts`.
- **"Claim"** — `Claim`, `ClaimVote`, and `ClaimSet` are persisted for the minimal trust loop. `AiSearchResult.evidence` remains the synthesis-time claim-source mapping; a structured verification thread materializes selected evidence as `Claim` rows on the initial message. Claim-set versioning, explicit rematerialization, history comparison, claim-driven promotion checks, and derived topic-scoped credibility (rendered on dashboard tag pages) shipped; ordinary regeneration does not automatically rewrite materialized claims. Future work includes formal correction-event metadata and score explanations.
