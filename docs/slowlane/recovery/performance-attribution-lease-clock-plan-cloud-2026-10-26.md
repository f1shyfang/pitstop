# Performance attribution database-clock lease fencing — proposed

Status: proposed plan only; fresh independent GPT-6.1 Sol medium PLAN review and explicit root ownership/GO precede implementation. Planning inspected source at root `952574e7e8e7b757509e90c76be769393e1709f3` (app-source checkpoint reported by root `2fda805`). Existing sync-clock work is reviewed/integrated at `9021fd1` and remains unchanged. No implementation, tests, database/provider calls, dependency installs or worktree creation occurred. Root's combined round7 and exclusive domain work remain undisturbed. This document grants no implementation or database authority.

## Confirmed defect and actual callers

`repository.ts` attribution listing/claim/failure/completion still uses transaction-start `now()` for due predicates, lease grants, retry backoff and live-lease guards. `worker.ts` invokes `claimAttributionJob`, `completeAttributionJob` and `failAttributionJob` through `authority.withWorkspace`; `presentation/jobs.ts` implements that authority using genuine `withServiceWorkspaceMutation` with the persisted initiating owner. An Identity fence wait can consume the old lease before repository work starts. Completion also locks job, conversion head, consent, history epoch and prior attribution head inside the supplied transaction. Transaction-stable guards can consequently commit result/head/job effects after actual expiry, and failure can mutate retry state after expiry. Claims can receive shortened/already-expired leases. These are source-level counterexamples, not executed native evidence.

The Performance tech spec background worker section requires increasing fences and commits only while authority remains current; its attribution section requires serialized current-input calculation and atomic result/current-pointer commit. This narrow package repairs attribution job lease authority without changing attribution policy or claiming complete domain acceptance.

## Exact two-file implementation allowlist

1. `apps/web/src/modules/performance/infrastructure/repository.ts` — ONLY `listRunnableAttributionJobs`, `claimAttributionJob`, `failAttributionJob`, `completeAttributionJob`, and only their job lease/due/backoff authority and necessary explicit exact-job locks/revalidation.
2. NEW `apps/web/src/modules/performance/infrastructure/attribution-lease-clock.postgres.integration.test.ts`.

No other method, source/test file, schema, canonical migration/history/journal/snapshot, shared Identity/Billing/Publishing/Advertising/Planning code, provider/configuration/owner port, worker/jobs/route, UI, receipt or deployment change. Preserve every existing native fixture byte-for-byte, including sync-clock and source-state fixtures and bigint corrections. Existing suites are later root regression targets, not write targets. Any necessary delta outside the allowlist returns for amended ownership review.

## Required authority behavior

- `listRunnableAttributionJobs`: use current database time for queued retry-due and expired-running eligibility; retain existing scope, bounds, ordering and joins.
- `claimAttributionJob`: explicitly lock the exact job row first, then evaluate eligibility and calculate a full new lease in subsequent fresh-time statement(s). Use `clock_timestamp()` for due/expired predicates and lease grant. Preserve existing attempts, blocked threshold, fence increment and output semantics. A mechanical replacement alone is insufficient: an UPDATE can qualify before waiting on an unchanged row lock.
- `failAttributionJob`: explicitly lock the exact workspace/job row first, then perform its live state/fence/lease check and backoff calculation with current database time in a subsequent statement. Preserve existing retry policy, attempt behavior and `superseded` return semantics; do not add terminal authority after expiry.
- `completeAttributionJob`: acquire the exact job lock and revalidate its workspace/state/fence/live lease using current database time in a subsequent statement. Preserve all current downstream locks in their exact existing order: job → conversion head (`FOR UPDATE OF h`) → consent row → conditional namespace/token history-epoch row → prior attribution-head row. Add no new lock class/cross-domain edge and make no global deadlock-freedom claim. Later blocking waits must not permit expired completion: the final done CAS uses `clock_timestamp()` and requires current workspace/job/state/fence/live lease.
- A failed final completion CAS MUST throw the existing sanitized conflict through the caller-owned real `AppTx`; no swallowed failure, partial result, independently committed transaction or query-only facade. Result insertion, attribution-head replacement and job effects all roll back. The existing worker's separately authorized failure attempt remains subject to its own current live-lease check.

Preserve the exact caller-owned transaction and genuine Identity context/capability. No nested transaction, fabricated Actor/service proof, injected authorization-success port or external HTTP under locks. Keep `created_at`/`updated_at`/audit/receipt clocks, token/touchpoint expiry, history retention cutoffs, attribution `Date.now()`/calendar policy, consent generations, coverage/input calculation, model/version and payload semantics unchanged. Preserve all sync repository methods unchanged.

## Required guarded native evidence — later root window only

