# Planning Relay repair — proposed bounded cloud plan

Date: 2026-10-26. Planning author: GPT-6.1 Sol / medium. **PROPOSED, NOT GO.** Fresh independent Sol medium plan review, explicit root ownership and exact-base checks precede Luna high implementation. The new master alone integrates and accepts. No tests, installs, database/environment/provider/network operations or source edits were performed by this planner; only this plan document is written. Root's combined suite is running; C1b and metadata A1 have separate off-branch owners. This plan grants no competing heavy job.

## Exact source and evidence

Inspected accepted root `dd1ff8fd60dd27297e9120476f01db6983808f37` in `/workspace/slowlane-cloud-master`. Planning module source has no delta from transfer `49c28b535e14049ac63bc78f8ab96661f5a6be15`. It is **not** equal to reviewed domain checkpoint `4beeec16f079be8192dae406afc4a1ef4df40449`. Historical narrow source approval of4bee does not approve its whole ancestry, current integration or new amendments.

Read current PRD/specification, received handoff and actual Relay runtime/store/worker/tests; compared exact4bee source against root. The4bee comparison spans ten Planning files including unrelated Identity-runtime/D5, repository/settings and native-fixture changes. Recover only the explicitly scoped Relay hunks below, not the whole branch/diff. Preserve integrated fixture corrections. Do not recover unapproved `3989895b29d1c60671043e10067339bb0923aa13` wholesale or reconstruct memory-only terminal helpers. Transactional Performance recommendation intake already exists and is outside scope.

Product basis: Planning specification worker/attempt sections require write-ahead dispatch evidence, no automatic resend after ambiguity, read-only provider recovery, exact live lease/CAS, current authority before content attachment, cancellation protection and durable Billing reservation/settlement provenance. Later domain addenda require actual configurable gateway, genuine Identity service capability and Billing-backed reservation before billable dispatch. Missing providers remain unavailable; no model/vendor/supplier protocol is selected here.

## Confirmed defects at the inspected root

1. **Recovery phase mismatch:** `scheduleReconcile` changes only the request to failed/OUTCOME_UNKNOWN and clears its lease. An originally pending provider response can leave the attempt `dispatch_possible`; `claimReconciliation` later requires attempt phase `unknown`, finds none and throws `RELAY_RECOVERY_ATTEMPT_MISSING`, rolling back that claim. The reviewed4bee slice atomically changes the exact attempt and request and supports repeated scheduling.
2. **Settlement completion depends on rediscovery:** `finishSettlement` rereads `listSettlementCandidates(100)` before acknowledging an already claimed settlement. Legitimate completion may be omitted if it falls outside that window. Its current UPDATE lacks exact request/attempt/reservation and unexpired-lease predicates.4bee adds persisted initiator and exact-binding checks.
3. **Late reservation release can roll back:** `enqueueSettlement` inserts the outbox before ensuring the exact attempt is bound to the supplied reservation. The final attempt UPDATE can return no row and throw, undoing the intended durable cleanup.4bee binds the previously null reservation to the same exact attempt first and rejects a different reservation.
4. **Actual audit and configuration mismatch:** runtime passes nonnull `actorUserId` with `actorKind:'system'`; shared `appendAudit` rejects that combination. It also reads only legacy `PLANNING_RELAY_MODEL`, while the spec declares `PLANNING_RELAY_GATEWAY_MODEL`.4bee uses user audit semantics for the current member-fenced path and documented key with legacy fallback.
5. **Queue-class starvation:** dispatch/expired-work cleanup and reconciliation use the same ordered `listCandidates` window, capped20 by runtime. A prefix of one class can exclude another indefinitely. Settlement candidates are a separate list but have independent window/ordering issues; root's candidate100 rediscovery does not prove fairness.
6. **Candidate/batch isolation:** claim, recovery claim and settlement claim await current-member authorization without isolating expected per-candidate denial. A removed initiator can abort processing before other candidates/classes progress. In the worker, authorization and some store failures likewise occur outside per-job error isolation and can abort later recovery/settlement phases.
7. **Revoked terminal authority:** all store mutations use `withServiceWorkspaceMutation(...,'member',...)`; reconciliation also calls current job authorization before provider lookup. Previously dispatched work and existing settlement acknowledgement can become inaccessible after removal. Ordinary content attachment must remain current-authorized; financial/effect observation needs a different narrowly proven path.
8. **Unknown settlement has no recovery path:** failure sets settlement outbox state `unknown`; discovery and claim select only pending/expired-running. Simply treating unknown as pending would retry potentially financial effects through a port with no explicit authoritative lookup/idempotence proof. Do not silently reset it or claim it repaired by the other fixes.

