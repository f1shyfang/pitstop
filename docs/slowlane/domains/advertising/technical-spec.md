# Paid Advertising technical specification

Status: authored for independent GPT-6.1 Sol medium review; not implementation authorization.
Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Basis: approved PRD `12bbf4c7b4e77070582a15c7876e41092f50f714`; gate record `PRD-review.md` committed at `88da74e49ae53315b15560a439c190f034de313e`. Prior Luna PRD is historical input only; this specification is newly Sol-authored. Program binding correction read at blob `9319c17382e5841f6e9fdd0fed10f8421b20394e`.

## Repository fit and implementation gates

Source inspection at `bc2f4426d7b55172766a30c00f1feadcfa938357` shows Next.js 16 App Router, Clerk, Drizzle/PostgreSQL via postgres.js, Zod and Vitest. Existing Users module has domain/application/infrastructure/presentation layers and composition root. Follow those layers within `src/modules/advertising/`; API adapters live under `src/app/api/advertising/`. No copied authentication or second DB client.

Read the installed Next 16 documentation required by `apps/web/AGENTS.md` before coding routes/server code; this document adds no implementation. Import final Identity actor/workspace/capability, database/transaction, errors and request contracts. Names below describe requirements, not invented imports. Freeze exact import paths/signatures with root before implementation.

Root must publish Identity, Planning, Creative, Billing, provider/secret storage, worker invocation and shared frontend assignments. Advertising owns migration 0008 and its module/API/docs; root owns shared schema registration/Drizzle metadata and UI unless assigned. No implementation before reviewed plan + GO. No live spend in tests.

## Domain interfaces

Application commands accept trusted authenticated context plus validated input, never actor IDs supplied in JSON. Every service and worker uses the same access policy. Required capabilities: advertising.read, advertising.manage (accounts/drafts), advertising.launch; Identity decides role mapping. An actor's membership/capability is checked freshly for each command, confirmation and dispatch boundary. Cross-workspace/not-owned entity lookups return the same not-found response as absent entities; distinguish insufficient capability only after resolving membership without leaking entity existence.

Planning exposes workspace-aware lookup of a stable campaign reference and relevant execution constraints/revision. Creative exposes approved immutable asset version, readiness/approval revision, media metadata and provider-compatible secure retrieval. Billing exposes launch eligibility and policy/version or an explicit decision that ads do not require an entitlement. Pending/unavailable mandatory checks block dispatch. Store only owner references/version evidence; no duplicate planning campaigns, creative bytes, balances or secrets.

A server-only provider registry returns configured capabilities or unavailable with a safe reason. Provider contracts require authenticated account discovery/ownership verification, metadata/timezone/currency limits, objective/targeting/asset validation, deterministic launch-step request and idempotency support, remote lookup/reconciliation, and normalized delivery status. Each adapter documents its real guarantees and which effects can occur. No generic default-success adapter; production has an unavailable adapter until configured. Meta in settings does not enable Meta dispatch.

## Persistence and tenant constraints

All primary IDs are server-generated UUIDs. All advertising tables have non-null workspace_id and UTC created_at; mutable rows also updated_at. Define UNIQUE(workspace_id,id) on each parent; indexes begin with workspace_id for list/detail access. Identity workspaces and actor references use final canonical key types, not assumed UUID types. All listed relationships use ON DELETE RESTRICT except expiring transient OAuth state cleanup. No hard deletion of submitted entities or operations; archive local unsent drafts only.

