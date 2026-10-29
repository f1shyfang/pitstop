# Paid Advertising implementation plan

Status: Sol-authored plan awaiting independent GPT-6.1 Sol medium review. No code has been started by this plan.
Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Approved PRD: `12bbf4c7b4e77070582a15c7876e41092f50f714`.
Approved technical specification: `74151b16e6ee37f8219802691b1f172b579beaa1`; approval recorded at `dee3bf44be439d77a710b1d5e49d711d621fadfe`.
Root freeze read: program.md blob `de9a62c0801f9ed747a9b54c168ff790de28c823` (supersedes autonomous authorization blob `c6c6c8204e50ac79b8537e776e559247db851347`); ui-ownership.md blob `06304896c0ab348ed4f305471357227f8c13b6cb`.

## Authorization and ownership

Proceed after independent Sol medium plan approval under root's conditional GO. Implementation writer must be GPT-6 Luna (`gpt-6-luna`), high reasoning. Independent code reviewer must be a fresh GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning, with actual commit evidence. Do not substitute routing or reuse the implementation writer as reviewer. If the required model is unavailable, report that specific blocker to root.

Implement on `MichaelF/slowlane-advertising` without switching the shared baseline checkout. Domain-private code may progress concurrently against explicit ports while Identity finalizes; do not duplicate authentication or claim an unbound port is integrated. Obtain a writable isolated checkout or use authorized GitHub writes. Preserve unrelated artifacts. Re-read current remote contracts immediately before implementation and before integration.

Allowed: domain docs; `apps/web/src/modules/advertising/`; `apps/web/src/app/api/advertising/`; migration prefix 0008 under root's serialized integration convention. Narrow shared UI grant: only the `settings.tsx` Integrations ad-account branch, using a thin domain component import/entry and domain-owned paid management components. No whole-file replacement or changes to social connections, billing, planning, Home or Studio. Coordinate additive Studio placement through an exported Advertising component contract consumed by Creative; Planning owns its paid-intent handoff. Root integrates shared Drizzle metadata and branch changes.

No deployment, production migration, real paid launch or live spend during development/testing. Provider live acceptance remains blocked without real configured credentials; build real configurable adapter code regardless.

## Binding root decisions incorporated

- PostgreSQL operation/outbox rows, leases/fences and bounded claims; authenticated internal runner route plus server-only runner/CLI callable by scheduling. No in-process-only job guarantee.
- Implement a concrete configurable Meta adapter for OAuth, account discovery/select, validated campaign/ad-set/ad dispatch and reconciliation. An unavailable-only implementation is insufficient. Configuration absence must fail safely and preserve offline drafts.
- Performance owns normalized observation/coverage ingestion and metric provider adapters. Advertising exposes authorized workspace-safe account/placement lookup, durable operation/outcome/provider IDs and a server-only secret access capability. Do not build an analytics/spend ingestion engine or alter Home.
- Billing owns eligibility/reservation/settlement. If launch has an application entitlement/billable usage policy, reserve before dispatch, capture only verified billable delivery, release definitive no-effect failure, reconcile unknown outcomes under stable operation keys. Do not equate provider acceptance or ad spend with billable generation, deduct credits locally, or invent a Billing policy. An explicit Billing no-charge decision is valid. Unknown required policy blocks dispatch.
- Identity owns Clerk-backed identity, local membership/permissions, trusted service runner context, shared DB/errors and frontend fetch/workspace context. Domain jobs recheck initiating actor authorization before external effects.
- Reviewed safety remains binding: accepted campaigns cannot launch again; uncertain reserved attempts cannot reopen merely from absent lookup/local lease expiry. Require provider-enforced effective fencing/expiry OR proven original dispatcher quiescence then authoritative no-effects; otherwise unresolved indefinitely.

## Concrete ports to bind with owners

Define narrow TypeScript interfaces in Advertising's application layer while contracts are pending; adapters bind final exports without exposing a second auth system. Tests may use explicit injected fakes only. Track each bound export path/version in evidence.

| Owner | Exact capability required before integration |
|---|---|
| Identity | request actor + authorized workspace resolution; read/manage/launch capability mapping; fresh membership/capability check at dispatch; common error/CSRF envelope; server-only DB + transaction handle and row lock support; canonical workspace/actor keys; trusted runner context validation for route/CLI; frontend workspace/fetch helper. |
| Secret/integration foundation, root-assigned | approved store/get/rotate/revoke opaque secret references, refresh synchronization, authorized server-only callback/worker access, redaction and key lifecycle. Never fall back to plaintext token storage or invent encryption keys. |
| Planning | workspace-aware campaign reference lookup, stable relevant version/constraints, explicit paid handoff. Planning consumes exported Advertising entry/component/API; Advertising does not edit strategy.tsx. |
| Creative | immutable approved asset version/readiness/metadata, secure provider-compatible retrieval/upload authorization, dependency version, removal/revocation semantics. Creative consumes Advertising placement component additively. |
| Billing | versioned launch policy/eligibility; explicit no-charge or idempotent reserve/capture/release/reconcile contract and its verified-delivery evidence. Call with operation identity, never a second credit ledger. |
| Performance | read-only server contract for authorized account/placement lookup and remote IDs/outcomes; scoped server-side credential accessor. No raw vault refs/tokens in browser DTOs or exported broad secret enumeration. |
| Root | authenticated runner route/CLI convention + service context; migration integration slot; isolated database safety convention; shared branch/UI integration. |

