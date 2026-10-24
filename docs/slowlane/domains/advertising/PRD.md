# Paid Advertising product requirements

Status: authored PRD, awaiting independent GPT-6.1 Sol medium review. No specification or implementation is authorized by this document.
Owner: Advertising; branch `MichaelF/slowlane-advertising`.
Owned paths: `docs/slowlane/domains/advertising/`, `apps/web/src/modules/advertising/`, `apps/web/src/app/api/advertising/`.
Migration reservation: `0008`.

## Authorship and evidence

Final author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning. This revision is independently reworked and owned by the final author; it is not a relabeling of a Luna document. The earlier GPT-6 Luna planning draft at commit `c635fecea8fa80049b1b816f525da2643ddbcb11` and its independent review findings were inputs only. This revision supersedes that draft.

Read `docs/slowlane/program.md`, `docs/slowlane/domain-brief.md`, and `apps/web/AGENTS.md`; inspected actual UI source at program baseline `bc2f4426d7b55172766a30c00f1feadcfa938357`. Evidence is source inspection, not a claim of browser execution or provider verification.

## Outcome and boundaries

An authenticated workspace operator can prepare a paid-media execution, inspect the exact account, ads, budget and schedule, explicitly authorize that revision, and see the durable result of the provider operation. Saving or selecting Paid ads never launches spending. Success means provider-confirmed acceptance, with delivery status reported separately; it does not mean the provider has delivered an impression.

Planning owns the overarching marketing initiative. Advertising owns paid accounts, paid campaigns, ad sets, ads, campaign budget intent, and launch operations. Creative owns source assets and their readiness; Performance owns spend reporting, attribution and optimisation; Publishing owns organic distribution. Shared identity and billing rules remain with their owners.

Initial scope is account management, persistent paid drafts and hierarchy, campaign-level daily OR lifetime budgets, preflight review, explicit safe launch, and reconciliation of uncertain outcomes. Provider implementation is conditional on verified supported configuration, not assumed from a UI label. Missing credentials must still permit honest draft preparation and clearly blocked launch. Account provisioning, creative generation, analytics aggregation, automated optimisation, remote budget edits and remote pause/resume/stop controls are outside this increment.

## Existing UI and proposed reachable journey

| Current surface, inspected source | Actual behavior | Required integration |
|---|---|---|
| `settings.tsx`, /settings/integrations and /settings/integrations/ad-account | Ads card links to a Meta placeholder containing See plans. No account connection exists. | Replace the placeholder with real capability/connection health, supported account selection, reconnect/disconnect, and a link to paid campaigns. Show configuration-required when unavailable. |
| `strategy.tsx`, /strategy → audience /strategy/:audience/plan | Paid ads/Both choice; account step has a static TikTok checkbox; Save draft writes localStorage and a local toast. | Planning persists its own plan. Its paid intent exposes an explicit Prepare paid campaign handoff once the shared contract exists. TikTok selection must not masquerade as a paid account. |
| `app.tsx`, Home | Ad spend this week is static None and No ads running. | Root/Performance must replace this claim with authoritative data or an explicit unknown/unavailable state. Advertising does not manufacture a spend total. |
| Radar/Studio competitor inspiration | Research and creative inspiration | Do not import these as owned provider ads or active delivery records. |

The following paid surfaces are proposed additions, not existing routes. Root must assign shared UI ownership and settle route names before implementation. Use existing layout and visual design.

1. Settings → Ad account: view provider availability and connection state; connect through a real integration flow, select a permitted provider ad account, and return to the account list. A connection attempt is not Connected until verified.
2. Settings → Paid campaigns, or Planning → Prepare paid campaign: reach the same workspace-scoped paid campaign list/create surface. The settings entry makes standalone draft creation reachable while the Planning contract is pending.
3. Paid campaign draft/detail: choose account and objective, edit campaign budget/schedule, add ad sets (audience/placements) and ads (approved creative, copy, destination), save and reload. List/detail must expose incomplete fields, current revision and launch state. Planning association is optional and displayed when supplied.
4. Detail → Review launch: server preflight shows exact provider/account identifiers and display names, objective, every ad set/ad and asset, destination, budget mode/value/currency, dates/timezone, and blocking issues. Review can be revisited without losing the draft.
5. Review → Confirm launch: an authorized human explicitly confirms this revision once. Show operation progress/result on the detail surface with refresh/reconciliation, inspectable errors, and a clear distinction between accepted, pending, failed and unknown. Revisiting the page retrieves durable state.
6. Disconnect warns that it removes Slowlane access and does not stop remote ads or spending; known remote identifiers and audit history remain visible. Link or instructions to the provider console may be shown when verified.