| Table | Main columns and invariants |
|---|---|
| advertising_connections | id, workspace_id, provider, provider_connection_subject, secret_ref (opaque secure-vault reference only), state, connection_revision bigint, last_verified_at, revoked_at, safe_error. UNIQUE(provider, provider_connection_subject) initially prevents silent cross-workspace reassignment. |
| advertising_accounts | id, workspace_id, connection_id, provider, external_account_id, name, currency, minor_unit_exponent, provider_timezone, limits/capabilities metadata + verified_at, account_revision, state. FK(workspace_id,connection_id) → connection. UNIQUE(provider,external_account_id) enforces initial no cross-workspace sharing; repeated connection cannot move ownership. |
| advertising_campaigns | id, workspace_id, account_id, planning_reference/version nullable, name, objective nullable, lifecycle, revision bigint default 1, budget_mode nullable, amount_minor bigint nullable, currency nullable, starts_at/ends_at nullable, display_timezone, accepted_operation_id nullable, archived_at. FK(workspace_id,account_id) → account. UNIQUE(workspace_id,account_id,id). |
| advertising_ad_sets | id, workspace_id, account_id, campaign_id, name, bounded audience/placement JSON, optional starts_at/ends_at. FK(workspace_id,account_id,campaign_id) → campaign UNIQUE tuple. UNIQUE(workspace_id,account_id,campaign_id,id). No budget columns. |
| advertising_ads | id, workspace_id, account_id, campaign_id, ad_set_id, name, creative_reference + immutable version nullable, bounded copy, destination_url nullable. FK(workspace_id,account_id,campaign_id,ad_set_id) → ad_set UNIQUE tuple. No direct reparent endpoint. |
| advertising_reviews | id, workspace_id, campaign_id, actor_id, campaign_revision, canonical_snapshot JSON, snapshot_hash, dependency_versions JSON, expires_at, consumed_at nullable, invalidated_at nullable. FK(workspace_id,campaign_id) → campaign. Snapshot immutable. |
| advertising_operations | id, workspace_id, campaign_id, review_id, actor_id, request_key, request_hash, snapshot/hash, state, account/connection revision, attempt/fence bigint, lease_owner nullable, lease_expires_at nullable, dispatch_started_at nullable, outcome/error, accepted_at nullable, next_reconcile_at nullable, updated_at. Workspace-composite FKs to campaign/review; UNIQUE(workspace_id,actor_id,request_key), UNIQUE(workspace_id,review_id). |
| advertising_operation_steps | id, workspace_id, operation_id, ordinal, kind, stable_provider_key, request_hash, state (prepared/dispatching/confirmed/rejected/unknown), provider IDs and safe response evidence, dispatch_at, fence. FK(workspace_id,operation_id) → operation; UNIQUE(workspace_id,operation_id,ordinal). |
| advertising_remote_objects | id, workspace_id, account_id, operation_id, local_kind/id, provider, external_id, parent_external_id, delivery_status, status_observed_at. Composite workspace FKs to account/operation; UNIQUE(provider,account_id,local_kind,external_id). Never overwrite another operation's mapping. |
| advertising_oauth_states | id, workspace_id, actor_id, state_hash unique, PKCE_verifier_secret_ref, provider, redirect_key (allowlist key), expires_at, consumed_at; state/PKCE plaintext never returned in API/logs. |
| advertising_audit_events | id, workspace_id, actor/operation/campaign reference as applicable, event_type, revision/fence, safe metadata, created_at; append-only. |

Add UNIQUE(workspace_id,campaign_id,id) on reviews and use it from operation so a review from another campaign cannot attach. Likewise accepted_operation FK includes workspace_id,campaign_id,operation_id to prevent wrong campaign assignment; add the corresponding unique operation tuple. Circular nullable accepted-operation FK may be added after table creation in migration.

Database CHECKs: revision/fence positive; amount_minor null or between 1 and 999999999999 inclusive; budget_mode only daily/lifetime; draft budget fields either all null or all non-null; end > start whenever both provided; lifecycle and operation state enums/checks; array/JSON shape bounded at application boundary. Drafts may omit required launch fields; DB checks still reject malformed present values. Max amount is an input/storage ceiling in minor units, not permission to spend that amount. Provider min/max must narrow it. No ad-set budget, currency conversion or float representation.

Account currency/exponent is provider-verified (allow exponent 0–4); absent verification blocks launch. Currency registry/provider disagreement blocks launch. Account change is allowed only on an unsent draft: lock campaign, clear incompatible account-specific targeting/constraints and require user review, preserve and revalidate creative refs, increment revision. Since children carry account_id in composite FKs, perform same-transaction cascade via explicit guarded updates with deferrable constraints or delete/recreate local children with new IDs; choose the simpler delete/recreate policy initially and require explicit confirmation in the editor before destructive draft-field replacement. No silent reparenting.

