# Resumed independent Planning source review

Reviewer assignment: **gpt-6.1-sol / medium**, task `/root/sol_resume_review`. This records the requested assignment, not independently measured model telemetry. Review date: 2026-10-26 UTC. The reviewer made no implementation edits and ran no tests; GitHub source access was available and terminal execution was unavailable.

## Scope and evidence

Full resumed source review is pinned to integrated `8ebb082bd36b2afc8c05270ae981445c58bdb7a9` in f1shyfang/fastlane-proj, not the older Planning-only checkpoint. Read program.md, shared-contracts.md, ui-ownership.md, apps/web/AGENTS.md, Planning PRD/specification/plan/reviews and actual Planning source, plus relevant Identity, Publishing and Performance interfaces. Unpublished local `44a0d4c` was inaccessible; no inspection or closure is attributed to it.

Root separately reported Planning native 3/3 and full-suite 507 passed, one fixture failure, 65 skipped, with the final fixture subsequently fixed. Those are coordinator-supplied results, not this reviewer's tests; they do not establish that later prepared commits were executed.

Verdict for 8ebb082: **changes required; domain completion remains open**.

## Findings at integrated 8ebb082

Paths below are relative to apps/web/src/modules/planning unless stated otherwise. Line numbers refer to the pinned integrated commit.

| ID | Severity | Source finding and required correction |
| --- | --- | --- |
| R1 | High | postgres-relay-store.ts:767–777 finishes settlement by rediscovering its request through listSettlementCandidates(100), returning silently if absent. relay-runtime.ts:87 excludes live running leases; pendingSettlements():735–738 has just assigned a live 60-second lease. Normal immediate finish therefore cannot find a request with only that settlement. Use exact persisted settlement/request/attempt/reservation and token bindings, independent of runnable discovery. |
| R2 | High | relay-runtime.ts:99–111 puts all job mutations under Identity withServiceWorkspaceMutation, which rejects revoked initiators. postgres-relay-store.ts:99,281,719 have no per-candidate error isolation. A revoked head candidate can stop later work. relay-worker.ts:420–430 also requires new authority before reconciling already-submitted effects. Implement the program's narrow genuine service-capability terminal helper; retain immutable operation/provider/reservation bindings and exact fences, and never grant redispatch/content attachment after revocation. |
| R3 | High integration | Default identity-runtime.ts:21–28 supplies null snapshot/unavailable approval verification. Campaign audience/account PATCH validation and relay-policy enablement remain unavailable; angles/suggestions/proposals fall through at963–975. The explicit failures are honest but supported planner/review journeys remain incomplete. Bind locked Planning angles plus current Intelligence and owner-approved Publishing validation in the supplied AppTx. |
| R4 | Medium | D5 remains partially open in8ebb: unconditional success audit after replay at identity-runtime.ts:319 objective,379 campaign create,540 patch,630 archive/revise,889 preferences,952 policies. Repository replay returns prior results; settings-repository.ts:101 does likewise. Thread/message/rename/cancel/retry already use changed gates. See narrow prepared correction below. |
| R5 | Medium | relay-runtime.ts:60–70 combines pending, expired and unknown requests in one globally ordered maximum20 discovery window. claim() and claimReconciliation() use the same pool but mutate different subsets. Ineligible unchanged or revoked entries can occupy the window or abort processing. Separate eligibility classes, advance deferred work and isolate rejected candidates. |
| R6 | Medium | relay-runtime.ts:36 reads PLANNING_RELAY_MODEL although reviewed docs name PLANNING_RELAY_GATEWAY_MODEL. Align production configuration; documentation-following deployments otherwise get a null gateway. |
| R7 | High | relay-runtime.ts:44–45 sends nonnull actorUserId with actorKind system. Actual shared lib/audit.ts rejects every event unless system exactly corresponds to null actorUserId. The first such audit rolls back its job transaction. Align genuine actor semantics and test using real appendAudit, not only an injected event collector. |
| R8 | High | scheduleReconcile():606–623 updates only the request, leaving a dispatch_possible attempt unchanged. claimReconciliation():317–328 demands phase unknown, so the subsequent recovery throws RELAY_RECOVERY_ATTEMPT_MISSING. Atomically persist fenced attempt unknown/remote operation together with request scheduling. Preserve cancellation/stale-result fences and support repeated pending reconciliation. |
| R9 | High | recordReservation():350–378 can return false after an externally created reservation when cancellation/lease/authority changed. relay-worker.ts:259–268 then queues release, but enqueueSettlement():882–897 requires that same reservation already be recorded on the attempt and throws otherwise, rolling back its outbox insert. Persist and reconcile genuine returned reservation evidence through the narrow terminal path without authorizing dispatch; reject forged/foreign bindings. |

Root separately confirmed that current0005 lacks direct Identity workspace/user FKs; this remains a schema completion requirement. Existing composite domain tenant constraints do not substitute for those direct owner references. Do not infer inaccessible44a fixed the remote migration.

## Verified composition positives and owner requests

Recommendation intake uses the actual supplied AppTx, rechecks requireWorkspaceInTransaction, locks workspace/request key, and writes draft, receipt and audit atomically. Performance's integrated planning-adapter directly calls the exact exported API and starts no transaction. Replay returns the persisted receipt before creating another draft. This is source evidence, not executed race/rollback acceptance.

