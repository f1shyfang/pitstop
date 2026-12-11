# Independent captured-output deletion SQL/schema review — 11 December 2026

Reviewed frozen `apps/web/drizzle/0045_creative_generated_output_deletion.sql` SHA256 **`185cbd067a6f878787b03d241653a401defac0f4b2589f9a7dcaa93855bca1b4`**, new deletion typed model/local media check, earlier0034 visibility functions, actual admission/runtime and real consumer lock/readiness paths. Read-only source review, no SQL execution, DB/native/provider/browser effects. Own worker modifications excluded from independent-review claims.

## Findings requiring repair/verification

### 1. P1 — actual release coordinator advances job quota before the predicate's accepted transitional phase

0045:104–111 permits pending archived+committed media only with `j.output_quota_state='committed'`, including its release_used transitional branch. Completed requires media deleted at the next version and job released.

The real coordinator calls `quota.releaseInTransaction` before final media projection (`generation-terminal-runtime.ts:286–299`). The actual quota implementation finishes by calling `terminalEvidence.projectTerminal(...,'released')` (`billing/infrastructure/pilot-generated-output-quota.ts:637–641`), which advances **job.output_quota_state to released** before returning. At final media projection the real persisted state is therefore media archived/committed at admitted version + allocation released + job released. It satisfies neither current pending nor completed branch. The exact admitted predicate is false and cannot authorize final archived→deleted projection, despite genuine DELETE/effect proof. Earlier parity/fresh-migration success cannot exercise this lifecycle order.

Required narrow repair: allow this actual same-transaction intermediate job-released state only alongside all current exact immutable request/capture/object/release_used/deleted_output/ACK proof conditions. Keep the final deferred validator requiring either pending used/committed or completed deleted/released at commit. Do not cache a pre-release boolean, bypass proof, loosen original action state or permit committing the intermediate state.

Reproducer plan (native owner, not executed here): generate/capture a genuine one-object Pilot image/video via default entry; actual DELETE admission; actual default cleanup runner with controlled R2 ACK/absence. Observe quota coordinator's projectTerminal has set job released before finalizer and predicate becomes false under frozen SQL. After repair assert successful final media deleted/job+allocation released, exact bytes decommitted, original action still captured. Inject a fault between quota release and media projection and assert whole-transaction rollback; reconstruct after final commit before outbox completion to assert no second DELETE/refund.

### 2. P2 — SQL replay comparisons accept NULL target/version/digest

0045:170 uses `<>` in the existing-key replay condition. For a current member and actual existing key, `mid=NULL`, `expected=NULL`, `request_digest=NULL` make the mismatch expression NULL rather than true (the requester comparison is false), so PL/pgSQL skips the exception and returns the existing receipt. This violates the SQL function's exact request replay contract even though the public handler rejects these inputs.

Required narrow repair: `IS DISTINCT FROM` for replay field comparisons and/or explicit required argument rejection. Do not change stable successful replay or require a new audit on a completed replay.

Reproducer plan (portable extracted function or guarded native, not executed by this reviewer): after real admission call `creative_admit_generated_output_deletion(actual_workspace,actual_member,NULL,NULL,actual_key,NULL,NULL)` and independently null each compared field. Expect CD409/validation denial and unchanged rows. Root/schema author has been notified and owns reproduction/fix; no concurrent SQL edit by reviewer.

## Checked retained protections

