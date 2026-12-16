# Captured Creative cleanup worker/finalizer implementation — 11 December 2026

Workspace: `/Users/mf/.codex/worktrees/creative-captured-output-deletion-20261211/fastlane-proj`.
Scope: assigned worker/finalizer source and corresponding tests only. No native DB, provider/browser/storage calls, dependency installation, commit or push performed. Embedded PGlite runs are isolated memory fixtures with explicit authorization. Other owners' admission/schema/runtime edits preserved.

## Source behavior

- `ExistingEffectJob` has one optional derived `has_captured_output_deletion` boolean, default unavailable. Both actual AppCreativeSql existing-effect and claim projections obtain it by executing `creative_generated_output_deletion_is_bound(workspace_id,id)` against persisted state; there is no public input or copied admission/object payload.
- Paid/Pilot policies allow captured cleanup only for output_verified+captured, exact original `creative:<job>:output-cleanup` identity, index0 pending/complete marker and true derived binding. Pilot still requires original persisted action binding. Permission is limited to worker_read, claim_existing_work, output_cleanup and outbox_complete. It grants no provider_result, reserve_result, output_quota_result, terminal_failure or financial settlement permission for the cleanup work.
- Member-authorized repository claim and finish paths, which ordinarily bypass removed-member existing-effect policy, now independently require the same actual predicate, original key and index0 marker for captured cleanup. Ordinary original capture-work replay remains compatible; failed/cancelled cleanup is unchanged.
- Captured intent UPDATE accepts only index0 pending/complete under the actual predicate and existing live lease. Existing application/SQL lease, token, fence, original Pilot binding, append-only receipt and object proof checks remain.
- The existing cleanup branch already precedes output_verified/captured short-circuit; preserved it and added regression coverage. Captured cleanup now requires original terminalSettlement **before any materializer effect**. Missing coordination reschedules, never invokes the older materializer/quota fallback. Unknown DELETE likewise leaves the captured action/storage settlement pending and reschedules.
- Finalizer still validates actual terminal receipt/aggregate/source hashes, exact provider/object/version/checksum/bytes/reservation and live claim/fence. Its first storage_deleted media projection accepts existing ready+committed compatibility OR archived+committed with the actual admitted predicate. It leaves archived+deleted exact replay and action-captured checks unchanged.
- Existing output-materializer remains unchanged: it already records intent before DELETE, requires actual request-bound confirmation, validates receipt lineage and reuses committed confirmation across restart. No new PUT/provider dispatch, quota hold or action refund path was added.

## Coupled SQL contract / native gates

Identified the allocation-release→finalizer ordering issue before implementation and coordinated with Root/schema owner. The agreed predicate includes a narrowly proved same-transaction transitional state: admitted archived+committed media and released allocation only with genuine exact release_used/deleted_output effect and deletion proof. Deferred commit guards must still permit only final pending-used/committed OR completed-deleted/released state. No cached boolean or proof-shape-only authority is used in the finalizer.

Root and native owner C were explicitly asked to prove fault after quota release before final projection rolls back every projection/ledger; and restart after terminal commit before outbox finish reuses confirmation, keeps the completed binding claimable and finishes without another DELETE/PUT/refund. These positive canonical0045/native/default-entry proofs are **not established by this author's portable/PGlite tests**.

The actual existing generated-output-terminal native suite reads/applies all registered journal entries; no stale hardcoded prefix was found or patched. No native fixture stub was added. The historical PGlite receipt fixture installs a false-only unavailable predicate, because its old partial DDL contains no admission authority. It cannot establish affirmative captured deletion readiness. New minimal repository PGlite tests use the same false-only prerequisite exclusively to test denial plus old-path compatibility.

## RED→GREEN evidence

Before source changes, focused policy/runner regression invocation: **3 failed,34 passed**. Paid and Pilot policies rejected otherwise bound original captured cleanup; runner with no terminal coordination incorrectly completed captured cleanup. Negative identity/missing-admission controls already passed.

Final focused invocation from web cwd:

`/opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run src/modules/creative/application/existing-effect-policy.test.ts src/modules/creative/application/generation-jobs.test.ts src/modules/creative/infrastructure/output-materializer.test.ts src/modules/creative/infrastructure/postgres-generation-repository.cleanup.pglite.test.ts src/modules/creative/infrastructure/generated-output-terminal-evidence.pglite.test.ts`

Result: **5 files,61 tests passed**, zero skips/failures (earlier60 pass preceded the additional explicit unknown-delete runner control).

- `next typegen` with isolated fake localhost database URL: passed, no connection attempted.
- Full `tsc --noEmit --incremental false --pretty false`: passed after route generation and Root's concurrent runtime wiring.
- New/modified pure test files scoped Biome check: passed. Formatting of owned files applied. Existing source warnings were reported and retained (no unsafe unrelated lint fixes).
- Scoped `git diff --check`: passed.

## Exact edited paths / SHA256 at handoff freeze

