# Performance retention lease database-clock plan

Date: 2026-10-26. Independent GPT-6.1 Sol medium planning. Source inspected at master `f28cccfa2c839eb77a146de6964a6c2e58130eb8`; the Performance repository and worker had no delta from requested application base `ac1558c`. Recheck the exact source pin before implementation.

**Proposal pending independent plan review and explicit root source GO.** This document authorizes no implementation, tests, database connections, target creation, provider calls, schema change or production activation. Root's R8 heavy execution window remains exclusive. Root alone grants a later fresh native target. No commit accompanies this document.

## Exact source allowlist

1. `apps/web/src/modules/performance/infrastructure/repository.ts` — ONLY `runRetentionSweep`, its explicit retention-row lock and the five authority-clock expressions below.
2. NEW `apps/web/src/modules/performance/infrastructure/retention-lease-clock.postgres.integration.test.ts`.

Every existing sync, attribution, source and general repository fixture stays byte-for-byte unchanged. Pin their hashes before work and compare at review. No worker, database adapter, Identity, public API, schema/migration, financial, provider or shared-contract change. No fixture trigger, lease-duration seam or new receipt table. Any necessary third file or region needs a new scope decision before editing it.

## Confirmed actual call and transaction behavior

`performance/infrastructure/worker.ts:319` invokes the sweep through `authority.withWorkspace`. The actual authority in `performance/presentation/jobs.ts:80` uses genuine `withServiceWorkspaceMutation(capability, scope, "owner", ...)`, retaining Workspace before retention work. Discovery supplies the workspace's current owner/member scope; that snapshot is not authorization for the later transaction.

`runRetentionSweep` at `repository.ts:1568` inserts today's retention job with `current_date`, then claims via UPDATE. It increments attempts/fence, assigns `lease_until=now()+interval '60 seconds'`, checks running reclaim using `lease_until < now()` and retry due using `next_attempt_at <= now()`. It performs all retention work, then finalizes using exact workspace/id/fence/status and `lease_until > now()`. Failed final CAS throws `PerformanceError("CONFLICT", "Retention lease expired before commit", 409)`.

PostgreSQL `now()` is transaction-start time. Waiting at Workspace or another lock can therefore produce an already-expired grant or allow finalization after actual expiry. `withPerformanceTx` reuses the supplied genuine AppTx; the expiry error must propagate out of its enclosing Identity transaction to roll back all mutations. Do not catch it inside that transaction and commit partial work.

The worker's `Date.now()` budget controls whether it enters the sweep. It provides no AbortSignal to `runRetentionSweep` and does not cancel an already-running sweep. This package does not add cancellation or claim existing worker cancellation behavior.

## Bounded production contract

Keep existing INSERT/ON CONFLICT. After it completes, acquire an explicit single-table lock on the exact retention row for workspace and today's `run_date`, with **no time or status eligibility prefilter** in that lock query. If absent, retain the existing not-claimable outcome without retention writes. The lock must not use a joined executor-dependent lock order. Keep the exact row locked through finalization.

In a subsequent statement, repeat current workspace/run-date identity and queued/running status eligibility and evaluate fresh clocks. The separate statement is essential after INSERT conflict or row-lock waiting. Change ONLY these five authority expressions:

| Expression | Required clock |
| --- | --- |
| Running lease reclaim | `lease_until < clock_timestamp()` |
| Retry eligibility | `next_attempt_at <= clock_timestamp()` |
| New 60-second lease | `clock_timestamp()+interval '60 seconds'` |
| Final matching-fence live-lease CAS | `lease_until > clock_timestamp()` |
| Queued continuation's one-second retry schedule | `clock_timestamp()+interval '1 second'` |

Preserve strict versus inclusive comparisons, initiator assignment, attempts/fence increments, queued/running policies, final workspace/id/fence/status checks, return shapes and exception category. Repeat exact identity and mutable eligibility after lock; preliminary discovery or a pre-wait time observation grants no authority.