Planning/creative IDs become typed owner references once contracts exist. Prefer composite FKs if their durable tables expose compatible keys; otherwise mandatory owner-service validation on every relevant command and dispatch with version evidence. This choice must be settled with root before migration generation. No unconstrained reference is treated as launch-ready.

## Validation and API contract

URLs below are proposed under /api/advertising; shared frontend names remain unassigned. Use final Identity workspace resolution; any workspace path/header is a selector checked against membership. Reject unknown JSON keys, body over 256 KiB, and unsupported content types. Names 1–120 chars; objective identifier 1–80; ad copy <=10000; destination HTTPS URL <=2048 with no credentials; no server fetch of arbitrary destination URL. Max 100 ad sets/campaign, 100 ads/ad set and 500 ads/campaign, checked while locking parent so parallel adds cannot exceed limits. Targeting/placement JSON <=32 KiB each, schema-validated by adapter for launch. Pagination limit 1–100, default 25, opaque cursor tied to workspace/filter. Validate UUIDs/types before lookup.

Money is accepted as a decimal string in account currency, parsed exactly to minor units; reject scientific notation, signed values, NaN, infinity, extra precision, zero and above global ceiling. API persistence/response uses decimal-string amount_minor to avoid JS safe-integer assumptions. Provider budget minimum/maximum and mode support must be verified at review and dispatch. Initial launch requires both dates, start > server now and end > start, max duration 366 days, timezone a valid IANA identifier consistent with provider schedule semantics. Optional ad-set interval fits campaign interval; no unbounded daily launch. Display daily amount and interval without asserting a total cap.

| Method/path | Behavior |
|---|---|
| GET /capabilities | Safe configured/unavailable provider capabilities, never credentials. |
| GET /accounts | Workspace-visible account/connection metadata + health/staleness. |
| POST /connections/:provider/start | manage capability; OAuth initiation with server state/PKCE; no arbitrary redirect URL. |
| GET /connections/:provider/callback | Clerk-authenticated callback, actor/workspace-bound single-use state; complete verified connection or safe error. |
| POST /accounts/select | manage; opaque discovered-account selection, verify connection/workspace/provider permission, persist association. |
| POST /connections/:id/disconnect | manage; revoke local access, increment connection revision and invalidate reviews; explicit remote-spend warning. |
| GET/POST /campaigns | List or create local paid draft; optional validated Planning reference. |
| GET/PATCH /campaigns/:id | Read or update draft only, If-Match revision required; GET includes hierarchy and safe operation summary. |
| POST /campaigns/:id/ad-sets; PATCH/DELETE /campaigns/:id/ad-sets/:sid | Draft-only children; campaign If-Match required. |
| POST /campaigns/:id/ad-sets/:sid/ads; PATCH/DELETE .../ads/:aid | Same guarded hierarchy/draft revision rules. |
| POST /campaigns/:id/reviews | launch capability, If-Match; run server preflight and return immutable exact snapshot/review ID/expiry/issues. No provider mutation. |
| POST /campaigns/:id/launch | launch capability; review_id + snapshot_hash + request_key; consume valid review and durably enqueue one operation. 202 with operation ID; never provider success inferred from 202. |
| GET /operations/:id | Read safe progress, remote IDs/status evidence, last observed/next action; no sensitive payloads. |
| POST /operations/:id/reconcile | launch capability; request lookup/reconciliation only, rate-limited to once/30 sec; never blind provider creation. |

Draft archive via PATCH archived=true only while unsent, no cascade of history. No endpoint to reset accepted/reconciling campaign, replay an accepted launch, mutate a submitted snapshot, or manually mark success. No duplicate-as-new command this increment.

