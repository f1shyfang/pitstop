# Creative generation-output cleanup identity hold — proposed

Date: 2026-10-26. GPT-6.1 Sol medium planning. **PLAN ONLY; independent plan review and root source GO required.** No implementation, test execution, DB/provider access or new execution grant follows from this document. Root requested this new document; no existing source or recovery artifact was changed.

## Inspected source and exact scope

Inspected master `cf664a708991566411ebfbdcb435be747061c8c6`, including the actual materializer, generation runner, repository and existing tests. Recheck the eventual source base and any intervening Creative delta before assignment. Preserve original branches, chats and drafts; this is not recovery/adoption of an archived implementation.

Proposed implementation write allowlist is exactly:

1. `apps/web/src/modules/creative/infrastructure/output-materializer.ts` — only `cleanup` identity preflight and directly necessary local validation/error construction.
2. `apps/web/src/modules/creative/infrastructure/output-materializer.test.ts` — existing successful/deletion-failure fixtures plus new offline cleanup and actual runner-call regressions.

No public interface, runner/repository production source, finalizer, storage adapter, quota/Billing/Identity, schema, configuration, UI or dependency changes. Existing generation suites are regression targets only. If these two files cannot satisfy the contract, return the exact necessary expansion for independent review before editing.

## Actual lifecycle and defect

`verifyAndStore` first records an intent with deterministic key and no object version; it then calls `putImmutable`, records the returned key/version through `recordStored`, and records an updated intent containing that version. The repository's `recordMaterializedOutput` merges key/version into persisted `materialization_intents`. A failure/ambiguous write between initial intent and persisted version can therefore leave an intent without exact stored-object identity. A deterministic key or timeout does not establish absence or authorize deletion of a later object.

`postgres-generation-repository.ts:markOutputFailed` marks existing intents `cleanupState:pending` and enqueues cleanup. It also projects output quota to `release_pending`; correcting that committed-state projection is **not** this package. `markProvider` has another failed-definitive projection; it is likewise excluded.

`output-materializer.ts:cleanup` currently loops pending/complete intents, calls `storage.remove` with an optional version, and records each intent complete. It then records quota `release_pending`, looks up quota and follows its existing release/result logic. Thus a persisted key without a persisted version can cause unversioned removal and financial progress. Merely returning early would be unsafe: `generation-jobs.ts:processWork` awaits cleanup and returns, and `runBatch` then calls `finishWork` and increments completed. A hold must reject rather than resolve.

The accepted multipart hold (`creative-multipart-uncertainty-hold-plan-cloud-2026-10-26.md`, integrated recovery source) protects `application/media-recovery.ts`, not this generation-output materializer. Its conservative missing-version principle is applicable, but its deferred result cannot be copied into this `Promise<void>` lifecycle.

## Proposed controlling contract: preflight all cleanup-marked intents

Before **any** storage call, callback write or quota call, inspect the entire supplied intent collection for entries whose cleanup state is `pending` or `complete`. Every such entry must have a usable existing index, nonempty string `objectKey` and nonempty string `objectVersion`. Existing valid index bounds remain integer 0 through 9. Invalid-index cleanup-marked entries must hold, not silently disappear and permit shared quota progress. Non-string, missing, empty and whitespace-only key/version are unresolved. Do not trim or otherwise normalize a usable opaque key/version when forwarding it. Do not invent a version, derive one from a key, perform HEAD/list/probe, or use a callback/absence result as replacement proof.

If any cleanup-marked entry is unresolved, throw a static sanitized ordinary error, proposed message `OUTPUT_CLEANUP_IDENTITY_UNKNOWN`, before all effects. Keep object/key/version/reservation/provider values out of the error. Use existing error/reschedule conventions; no new error class, result union or job state is needed. The caller will reschedule through its current catch path rather than acknowledge completion. This can retain abandoned reservations indefinitely; terminal-absence recovery requires a separate central protocol.

Choose **all-intent preflight**, rather than removing earlier versioned entries before discovering a later unresolved entry. All outputs share one byte reservation and one cleanup work item. Preflight gives the bounded guarantee that unresolved identity anywhere produces zero new removals and zero cleanup/quota mutations for that invocation, independent of enumeration order. It does not make later storage/callback effects atomic: after a successful preflight, a subsequent removal or persistence failure can still leave previously processed versioned entries complete, under existing retry semantics.

`complete` entries remain part of preflight because current cleanup reissues their exact deletion on retry; this patch neither skips them nor interprets a historical complete flag without a version as absence proof. Entries without either existing cleanup state keep their existing treatment; this package does not invent a malformed-intent recovery or producer state machine. Empty collections likewise preserve current behavior and are not newly certified as proof of no late storage effect. Any broader producer/legacy-intent guarantee needs a separate reviewed contract.

After successful preflight, retain the current sequence and pass the exact persisted key **and required version** to removal. Preserve per-intent completion only after removal resolves. Preserve thrown removal/callback failures. Preserve existing quota lookup, release and uncertainty behavior without adding, broadening or certifying any committed-quota settlement policy. A valid version is a necessary identity condition, not financial deletion authority or proof of no late effects.

## Existing tests and required corrections