Retain existing mutation order and downstream locks. No new downstream row classes or global clock replacement. Do not modify `current_date`, `updated_at`, `verified_at`, touchpoint expiration/cutoffs, 30/374-day history policies, enqueue bookkeeping, history windows or worker `Date.now()` budgeting. Keep the existing 60-second duration unchanged.

`listRetentionWorkspaceScopes` and its discovery `now()` expressions are outside scope and unchanged. Its default invocation uses a separate discovery transaction. This proposal does not claim to solve every Performance clock family.

## Actual downstream contention and atomicity

Several discovery selections use `FOR UPDATE SKIP LOCKED`, but subsequent epoch upserts, coverage updates, attribution result/job updates and DELETE statements can wait. SKIP LOCKED is not a universal nonblocking guarantee.

Use an independently held **unchanged expired `performance_request_keys` row** as the principal late barrier. The bounded stale-row CTE does not lock it; its DELETE can wait on the other session's row lock. This point is late enough that earlier mutation families have already run. Observe the actual waiting DELETE and blocker; do not substitute a skipped touchpoint row or a shared Workspace lock that masks the intended wait.

Seed independently eligible canonical rows so earlier work includes touchpoint deletion, epoch/coverage changes, attribution invalidation/enqueue, retained conversion token erasure, old conversion/head/attribution deletion, old metric/head deletion and the other bounded cleanup families. Preserve referenced learning evidence and current heads. Snapshot all affected whole rows, including current and old retention jobs, before execution.

After final expiry rejection, every preceding deletion/update/insert and job claim/finalization must roll back. This method returns counts; there is no separate retention receipt table. Do not invent one or claim a returned count is a durable receipt after caller rollback.

## Native controls

Use the actual repository and postgres-js/Drizzle AppTx, genuine `performance.jobs.run` capability and actual owner Workspace wrapper. No authorize-true callback, synthetic repository, reduced invented DDL, clock mock or provider proof replaces them.

1. **Real 60-second expiry after downstream wait.** Start the sweep with a live grant, observe its owned backend blocked specifically on unchanged request-key DELETE via PID, waiting query and `pg_blocking_pids`. Prove initially-live lease, wait until database time crosses its actual expiry, then release the blocker. Require final CAS conflict and complete rollback of every seeded mutation family. Do not shorten the production lease, mutate its locked row externally or install a fixture trigger.
2. **Narrow transparent observation.** If exact grant observation is needed, the new fixture may use a test-local AppTx execution observer solely to delegate each actual SQL call unchanged and, immediately after successful real retention claim, read the actual lease through that same AppTx. It must preserve query/parameter/results/errors and transaction ownership, supply no fabricated rows, clock or authorization, and make no SQL rewrites or lease changes. Its exact recognition/delegation and observational query are mandatory source-review gates. It is not a production hook or proof loader. Alternatively, independently observed transaction/query timestamps may establish conservative initial-live and expired bounds from the actual grant expression; document the bounds rather than claiming an unobserved lease value.
3. **Live positive.** Run representative fixtures without crossing expiry. Verify bounded counts and actual row changes, exact job attempt/fence increment, cleared lease and done/queued state. Keep current heads and referenced learning evidence. Do not infer return fields not actually present in the API.
4. **Caller abort.** Complete valid work inside genuine authority/AppTx, deliberately throw from the caller before commit, and verify all rows restored. A separate controlled cancellation of an owned blocked backend must leave no partial committed work. Label backend cancellation as a fixture control, not an existing worker AbortSignal capability.
5. **Fresh grant after Workspace wait.** An independent session owns Workspace first. Start genuine service authorization and observe it waiting specifically on Workspace. Seed a queued retention job whose retry becomes due during that wait. Release the blocker and require fresh-time eligibility and grant. If testing genuine Identity transfer/member removal, that writer owns Workspace FIRST, commits before the service waiter continues, and the waiter rejects current authorization before retention writes. Do not claim Identity can mutate Workspace while the worker already retains its fence.
6. **Separate job-row wait.** A fixture session explicitly locks today's unchanged retention job without holding Workspace. Observe the worker after Workspace waiting specifically on that job, then let retry/reclaim eligibility change through database time before release. Require fresh subsequent claim evaluation. Any direct fixture state changes are labeled fixture SQL, not a claimed production writer.
7. **Negatives and batches.** Preserve not-claimable outcomes for done/blocked, still-live running and future retry jobs; other-workspace rows remain identical. Cover continuation batches and their one-second due schedule, current-date identity, caller rollback, and a fresh positive after negative controls. Preserve all retention cutoffs and history/dependency policy.