Responses follow final Identity envelope. Required semantic errors/statuses: unauthenticated 401; forbidden 403; not_found 404; invalid_input 422 + bounded field issues; revision_conflict/stale_review/already_submitted/idempotency_conflict 409; expired_review 409; provider_unavailable/dependency_unavailable 503 + safe retry information; capability/entitlement/provider requirements 422. Request IDs correlate logs. These are proposed semantics to map into the common envelope rather than a second error format. Sensitive provider exceptions are sanitized. Distinguish safe-to-retry read failures from uncertain mutations.

## OAuth and secret lifecycle

Use cryptographically random >=256-bit state, store its hash with initiating actor/workspace/provider and allowlisted redirect key, expiry 10 minutes, and secure PKCE reference. Secure same-site callback/session handling follows Identity/Clerk and provider requirements; POST routes use the shared CSRF/origin policy.

Atomically consume state once after validating authenticated actor, current workspace manage permission, provider and expiry. Never trust callback workspace/account parameters. Exchange authorization outside DB transaction, with a durable callback-progress record or consumed state failure status; a crash requires restarting connection rather than replaying the code. Verify provider subject/account permissions; discovered selections are short-lived opaque server-side records bound to connection/workspace/actor, not arbitrary external account strings. Recheck permission at account attachment.

Store tokens only in root-approved secret storage, reference via opaque secret_ref. Do not add plaintext/encrypted-token columns or invent encryption keys. Refresh/rotate under connection synchronization so concurrent refreshes cannot overwrite newer references; increment connection revision on credential lifecycle changes. Callback/reconnect cannot move a globally associated account across workspaces. Disconnect first revokes local dispatch ability durably, then attempts provider token revoke outside transaction when supported; a failed remote revoke remains visible. Local disconnect does not pause/delete provider ads. Do not return authorization codes, state, vault refs or tokens to logs/clients.

## Revisions, snapshots and launch state machine

Every campaign/child mutation locks campaign row, validates expected revision and draft lifecycle, performs changes, increments campaign.revision, invalidates unused reviews, and audits in one transaction. All mutations share this parent lock, so review construction cannot see a mixed hierarchy. Child updates join through the complete workspace/account/campaign parent chain.

Review reads a consistent hierarchy under campaign lock; performs owner-service/provider read-only preflight outside the lock, then reacquires lock and verifies revision/account/connection/dependency versions unchanged before storing canonical snapshot/hash. Canonicalization uses fixed schema version, stable sorted ID order and exact string money/timestamps; includes all launch-affecting fields and immutable reference versions. No secrets. Review expires after 10 minutes and belongs to its initiating actor. Avoid opaque external preflight while holding DB transaction open. If prerequisites cannot provide a stable version, a fresh authoritative check is required at dispatch; changed/unknown prerequisite blocks it.

Campaign lifecycle:
- draft: editable and reviewable; incomplete fields allowed.
- submitting: one queued/running operation; frozen.
- reconciliation_required: potentially sent/partial outcome; frozen and blocked.
- accepted: provider acceptance confirmed for the complete requested hierarchy; permanently unavailable to review/launch in this increment.
- rejected: definitive provider rejection with verified no remote side effect; may return to draft only through an explicit edit that increments revision and requires new review.
- archived: only unsent draft, not launchable.

A provider-rejected ad after campaign creation means partial remote effects, hence reconciliation_required rather than safe rejected. Accepted is independent of remote delivery state; later remote rejection/paused/delivery failure does not reopen local launch.

Confirmation transaction locks campaign → review → account/connection in consistent order; validates actor membership/capabilities freshly, draft lifecycle, request key, review owner/hash/expiry/not consumed, exact revision and dependency/account/connection evidence. Atomically consumes review, creates immutable operation/snapshot and audit event, sets campaign submitting. An operation per review unique constraint and campaign lock ensure racing reviews cannot launch twice. Repeated same request_key + same request_hash returns the existing operation; differing body gives 409. Search/replay key after authorization before evaluating new launch state; preserve records/keys permanently with operation history, not a short cache. If response is lost before client learns ID, same key recovers it.

