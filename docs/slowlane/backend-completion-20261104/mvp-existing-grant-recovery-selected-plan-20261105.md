# Selected existing-grant competitor recovery plan

Status: selected architecture, pending independent feasibility/acceptance review. Not implementation GO. Current integration source a97803dcef3860725b3f29cc55fc5678c49d7289, main972bbe4158b536bee2a90175852b7e16b679079f. PR97 current CI/migration review pending. User retains later MVP deferrals.

## Decision and authority

Base: /tmp/arena-pilot-recovery-20261105/candidate-1/design.md, read in full. Alternative: candidate-2/design.md, read in full. Independent comparison: /tmp/arena-pilot-recovery-20261105/judgment.md. This plan plus candidate1 is the implementation contract; the corrections here supersede candidate sketches. Both runners and judge used Sol6.1 (high/medium), independent same-model/provider review, not cross-provider diversity.

Root agrees with the rubric: candidate1 preserves one evidence pointer/allocation identity and existing proof bytes; candidate2 adds a durable pointer/backing family across ordinary mutations. The accepted cost is a precisely tested shared applicability guard. Root scores same as judge: truthful5/5, authority4.5/4.5, conservation4/4, immutable schema4/3, finite verification4.5/5. No live behavior is proven by these scores.

## Fixed scope

One explicit current-owner action recovers the SAME existing active pilot grant whose original/current competitor baseline is unavailable solely for missing_source_binding, has zero conservative bounds, no counted original competitor entries, no prior competitor accounting lineage, and verified existing storage baseline. Same grant, permanent slot, original cutover, issuer/policy and immutable original evidence remain unchanged. Do not create another enrollment, synthetic create receipt/reservation/effect, historical charge, or unrelated meter update. Genuine current active count can exceed quota; new creates remain denied until capacity exists. Archived source rows count as observed evidence but get no occupancy birth.

Strict POST .../pilot/competitor-recovery body{operationId}; existing mutation/origin/verifiedactor boundary. Identity workspace fence and real short purpose pilot_competitor_recovery; canonical payload binds actor/workspace/existinggrant/policy/disclosure. Billing owns scan/acceptance/replay. Intelligence owns source semantics. Public command resolves after actual COMMIT. GET remains read-only.

First recovery requires active grant. A previously accepted exact operation may replay as historical receipt after grant revocation, but only for the same authorized current owner/actor and exact intent; it cannot enable growth or update state. Former owner denied; new current owner may perform first recovery if otherwise eligible, but cannot impersonate old actor key. Different key after recovery returns409 already_recovered and creates no second acceptance. Recovery versus revoke shares grant fence; test both serializations.

## Selected representation

Closed current-observation successor in existing immutable opening headers/snapshots/entries, exactly one competitor snapshot, typed nullable recovery operation binding and unique grant recovery. Preserve v1 protocol/hash meanings. Original cutover remains original; captured/observed time records current scan. Eager exact generation1 opening_capacity births for active entries, existing opening identity/proof encoding, no births for archived entries. Do not broaden lazy precutover fallback.

Capacity pointer lookup becomes latest APPLICABLE snapshot for that meter; adoption predecessor is previous applicable snapshot, while global header sequence/direct predecessor remains intact. Snapshot adoption exact totals differs from later same-pointer live allocation arithmetic. Preserve initial v1 placeholder exception, unavailable conservative bounds and generated-output storage contributions. Recovery must commit projection adoption with evidence and complete births. Unrelated rows including version/timestamp/pointer remain unchanged at acceptance and ordinary later storage remains usable.

Graft explicit observed source version <= actual previous competitor version for recovery-origin first archive, in addition to real source current=previous+1 and receipt/audit/scope checks. Preserve all ordinary proof bytes and v1 semantics. Test immediate and edited-first archive; no fabricated predecessor.

## Scope reductions from sketches

Shared scanner extraction, new SQL source function/fingerprint version, generic import lint and broad code cleanup are optional implementation choices, not requirements. Prefer existing bounded mechanics, source fingerprints, opaque transaction permits and server10k/10s constants. A source hash/fingerprint definition change needs demonstrated necessity and parity vectors; existing v1 bytes must remain unchanged. Exact SQL/source coverage/version/classification/fingerprint agreement and sealed exhaustion are required, not a particular helper module layout. No provider calls, commercial payments, suppliers or advanced Identity work.

## Verification and finite dependencies

