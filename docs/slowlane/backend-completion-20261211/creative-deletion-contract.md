# Minimal captured-output deletion contract — proposed freeze

11 December 2026. Source inspected only in `/Users/mf/.codex/worktrees/creative-captured-output-deletion-20261211/fastlane-proj`. No source edits. Root selected immutable admission + archived/committed pending; this proposal supplies the smallest shared shape for admission/schema and default-worker/finalizer owners. Current-scope reviewer is checking final lock/constraint details in parallel.

## Public input and output

Proposed documented DELETE `/api/workspaces/:workspaceId/creative/media/:mediaId`:

- Strict body `{ expectedVersion: positiveInteger }`.
- Existing Creative Idempotency-Key extraction/bounds; key is opaque text, never a storage key. Reuse the existing convention instead of imposing a new UUID-only API.
- Current authenticated workspace member, normal mutation-origin guard, same real supplied AppTx. Requester may differ from original generation actor.
- Accepted response `{ deletionId, assetId, sourceVersion }`, derived solely from immutable row. Return the same receipt/202 on an exact replay, including after completion; no mutable status in this command receipt. Existing media/status read and original terminal evidence establish current completion. No new read endpoint/status machine.
- Scoped replay lookup precedes current media CAS/readiness validation but follows current membership/origin authorization. Changed target/version/requester with the same workspace key conflicts. A second key for an already admitted output conflicts (one operation per output; no alias table). The original key continues to replay.

## One new immutable table

Proposed `creative_generated_output_deletions`:

| Column | Type | Purpose |
| --- | --- | --- |
| id | uuid PK default random | Admission receipt identity, returned to caller. |
| workspace_id | uuid not null | Tenant boundary and composite FKs. |
| media_id | uuid not null | Exact captured generated asset. |
| source_job_id | uuid not null | Original captured job; worker authority scope. |
| source_media_version | integer not null positive | Expected ready media version before admission. |
| archived_media_version | integer not null | Exact admitted archived successor; CHECK archived_media_version=source_media_version+1. |
| requested_by | uuid not null | Current authenticated member who admitted deletion. |
| idempotency_key | text not null, same API bound | Stable workspace-scoped command replay; requester bound separately. |
| request_hash | varchar(64) not null lowercase hex | Existing canonical command hash over protocol + workspace + media + expectedVersion. |
| capture_receipt_id | uuid not null | Existing immutable `terminal_proof`, attempt `terminal:captured:captured_output`; stores original exact capture lineage without copying object JSON. |
| audit_id | uuid not null | Same-AppTx genuine `creative.media.deletion_requested` event binding. |
| created_at | timestamptz not null default DB clock | Receipt timestamp only; no scheduling authority. |

Unique `(workspace_id, idempotency_key)` as Root favors; command kind is implicit in table. Replay additionally requires same requester/body, so another member reusing the key conflicts. Unique `(workspace_id, media_id)` and `(workspace_id, source_job_id)` because this increment accepts exactly one captured output per job. Add unique `(workspace_id,id)` for composite reference use if needed. Composite FKs to media, job, receipt, and existing audit row locator; requester references existing user identity. Use RESTRICT/no-action, never cascading removal of proof. No mutable status, completed_at, deletion approval, copied funding/object fields, separate cleanup key, new enum or new receipt protocol.

INSERT guard verifies same tenant/job/asset, source_media_version equals pre-admission ready version, genuine current member and genuine audit; exact original captured receipt is settled, not merely present. UPDATE/DELETE/TRUNCATE immutable guard preserves admitted evidence. If any required current state can only be checked after media archival, use the deferred admission validator for final state and a before-insert original-ready check while caller holds media lock. Historical membership is not re-required for subsequent worker completion.

The capture receipt's immutable payload already carries original asset ID, object key, signed object version, checksum, measured byte size and writeReceiptId. Join that exact confirmed PUT receipt to recover write attempt key; compare with original one-object result manifest, generated-output intent, allocation and current media. No new field duplicates those identities. Existing paid/Pilot capture settlement evidence must reference the selected original receipt. Do not select an arbitrary `captured_output`-shaped JSON payload without its real ledger linkage.

## Admission atomic transition

Under agreed locks and verified zero live dependent holds:

1. Match original one-object `output_verified` + `captured` job and media context generated_output, quota family generated, ready/committed/complete, exact immutable original capture/object/allocation/funding lineage. Reject unknown writes, running materialization, unrelated storage and retained references.
2. Append genuine admission audit; INSERT immutable row using source version.
3. UPDATE this exact media to `status='archived'`, retain `quota_state='committed'`, keep `upload_state='complete'`, preserve immutable object/accounted identity, increment mutable version once. All private ready/reference readers now fail closed.
4. Mark only existing materialization intent index0 `cleanupState:'pending'`, preserving original writeAttemptKey/object key/signed version and manifest. Do not rewrite captured execution or financial settlement.
5. INSERT/replay exact original outbox kind cleanup / operation_key `creative:<sourceJobId>:output-cleanup`, due now. No provider/delete call inside admission transaction. A conflicting existing work identity is validated, not silently repurposed.

All five commit/rollback together. The immutable deletion row is the permission, not archived status or cleanupState alone.