PublishingRepository constructor takes AppTx/workspace (publishing/infrastructure/repository.ts:20–24), listAccounts():26–52 returns scoped account/credential-readiness metadata and findAccount():457–468 scopes the record. Its public composition.listAccounts starts another transaction and must not be called from Planning's held transaction. Publishing should supply an owner-approved same-AppTx readiness/version/locking resolver for review, approval and policy enablement; Planning must bind it rather than duplicate provider eligibility.

Actual user API catch-all imports planningIdentityHandler. Internal runner is separately service authenticated and bounded. Default sends pass executionAvailable:false; retries and runtime Billing/authorization remain unavailable. These prevent fabricated live success but do not complete configurable dispatch acceptance.

Required owners: Planning for D5, queue, settlement and scheduling; Identity/Planning for terminal reconciliation authority; Publishing for same-AppTx account readiness; Billing for actual reservation/settlement binding; root for ordered schema integration, scheduling and native/browser verification.

## Narrow D5 correction review

Prepared final commit **2d6ea1851f9fc9571bcb7271d49fa492b901cdae**, owned baseline2adab7be2002a38595e62504972a364fd0ef061b; earlier reviewed draft e4bbe997066bd13db885dc530a673886418fd063.

**PASS for narrow source logic; execution acceptance pending.** Per-dispatch mutationApplied is created inside the guarded Identity transaction. Optional repository/settings callbacks fire after awaited receipt-result persistence. Exact replay returns before completion callback. Eight formerly unconditional objective/campaign/settings audit branches are gated; audience early-replay and existing thread/message changed gates remain. The duplicate archive/revise gate in the draft was removed. No callback flag or new changed:true field is serialized into receipts or returned DTOs. Authentication remains before replay, and audit failure still rejects the same transaction as business/receipt writes.

The authored test checks objective and campaign-create callback counts, equal replay DTOs and absence of changed. It does not exercise actual audit-row counts, settings/transitions, concurrent dispatcher instances or audit-failure rollback. No tests were run. Current raw PGlite fixture matches the current migration; once direct Identity FKs are integrated it must reuse valid owner fixtures rather than relax production constraints. Minor checkpoint SHA/formatting nits were relayed separately.

This narrow PASS closes the source-level D5 defect only for the prepared patch; it does not mark8ebb or the entire Planning implementation accepted. Later Relay patch e1c6f27276b58c2125534c785acbec48cb375812 is under separate review and is not included in this disposition.

This review explicitly supersedes the D5 checkpoint's stale preparedSHA bb07d9eb2cd8569e2ce65410a1cb1ae6a52de02d/final-review-pending wording: the actual narrow source PASS is2d6ea1851f9fc9571bcb7271d49fa492b901cdae, with no execution PASS. Root-reported native3/3 does not establish missing direct Identity FK coverage. GitHub lookup of unpublished44a was reported by root as422; its contents remain uninspected.


## Relay follow-up source review — 2026-10-26 UTC

Reviewed immutable relay patch **4beeec16f079be8192dae406afc4a1ef4df40449**, based on owned branch head **2d6ea1851f9fc9571bcb7271d49fa492b901cdae**. Independent reviewer assignment: **GPT-6.1 Sol / medium**, task `/root/sol_resume_review`; this records requested routing, not platform telemetry. **PASS for narrow relay source logic. No tests were run.**

The patch carries the claimed settlement initiator in its DTO and completes only the exact request, attempt, reservation, live lease token, unexpired outbox lease, and current request actor inside the same service workspace transaction. Completion no longer rediscovers an eligible settlement candidate, so a just-claimed live-running settlement can finish. The regression source uses the production candidate eligibility filter and checks stale-token no-op before successful completion. The service audit event uses the real initiator with user actor semantics. Model configuration accepts the documented `PLANNING_RELAY_GATEWAY_MODEL`, with the former variable as fallback.

Scheduling now locks and checks the exact live, uncancelled request before atomically moving the matching dispatch attempt to `unknown` and persisting the operation ID; it accepts both `dispatch_possible` and repeated `unknown` recovery phases. Test source covers initial scheduling, repeated scheduling after lease reacquisition, and expired/cancelled no-op paths. Late reservation settlement queueing binds the returned reservation ID to the exact attempt in the same transaction before inserting its outbox release. This is a narrow durable-binding mechanism only; it does not prove a genuine Billing reservation or close the terminal/revoked-initiator workflow.

The source tests were authored but unrun. Exact targeted commands for root verification:

```sh
pnpm --filter @repo/web exec vitest run src/modules/planning/application/relay-worker.test.ts
pnpm --filter @repo/web exec vitest run src/modules/planning/infrastructure/postgres-relay-store.test.ts
```

R2 terminal reconciliation for revoked initiators remains open and requires the explicitly scoped `planning.jobs.run` helper with immutable provider/reservation bindings and no redispatch or result attachment. R5 queue starvation/fairness remains open. A genuine Billing adapter/proof remains unavailable, so do not claim Billing settlement or Planning domain completion. Root integration, native concurrency, browser, migration/FK, and production-runner acceptance are separate gates.
