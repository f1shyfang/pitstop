# Captured Creative output deletion — implementation plan for Root review

11 December 2026. Source-only follow-up to /tmp/backend-creative-cleanup-audit-20261211.md. No implementation, native execution, browser or provider calls authorized/performed by this planning pass. Planning PR remains priority. The API shape below is a concrete proposal for Root to accept before assigning files; it creates no new product requirement.

## Deliverable and preserved rules

Complete explicit captured-output deletion admission through the existing default Creative cleanup runner for the configured single-object image/video generation path. Preserve original successful generation history, exact immutable captured-object lineage, and the original 50 static / 10 video lifetime allowance. Deleting a delivered object never refunds its consumed action or paid delivery credit. Used storage bytes remain charged until genuine exact deletion acknowledgement/confirmation supports existing terminal proof; unknown is never equivalent to absent/released.

Grounding: integration-open-units.md:134–142 explicitly names the missing admission/default-worker path; Creative technical-spec.md:64,98,114 defines versioned retention-aware DELETE, zero-hold eligibility, counted unknown quota and archive/access behavior. The PRD's primary user is an authenticated workspace member; owner additionally controls workspace policy/entitlement. Existing Creative media mutations use withWorkspaceMutation(...,"member") (media-handlers.ts:184); existing creative archive likewise uses the shared Identity mutation boundary. Therefore propose **current member** admission with normal origin/CSRF guard, exact workspace/resource authorization and expected version. Do not invent owner-only deletion or require original initiator ownership. Owner remains a member; no new policy/allowance setting is added. After committed admission, narrow existing-effect service authority completes that same deletion despite member revocation; it cannot admit another deletion.

No automatic deletion of active unreferenced assets, archive of a set, or unrelated object. Explicit DELETE requests eligibility; existing creative archive remains separate. Do not change archive's present retained-object rejection semantics in this increment. No uploaded-media GC, derived-copy deletion, persona training allowance, multi-output family acceptance, external erasure or new retention-period decision.

## Proposed public contract and durable record

Use the documented workspace media resource: DELETE `/api/workspaces/:workspaceId/creative/media/:mediaId`, strict body `{expectedVersion}` and existing Creative Idempotency-Key convention. Resolve source job, exact captured asset/version/key/object claim/checksum/measured bytes and funding from server persistence; accept no job/object/storage locator or financial claim from client. Return a sanitized accepted/pending deletion DTO or existing stable domain error, no bucket/key/token.

Persist one durable deletion-admission record per exact captured output in a new additive table (proposed `creative_generated_output_deletions`), with workspace/media/source-job, original media version, original captured identity/digest, requester, request key/body hash, version/state and audit linkage. Names are provisional for Root's API choice. Replay same key/body returns original admitted result even after tombstone; changed-body reuse conflicts. A second request for the same exact output resolves existing obligation; it cannot create a second independent delete operation.

Admission commits record + audit + exact job materialization cleanup marker + original `creative:<job>:output-cleanup` outbox work together. This record is the authority the existing-effect policies verify; never infer permission from captured status or cleanup marker alone. Mark media unavailable to new selection/private access in the same commit using an existing legal archived/deletion-pending representation, incrementing mutable media version while retaining the captured original version in the admission/manifest. Exact captured bytes/manifest/history remain immutable. Root owns additive schema/trigger changes and migration number allocation; do not edit applied0034 or loosen its proof checks.

## Locking and real dependencies

Admission starts within the real supplied Identity AppTx. Acquire the canonical workspace/funding locks in the same order as current Creative terminal/runtime paths, then deterministic creative/variant/job/media producer locks; final order must be checked against actual Billing and consumer contracts before coding. Do not put storage or provider IO inside these locks. Producer media must take a conflicting lock against all actual reference writers, then check exact live relationships while the lock is held and commit unavailable state before releasing it. Locking only current retention rows is insufficient because another transaction can insert a new one.

Known actual reference writers and checks:

