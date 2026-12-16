# Substantive review finding: retry metadata reverses the owning invalidation lock prefix

Disposition: SOURCE FINDING, actual native reproduction pending. Root has reopened prior W03 source approval and blocked PR125 merge pending reproduction/repair. Earlier exact-head source/evidence integrity attestation remains true; this finding concerns runtime lock ordering, not changed hashes. Read-only reviewer: no edits, tests or database effects.

Affected production path exists in PR125 at760f9e14 and is reused by the current retry/backoff checkout. IntelligenceRepository.recordPlanningInvalidationFailure directly UPDATEs intelligence_invalidation_outbox by workspace/event/planning/unacknowledged scope (olddrizzle-repository.ts:1095–1104; currentretryversion around1122–1131). Its sole worker caller opens a fresh capability-checked transaction only after delivery transaction rollback. This separation is correct but does not itself acquire the owning workspace lock before the event update.

Actual canonical0044 intelligence_planning_outbox_identity is a BEFORE UPDATE row trigger. Its intelligence_planning_outbox_guard immediately calls planning_research_lock_prefix(NEW.workspace_id), which locks identity_workspaces FOR UPDATE then intelligence_workspace_state FOR UPDATE. PostgreSQL locks the target UPDATE tuple before executing the row BEFORE trigger; therefore this writer can hold the outbox event tuple while waiting for the workspace prefix. The ordinary actual deliverPlanningInvalidation coordinator has the opposite order: identityworkspace→Planningresearchprefix/state→reloadPlanningInvalidation outboxFORUPDATE→receipt/use application/ACK.

Concrete cycle with the same genuine pending event:

1. Connection A begins and acquires the real workspace/state prefix, as the normal coordinator does, then pauses before outbox reload.
2. Connection B invokes the actual repository failure metadata method in its own transaction. UPDATE locks the event tuple; the unchanged actual0044 BEFOREtrigger waits for A’s workspace lock.
3. Observe B waiting for A via exact owned pg_blocking_pids/session identity before advancing A. A then invokes the actual coordinator/reloads that exact event. A needs B’s tuple lock while B needs A’s workspace lock.
4. PostgreSQL should report40P01 deadlock to one participant (or the existing tighter locktimeout may expose55P03 first). Both outcomes demonstrate the inverted prefix; source alone is not claimed as an already executed reproduction. Roll back both owned transactions and verify the original pending event/use/receipt/audit/accounting state remains unchanged.

This is an actual public service writer/consumer pair, not privileged arbitrary database tampering or a hypothetical universal trigger gap. It can turn an otherwise safe concurrent cleanup/retry attempt into a failed worker invocation and roll back durable retry progress. The exact runtime result and severity are to be grounded by C’s allocated native reproduction; no new ownership/retention framework is requested.

Finite repair candidate AFTER meaningful RED: acquire the existing exact identityworkspace→intelligencestate prefix before UPDATE in this failure-metadata transaction. repository.lockWorkspace alone is insufficient because it only INSERTs/locks intelligence_workspace_state; it does not acquire identityworkspace first. Use the existing exact prefix/owner port or explicit equivalent, without requiring current owner membership for retained cleanup. Preserve capability checks before/after, safe fixed metadata, pending-event tenant/destination scope, separate transaction after delivery rollback, bounded backoff, no guessed ACK and immutable original receipt.

Meaningful native regression should repeat the observed lock schedule through actual canonical triggers and real event producers. With repair, B should wait on the prefix before obtaining the event tuple, so A’s actual coordinator completes and ACKs. B then observes acknowledged state and performs a no-op, with no retry marker/attempt overwrite after ACK. Test both actual no-deadlock completion and stable receipt/audit/action/accounting state; do not replace the real guard or mock positive acknowledgment.

Root instructed C exclusive allocated native reproduction and B no repair until RED. If confirmed, narrow fix and regression must be applied to PR125 as well as the new retry branch, followed by relevant native/portable checks and new-head CI. New0046 generated column/index source review is nominally PASS and unrelated to the inversion; native catalog parity and populated32→33 acceptance remain pending independently.

## Confirmed RED and PR125 closure

Actual40P01 was confirmed by C’s real coordinator/repository two-connection native schedule in w03-retry-native-lock-real-red.log. Independent narrow PR125 source repair and final11native/37portable GREEN review is /tmp/backend-w03-pr125-lock-repair-review-20261211.md, with exact source/evidence hashes. This supersedes the original pending disposition for the reviewed PR125 repair only; the separate retry branch acceptance remains pending its full proof.