The expiry control genuinely requires approximately 60 seconds. A shorter artificial lease or application-clock-only wait is not equivalent evidence. Every observer and barrier must have a finite budget, and test/hook timeouts must actually accommodate the declared controls and teardown.

## Guarded target, canonical inputs and deadlines

Proposed fresh independent target: `slowlane_test_performance_retention_clock_20261026`, subject to root's later reservation/grant. Never connect to production, prior native targets, Metadata Stage B or an environment fallback. No target is shared.

Hash-pin actual canonical migrations 0000–0009, source/dependencies and tool versions before DDL. Reuse reviewed owned-schema qualification adaptation only, retaining canonical defaults, constraints, indexes, functions and triggers. Record that qualification adaptation means executed SQL is not byte-identical to the source migration. Any further transformation requires review. Import genuine reusable helpers only; never import another Vitest fixture.

Guard the literal granted local client endpoint, exact database name/OID, session_user/current_user/database owner and PostgreSQL 180006, plus independently root-attested **raw** server address/CIDR, server port and postmaster-start identity. Preserve `/32` and other raw attested strings without stripping/normalizing them; observed NAT fields are not client selectors. Reject password-bearing URLs, query/fragment/options/service/socket/encoding overrides, ambiguous roles/targets and environment fallback before connection dispatch. No credential/URL logging or production configuration reads. Restrict every fixture, observer and cancellation socket to the granted local endpoint/database; rejecting counted outbound HTTP sentinel must show zero provider calls.

Proposed finite caps:

| Activity | Cap |
| --- | --- |
| Connect | 10s |
| Ordinary lock wait | 5s |
| Designated real-expiry lock wait | 75s |
| Designated expiry SQL statement | 90s |
| Individual expiry control | 100s |
| Overall work | 240s |
| Separate shared cleanup | 20s |

Ordinary statements/controls must also be bounded within these enclosing deadlines; the long lock/statement settings apply only to the designated real-expiry transaction, with scoped restoration. Specify consistent Vitest per-test and lifecycle-hook limits: each must cover its declared work and cleanup rather than defaulting to a shorter timeout or granting every control another full overall budget. Overall work is one absolute allowance; cleanup is one separate absolute allowance. Poll database time in bounded observations. Any later UI/tool waits must yield within 60 seconds so status can be reported; no single uninterruptible tool sleep spans the expiry interval.

Track every owned backend PID, backend_start, run-unique application name, target/role, expected query and blocker identity. Release barriers in finally and cancel/drain owned work before closing all connections. Before each lazy SQL query, cancellation, drop or close is dispatched/awaited, check remaining absolute cleanup allowance. Constructing a lazy query or racing an already-started operation against a timeout is not a dispatch bound. Do not dispatch new cleanup work after expiry. An independently needed cleanup connection must pass the same target guard within the remaining allowance.

Never cancel by constant application name or broad role. Attempt all bounded cleanup/global/environment restoration without masking the primary failure. Uncertain cleanup, unresolved owned work, unexpected sessions/profile, identity mismatch or missing receipts means HOLD: preserve the target and report the uncertainty rather than drop unowned objects or assert clean completion.

## Review and release

Independent plan review precedes exact source GO. Source review must inspect the five expressions, explicit lock ordering, transparent observer, actual blocked query, migration/guard pins, timeout hierarchy and cleanup dispatch ownership. Root alone then grants any fresh native execution, after its exclusive heavy window. Actual native receipts must show live/expiry/rollback behavior; author claims or synthetic mocks are not native evidence.

This package preserves existing Identity responsibility, retention/deletion/history policy and default missing upstream composition. It opens no provider, purchase, financial or schema authority. This action writes only this new plan document, with no source changes, tests, database/provider calls, target creation or commit.