## Shared worker shape: one derived boolean

Extend `ExistingEffectJob` with optional `has_captured_output_deletion?: boolean` (default false). Both claim and ordinary existing-effect scope projections derive it from the same real persisted admission validator, e.g. `creative_generated_output_deletion_is_bound(workspace_id,job_id)`; never pass it from public input or treat JSON as proof.

This predicate confirms immutable row + original capture/object/job/allocation/funding lineage and **one of**:

- pending: media archived/committed at exactly archived_media_version, allocation used, job output quota committed;
- completed: media archived/deleted at exactly archived_media_version+1, allocation released with exact real deleted-output terminal proof, job output quota released.

The captured action/paid credit stays captured in both. Completed binding remains true to let a reclaimed worker reuse committed delete receipt and finish its original outbox after terminal commit. The predicate must not re-require requester membership. It also must not infer current permission from `source_media_version == media.version`: current version advanced at admission/finalization. It validates source and successor versions at insertion, then uses archived_media_version for pending or its single finalizer successor for completed, alongside immutable captured identity. Do not change captured object/proof to include the new mutable version.

Captured cleanup eligibility is: verified boolean + job output_verified/captured + original cleanup work identity + pending/complete index0 marker; preserve all existing token/fence/expiry and original Pilot funding binding requirements. This branch only grants worker_read, claim_existing_work, output_cleanup, outbox_complete and the existing scoped terminal coordination needed to decommit. It never grants provider_result, generation dispatch or a new action release.

`GenerationJob` need not gain copied admission/object fields if SQL scopes enforce the predicate for every cleanup read/write and runner already gets materialization intent. If the worker needs admission ID for audit, add a single optional ID derived with the predicate, not a caller-provided request object. Prefer no extra field until demonstrated necessary.

Both default captured-worker and failed-output cleanup share existing materializer and delete evidence. The worker calls existing terminalSettlement.release under current fenced claim; it must not call old paid credit-release fallback for a captured cleanup. No new quota hold or generation action settlement.

## Required minimal schema/finalizer adaptation

Current `creative_media_generated_output_check` permits only committed+ready OR deleted+archived. Add archived+committed to its representable local shape; it cannot contain cross-table lookup. Add narrowly bound deferred validation to require exact immutable admission for that extra state, leaving ordinary ready/deleted states under their current original-lineage rules. Do not globally allow archived used objects.

Both `creative_pilot_generated_visibility_validate` and paid `creative_generated_output_visibility_guard` currently treat any archived media as deleted/released. Preserve all existing captured/action/quote/object/byte checks, then accept archived+committed only with bound admission + used allocation + committed job quota. Existing archived+deleted still requires actual released allocation/proof. Attach appropriate deferred validation to new admission and relevant media/job/allocation transitions so early `SET CONSTRAINTS ALL IMMEDIATE` cannot create a false permanent exemption.

Existing TS finalizer `generated-output-terminal-evidence.ts:1690` updates only ready media. Extend that UPDATE to accept either existing ready+committed compatibility OR admitted archived+committed under exact immutable admission binding, then set archived/deleted. The old direct terminal test path remains compatible only where existing original proof permits it; the new public path uses admission. Its alreadyDeleted replay path remains exact and original job/action settlement stays captured. Derive completion from media quota + genuine terminal proof; do not update request row.

No applied migration rewrite. Root allocates next migration and model/snapshot generation. Admission/schema owner changes new table/guard/local check and their SQL source mirrors; worker/finalizer owner changes existing claim/effect projections, materialization persistence and finalizer. Agree one shared SQL predicate name before work so owners do not duplicate guards.

## Lock boundary and freeze conditions

Admission uses workspace/Identity then existing funding/account order then deterministic authoritative producer locks, aligned with real Billing terminal and consumer order. Scope reviewer is finalizing exact sequence. No stale-membership/raw caller transaction bridge. Retain writers must acquire the same authoritative media lock before deciding ready; a waiter behind archive rechecks state.

Required hold families remain the already approved actual consumers: unreleased standard distribution, active Publishing review, Instagram derived-copy/parent lineage, live Brand associations, live sets/persona bases and actual submitted input dependencies. Query actual records/owner policy; do not add a generic fictitious hold table. New row records admitted permission, not an alternative consumer registry. Each zero-hold check and competing actual consumer must be covered by native two-connection tests. No activation until reviewer confirms all relevant writer locks and parent/source relationships.

Exact object DELETE ACK/absence confirmation comes only from existing controlled R2 SDK adapter. Unknown/lost ACK keeps archived+committed and all charged bytes; immutable request/outbox remains recoverable. Do not infer a receipt from HEAD404 or grant automatic recovery the adapter cannot establish. Persisted exact confirmation replays after restart without another deletion; real decommit preserves original50/10 used actions.

Freeze choices for Root: table/predicate names; API receipt shape; exact idempotency-header bound from existing utility; final lock trace and live-hold predicates; migration allocation. Root has additionally specified binding original and admitted successor media versions; archived_media_version above makes that explicit without changing captured proof. No extra product-policy approval is requested by this document; it is a source interface coordination checkpoint.