- Standard Publishing distribution: distribution-media.ts:278–286 obtains FOR SHARE on creative, variant, media, job, quote; :381–450 persists exact creative_distribution_retentions. Deletion conflicts on the same producer rows, counts unreleased exact holds and leaves retained immutable snapshots intact. Release uses exact placement/revision/media/version at :154–180.
- Publishing review holds: publishing_review_retentions includes exact media/version, creative variant, expires_at/released_at. Reuse actual active/expiry semantics from current consumer, not a new wall-clock policy. Pair with same producer media lock acquired by the real review path; source-audit that path before asserting serialization.
- Instagram derived copy: instagram-derived-distribution.ts:293–317 locks snapshot/placement/review/media FOR SHARE and writes creative_instagram_copy_retentions. Distinguish media being deleted from parent captured source used to create a separately owned derived copy. Parent/source dependency proof must use persisted technical/provenance relations; do not delete derived bytes as a side effect or assume a derived hold always names the original media ID.
- Brand: brand-media-service.ts:54–72 explicitly requires a conflicting authoritative producer lock through withReadyAssociation. creative-asset.ts:480–500 takes FOR UPDATE on ready media and persists callback under that lock. Check relevant live brand_media_links at the exact asset/version and current Brand owner semantics. Inspection at creative-asset.ts:511 is an unlocked read and must not be used as admission/reference-write authority. No Brand-owned edits without allocating those files to its owner.
- Sets: postgres-media-set-repository.ts:19–54 validates exact ready media versions under FOR SHARE; check live set membership using existing archived-set semantics. Archive-set alone must not delete media.
- Persona bases: postgres-persona-repository.ts:124,204 locks selected ready media FOR SHARE; check live exact base references. Do not invent accounting/training policy.
- Submitted/running generation references: inspect existing quote/job input retention behavior and actual reference producers; no deletion while a persisted live effect depends on those exact bytes. Use producer persistence, not a reconstructed caller snapshot or inferred lack of references.

If a consumer lacks the required producer lock, implement the reviewed locking repair with that owner before enabling deletion for media it can reference. A single common media-row lock only works if every admission writer uses it. Readiness/tombstone checks must occur after acquiring that lock, so a writer waiting behind deletion cannot install a stale reference. Parent creative/job lock ordering must avoid inverse consumer locks; verify using two real DB connections.

## Exact ownership split (no file shared by implementers)

### A — authenticated admission, request persistence and retention query

Own new `application/generated-output-deletion.ts`, new `infrastructure/generated-output-deletion-repository.ts`, new `presentation/generated-output-deletion-handlers.ts`, and new workspace media `[mediaId]/route.ts`. Own corresponding portable request/policy/repository tests. Admission repository writes its own durable request, audit, marker and outbox in one AppTx; it does not alter existing generation repository source. It verifies current captured one-object output and complete retained identity before admitting any work.

A reports required live-hold query and lock contracts to Root. If additive consumer locking fixes are needed, Root assigns discrete files to consumer owners; A does not modify Brand/Publishing files implicitly. A proposes schema model to Root and consumes the agreed record type. Keep public auth independent of provider availability; actual cleanup honestly remains pending if storage cannot run.

### B — default captured cleanup execution and materialization fences

Own existing `application/existing-effect-policy.ts`, `application/pilot-existing-effect-policy.ts`, `application/generation-jobs.ts`, `infrastructure/app-creative-sql.ts`, `infrastructure/postgres-generation-repository.ts`, `infrastructure/output-materializer.ts`, plus their existing targeted tests. Extend worker-read/claim/output_cleanup/evidence lookup/intent writes/outbox-complete only for a verified durable original deletion record. Current output_verified+captured state alone remains insufficient. Preserve existing failed/cancelled cleanup behavior and live token/fence/expiry.

Run existing cleanup branch before captured short circuit. Preserve captured execution/settlement and independent quota projection; reuse terminalSettlement.release and existing deleted_output→storage_deleted branch. Ensure claimed work can still finish after storage decommit and restart even though quota/media projection has changed. No new generation submit, materialization PUT, quota reservation, action settlement, or captured-action release.

Runtime composition changes, if needed, are Root-owned (`infrastructure/runtime.ts`); B supplies a narrow dependency/interface. R2 adapter remains unchanged unless a specifically demonstrated adapter defect requires a reviewed separate assignment.

