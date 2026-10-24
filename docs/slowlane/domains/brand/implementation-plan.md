# Brand implementation plan

Status: planning complete after independent PRD and specification PASS; implementation not started or authorized by this file.

Author `/root/sol_planner`, dispatched model `gpt-6.1-sol`, reasoning `medium`. This plan follows the Sol-authored [PRD](prd.md), independent [PRD review](prd-review.md) by `/root/final_prd_review`, Sol-authored [technical specification](tech-spec.md), and independent [specification review](tech-spec-review.md) by `/root/spec_review`. Both reviewers were dispatched `gpt-6.1-sol` medium, independently of the author. These are dispatch provenance statements, not runtime attestations. No material findings remain undisposed.

## Execution boundaries

Only after coordinator GO, use `gpt-6-luna` with high reasoning for implementation; this is the available routing corresponding to the user's GPT-6 Luna high request. Then use a separate `gpt-6.1-sol` medium code reviewer, fix confirmed findings and verify again as warranted. Never silently substitute another model. Only one implementation writer may modify this checkout at a time. Coordinator controls branch creation/switching and integration; this author made no branch changes.

Brand owns `apps/web/src/modules/brand/`, `apps/web/src/app/api/brand/` and this documentation directory. Shared UI `components/fastlane/{brand.tsx,data.ts,app.tsx}`, shared composition/configuration, schema discovery and Drizzle journal changes require explicit coordinator assignments. Intelligence owns competitor logic despite Brand navigation. Creative owns media bytes, upload/probe/private previews and deletion. Import Identity contracts rather than duplicating Clerk or membership logic.

## Serial work packages

| Order | Work and exit evidence |
|---|---|
| 1. Settle prerequisites | Re-read current program, reviewed docs, AGENTS and installed Next.js guidance. Resolve BR-ID-1/2 and applicable BR-ROOT-1; record actual exports/roles/IDs/transaction/migration conventions. Resolve BR-DB-1 with a verified non-production database before SQL execution. Coordinator explicitly accepts staged core/media delivery and sends GO. If a prerequisite is missing, report it and prepare no production workaround. |
| 2. Domain core and persistence | Implement allowlisted knowledge/provenance, rule normalization/caps, promotion timezone semantics, text pronunciation fingerprint, mode/service state and active/archive products. Build repositories and transactional aggregate revision/idempotency boundary. Prepare reserved migration 0003 only, with workspace/profile/product integrity constraints and indexes, then coordinate serialized journal integration. Prove rollback, stale edits, concurrent caps, same-key replay and two-workspace constraints on isolated Postgres. |
| 3. Core HTTP and context | Implement thin authenticated routes with strict shared envelopes, bounded validation and no-store. Every operation reauthorizes actor/workspace, including receipt replay. Provide consistent-version context with provenance, effective promotion and selected-mode knowledge, using agreed snapshot DTO. Add unavailable responses for media/extraction until gates below are satisfied. Verify role and workspace tampering across every implemented endpoint. |
| 4. Core UI integration | In explicitly assigned frontend seams, replace only Brand localStorage/fixtures with server state. Wire field modals, rules, offer, text pronunciation, website editing, service restore and product text/archive. Acknowledge committed saves before closing; preserve drafts on errors/conflicts. Reset on workspace switch and discard old responses. Replace fabricated brand/logo/phonetic claims with saved facts/empty states. Preserve competitor owner seam and visual design. |
| 5. Core review checkpoint | Independent Sol medium code review, fixes and meaningful isolated DB/API/UI checks. Record core criteria passed and deferred portions as blocked. Do not report full-domain completion. Media/extraction controls remain truthfully unavailable. |
| 6. Creative integration | After BR-CR-1 and its limits/readiness/revocation transaction contract are settled, wire real upload/probe/ready associations, pronunciation audio, product photo submission, private previews, classification, detach and ordering/main fallback. Add race/revocation checks and measured demo validation. Coordinate Creative-owned cleanup; never delete bytes through Brand. Verify pending/failed upload draft retention and foreign-asset denial. |
| 7. Extraction integration | After BR-EXT-1, wire hardened public-only bounded fetch/extraction and real durable job runner. Test leased/fenced retries, revocation, truthful unavailable/failure, sourced suggestions, selective application, stale-profile/website rejection and terminal-state replay. Any paid provider behavior needs agreed Billing boundary. Do not enable unsafe fallback fetching or unawaited background work. |
| 8. Full verification and handoff | Independent Sol medium review of final integrated code, resolve confirmed findings, run the affected checks and UI verification. Coordinator performs serialized whole-program integration. Produce B1–B10 evidence and disclose every unverified provider/media/setup item. No production migration, publishing, purchase or ad-spend verification. |