Already accepted campaign: review returns 409 already_submitted; any new launch key returns the same semantic conflict without a provider call. Replaying the original successful key returns its existing operation only. Future duplication would explicitly allocate an unrelated new draft ID, clear all remote IDs/reviews/operation keys, revalidate references and require new confirmation; unsupported now. An unresolved operation similarly blocks a second launch.

## Durable execution, concurrency and recovery

Use a persistent worker invoked only through root's authorized scheduler/queue contract, not detached request promises or a secretless public worker endpoint. Until invocation is assigned, accepted local confirmation may report execution unavailable before consuming review; do not accumulate fake running operations. Queue storage is the operation table, with transactional claim and SKIP LOCKED support through Identity DB access.

1. Claim queued operation in a short transaction: lock operation/campaign/account, verify expected state; increment monotonically increasing fence and set server worker owner + 60-second lease. Only the matching fence/owner can heartbeat or persist normal results. Heartbeat every 15 sec while safe; provider HTTP timeout <=20 sec.
2. Load immutable snapshot, recheck initiating actor's current membership/launch permission, current account/connection health/revision, Billing and Creative/Planning prerequisites, provider configuration, amount limits and future schedule outside transaction. A change yields stale-review/dependency failure before dispatch and returns draft with review invalidated only when no provider step could have run.
3. Immediately before each external mutation, reacquire required locks, compare revision/state/fence/lease and prerequisite evidence, perform fresh local authorization/connection check, reserve deterministic step with stable provider idempotency key and state dispatching, and commit. This commit is the dispatch authorization boundary. It occurs before HTTP. Do not hold a DB transaction or row lock during external I/O.
4. Execute that exact persisted request once; never rebuild it from mutable draft. Provider key derives from operation+step, so retry/reconciliation can identify it. Save normalized response/remote mappings/audit in a short fenced transaction. Accept only after every required step is provider-confirmed; unknown delivery remains unknown.
5. If definitively not sent (e.g. pre-dispatch validation) terminate safely. Once dispatching is committed, a crash, timeout, lost lease or unknown provider error means possibly sent, even if no HTTP evidence is recorded. Set/recover to reconciliation_required; never let a new worker repeat creation on lease expiry.
6. Recovery can claim queued work that has no dispatching/sent step. For any expired dispatching/running operation, claim reconciliation-only ownership with new fence. A stale worker cannot update current outcome due to fence checks; if it later receives a provider response, append safe late-response evidence keyed to old fence for reconciliation, never dispatch another step or overwrite newer state.
7. Reconcile via provider-supported lookup/stable idempotency identity and known remote IDs, not guessed names. Read-only lookup may retry with bounded exponential backoff (30 sec to 30 min, max 10 automated attempts). Verify provider/account/request fingerprint before associating results. Missing/unavailable lookup never proves absence. Partial confirmed hierarchy remains blocked; no automatic creation of remaining children, destructive cleanup or rollback.
8. Reconciliation may mark accepted only if the full intended hierarchy is authoritatively confirmed; mark rejected/retryable only if provider guarantees no effect across every possibly sent step. Otherwise manual resolution required, no new launch. A manual operator workflow is not included; retain evidence and instruct provider-console/support review, without exposing a reset button.

A fencing token controls local writes, not an external provider that lacks fencing. Therefore no lease takeover may redispatch a possibly sent request. Even a provider with idempotency requires verified retention/guarantees before any same-key retry is implemented; initial adapter policy is lookup and reconcile. Authorization/disconnect after the dispatch boundary cannot recall an already authorized request; display that truthful possibility and forbid remaining steps. Revocation before that boundary blocks the next dispatch. Do not claim atomicity across membership changes and external I/O.

## UI integration and unavailable behavior