### C — meaningful native and controlled transport verification

Own new `infrastructure/generated-output-deletion.postgres.integration.test.ts` and any dedicated fixture helper; extend neither A nor B files concurrently. Reuse real default composition/mounted runner and actual signed R2 SDK adapter with controlled network. Obtain native allocation/lease from Root. Reuse existing safe test guard, namespace transformation, registered migration chain and cleanup assertions; no disabled trigger or invented proof/maintenance row in positive default-entry scenario. Negative corrupt-proof fixtures may be explicit targeted SQL mutations only where guards allow them; they never establish successful admission.

### Root — schema, composition and integration

Own registered migration/new snapshot/journal, `creative/infrastructure/schema.ts`, any required additive receipt protocol SQL, runtime.ts composition, and consumer-file allocation. Keep table/record interface stable before A/B/C edits. Root runs schema generation/parity, reviews coupled lock order and gathers mounted-route/browser evidence. No implementation starts before Root accepts this split and API.

## Unknown outcomes, recovery and replay

- Failure before storage dispatch leaves durable admitted work and charged bytes for retry.
- Successful exact R2 ACK plus absence confirmation creates existing request-bound output_delete_confirmed, then terminal proof, decommit/tombstone/audit atomically. Same exact confirmation is reused after crash rather than deleting again.
- Lost DELETE response or failed absence confirmation stays unknown with charged bytes and used action. Current R2 verifyIdentity requires an existing authenticated object, so a later missing object alone may not allow recovering a lost ACK. Preserve honest unresolved state; do not fabricate success, treat HEAD404 as deletion proof, or invent an operator endpoint. A legitimate future recovery requires actual supported evidence and separate review; it is not a reason to reject this safety-preserving path.
- Crash after physical delete before DB confirmation, after confirmation before marker complete, after terminal decommit before outbox complete: reconstruct runner, reuse exact prior evidence, reject stale token/fence and never increase quota/re-materialize.
- Duplicate admission and current-version changes preserve original response identity. Wrong workspace/version/hash/attempt/deletion receipt cannot move storage or action ledgers.

## Acceptance scenarios and sequence

1. Root accepts public/durable contract, enumerated active-hold rules and real lock order; allocate migration. Run portable policy/admission/repository checks first.
2. Guarded fresh/rerun and populated upgrade preserve existing captured paid/Pilot jobs, all prior migration hashes, unknown work and retention rows. Full representable parity stays required.
3. Generate one image and video through actual mounted quote/approval/default runner with controlled provider/storage/decoder; see used lifetime actions1/1 and exact measured storage. Admit DELETE through actual authenticated route; run actual default worker. Observe exact object ACK, storage decrease by original bytes only, action remains1, no extra provider create/PUT/holds or paid rows for Pilot. Reload/reconstruct; replay gives same result and no extra deletion/settlement.
4. Real two-connection races for each actual consumer class: reference wins→delete blocked/no storage IO; delete wins→waiting new reference rechecks and fails. Test last-release vs delete, request duplicate, workspace/member/owner boundaries, admission rollback and stale worker token/fence. Do not substitute a synthetic retention table for actual consumer callbacks.
5. Actual controlled R2 DELETE lost response/failed HEAD yields no decommit; genuine confirmation after allowed retry or already persisted confirmation produces exactly one decommit. Preserve unreachable unknown cases honestly. No blind storage retries after lease expiry.
6. Private access/read selection unavailable immediately after committed deletion admission and after reload. Current member can admit; foreign/removed member cannot. Admitted cleanup completes narrowly after initiator revocation and ownership transfer.
7. Portable regression matrix for failed-output cleanup, paid output compatibility, malformed/foreign requests/proofs and active unreferenced media. Existing registered generated-output terminal suites remain green.

Backend completion claim is scoped to actual deletion route plus default worker under controlled transport. A browser can confirm mounted authorization/response/private-result disappearance using existing Studio result/library entry points; if no delete UI is mounted, do not claim a user-facing deletion button or invent UI work as this backend acceptance. No live provider/storage/social calls are part of this plan.