| Path under `apps/web/src/modules/creative/` | SHA256 |
|---|---|
| `application/existing-effect-policy.ts` | `f039205cbcd25ef161d48d9ede0f45a13b2f5bc10c54a060e15cc6540202087f` |
| `application/pilot-existing-effect-policy.ts` | `38036b26aadfbb8d398cec78b135d9cbca6fc160b947523e6b1f293b29cfedcb` |
| `application/generation-jobs.ts` | `8940d1109651eb0a3d39fbf8853b6b3f5cf60297e28a8165f126e1189900eacf` |
| `infrastructure/app-creative-sql.ts` | `ad580bfed6932d704edb768a956216296b958e124d06c96b9d985fc16026f5cc` |
| `infrastructure/postgres-generation-repository.ts` | `038a8458dd75eea3ee1d2d3754b1479f769c09efd300b2e84a7df32ce9d5c477` |
| `infrastructure/generated-output-terminal-evidence.ts` | `7963a95af9780428e0cc2d03460f97c430b9d6978a652ea4843a4fbb586ec809` |
| `application/existing-effect-policy.test.ts` | `c1417ece214483968aebf72453525b9312a413ec2833c6e40c89e6f61f3b65e7` |
| `application/generation-jobs.test.ts` | `c55a067c835274798dcdad02707cdda9ef430f2a61f572a0840ef7b39aff2806` |
| `infrastructure/generated-output-terminal-evidence.pglite.test.ts` | `47757388d9fbc54c43788609c56bbac6291ab3addc90fff3ac2083f803cfeb32` |
| `infrastructure/postgres-generation-repository.cleanup.pglite.test.ts` (new) | `59b0b6eb9267d78672942410650a93923a10e7c947e1f88eae530314fcf8331d` |

No extra typefile ownership required. `output-materializer.ts` is intentionally unmodified. Applied SQL and other owners' files are untouched by this author. Root retains canonical migration/snapshot/parity, independent review and native/default-entry acceptance before any completion claim.

## Separately authorized legacy recovery fixture follow-up

Root's broad Creative portable run retained `/Users/mf/.codex/verification/backend-planning-20261211/creative-deletion-portable-all.log`:523 passed/92 skipped/2 failed. Both failures were `generation-recovery.test.ts` parsing the new bound predicate against its intentionally historical partial DDL, not a behavioral assertion failure.

Root explicitly allocated the additional path `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` to this author after the initial ten-file freeze. Added only a documented false-only `creative_generated_output_deletion_is_bound(uuid,uuid)` prerequisite to the shared legacy fixture; it creates no admitted deletion authority, changes no production SQL, and leaves canonical0045 positive proof to the native owner.

Affected rerun: `node node_modules/vitest/vitest.mjs run src/modules/creative/infrastructure/generation-recovery.test.ts -t 'reconciles an ambiguous reserve|releases credits after definitive provider failure'` using the same Node24 executable. **2 affected tests pass;1 other case intentionally not selected.** Scoped diff whitespace passes; Biome exits0 with one preexisting unused-type-import warning retained.

Additional file SHA256: `d1bb0f04c23e7551ef5510ae13a6f2dda4f94bd94009a5fbc465bef9757f2626`. Initial ten hashes remain the source handoff; independent0045 schema review and this author fixture change are separate work and no own-file independent-review claim is made.

## Subsequent job-output read boundary repair — 11 December 2026

C found the actual job GET remained a second byte issuer: getJobForWorkspace returned immutable captured manifest, and issueJobOutputs signed it without checking current media/deletion state. Media access route denial alone did not cover this path. Root explicitly assigned the two existing production files and corresponding direct tests; no other author's source was edited.

Agreed read contract: derive exact current output permission inside the actual authenticated shared-Identity workspace AppTx. A GET authorized after committed deletion returns HTTP200 with outputs[] and zero storage access. A read that wins the authorization fence before admission may finish afterward as existing preauthorized/inflight work; previously issued five-minute URLs retain their existing lifetime. Do not introduce network IO while holding a new database lock. GETJob handler therefore stays unchanged and signing remains after its existing transaction boundary.

Changes:

- getJobForWorkspace projects private `output_read_allowed` from all immutable manifest objects joined to current media in the same workspace and original source job, requiring ready/committed/complete, exact object key/signed storage version/checksum/byte size/MIME and no immutable deletion row for the original job. It tests the raw immutable request's existence, not a worker predicate that might be false for partially corrupt state.
- toJob carries optional private `outputReadAllowed`, default false. issueJobOutputs requires literal true in addition to original output_verified/captured/manifest checks before calling any storage issuer. No client flag is parsed, no public response flag added, and no manifest/capture/lifetime history is rewritten.
- Real repository/service PGlite tests cover normal ready output, after-admission denial with unchanged captured history, admitted-but-ready corruption, nonready assets, foreign assets and wrong signed object versions. The preauthorized-before-admission object may still complete afterward, explicitly testing the selected cutoff.

RED evidence: C's actual mounted route log `creative-deletion-native-job-read-red.log` records privateReadCalls1 expected0 after actual DELETE202 (1 failed/12 intentionally unselected;17.41s). Portable first fixture setup had a missing q.workspace_id and was corrected without source repair; it is not claimed as a behavioral RED. Subsequent actual SQL/service invocation yielded5 behavioral failures/3 passes: old service returned a signed URL when [] was expected for all five invalid cases.

GREEN author verification after narrow source repair: three files52 tests pass (`postgres-generation-repository.cleanup.pglite.test.ts`, `generation-jobs.test.ts`, `output-materializer.test.ts`). Full `tsc --noEmit --incremental false --pretty false` passes. Scoped formatting and diff whitespace check pass. C owns subsequent actual mounted native image/video/early-constraint GREEN; this author ran no native effects. A separately owns independent review of these two production files.

Updated hashes supersede the corresponding earlier handoff hashes only:

- `application/generation-jobs.ts`: `cd1d406dfa0e07e67a55395539abb1a346ee0dcce4ea6d147adcf810c16dbd3d`.
- `infrastructure/postgres-generation-repository.ts`: `d7f3325abeed6c71dca9c2e0c75e0775c2299e85216de1c7037a67f7adf6a3dc`.
- `infrastructure/postgres-generation-repository.cleanup.pglite.test.ts`: `59d5580204555be66ee156f42e7579dcf78df5edfed471287ffc58a99d7ecd3e`.

No generation-handlers.ts edit was needed. No new network, provider, native DB, dependency or Git effects were performed by this repair author. Own implementation is not presented as independent review.