These are source-confirmed defects/limits, not newly executed failures. Default runtime authorization always returns unavailable and Billing reserve is unavailable; those internal composition gaps are distinct from absent gateway credentials and currently prevent genuine default dispatch.

## Package R1 — smallest independent reviewed recovery slice

Implement from exact accepted root (or a newly recorded descendant after staleness review), in one root-assigned isolated worktree. Only six files:

1. `apps/web/src/modules/planning/application/relay-worker.ts` — add persisted `initiatorId` to RelaySettlement; no Billing port/policy changes.
2. `apps/web/src/modules/planning/application/relay-worker.test.ts` — align typed fixtures and preserve existing dispatch/unknown behavior.
3. `apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts` — recover only4bee's schedule/attempt atomicity, exact settlement completion and late reservation-binding hunks; harden exact proof where current review requires it.
4. `apps/web/src/modules/planning/infrastructure/postgres-relay-store.test.ts` — meaningful real SQL regressions, adapting reviewed4bee tests without replacing root fixture corrections.
5. `apps/web/src/modules/planning/infrastructure/relay-runtime.ts` — documented model-key precedence/legacy fallback and valid audit actor semantics only.
6. `apps/web/src/modules/planning/infrastructure/relay-runtime.test.ts` — new focused environment-selection/audit-wiring regression, restoring synthetic variables and using genuine audit validation where feasible.

No current-member boundary relaxation, terminal helper, fairness redesign, producer factory adoption, gateway protocol edit, schema/FK/migration change, UI/routes or D5 command/audit callback recovery belongs in R1. Existing D5 command callbacks are a separate plan with their own file owners; do not pretend the full4bee domain is admitted by R1.

R1 invariants: exact request/workspace/persisted initiator/attempt/reservation identity; live matching lease and expiry; no cross-request settlement; original idempotency keys and immutable action/delivery/units/reason; missing/mismatched proof is a safe no-op/conflict with no financial call or successful audit. Completion UPDATE must compare the claimed action/economics as well as identity before using its outcome to update attempt state. Request/attempt/outbox/audit changes must be atomic. Lease loss never implies permission to reserve, redispatch or release an unrelated reservation. New scheduling of unknown never changes it into safe-to-retry dispatch.

Tests: pending response→scheduled unknown→successful recovery claim; repeated pending reconciliation retains claimability; stale/wrong attempt/expired lease cannot change state; request change without attempt update rolls back. Claimed settlement completes without any candidate rediscovery and rejects wrong initiator/request/attempt/reservation/action/proof/lease. Late same reservation binds once, changed reservation conflicts, rollback leaves neither partial outbox nor false audit. Real shared audit accepts corrected user event. Declared model wins when present and legacy remains compatible; missing/blank required configuration stays unavailable with no provider call. Do not weaken assertions to accept raw JSON strings or fabricate AppTx evidence.

## Package R2 — queue-class separation and bounded isolation

Separate plan/review after R1, limited initially to Relay runtime/store/worker and their three test files. Replace the shared mixed discovery window with explicit class-specific pending-dispatch, expired-attempt recovery and provider-reconciliation discovery. Settlement discovery remains separate and acknowledgement never rediscovers a candidate. Every class receives a reserved bounded service budget per invocation, independent of dispatch admission/configuration. Preserve max5 external execution claims and bounded SQL scans; accounting must distinguish cleanup/lookup from new dispatch.

Use deterministic ordered paging within each class and explicit eligibility predicates; never claim global fairness merely because a query uses LIMIT or scan multiplier. Tests must exceed the old20-item mixed prefix, include revoked candidates before valid work, and prove recovery/settlement progress while pending work remains. Expected Identity denial/stale candidate may be isolated; unknown SQL/audit/integrity failures must remain observable and never be converted to success. One failed candidate cannot skip all other class phases.

A finite scan restarted at the same denied prefix can still starve. Before R2 GO, reviewer/root must accept an explicit persistent progress policy using existing eligibility/next-attempt state under the proper authority, or a root-ratified cursor contract. A process-memory cursor or simply increasing20 to100 is insufficient. Do not add a migration or weaken authorization to conceal this design dependency. Terminal candidates after removal depend on R3; R2 alone cannot claim them processed.

## Package R3 — separate terminal-proof contract amendment

Requires its own independent plan PASS before implementation. Proposed private scope: Relay worker/store/runtime and tests plus new domain-local `relay-terminal-workspace.ts` and its tests; a native terminal integration test is necessary. Shared Billing/Identity source remains untouched.

