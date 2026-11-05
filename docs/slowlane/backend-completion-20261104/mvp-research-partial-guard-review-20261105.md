# Focused partial research SQL guard review — 2026-11-05

**NEEDS WORK — three bounded P2/warning findings. STATUS: COMPLETE for the two supplied helper drafts.** Read-only source review using code-review skill evidence/validation rules, with Root's requested report location/scope taking precedence over skill defaults. Inspected actual backend-next checkout at e0a0d98a96caf0196509da5c8978ab95f1d566a5, models, accepted pure plan, current persistence/worker and Billing semantics plus adopted schema seams/design. No SQL execution, DB/browser/provider calls, source/index/ref edits or branch switching. The dirty DTO tree was not touched.

## Findings

### P2 — Job identity guard allows replacement or restoration of accepted input_refs

**Confirmed by source**, `/tmp/mvp-research-immutability-draft-20261105.sql:62–65`, `intelligence_research_guard_job_identity` compares accepted identity fields but omits input_refs entirely. On an existing v1 job, changing only input_refs to a different query or different target snapshot passes every predicate; replacing previously scrubbed input with the original or another query also passes. The plan helper never reads input_refs, so unchanged manifest/children/intent hashes do not detect this mutation.

This is a defect in the implemented identity-transition allowlist, not a demand for the future audit/usage layer. Selected schema seams require accepted job values immutable except approved privacy clearing of content-bearing input. Actual source makes this material: repository builds input_refs from snapshots and query (`drizzle-repository.ts:893–896`), claim reads the query from those refs, and worker invokes `searchSources(input.query)` (`worker-runtime.ts:213–220`). Existing code has no immutable content snapshot separate from that input. The new pilot worker still must revalidate trusted digest bindings, but the identity guard must not silently permit arbitrary replacement/restoration.

**Fix direction:** explicitly distinguish exact no-op input from an admitted monotonic scrub transformation; reject all other v1 input_refs updates. Freeze the concrete scrub shape with the privacy owner rather than forbidding necessary erasure or permitting arbitrary JSON. Keep original closed child/query/request digests immutable and prohibit repopulating scrubbed content. Add direct transition cases for changed query/target, allowed clear, and clear→restore. No running pilot-provider exploit is claimed: integration is intentionally inactive.

### P2 — Reconciliation authority can change without advancing its fence epoch

**Confirmed by source**, `/tmp/mvp-research-immutability-draft-20261105.sql:15–26`. Both token and lease are excluded from identity comparison; only numeric decrease is rejected. For an unsealed operation, `(epoch=4,token=A,lease=t1)` → `(epoch=4,token=B,lease=t2)` is accepted; clearing token/lease and reacquiring at epoch4 is accepted too. Current model's pair-nullability and finite-range CHECKs also permit these transitions.

This contradicts the adopted monotonically fenced reconciliation authority. Finality and aggregate records preserve reconciliation_epoch, not reconciliation_token; reusing one epoch for distinct authorities loses the durable distinction between those acquisitions and weakens stale-result rejection. Comparing a live token in future runtime is necessary but does not make these persisted epoch transitions equivalent. The draft's own transition guard is the appropriate place to couple the mutable fields.

**Fix direction:** define allowed acquire/reacquire/renew/release transitions. A new nonnull token must strictly advance epoch; renewal of the same token may keep epoch under the explicit lease policy; clearing must not enable same-epoch reacquisition. Keep epochs nondecreasing and retain sealing behavior. Native future tests should distinguish old-token/epoch finality from current authority. This review does not prescribe arbitrary +1-only increments or require a particular renewal duration; those are not established requirements.

### P2 — Plan assertion can accept config/generation values rejected by the canonical runtime intent

**Confirmed by source**, `/tmp/mvp-research-plan-guard-draft-20261105.sql:23–40`. The helper checks job type/provider/count and reconstructs expected intent using j.config_revision and j.generation without validating their canonical domain. A structurally complete family with generation0 (or negative) and config_revision='not-a-hash', with matching JSON/hash, passes these checks. Current canonical jobs store generation as integer NOT NULL with no positivity CHECK and config_revision as varchar64 NOT NULL; current actual model likewise has no relevant domain CHECK (`schema.ts:270–283`, canonical0006:222).

Actual `pilot-research-plan.ts:114–124` rejects that same input: configRevision must be64 lower-case hex and generation positive integer≤2147483647. Recomputing a consistent intent hash proves agreement between rows, not validity of the inputs. This is exact plan/runtime parity rather than an omitted terminal/audit/usage guarantee.

**Fix direction:** enforce v1 generation>0 and config_revision64-hex in this assertion or an explicit accompanying v1-only jobs CHECK before relying on the helper. PostgreSQL integer already supplies the maximum bound. Do not add blanket constraints that reject unrelated historical legacy values. Add direct SQL fixtures for zero/negative generation and malformed config digest while other commitments are internally consistent. If Root's pending job-discriminator amendment already supplies these exact predicates, reference that dependency and this finding closes without duplicate checks.

## Reviewed behavior that is consistent

- Non-whitelisted operation acceptance identity cannot change; final revision cannot clear/change once set; sealed authority version/epoch/token/lease cannot mutate; cancellation timestamp cannot be rewritten after first set.
- Request-binding update guard allows no-op and bound→scrubbed with cleared command digest only; identity/job/key actor bindings remain fixed and restoration is rejected.
- Proof UPDATE/DELETE and statement TRUNCATE rejection cover all listed new protocol families; operation/request special transition triggers own their mutable exceptions. Replay must use reads or INSERT ON CONFLICT DO NOTHING, not proof-row UPDATE.
- Plan assertion binds reservation workspace/grant/operation/job/producer/policy/intent and printable job reference; operationId=jobId matches frozen producer convention. One research line requested1/growth0 is checked, without reinterpreting generic Billing family hash as the producer plan hash.
- Count/min/max plus the actual unique child ordinal PK and0..9 CHECK prove contiguous ordinals; provider/target-kind mapping plus child row constraints supplies admitted adapter shapes. Source count1 is enforced; Meta storage ceiling10 does not authorize product multi-target commands.
- Expected intent property set matches current pure researchReservationIntent (protocol, lowercase UUID jobId, type, configRevision, generation, provider, plannedCount, planHash), subject to the domain-validity finding. Actual helper hash/canonicalizer implementations were not supplied in these two files and are not certified here.
- Permanent binding existence can legitimately remain after scrubbing; requiring bound state forever would break retained privacy semantics. Birth-time receipt/binding validation belongs in the separately planned admission layer and is not reported as a generic absence defect here.

## Explicit review boundaries

These drafts are intentionally unallocated and partial. Missing constraint-trigger scheduling, all-known/unknown conservation, authorization/finality birth proofs, delivery usability, owning batch predicate, admission/audit/usage guards, bidirectional Billing proof, shared lock acquisition, root schema/accounting_protocol amendment and actual FK deferrability are acknowledged future integration dependencies, not additional findings. No SQL was executed and no PostgreSQL parser/runtime behavior or isolation claim is made. Actual runtime does not yet wire these drafts into an admitted pilot vertical. Normal application credentials do not gain authority to forge external outcomes merely because a family is structurally valid.

Source hashes reviewed:

- immutability draft `362fb07120a09d60898c4be1a641168674d0c4fb8a9fe618a61a2dda3c6d4d7d`
- plan guard draft `8e9cbf060cf817e586dc0d5a0d9520b12e7fd6e7221d66c909e0ed42850954bd`

Root owns revisions and later canonical/native validation. No implementation or whole-feature acceptance issued.
