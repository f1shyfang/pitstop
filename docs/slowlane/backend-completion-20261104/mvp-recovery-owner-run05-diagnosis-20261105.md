# Owner run05 diagnosis — saved evidence only

Run05 remains FAIL. No browser, app, Clerk, database, lifecycle, process, fixture or original result changes were made.

## Reproduced cause
Extracted the actual current assertPersistedRecovery, assertBaseline, assertOwnedIdentity, tableRows, equal and requireFact into an isolated Node VM. Supplied only saved run05 before/after, actual operation ID, receipt, actor/workspace IDs and collector hash. Unmodified assertion fails at `Exactly one correlated recovery audit required.`

A separate diagnostic copy of requireFact records predicates instead of throwing (only this /tmp harness, not production). It evaluates 34 invariants: exactly one fails, the audit count/correlation predicate. All remaining 33 predicates pass saved evidence. This replay does not prove reload, teardown or final cleanup, none of which ran successfully in the original failed owner journey.

## Concrete mismatch
The caller expects the entire new identity_audit_events set to contain exactly one billing opening audit. Saved evidence contains exactly two intended events:

1. identity.workspace.pilot_competitor_recovered — actor_kind user, matching actor/workspace, target_type workspace, target_id matching owned workspace, empty metadata.
2. billing.pilot.opening_recorded — actor_kind user, matching actor/workspace, target_type pilot_grant, target_id matching original grant, id matching successor header audit_id, metadata opening_id matching successor header and sequence number 2.

Actual source deliberately emits both: [identity recovery intent](/Users/mf/dev/fastlane-grant-recovery-20261105/apps/web/src/modules/identity/application/pilot-recovery.ts:116) appends the identity event after recording the operation, and [billing recovery opening](/Users/mf/dev/fastlane-grant-recovery-20261105/apps/web/src/modules/billing/infrastructure/pilot-repository.ts:4095) appends the billing event. [Existing migration integration test](/Users/mf/dev/fastlane-grant-recovery-20261105/apps/web/src/modules/identity/infrastructure/pglite-migrations.test.ts:853) requires exactly one recovery identity event.

This is a verification-helper expectation defect; saved evidence conforms to the two-event implementation. The observed teardown losses cannot be the cause of this earlier deterministic assertion failure. No claim is made that all other full-run gates would pass.

## Proposed minimal repair (not applied)
Require exactly two new audit events, exactly one per expected action. Fully validate the identity event's actor_kind, actor, workspace, workspace target and empty metadata. Retain every existing billing/header correlation check on the billing event. Reject missing, duplicate, extra, cross-actor, cross-workspace or mismatched events. Retain one exact recovery intent and all remaining durable invariants. No generic audit filtering that silently accepts extras.

After approval, replay the saved evidence against the repaired real assertion and run isolated negative mutations covering both audit tuples and cardinality. Preserve original run05 FAIL and require fresh independent review/live verification for the journey.

## Retained pure artifacts
- /tmp/mvp-recovery-owner-run05-diagnosis-20261105.mjs
- /tmp/mvp-recovery-owner-run05-diagnosis-20261105.json

SHA256 `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`: `b89d9e5a05a12f505550b12891634e3448a23a29cf1692d26be4c84095aa2adc`

SHA256 `/tmp/mvp-recovery-owner-run05-diagnosis-20261105.mjs`: `7edf682ce72fd159d98c6090ac86cf43f4935ca2866654b501588f861a0dab15`

SHA256 `/tmp/mvp-recovery-owner-run05-diagnosis-20261105.json`: `15b7d9fdb7bbff575c736852ba24bde305f77f1c2dcc40f73b770c16cf48cedd`


## Authorized repair and frozen review result

Parent authorized the proposed caller-only repair after the pre-fix diagnosis. Applied exactly-two cardinality and one-event-per-action partition, full identity tuple with empty metadata, and all prior billing/header correlations. No lifecycle/product source change. All other durable assertions unchanged.

Actual extracted repaired assertion passes the original saved before/after evidence. Twenty-three negative cases reject missing/duplicate audit per action, wrong actor/user-kind/workspace/action/target-type/target-id for each event, null metadata for each, extra unrelated event, unexpected identity metadata, wrong billing opening/sequence metadata and wrong header audit ID. Initial test draft selected the original enrollment billing audit in one negative; corrected the test selector to restrict to events absent from before, then all 23 cases passed. No source relaxation was needed for the test correction.

Node syntax and git diff --check PASS. No browser/auth/DB/lifecycle/native effects. Run05 remains FAIL; the pure replay does not retroactively establish reload or cleanup proof. Source frozen for independent review.

Final SHA256 `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`: `b9c042db766c8a67d0b489ea1f9f0f34e7d33324f35e5bef9d27663111d5d8e3`

Final SHA256 `/tmp/mvp-recovery-owner-run05-audit-regression-20261105.mjs`: `18b02e21c8131b9ad6042b240779f9c32a3ec36eb332e009d6d662c5583fbcb1`

Final SHA256 `/tmp/mvp-recovery-owner-run05-audit-regression-20261105.json`: `82411766e48a41d0fed5039fb3ec3da0a70c9be4f7668954410348e4a7cf1897`