Use actual genuine enabled `planning.jobs.run` capability assertion and actual caller-owned AppTx from `getDb().transaction`. Do not call the current-member resolver for a terminal-only transaction, mint an Actor or counterfeit ServiceWorkspaceContext, or pass a SQL facade off as AppTx. The SQL adapter may wrap that same real tx only after the terminal scope is proven.

Terminal proof must load immutable request/workspace/original initiator, exact attempt/ordinal, dispatch marker, remote operation identity, Billing reservation, safe outcome evidence and current request/attempt or settlement-outbox lease/fence from persistence. A caller-provided job is a locator, never authority. Missing/stale/conflicting tuples remain held. A claimed settlement also binds action/delivery/units/reason and exact live outbox token/expiry at selection and commit. Real service-purpose revocation before commit denies mutation.

Terminal lookup may only query the already recorded provider operation and persist safe original-attempt evidence/financial settlement intent. It cannot reserve, dispatch, create commands, accept suggestions/proposals, append assistant content, expose output or mark a canceled request succeeded. Current member/capability and normal completion CAS still control result attachment. Canceled/revoked requests retain original safe outcome/accounting evidence while recovered generated content is discarded/not exposed. No remote operation ID after a dispatch marker remains ambiguous/manual; no lookup key or provider idempotency capability is invented.

Separate these terminal methods from ordinary `withJob`; do not replace all store authorization with a purpose-only wrapper. Keep service audits valid (`system` requires null actor; original initiator remains persisted provenance) and audit metadata within current registered schema. No audit registration/shared helper changes are inferred.

Unknown Billing settlement recovery is **blocked on an actual root-approved idempotent settlement/lookup contract** bound to the persisted request/attempt/reservation/effect. Current injected `capture/release/retain` methods are not proof of genuine producer authority or safe repeated financial effects. R3 must not retry an unknown capture/release merely because its lease expired. Until owner contract exists, preserve durable hold and report the explicit gap. Real Billing consumer adoption is a separately assigned coordination package, not an invented adapter inside Planning.

R3 tests must prove actual current-member removal blocks new dispatch and content attachment but permits only exact submitted-effect lookup/accounting; no provider POST/reserve on terminal path; missing/wrong purpose and foreign original proof fail; current cancellation remains terminal; stale/expired/reclaimed leases cannot mutate; exact persisted Billing proof/unknown outcomes never auto-release or capture; real multi-session CAS/rollback and actual shared audit/AppTx forwarding. Deterministic injected ports remain unit evidence, not default composition/native acceptance.

## Execution, publication and remaining acceptance

After R1 source review, root schedules existing worker/store tests plus new runtime test sequentially; PGlite-heavy work must not compete with its combined/native/browser jobs. Proposed commands, not executed here:

```sh
pnpm --filter @repo/web exec vitest run src/modules/planning/application/relay-worker.test.ts src/modules/planning/infrastructure/relay-runtime.test.ts --maxWorkers=1
pnpm --filter @repo/web exec vitest run src/modules/planning/infrastructure/postgres-relay-store.test.ts --maxWorkers=1
```

Root alone grants native execution on a fresh exact local test target, records source/producer pins and commands/counts, runs typecheck/build/combined/UI gates and verifies remote publication. Do not reuse active C1b/metadata databases or installs. Embedded tests cannot prove real PostgreSQL lock/concurrency or genuine Identity transactions; existing weak native URL guards must not be treated as target approval.

Live gateway requires declared HTTPS endpoint/token/model actually implementing the documented Relay wire contract; no new environment keys, guessed vendor API, OpenAI provider or key provisioning is selected. Current unavailable authorization/Billing composition, owner-approved references/account readiness, current review snapshots/approvals, audience/angle workflows, policy/UI, D5 audits, direct Identity FK/catalog/migration evidence and real browser journeys remain explicit later gates. Shared contracts/migration numbering remain central. No whole-Planning acceptance follows from R1, R2 or historical narrow source PASS.

## Subsequent R1 scope amendment — real audit regression

After the initial six-file plan and source review, the required genuine shared-audit regression exposed a production registration mismatch. `registerAuditActions("planning", ...)` prefixes its keys, but the Relay key is already `planning.relay_job_changed`; runtime emits the singly prefixed action. Independent GPT-6.1 Sol / medium inspection confirmed the mismatch and approved this bounded amendment. Root now authorizes a seventh file, `apps/web/src/modules/planning/infrastructure/audit-actions.ts`, solely to change that key to `relay_job_changed`. Preserve its target/metadata rules and every other registration. No alias, test-only registration, shared audit helper, schema or broader D5 changes are authorized. The actual runtime event must pass real shared validation on the supplied transaction. This amendment is subsequent authorization; it does not claim the original six-file plan included this file.