Steps 6 and 7 may remain blocked after core while their owning domains/contracts are finalized; keep their work serialized with all other implementation. A later implementation session must re-read actual contracts and current source rather than assuming this plan created APIs.

## Acceptance evidence matrix

| PRD criterion | Required checks / stage |
|---|---|
| B1 | Every existing profile field Save/Cancel, empty fixtures absent, cross-session/reload persistence, validation and retained error draft; core. |
| B2 | Normalized duplicate behavior, ordered rules, remove, concurrent ten-per-kind cap; core. |
| B3 | Exact offer wording, clear, expired/default exclusion, inclusive date boundaries including configured timezone/UTC fallback; core. |
| B4 | Saved name/text, exact-version confirmation and edit conflict; core text. Real upload, audio replacement/detach/revocation invalidation and text-only fallback; Creative stage. |
| B5 | Persisted URL and explicit unavailable state; core. Safe real extraction, progress/failure/retry, sourced selected suggestions, stale acceptance and no fabricated results; extraction stage. |
| B6 | Products/service mode and description restored after reload, inactive knowledge preserved and correct context selection; core. |
| B7 | Text creation, 24-product race cap, price retained as display text, archive exclusion and immutable prior snapshot; core. Atomic ready-photo links and failed/pending upload retention/removal choices; Creative stage. |
| B8 | Product-scoped image order, available main selection/fallback and missing image; Creative stage. |
| B9 | Real private previews/upload persistence/detach; measured 100 MiB/30-second MP4/MOV demo limits; final general media limits and visible errors; Creative stage. |
| B10 | Manual usage correction, no invented classifier success, pending/failed/unavailable and foreign media denial; Creative stage. |
| Cross-cutting | For every read/write/job/reference: two workspaces, nonmember/read-only roles, revoked access, safe errors, stale edits, retry/idempotency and workspace-switch late responses. Context snapshot consistency and unavailable bytes semantics. |

Use real isolated Postgres for transactions and FK/concurrency behavior, focused application tests for invariants, API tests for access/validation and UI tests for persistence/drafts/switches. Fakes can verify adapter behavior but never constitute real-provider evidence. Run repository-required checks after implementation; do not invent pass reports now. Broaden tests only for uncovered risk or new failures.

## Contract and environment ledger

| Request | Owner / present state |
|---|---|
| BR-ID-1 | Identity: actor/membership/roles, CSRF/error/cache/frontend contracts; not verified finalized here. |
| BR-ID-2 | Identity: actual DB/ID types, timezone and migration 0003 schema/journal integration; not verified finalized here. |
| BR-ROOT-1 | Coordinator with Intelligence/Planning/Creative: shared frontend ownership, competitor seam, snapshot DTO; assignment/agreement required before affected edits. |
| BR-CR-1 | Creative: usable asset lifecycle, measured policy, preview, race-safe association/revocation and cleanup; not verified available here. |
| BR-EXT-1 | Coordinator / assigned extraction owner: hardened adapter, durable runner/configuration and cost boundary; no configured provider verified. |
| BR-DB-1 | Coordinator / implementation runner: no isolated cloud DB verified in this session. Root's local test DB is unavailable to cloud workers. Never use the existing production Neon database as fallback. |

This planning handoff contains no implemented code, executed migration, live provider result or browser verification. Coordinator will persist/integrate these domain docs against published program base `a069c554f3eecd5d91abe82acc383a6b6220aed5`; inspected source was unchanged from `bc2f4426d7b55172766a30c00f1feadcfa938357` as reported in the independent reviews.