1. Establish baseline with a real current owner/storage-only grant: reposting actual enrollment returns original unavailable competitor result without recovery. Preserve red artifact; native successor-only/storage-followup rejection reproduces the representation defect before changing guards.
2. Forward migration after actual merged canonical16 chain (0020 terminal,0021 competitor). No number reserved until current PR97 lands and refreshed registry inspected. Fresh actual migrator+rereun and representative existing-grant upgrade; no original history changes.
3. Native actualowner command accepts active+archived/current-post-cutover inventory, empty/archived-only and over-limit. Exact accepted evidence/activebirths/usage; every othermeter/grant/slot/originalevidence/source row preserved.
4. Samegrant future ordinary storage hold->used->release and PR95 generatedoutput originalcommitments terminal settlement; originalstoragepointer valid and bytes/credits reconcile. Normal competitor edit/archive/replay/newcreate throughactual routes.
5. Auth/tenant/eligibility and opaque permit misuse; exact/differentkey, sourcewriter, ownertransfer, storage/revoke races with observed lock barriers, no hidden unsupported writers. Enumerate existing competitor mutation callers before implementing.
6. Failure after header/entry/birth/projection and actual deferredCOMMIT, source timeout/nonexhaustion/wrongpin/fingerprint/missingrow; no partialstate; real commit+lostresponse replay createsnoadditionalacceptance. Bounds are serverimplementation checks, not a new product scope.
7. Revoke after recovery preserves slots/evidence; rejects new admission, existing-authorized storage/generatedoutput settlement/release exactlyonce; firstrecovery revoked denied, authorized exacthistoricalreplay read-only.
8. One isolated owner UI path proves explicitaction/disclosure/pending/retry/summary, noGETsideeffects and persisted result. Native proofs remain primary for SQL/races; no advancedIdentity/invitation requirement. Raw auth evidence remains private andexactsyntheticcleanup mandatory.
9. Independent substantive review, current-headCI, merge, backlogevidenceupdate, continue nextunfinishedworkflow. No wholecriterion accepted on partial checks.

## Ownership and implementation ordering

After reviewGO and PR97merge, create MichaelF/ isolated recovery branch from actualmain. Root owns migration numbering/journal/snapshot/merge. Worker1 owns Billing SQL/repository/ports and native recovery test; worker2 can separately enumerate actual source writers and author Identity/HTTP/UI boundary against agreed port (separate checkout or exactnonoverlap). Independent review/test delegate owns read-only review and separate temporary native harness. Serialize sharedindex and schema installation. First implementation increment must be coherent accepted command+SQL+nativeproof; don't merge a disabled partial representation as completeworkflow.

## Rollout

No production migration/deploy authorized here. After acceptance do not revert to a binary incapable of interpreting current-observation protocol. Disable only new recovery action or roll forward while preserving readers/archive/storage compatibility. Never erase accepted evidence or decrement occupancy as compensation. External providers are unnecessary for this recovery; unavailable liveprovider verification remains a separate explicit limit.

## Feasibility-review amendment

Identity intent permanence is a SQL obligation: extend existing identity_operations_guard_purpose to the new short recovery purpose, preventing changes to its purpose/actor/key/payload_hash/result_workspace_id after acceptance while retaining enrollment/workspace operation semantics. Header FK alone does not preserve intent content. Native tamper tests must attempt payload and result mutation and prove rejection/fullrollback.

Do not reuse validateFirstOwnerAuthority unchanged for historical recovery replay: it denies revoked before replay. Recovery command first takes workspace/currentowner and grant fences, validates exactpermanentintent+committedreceipt, returns authorized historicalreplay read-only evenifgrantrevoked, THEN applies active-grant requirement to any first acceptance. No revival/statewrite/newadmission onreplay. Test actualrevoke->samekeyreplay andformerowner denial.

## Source-grounded command composition amendment

The boundary audit found no current locked grant-ID/policy reader available to Identity; its existing access helper is unlocked and does not expose grantID. Final chosen seam avoids a second context-lock capability: Identity publicwrapper takes workspace/currentowner fence and transaction, then calls one Billing recoverPilotCompetitorCapacityInTransaction(tx,owner,{operationId,disclosureVersion:'current-competitor-capacity-v1'}). Billing locks/loadsrealgrant, buildsfullIdentityRecoveryIdentity fromactualowner/grant/policy, and invokes Identity-owned record/verify intent helpers ontheSAMEAppTx before acceptedreplay orfirstacceptance. Identity owns purpose/hash/audit semantics andSQLpermanence; Billing orchestration mayinvokeits genuinehelper just asit alreadyverifies intent. No caller-supplied grant/policy, Identity SQLagainstBillingtables, exportedlock-contextstage, generic callback or extraopaquecontexttoken. This supersedes sketch's ordering phrase thatIdentitywrapperitselfmustrecordintentbeforeBillingcall; authorization/currentowner stillprecedesanyintent/replay andfirstacceptance stillrequiresactive. Exactexistingintent checkedbeforemutation; conflicts mustrollback. FullIdentitytupletype remainsIdentity-owned internalhelperinput, notpublicBillingcommandinput. Needfreshreviewdelta beforeportmutation.