Request root assignment for settings.tsx, strategy.tsx, app.tsx/routing and shared helpers before edits. Proposed UI components may live under advertising module but are not complete until reachable in assigned shell:
- Settings ad-account replaces See plans-only placeholder with capabilities, verified accounts, connect/reconnect/disconnect, remote-spend warning and paid-campaign list link.
- Paid list/create/detail provides durable draft edits, revisions, hierarchy and field issues; unavailable provider still allows local drafts with honest launch block.
- Planning handoff carries a stable verified planning ID; no auto-launch or fictional paid TikTok checkbox.
- Review displays exact snapshot and expiry; edits invalidate it. Confirm is explicit, once per snapshot; pending disables duplicate affordances and survives reload.
- Detail shows durable acceptance vs delivery vs uncertainty; accepted/uncertain campaigns have no launch-again action; reconciliation refresh never creates provider entities.
- Root/Performance replaces Home's static None/no ads claim with actual sourced spend or unknown; no Advertising totals.

No browser-supplied workspace/role/state or disabled control is trusted. UI handles 401/403/404/409/422/503, stale revision refresh, empty/loading/configuration-required states. Do not replace current visual design or invent provider account fixtures.

## Verification and migration evidence

Use existing Vitest for application/presentation tests. Use explicit test-only recording adapters with dispatch disabled outside test environment; never select them in production configuration. Meaningful PostgreSQL integration tests must verify actual composite FKs, transaction locking and uniqueness, not an in-memory approximation.

Required suites:
1. All route/service authorization including revoked actor after review/queue; wrong workspace, wrong account/parent, foreign review/operation/reference and inaccessible asset; callback actor/workspace mismatch, expiry/replay, account ownership and duplicate association.
2. Money exact parsing/exponent/zero/negative/overflow/currency/min/max, campaign-only mode, count limits under concurrent inserts, timezone/start/end and daily end requirement.
3. Whole hierarchy revision serialization, stale If-Match, owner asset readiness/version change, expired/replayed/other-actor review, concurrent edits/preflight and confirmation; no dispatch on stale dependencies.
4. Concurrent confirm with same/different keys, unique review use, lost response recovery; accepted campaign review/new-key launch rejects and original-key replay returns original operation; later remote delivery rejection never reopens it.
5. Worker claims/lease/fence races, stale worker late response, crash before/after step reservation/HTTP/result persistence, disconnect/revocation before versus after dispatch boundary; prove no transaction held across adapter I/O.
6. Provider definitive no-effect rejection, partial hierarchy, timeout/lost response, unavailable lookup, authoritative acceptance, remote-ID collision and stale metadata. Show no blind retry or second operation, and durable manual-resolution block.
7. UI integration: settings/planning entry → saved reloadable draft → review → safe test result, accepted and uncertain block states, missing config, field errors, permission restriction, disconnect warning. Browser/network evidence must name test adapter; no live launch.
8. Isolated DB migration up from current root-integrated journal, constraints/indexes, populated fixture preservation and query plans for workspace list/operation claim. Use root migration rollback convention or a verified restore; never test against production.

Migration file `0008_*.sql` and domain schema only after root's integration slot. Root serializes journal/snapshot/config changes. No psql/PostgreSQL/Docker is currently on the inspected cloud PATH and no isolated cloud database is configured; DB tests and migration execution are blocked until provided. Root's isolated Mac database is not cloud access. Existing environment secrets/production DB remain untouched.

Evidence report must distinguish unit, PostgreSQL and browser checks actually run; provider integration blocked criteria; configured real adapter vs unavailable boundary; and final ownership/contract versions. Current document records design decisions only: no tests or migrations executed and no external connection/launch attempted.

## Open contract checklist before plan/GO

- Identity final paths, membership/capability query semantics, transaction/locking support, shared envelope/CSRF/request context and migration key types.
- Planning/Creative versioned lookup/readiness and reference storage contract.
- Billing explicit launch-gating decision and unavailable behavior.
- Provider support/credentials, approved secret references and OAuth endpoints, actual idempotency/reconciliation/account limits and timezone semantics.
- Root worker invocation authorization/availability and shared UI assignment.
- Verified isolated DB and serialized 0008 integration slot.

Do not silently weaken these gates. Next action is independent Sol medium technical review; only after approval author implementation plan.