- New row is tenant-composite bound to actual media/job/capture receipt and uses unique workspace/key, workspace/media, workspace/job and audit identities. Immutable UPDATE/DELETE and TRUNCATE guards preserve admitted evidence. Same-transaction genuine tenant audit/current membership and server hash are checked at insert; original source media version and exact archived successor are bound before archival.
- Binding predicate is `SELECT EXISTS`, so absent/null lineage denies instead of yielding an ambiguous returned NULL. It checks actual allocation capture effect→original terminal/confirmed PUT→manifest/object/media/funding/audit, current captured action/paid credit and exact deletion proof on released states. Unsupported/malformed current-source facts fail closed. It does not re-require the historical requester's membership for already-admitted worker completion.
- Direct insert guard uses `IS DISTINCT FROM` for key current-state fields, so the positive admission row path does not share the replay NULL weakness. Deferred request/media/job/allocation checks prevent committing an orphan admission, generic archived+committed output, released intermediate allocation or mismatched media/job projection under the covered producer transitions. Media update/delete guard prevents identity mutation, source resurrection and version reset after admission.
- Programmatically compared both replacement visibility function bodies with prior0034. Aside from CREATE OR REPLACE/public qualification for the Pilot function, the **only body change** in each is the narrow ready-branch extension for admitted archived+committed media. Existing action/paid funding, exact tenant/quote/manifest/object/byte and capture/release effect validations remain textually unchanged. Applied0034 is untouched.
- Shared predicate binds exactly one materialization intent index0 to the actual original PUT attempt/key/version and current manifest. It does not confer readiness merely from an archived status or cleanup JSON marker.

## Retention inventory and actual application races

The query includes actual unreleased standard distribution, active nonexpired publishing review, direct Instagram copy holds, parent-source Instagram holds/preparations, Brand links, active set membership, live persona bases and persisted accepted jobs' direct/set/Brand input references. Completed generated effects are excluded; submitted/running/uncertain effects retain their exact sources. Source JSON with malformed structure conservatively blocks deletion.

Actual source paths reviewed:

- Standard distribution takes shared locks on authoritative creative/variant/media/job/quote and verifies provenance before persisting hold.
- Brand ready-association uses actual media `FOR UPDATE` with ready/version check under the mutation context.
- Set replace/create validates selected media `FOR SHARE` and exact ready versions; live persona base selection does the same.
- Instagram preparation runs current member/workspace mutation, selects exact ready/committed source `FOR UPDATE`, then persists preparation before external encoding. Derived retain uses actual source/derived provenance and locked media/snapshot/approval facts.
- Submitted generation input approval and revalidation run inside shared Identity/workspace mutation/service fences; actual canonical persisted references are the direct `id/version`, set `members`, and Brand `assetId/version` shapes scanned by0045. No actual application writer was found here that bypasses the shared workspace/producer readiness fence to create a new hold after deletion wins.

Two actual connections/default callbacks still must prove reference-first→deletion denies/no storage IO and deletion-first→waiting reference rechecks and denies for each retained consumer family, plus last-release and submitted-input cases. Source inspection is not a native lock result.

## Explicit trusted-maintenance boundary

0045 does not install universal revalidation triggers on every hold table or on creative_outbox. A privileged/manual SQL insertion of a hold after an early constraint flush, or manual deletion of the outbox in a later transaction, is not detected by these four producer recheck triggers alone. Root clarified that universal arbitrary-DB-tamper protection is **outside this contract**; actual service/consumer entry paths and their ready/version/workspace locks are the acceptance boundary. No application bypass was traced, so this is documented as a maintenance constraint, **not a request for a broad trigger framework or an additional blocker**. Preserve admission/outbox history in trusted maintenance.

Brand hold checking conservatively treats all persisted Brand link rows as associations, including links whose parent product may later be archived; no deletion is allowed through an unproved release policy. Any desired relaxation should follow actual Brand ownership/retention semantics, not be inferred by this reviewer as permission to delete.

## Verdict and evidence limits

Frozen SQL requires the two finite repairs above before source acceptance. Root reports fresh32/241-table and all32-prefix parity PASS with earlier cast mismatch retained; this reviewer did not execute them and does not promote schema parity to default-cleanup acceptance. Rehash/review only changed SQL after repair, rerun relevant negatives and actual default-worker lifecycle, and retain native fault/restart/hold-race proof. No whole Creative/Pilot/112 acceptance follows from this review.
