# Independent read-only cross-review of worker/finalizer and runtime

Reviewed B's current diffs in the Creative checkout, excluding my own admission SQL as an independent-review claim. No blocker found in the inspected B/runtime paths; native default-entry proof still required.

- Paid and Pilot effect policies only extend captured cleanup under SQL-derived persisted binding plus original cleanup work key/index0 marker. They keep original Pilot binding and existing failed/cancelled cleanup. The boolean is not copied from caller input.
- Both original-member and removed-member paths are covered: member repository claim/finish adds predicate; service existing-effect claim/read/evidence/outbox use predicate and original live lease/work scope. Existing getClaimedJob fallback uses worker_read and does not reinterpret requester as original generation actor.
- recordMaterializationIntent requires captured output_verified/captured, live lease, index0 and actual SQL binding. The predicate additionally checks exactly one original intent and unchanged key/version/attempt, preventing extra unsupported cleanup indices.
- Existing runner dispatches cleanup before its captured-job short circuit. Unknown storage errors leave materializer before terminalSettlement.release and reschedule original obligation. Existing R2 adapter's unresolved missing-ACK case stays charged; no new recovery proof is invented.
- Finalizer requires exact proof asset/sourcejob/reservation/key/signedversion/hash/bytes and committed quota, accepts the bound admitted archived path, then original fenced captured-job output quota update. Exact already-deleted proof replay remains. No original action release/capture call added.
- Root default runtime supplies real same-AppTx repository/service inside the new guarded handler. Generic injected compositions fail closed without an explicit admission port. Missing storage materializer leaves accepted work pending. Runtime additions do not require a provider dispatch for deletion admission.

Important coupled condition: frozen SQL predicate permits only genuine released-effect/deleted-proof transient before finalizer; deferred guards require final pending-used or final deleted-released state. Native rollback between quota release and projection must still demonstrate no committed intermediate state. Snapshot/prefix tests that execute new AppCreativeSql against pre0045 schema must not be mistaken for current-schema default acceptance; new predicate is installed only by0045.

No code was modified during this cross-review.