The existing five-test file uses fake external storage/probe/quota ports and callback arrays. Its successful cleanup test currently omits objectVersion and accepts unversioned removal; change that fixture to a real explicit synthetic version and assert the full remove argument. The existing deletion-failure test also lacks a version; give it a version so it continues to reach and verify the intended rejecting storage branch. Do not weaken that test into a missing-identity rejection. Existing verify/store ordering, MIME mismatch and dimension tests remain intact.

The file's `setup` helper uses type casts for external fixtures; these are deterministic external-port evidence, not genuine AppTx, SQL, S3 or Billing evidence. Add typed cleanup fixtures/sentinels where practical. No PGlite/native setup is needed or authorized for this package.

Required offline test matrix:

1. Missing, non-string, empty and whitespace-only version on a pending cleanup intent rejects with the static error. Assert storage.remove, recordIntent, recordQuotaState, quota.lookup/release/commit/reserve all zero, and deep equality of supplied intents before/after. Include a valid key, so the test isolates version provenance. Repeat the equivalent missing/unusable key cases with a valid version.
2. Mixed versioned and unresolved intents hold the **whole invocation** before any effects. Put unresolved entries first and later in enumeration, use distinct indices, and include a complete-versioned entry. Assert zero earlier removal/completion and zero quota effects; do not rely only on thrown-error matching. Invalid-index cleanup-marked entries also hold before effects.
3. A complete intent without usable persisted version holds; its complete flag cannot authorize unversioned retry or quota release. A complete intent with exact identity retains current exact-version retry behavior. Include pending plus complete valid entries sharing one reservation.
4. All-versioned pending cleanup preserves successful deletion-before-quota ordering and exact workspace/key/version forwarding. Preserve by-key reservation lookup behavior and recorded complete intent contents, including version. Unknown or ambiguous quota remains rejected without release or `released` acknowledgement; the existing earlier `release_pending` callback may occur **after successful deletions** and is not falsely asserted absent in this case.
5. With valid identity, storage rejection still propagates and causes no quota lookup/release, no completion for the failing intent and no released acknowledgement. A rejected recordIntent callback after removal also prevents subsequent quota progress. Multi-object failure may retain earlier successful effects; do not claim rollback of external removal.
6. Add an actual `createGenerationRunner` invocation in this same test file with the real materializer and explicitly synthetic typed repository/access/Billing/provider ports. Feed one claimed cleanup work item and a persisted-shaped failed job containing the unresolved intent. Assert `{claimed:1,completed:0}`, `finishWork` zero, exactly one `rescheduleWork` with original work ID/token and existing 15-second delay, unchanged intent/quota callbacks, and zero provider/new-generation/Billing/quota/storage effects. Do not merely mock materializer.cleanup to reject: exercise the real preflight through the real caller. Build required unused port methods as rejecting sentinels; no fabricated genuine Actor/service/AppTx claim.
7. Reconstruct the runner/materializer around retained synthetic state and repeat: unresolved work is not acknowledged complete on either invocation. Provide the now-persisted exact version in a separate positive control and prove actual cleanup succeeds and caller invokes finishWork once with completed 1. This models orchestration/retry state only; it does not prove a database lease or persistence race.

Current `generation-recovery.test.ts` uses PGlite, canonical0006 alone and an injected materializer without cleanup; its existing passes cannot establish this new path. Do not edit it or cite it as the new wrapper proof. Root may run it unchanged later as a regression in its heavy window. Native lease/fence and real supplied-AppTx boundaries remain separate acceptance gates.

## Central ambiguities and deliberately incomplete acceptance

- Committed output quota is projected to `release_pending` by existing producer branches; the materializer also currently permits release following a committed lookup. Neither policy nor its correction is decided here. Root must separately ratify terminal reconciliation/deletion authority using actual producer contracts. Do not route committed state through a new reconciler, add a quota API or claim financial safety is complete.
- The absence of an intent, legacy malformed non-cleanup entries, and delayed storage effects cannot be solved by a persisted-version preflight. No terminal-absence semantics or finalize-error release behavior is changed.
- A persisted version is supplied by current callbacks and storage producer, not cryptographically authenticated by this helper. This package preserves that trust boundary and proves exact forwarding only; real storage version/protocol correctness remains configured acceptance.
- C3 shared deadlines, quota latency/cancellation, generation/media supplied-AppTx composition and broader Creative/Brand Kit ownership remain open. No production activation follows.

## Review and execution gates

Fresh independent Sol medium PLAN PASS → root's exact two-file ownership/source GO → isolated Luna high implementation → fresh independent immutable-source review → root-scheduled offline verification and proper type gate → publication/integration by root. No source GO is embedded in this proposal.

Proposed focused target after those gates: `src/modules/creative/infrastructure/output-materializer.test.ts` using the installed pinned Vitest with one worker, executed from the root-approved web checkout. Require all intended tests discovered and nonzero executed counts; no required case replaced by skip. Root alone schedules typegen/typecheck and broader regression/global work; do not compete with round9. No test, DB, network or provider execution occurred during planning.

Permitted completion wording after actual review/testing: **Generation-output cleanup rejects unresolved persisted object identity before any cleanup effects and does not acknowledge that work complete; existing versioned cleanup behavior is preserved.** This does not accept quota settlement policy, general late-effect safety, production composition or the Creative domain.