Loading, empty, validation, forbidden, disconnected, expired credentials, configuration-required and provider-unavailable states are first-class UI outcomes. A read-only member cannot acquire mutation ability through a hidden button or a direct request. No provider/account/metric fixtures may appear as real workspace state.

## Account lifecycle and access

Accounts distinguish not connected/configuration required, connection in progress, connected, expired/revoked, provider error, and disconnected. Reconnect verifies provider identity and permissions. Connecting an already associated external account must not silently move it between workspaces or grant another workspace access. Rules for intentionally sharing an external account require an explicit future policy; initial behavior rejects such reassignment.

Connection authorization callbacks must bind an expiring, single-use state to the initiating authenticated actor and workspace; a callback cannot choose or reassign either. Verify that the returned provider account is accessible to that connection and explicitly selected before associating it locally. Replayed, expired, mismatched or unauthorized callbacks must fail without attaching credentials or accounts.

Only permitted workspace members may inspect account metadata. Mutations and launch require distinct capabilities mapped to Identity's final roles. Resolve membership and capabilities from the authenticated actor on every request and again immediately before external side effects; stale UI state is not authorization. Secrets remain server-side in the approved secure connection mechanism, with browser-safe metadata only. Disconnect invalidates outstanding launch reviews, prevents new dispatch, and preserves launch evidence. If dispatch already occurred, reconciliation continues to report uncertainty rather than claiming remote cancellation.

## Draft hierarchy and references

A paid campaign belongs to one workspace and one selected ad account. Its ad sets belong to that campaign; each ad belongs to an ad set in the same campaign/account/workspace. Validate these relationships on create, read, update, delete, review and launch, including requests that combine individually valid identifiers from different parents. Provider IDs are scoped to provider/account and cannot authorize local access.

Campaign drafts may be saved incomplete but must identify missing required fields. Launch requires at least one valid ad set and one valid ad in every included ad set, plus complete provider-required objective, audience/placements, creative, destination and schedule. Bound names, text, URLs, counts and payload sizes. Provider capability checks must reject unsupported combinations; never silently substitute an objective, targeting, placement or asset.

Planning and Creative references are resolved through their final workspace-aware contracts, not copied aggregates or unvalidated strings. A removed, unapproved, inaccessible, unready or wrong-workspace asset blocks launch. Changes in referenced asset readiness/content or planning constraints that affect execution invalidate review. Submitted snapshots and evidence remain immutable; subsequent changes require a new review and operation rather than mutating an in-flight launch.

## Budget and schedule rules

Initial budgeting is campaign-only: exactly one daily OR lifetime amount in the selected account's currency; no ad-set budgets or mixed daily/lifetime caps. No currency conversion or inference of credit charges. Separate requested budget, provider-confirmed budget and actual spend; unsupported or missing provider fields remain unknown.

Amounts must be finite positive integers in the currency's supported minor units after exact input validation. Reject excess currency precision, zero/negative/non-numeric values, currency mismatch, overflow and out-of-range values. The technical specification must set explicit bounded storage/input maxima and use the stricter configured provider minimum/maximum at preflight; if those limits cannot be verified, launch is blocked. Never round or clamp silently.

Every initial launch requires an explicit start and end, including daily budgets. Review displays timezone and concrete instants; start must be in the future at dispatch and end strictly later. Do not silently advance an elapsed start. Lifetime budget is a total for that interval; daily amount is per provider-defined day, not a guaranteed total-spend ceiling. Show daily budget plus duration without labeling an estimate a hard total cap. Provider timezone/day-boundary and supported schedule restrictions must be validated before launch; unknown semantics block launch. Ad-set schedules, if provided, must fit the campaign interval.

## Review, confirmation and provider outcomes

Preflight produces a short-lived server-bound review of the full execution snapshot. Confirmation binds to that snapshot/revision, actor/workspace, account/connection identity, and expiry. The specification must choose an explicit expiry duration. Any execution-affecting edit, changed parent/reference, account change, disconnect/revocation or changed relevant prerequisite invalidates it. Confirmation cannot be reused after expiration, revision change or consumption.

At confirmation and immediately before provider dispatch, recheck actor permission, membership, account health, provider availability/capabilities, references, entitlement policy if applicable, budget/schedule and unchanged revision. Concurrent confirmations cannot dispatch the same launch twice. An expired schedule or changed dependency returns an actionable stale-review result and requires fresh review.