Proposed fresh root-reserved target: `slowlane_test_performance_attribution_clock_20261026`. Root must first verify/reserve a noncolliding target and exact loopback host/port/database/name/role/owner/OID, PostgreSQL version `180006`, and separately attested server identity. Follow the existing guarded fixture pattern (explicit `127.0.0.1:55432`, expected `slowlane_test` role, no URL search/hash, reject application/generic test database URL reuse), with attribution-specific opt-in URL/identity variables. No fallback to application `DATABASE_URL`, shared database or existing fixtures. Do not create/connect/run now; root schedules this after combined/heavy work releases its window.

Use genuine postgres-js Drizzle `AppTx`, actual `performance.jobs.run` capability and Identity owner fence. Seed real owner/workspace/membership and valid conversion/source/job rows. Test-only synthetic job token/scopes must not read or reuse developer credential values. Redirect the shared DB module only through the isolated test harness and set transaction-local owned-schema `search_path` on the actual supplied transaction. Use independent fixture/lock/observer sessions with explicit owned-schema scope. Reject every outbound fetch with a sentinel.

1. Hold the unchanged exact running job row in an independent transaction. Start actual claim, observe its backend PID and real lock wait, and release only after an independent `clock_timestamp()` query proves old lease expiry. Prove reclaim increments the existing fence/attempt and grants a full fresh duration after lock acquisition. Include queued retry-due and exhausted/blocked controls.
2. Hold the actual Identity workspace fence while claim is pending. Observe its real wait; release after database-proven old expiry. Claim must use fresh time after authority acquisition and grant the full duration.
3. Start completion with a live lease while the unchanged exact job row is independently held; observe the wait and release after database-proven expiry. Completion rejects with no result/head/job mutation.
4. Completion acquires the job then blocks on the actual conversion-head or consent row. Observe the real wait, release only after database-proven expiry, and prove final-CAS rejection rolls back every result insertion/head replacement/job effect. The fixture must make the attempted calculation otherwise valid; no earlier unrelated failure counts as this evidence.
5. Start failure live while an unchanged exact job row is independently held. Observe the real wait and release after database-proven expiry. Return `superseded`, preserving job state/fence/attempts/lease/retry time. This must reject a mechanical `now()` replacement without explicit locking.
6. Positive live completion and live failure/backoff; duplicate/stale fences; expired-job negatives; caller abort after a valid completion rolls back every attribution result/head/job effect. Preserve domain results and existing error sanitization.

Wait evidence must use actual backend PID/lock state and independent database expiry queries, not sleeps or application-clock mocks alone. Every lock barrier, observer loop, statement and transaction has a finite deadline. On success, rejection or timeout, release blockers in `finally`, cancel only fixture-owned blocked backends when necessary, drain/await every spawned transaction/promise before closing clients or dropping the owned schema, and fail clearly if cleanup cannot finish. Never leave an unawaited query, hung barrier, orphan backend or global mutation behind. Restore exact previous presence/values of every modified environment variable and DB/fetch/global binding. Close all fixture-owned clients and remove only the generated owned schema; do not touch another domain's process/schema or target. Bound cleanup independently and preserve the primary test failure when cleanup also fails.

## Canonical input pins and schema adaptation

Use exactly canonical `apps/web/drizzle/0000`–`0009` below. Verify original file bytes against these SHA-256 values before execution. Only the existing owned-schema isolation adaptation is allowed: replace quoted `"public".` and bare `public.` qualifiers with the quoted generated owned schema. No other SQL transformation or file mutation. Executed SQL is therefore not byte-identical; adaptation must preserve canonical constraints/defaults/FK targets.

- `0000_create_users.sql`: `f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f`
- `0001_sudden_salo.sql`: `7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070`
- `0002_identity_foundation.sql`: `cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e`
- `0003_brand.sql`: `0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea`
- `0004_intelligence.sql`: `8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b`
- `0005_planning.sql`: `82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330`
- `0006_creative.sql`: `562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749`
- `0007_publishing.sql`: `563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef`
- `0008_advertising.sql`: `2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4`
- `0009_performance.sql`: `fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3`

## Deferred inventory and gates

Retention has a separate real same-transaction defect: `runRetentionSweep` grants/checks its lease with transaction-start `now()`, permitting a sweep beyond real lease duration to pass its final guard. `listRetentionWorkspaceScopes` also inventories old lease clocks. Both are excluded and require a later exact plan preserving retention cutoffs/`current_date`. Legacy `claimOutboxBatch` uses old clocks but repository-wide source search found no actual callers; current decision handoff uses synchronous durable Planning acknowledgment. No handoff clock package is justified without a real runtime/caller contract.

Sequence: independent Sol medium PLAN PASS → explicit root ownership/GO and exact integration base → isolated Luna high two-file implementation → independent Sol medium source review → root-scheduled native/type/scoped-regression gates → integration. Do not start heavy jobs during root's combined window. The writer must recheck the chosen base and fail on scope collision. Original chats/refs/worktrees remain preserved. No financial/provider activation, production composition, broader stale-binding claim or domain acceptance follows; all ten domains remain unaccepted. Missing owner/configuration/revision contracts and default unavailable provider composition remain unavailable.
