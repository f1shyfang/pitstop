# W03 existing Planning invalidation default dispatch

Author implementation scope is only four files in `/Users/mf/.codex/worktrees/research-planning-default-delivery-20261211/fastlane-proj`; no commit/push, native/provider/browser effects or migrations. Root owns evidence/branch; C owns native suite/lease; A owns independent review. Seven criteria in w03-retention-dependency.md read before work.

Production files SHA-256:
- worker-runtime.ts:5a2ef7c2ce38d6f5f4b5ab41419407521e357b5598795503c779f4da4678b353
- drizzle-repository.ts:b0c8798e6e071aea34b957b7a09ebf6c4d86a5c34bdeff1bdd517e1c2b4e52d9
Portable files:
- worker-runtime-composition.test.ts:cddf64aa3952e8d79b01c4d34f69b53310005c68e032c0467c91a57689f9ee4d
- planning-invalidation-dispatch.pglite.test.ts:d4e11c82779f540b8fa098d9d12e1348dee0b60b7537000ef0cc7858beef6f1c
All paths above are under apps/web/src/modules/intelligence/infrastructure.

Before production edits, portable behavioral RED `/tmp/w03-default-portable-red-20261211.log` showed5FAIL2PASS: default delivered0 rather than1, unsupported oldest destination consumed the selected page, failure handling was absent and maxOutbox0 pending counts were not honest. An initial incorrect repo-root Vitest invocation had a server-only setup failure; the retained RED cited here is the corrected web-cwd run. C separately captured actual mounted default correction RED in `/Users/mf/.codex/verification/backend-planning-20261211/w03-default-native-red.log` and explicitly released production edit window before changes.

Default worker now uses the actual deliverPlanningInvalidation coordinator, retaining its controlled test override. Existing coordinator continues capability/workspace/domain lock→owning Planning application→exact receipt verification→ACK/system audit in one AppTx. No generic ACK/guessed success path or coordinator/schema replacement was introduced.

The repository selects only destination planning before bounded LIMIT and orders attempts,created_at,id. Each selected event is attempted at most once in an invocation. Unsupported destinations remain durable pending and cannot consume this page. Ambiguous Planning events fail safely: actual delivery transaction rolls back, then a separate capability-checked transaction increments attempts and sets only fixed content-free planning_invalidation_delivery_failed on the same tenant/event still pending for Planning. Next invocation prioritizes lower-attempt work; there is no recursive/immediate draining or invented timestamp/backoff schema. A concurrent successful ACK prevents the marker update. Marker persistence failure surfaces rather than falsely claiming progress.

maxOutbox0 or exhausted deadline skips queue selection/delivery. Actual pending count includes all destinations and is queried at each normal return after source/legacy/terminal work, avoiding a stale pre-work count. continuation combines real pending with existing Pilot/legacy continuation. This is an observation at query time, not a promise against concurrent commits. Existing default Pilot batch, considered/claimed/finished counts and remaining legacy maxJobs budget are unchanged. No new provider/Billing/Pilot admission is created by invalidation dispatch.

Portable proofs cover default binding and exact live AppTx/capability passthrough; preservation of Pilot counts/budget; rollback-before-distinct-failure-transaction; revoked capability preventing retry metadata; one bounded pass to later work; total pending including unsupported rows at zero budget; deadline exhaustion; final summary ordering. Minimal PGlite queue tests execute real repository SQL to demonstrate destination-before-LIMIT, failed-event attempts fairness, fixed safe error, unchanged pending status and foreign/acknowledged/unsupported marker exclusion. This minimal fixture is not affirmative Planning receipt/use authority; canonical native0044 suite owns that proof.

New-sharing readiness stays unchanged: default OpportunityReadiness unavailable, Planning/Scheduling research resolver unbound and privateClaimSharing false. No public readiness flag, policy framework, retention activation, private ingestion, provider dispatch or restore/TTL acceptance is implied. Unknown research commitments remain under existing terminal logic and are not refunded by this dispatch increment.

Verification: final portable3files37PASS (includes existing worker-runtime PGlite), targeted four-file Biome PASS, git diff--check PASS. Final typecheck result will be appended after completion. Native effects/receipt/ACK rollback/removed owner/cross-tenant/replay and actual mounted readiness proof belong to C/root; do not describe this source author as native executor. No complete W03/112 acceptance is claimed.