Create a durable operation identity before the external effect. Persist exclusive execution ownership with bounded leases so concurrent workers and recovery cannot dispatch overlapping attempts. External I/O must not hold an open database transaction; the specification must define safe claim, dispatch, lease expiry and recovery boundaries, treating any possibly dispatched expired attempt as uncertain until reconciled. Retries/double clicks and request replay resolve to that operation and its recorded result. Account for provider idempotency support explicitly; local request deduplication alone does not prove external exactly-once creation.

User-facing operation states distinguish draft, review required, queued/submitting, provider accepted, definitive rejection/failure, and reconciliation required. A timeout, lost response or partial hierarchy creation is not a definitive failure and must not expose a blind retry that could duplicate campaigns or spending. Preserve any returned remote IDs and step outcomes, reconcile through supported provider lookup/idempotency mechanisms, and block another launch until the outcome is resolved. If the adapter cannot reconcile, surface manual resolution required and retain the block.

Provider acceptance and delivery status remain separate. Use provider-confirmed facts only for labels such as active, paused or rejected. Preserve error context and timestamps without exposing tokens or sensitive payloads. Never claim automatic rollback or remote stop after a partial failure. No automatic remote cleanup or retry of ambiguous writes is included.

## Acceptance and verification

| Scenario | Required observable result |
|---|---|
| Save, reload, edit campaign → ad set → ad draft | Persistent workspace-scoped hierarchy and exact budget/schedule; clear incomplete-draft issues; no provider side effect. |
| Use settings entry or Planning handoff | Reachable paid list/detail/review/result journey; planner's Paid ads/Both intent alone spends nothing. |
| Missing adapter, credentials, verified capability, entitlement decision or references | Precise blocked state; no fabricated connection, launch or metrics. |
| Same-workspace wrong parent/account/reference; cross-workspace IDs on reads and writes | Rejection without disclosure or external effect, including child reassignment and mixed hierarchy requests. |
| Revoked/nonmember/read-only actor, including revocation after review or while queued | Required capability rechecked; dispatch prevented when not already sent; existing remote outcome remains truthful. |
| Invalid money precision/range/currency, mixed budgets, elapsed/reversed/missing dates | Field-specific errors; draft preserved; launch blocked. |
| Edit budget, account, ad, asset readiness or other launch prerequisite after review; expire/replay confirmation | Old review unusable; fresh preflight and confirmation required. |
| Concurrent confirm/double click/replayed launch request | One logical operation; no duplicate dispatch under tested adapter guarantees. |
| Provider confirmed acceptance or definitive rejection | Persist exact result and remote IDs; no premature active label; errors actionable. |
| Timeout, lost response, partial creation, unavailable reconciliation | Durable uncertain outcome; no blind retry; reconciliation/manual-resolution state and duplicate-launch block survive reload. |
| Disconnect/reconnect | Accurate lifecycle; outstanding review invalidated; historical operations preserved; no claim that remote spending stopped. |

Automated tests must cover authorization, cross-workspace and wrong-parent/account/reference attacks, revoked actors, numeric/time boundaries, stale review, concurrency and partial/ambiguous provider outcomes. Use an explicit test adapter that cannot contact live launch endpoints; keep test outcomes distinct from live integration evidence. UI verification must exercise both reachable entries and durable draft/review/result states, including unavailable configuration. No live launch, purchase or spend during verification.

Database tests/migrations require a verified isolated development database. No PostgreSQL/psql/Docker is available on the inspected cloud PATH and no isolated cloud database is configured; report this blocker until resolved. The current production database is never a fallback. Domain migration uses prefix 0008; root serializes shared Drizzle metadata.

## Dependencies, decisions and completion gate

Identity's authenticated actor/workspace, capability, DB, error/validation and frontend request contracts; Planning handoff/reference; Creative readiness/approval/reference; Billing entitlement policy; and provider credentials/secure storage/capabilities are pending. Do not create substitute shared contracts. A billing-unavailable decision cannot silently grant a paid launch; root must settle whether and how it gates launch before dispatch is enabled.

Root owns shared frontend files until explicit assignment, including settings, strategy, app routing and Home. Request concrete ownership before editing them. Advertising may propose required integration without changing those files during planning.

Meta is visible product intent, not proof of a supported provider. The specification must identify configured provider support, secure credential lifecycle, sandbox/test facilities, budget/schedule limits, reconciliation guarantees and unmet integration requirements from verified contracts. Provider-dependent acceptance remains blocked if unavailable; a provider interface plus simulated tests is not a completed live integration.

Proceed only through PRD independent review → specification → independent review → implementation plan → coordinator GO. No implementation is authorized now. Completion requires meaningful automated tests, assigned UI integration verification and an evidence report that names blocked criteria honestly.