Unbound required ports return explicit dependency-unavailable errors. Private validation, schema, repository, provider transport and state-machine tests can proceed before binding. Production request/worker composition must remain fail-closed until all required contracts are bound.

## Work packages and checkpoints

### 1. Baseline, environment and database verification

Read latest program, ui-ownership, approved artifacts, current package scripts, AGENTS.md and installed Next 16 documentation before writing routes. Inspect safe config names only; never print environment values. Establish isolated writable branch state and record base/head commits.

Root attempted cloud database setup: no psql/PostgreSQL/Docker on inspected PATH; apt-get update failed due to unprivileged setgroups; root sandbox override fetched indexes but rename/clearsign files failed; scratch apt-lists also failed clearsign parsing. These attempts are reported setup evidence, not proof PostgreSQL cannot run.

Root subsequently verified native cloud PostgreSQL cannot start here: available execution is UID 0 and switching users/namespaces is denied. Stop repeating native/embedded-native setup attempts in this cloud environment. This supersedes the earlier request to retry a binary package. Preserve those findings as setup evidence.

Use PGlite embedded PostgreSQL for schema/constraint/transaction behavior it actually supports, alongside unit and deterministic transport tests. Explicitly label PGlite evidence; it does not prove postgres.js protocol compatibility, real multi-connection locks, leases or deadlock behavior. Provide real postgres.js/Drizzle integration and multi-connection concurrency tests runnable against an explicitly supplied `TEST_DATABASE_URL` / `TEST_DATABASE_URL_UNPOOLED` (align final names to root's test convention). Validate local/test host, database identity and disposable sentinel before migrations or fixture resets; never default to the application/production DATABASE_URL.

Root has verified native PostgreSQL 18 baseline and will run these native integration tests on its isolated `slowlane_backend_20261025`. Report native checks pending until root returns actual command/results; no bypass or PGlite substitution for native concurrency acceptance. Continue private work with the available verification layers.

Checkpoint: reproducible commands and isolated connection evidence or a precise unresolved environment report.

### 2. Domain types, validation and offline drafts

Implement money parsing, daily/lifetime campaign budget rules, timezone/date limits, bounded copy/targeting/hierarchy counts and explicit statuses using approved specification limits. Input money/amount_minor serialization is exact; no floating rounding. Keep provider/account absent for offline drafts and require verified account before currency-dependent budget entry/review.

Implement campaigns, ad sets and ads as workspace-safe hierarchy with composite workspace/campaign/ad-set FKs; children inherit account from campaign. Draft CRUD/reload works in a fresh unconfigured workspace without any adapter call. Account attachment/detachment/change validates workspace/provider and explicitly acknowledges cleared incompatible fields, increments revision and invalidates review without deleting children silently.

Add tenant/parent/reference validation and revision-aware commands; no reparent endpoint. Implement atomic per-campaign parent lock for mutations/count bounds, global multi-row lock ordering and archive-only history preservation.

Checkpoint: meaningful pure/application tests for exact money/time bounds, unattached drafts, hierarchy attacks and stale revisions; repository fixtures ready for real DB tests.

### 3. Schema/repositories and migration 0008

Implement domain Drizzle schema, repositories and transaction helpers against Identity's DB port. Enforce composite tenant FKs, nullable draft account constraints, unique reviews/request keys/remote mappings, enum/check constraints, ordered indexes and immutable snapshots/events per approved spec. Apply the single connection → account → campaign → review → operation → step order, ascending IDs within table, optimistic relationship discovery + locked recheck. Claim candidate reads do not lock operations before parents.

Prepare `0008_*.sql` and domain schema registration instructions, with journal/snapshot changes serialized by root. Do not overwrite other migration prefixes or generate against production. Run migration and FK/uniqueness tests on PGlite where supported, and native locking/multi-connection tests only on root's verified isolated PostgreSQL; preserve fixtures and verify transaction rollback. Implement <=3 bounded DB-only deadlock/serialization retries, never retry an application command across external I/O.

Checkpoint: migration SQL reviewed, real-DB evidence or honest pending status, constraint tests and concurrency test harness.

### 4. Real configurable Meta connection/provider adapter

Before coding protocol details, consult current official Meta developer documentation for supported Graph/Marketing API version, authorization/PKCE applicability, permissions/app review, account discovery, campaign/ad-set/ad/creative fields, account currencies/timezones/limits, token refresh/revocation, rate/error semantics and lookup guarantees. Record exact documentation URLs, chosen API version and supported objective/creative/placement matrix. Do not guess fields, fabricate a sandbox, or promise provider idempotency/fencing that Meta does not document. If Meta OAuth does not support the generic PKCE requirement, present verified protocol evidence and obtain a focused root/spec amendment before enabling that flow; no made-up verifier parameter.

Use configurable server-only app credentials, approved redirect allowlist and secret references; pin provider host and API version, inject bounded HTTP transport for tests. Implement real authorization/token exchange (including applicable app-secret proof), actor/workspace/provider-bound expiring single-use state, discovered account verification/selection, account metadata health and reconnect/disconnect lifecycle. Raw state/code only in required redirect/callback, never general JSON/logs. Refresh synchronization must not hold DB transaction open over HTTP.

Implement documented provider request mapping for a narrowly explicit supported launch matrix through campaign → ad sets → required creative → ads; unsupported configurations fail preflight, not a fake generic mapping. Persist all steps/provider IDs, including creative creation if needed for Meta. Keep creative ownership in Creative: source media/approval references are not new Advertising asset storage. Adapter validates account permissions/currency/schedule/limits and provider object parentage. Include a separate unavailable adapter for absent config; no production fake success.

Implement read-only provider outcome lookup/reconciliation with verified semantics. If a request cannot be authoritatively correlated or proven absent, return unknown/manual resolution. Generic absence, timeout or Meta object naming never authorizes retry. No automatic partial cleanup. Do not implement metrics collection; expose scoped account/placement/credential capabilities to Performance.

Checkpoint: deterministic HTTP contract tests invoke the actual Meta adapter using recorded synthetic responses for OAuth/discovery/selection/preflight/dispatch/reconciliation, exact request assertions and sanitized errors. No live provider call required or represented as verified.

### 5. Reviews, confirmation and durable operation enqueue

Build consistent immutable canonical execution snapshots with deterministic sort/schema version/hash and dependency/account/connection versions. Preflight external/owner reads outside DB transaction; reacquire globally ordered locks and verify versions before storing 10-minute actor-bound review. Show exact provider/account/ads/budget/schedule and blockers.

Consume review and create operation atomically after fresh authorization, revision/hash/expiry checks and any Billing policy/reservation binding. Coordinate Billing transactional/idempotent reservation contract; do not hold local locks during remote Billing effects. If Billing requires a separate durable reservation step, model it before any provider step with stable operation ID and fail-closed dispatch. Never capture on mere HTTP success/provider acceptance unless Billing explicitly defines that as verified billable delivery.

Reject review/new-key launch on accepted campaigns or unresolved prior operation. Original identical request-key replay returns existing operation after authorization; conflicting body rejects. Queue 202 is pending, never active. No duplicate-as-new feature now.

Checkpoint: concurrency/replay/stale-reference/revocation tests including accepted campaign after later remote delivery rejection; one durable operation per confirmed review.

### 6. Durable worker, authenticated runner and reconciliation

Implement bounded server-only runner plus authenticated internal API/CLI adapter under advertising-owned paths using Identity trusted service context. Defaults: at most 25 operations and 30 seconds per invocation, 60-second leases, 15-second heartbeats, HTTP timeout <=20 seconds; stop claiming early enough to honor invocation limits and preserve unresolved in-flight evidence. Scheduler/CLI integration must not be a detached Promise or unauthenticated route. Pagination/claim fairness uses workspace-aware indexed query and rate bounds.

Follow approved step protocol: globally ordered claim/locks, fenced owner, fresh authorization/account/Billing/asset/dependency recheck, durable dispatch reservation before HTTP, external I/O outside DB transactions, fenced result persistence. Stable step/provider keys and immutable request hashes bind the exact snapshot.

Recover expired possibly-dispatched operations into reconciliation only. A stale worker's late result becomes evidence, not authority to send remaining steps or overwrite current state. Missing remote object never by itself reopens campaign: original paused dispatcher could still send. Only verified provider-enforced effective fence/expiry or orchestrator-proven dispatcher quiescence followed by authoritative no-effects permits retryable failure. No such facility is assumed; remain unresolved/manual resolution indefinitely when unproven. Read-only lookup backoff 30 seconds–30 minutes, max 10 automatic attempts, then manual resolution. Partial hierarchy is frozen without automatic creation/cleanup.

Expose safe account/placement lookup plus operation/provider-ID/outcome evidence for Performance, enforcing workspace authorization or the scoped trusted service capability. Expose secret retrieval only as server-side account-scoped capability with no browser/vault-reference enumeration.

Checkpoint: controlled crash/lease/race tests, including paused-after-reservation → lease recovery → absent lookup → original HTTP resumes; prove no second operation/provider dispatch and no reopening.

### 7. APIs and assigned UI

Bind thin Next route adapters to shared context/errors/CSRF and application commands. Implement documented endpoints, input bounds, tenant-safe not-found behavior, field issues, If-Match and idempotency semantics. Do not accept actor/role/credential data from JSON. Worker authentication tests include absent/wrong/expired trusted context; browser membership does not grant runner capability.

Build domain-owned client account/paid-management components. In the granted settings ad-account branch, replace placeholder with a thin import rendering provider availability, verified connection controls, paid list/create/detail/review/result journey. Use component-local navigation or assigned subpath within that existing branch, avoiding unassigned app routing edits. Preserve existing classes/design and other Integration branches. Fresh unconfigured workspace still reaches offline draft CRUD. Display explicit blockers, exact confirmation, unknown outcomes, disconnect remote-spend warning and accepted/uncertain no-relaunch state.

Export a small Advertising placement/entry component contract and send it to Creative for additive Studio consumption; send Planning the handoff API/component contract. Those owners integrate their shared files; root resolves conflicts. Home spend summary remains Performance/Planning owned. Record any unbound handoff as pending rather than describing it as integrated.

Checkpoint: reachable settings entry → persistent draft reload → review → deterministic test-operation outcome; unavailable/forbidden/stale/validation/reconciliation paths verified, no live launch.

### 8. Independent code review, fixes and evidence

Commit implementation in reviewable slices and provide exact base/head, diff, migration, test commands/results and known limitations to a fresh independent GPT-6.1 Sol medium reviewer. Reviewer verifies tenant constraints, original-delayed-dispatch safety, accepted campaign prohibition, provider mapping/HTTP contracts, secrets, lock order, worker authentication, UI scope and actual persistence. Luna high fixes findings; Sol medium re-reviews changed commits. Do not self-label a clean gate or substitute lint for behavioral verification.

Run scoped Vitest/application/HTTP tests, PGlite constraint tests and root-run native PostgreSQL integration/concurrency/migration tests, package typecheck/lint and reachable browser UI tests appropriate to changes. Broaden to root integrated checks only after binding shared contracts. No live connection/launch/spend during verification. Tests must assert outcomes and effects, not merely mirror helper implementation.

Deliver `implementation-evidence.md` with exact model/reasoning, commits, contract versions/imports, migrations, real provider adapter scope/version and documentation, commands actually run, pass/fail/blocked matrix, UI assignment diff and screenshots when feasible, DB setup attempts, and remaining live gaps. Root integrates branch and shared migration metadata and performs whole-program verification.

## Acceptance-to-verification checklist

| Requirement | Evidence required |
|---|---|
| Fresh unconfigured draft persistence | Actual create/edit/hierarchy/reload/archive tests with null account and zero provider calls. |
| Workspace isolation and parentage | PostgreSQL constraints plus API/service cross-workspace, wrong-parent/account/review/reference and revoked-actor tests. |
| Money/schedule safety | Exact parser/currency/range/precision/daily-end/provider-limit tests and review display evidence. |
| Real configurable Meta adapter | Actual adapter HTTP contract tests through OAuth/account discovery/selection/validation/dispatch/reconciliation; missing config safe state. |
| Confirmation consistency | Immutable hash/revision/version/expiry checks, concurrent edits/confirm, replay conflict, original-key recovery. |
| No duplicate spending | Accepted campaign relaunch rejection; partial/unknown indefinite block; delayed original worker race; no duplicate HTTP on DB retries/lease takeover. |
| Durable runner | Auth route/CLI tests, PostgreSQL claim/lease/fence/recovery and bounded invocation checks; no transaction held over I/O. |
| Useful UI | Granted Settings journey and durable reload/error/result states; Planning/Creative handoffs independently integrated by owners or marked pending. |
| Metrics boundary | Authorized account/placement/outcome/secret capability contract tests; no duplicate Performance ingestion. |
| Completion honesty | Separate local deterministic verification from provider live acceptance; no fabricated spend or remote success. |

## Live gaps and completion language

No provider credentials, approved Meta app permissions/real ad account, approved secret store binding or verified provider sandbox have been supplied in the inspected baseline. These do not excuse omitting concrete adapter implementation and deterministic HTTP tests. They do block live OAuth/account/launch acceptance claims. Do not ask for or print secrets in chat; use approved configuration mechanisms when root supplies them.

A completed private implementation is not an integrated domain until Identity ports, assigned UI entry, migrations and meaningful DB tests are verified. Report exact outstanding criteria and continue safe work; root's conditional GO authorizes autonomous progress after this plan's independent approval, not invented evidence or production effects.
