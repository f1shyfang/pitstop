# Independent owner-run05 audit assertion fix review

**PASS — bounded caller-only expectation repair.** No required fix found. This is source/pure-regression acceptance before a separately authorized fresh run, not a passing owner-recovery journey.

## Exact reviewed scope

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, HEAD `dd5b95500200e86c4cdf3369fa880dd507613923`.

Only dirty file: `.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`.

Exact reviewed SHA256: **`b9c042db766c8a67d0b489ea1f9f0f34e7d33324f35e5bef9d27663111d5d8e3`**.

Read the complete actual diff, surrounding assertPersistedRecovery invariants, diagnosis report, saved regression script, selected original run05 fields, actual Identity/Billing audit writes and the existing migration integration assertion. No product, lifecycle or other source change is part of this diff.

## Grounded mismatch and correction

`apps/web/src/modules/identity/application/pilot-recovery.ts:109–127` deliberately inserts the permanent recovery intent then appends exactly the Identity event `identity.workspace.pilot_competitor_recovered`, user actor, exact workspace target and empty metadata. Existing-intent replay returns without appending another event. The migration integration test at `identity/infrastructure/pglite-migrations.test.ts:853` explicitly expects exactly one such event.

`apps/web/src/modules/billing/infrastructure/pilot-repository.ts:4095–4120` separately appends `billing.pilot.opening_recorded` with exact pilot-grant target and `{sequence, opening_id}`, then binds its returned audit ID into the successor header. Thus expecting the entire newly added audit set to contain only one event was inconsistent with the actual product contract.

The repaired assertion at helper lines 402–410:

- computes the new audit set by ID difference from the original snapshot;
- requires its total size exactly two, partitioned into exactly one Identity recovery action and exactly one Billing opening action;
- checks the complete Identity actor/user-kind/workspace/workspace-target tuple and exactly empty metadata;
- retains the Billing audit ID → header audit_id, actor/user-kind/workspace/grant-target, opening_id → header ID and exact sequence 2 checks;
- rejects unrelated extras rather than filtering them out before cardinality validation.

Optional metadata access on the Billing checks converts missing/null metadata into a failed invariant instead of an incidental property-access exception; it does not permit missing values. All remaining original header/provenance/receipt/intent/snapshot, grant/slot/allocation preservation and unrelated-meter pointer/total assertions are unchanged. No accounting, source, admission, UUID, observer, stop, cleanup or outcome gate is waived.

## Independent safe validation

- Node syntax check: passed.
- Git diff whitespace/error check: passed.
- Read the retained saved-evidence regression script in full, then executed its actual VM-extracted assertion cases with only its final output-file write removed in memory. This avoided modifying the author's regression artifact or any failed-run evidence.
- The exact saved run05 before/after evidence passes the repaired assertion.
- All **23 negative variants reject**: missing/duplicate Identity or Billing event; wrong actor, actor-kind, workspace, action, target-type or target-ID for either; null metadata for either; unrelated extra; unexpected Identity metadata; wrong Billing opening ID/sequence; wrong header audit correlation.
- Regression output binds the exact helper SHA256 above and explicitly retains originalRunStatus `failed`.

Selected original run05 evidence still reports `status: failed`, failedStage `recovery-persistence-and-reload`, accepted delivery, exactly the two intended new audit actions, and no afterReload. Saved replay proves this assertion repair against actual persisted evidence; it does not retrospectively prove reload, final stop or automatic cleanup. Root's separate exact manual cleanup is context, not an action performed or newly certified here.

## Remaining gate

Original run05 must remain failed. A fresh independently approved source pin and Root-authorized native run remain necessary to establish the owner journey through reload and final cleanup. This PASS does not itself launch or authorize run06.

No browser, app, DB, auth/Clerk, provider, lifecycle/process-control, source/index/ref or original evidence writes occurred. Only this requested report was written; pure regression execution loaded saved JSON and extracted functions without executing helper top-level application code.
