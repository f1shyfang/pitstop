# Final independent competitor-capacity product re-review — 5 November 2026

**Verdict: PASS for this bounded product/source re-review on current main integration. No new actionable product defect found.** The prior unavailable-error defect is fixed and the material native acceptance gaps have received substantive execution evidence. This is not a claim that every possible field-mismatch permutation was tested, that existing unavailable grants are recovered, or that the eventual combined terminal/capacity migration chain has passed.

Reviewed clean commit `3a4840f717eeed6110aa4d8f16aa8774cad4d645` in `/Users/mf/dev/fastlane-cancel-native-20261104`, integrating main `2bc2c0b6`. Relevant implementation is b00dbe02, collector correction66d2cea6, review correctionsc560f6c3 and metadata0191a2a5. Re-read the original fresh review, approved amended plan, worker verification reports and actual changed source/tests. No source/test/configuration/metadata edits were made. No agents were spawned.

## Prior finding disposition, based on assertions and actual paths

**Expected-unavailable500: resolved.** `src/modules/intelligence/infrastructure/runtime.ts:175-184` catches only real `PilotPersistenceError` with codes `PILOT_UNCONFIGURED` or `PILOT_BASELINE_UNAVAILABLE` and translates them to the existing503 Intelligence unavailable response. Other exceptions remain failures. Actual POST native assertions cover absent grant, actual prior storage-only enrollment with unavailable competitor totals, and raw expired committed receipt without permanent mapping. Each returns503 and inserts no competitor. The legacy expired receipt case also checks no permanent capacity binding. Injected database faults still return500. This closes the actual caller seam defect; the correction is not a formatter-only mock.

**Permanent scrubbed denial: substantively covered.** The native actual route starts with an expired raw scrubbed receipt, returns409, then a separate SQL connection observes exactly one scrubbed permanent map with null digest/allocation/effect and one corresponding blocked audit. Retrying with changed body remains409 with one map/audit. Thus the intended denial survives successful COMMIT and precedes digest comparison. The isolated fault-schema test rejects the required blocked audit; actual route returns500, leaves no tombstone and preserves the original raw scrubbed receipt. It does not fake a success adapter or swallow the failure as a committed409.

**Nonempty opening release: covered through actual runtime.** Native fixture has one active competitor atv3 and one archived atv4 before real enrollment. Production composition verifies used1/held0/remaining9. Actual archive of the active source at expectedVersion3 returns archivedv4; SQL observes used0, one archive effect and no allocation for the already archived historical row. The separate collector suite persists205actual observations (203active,2archived), verifies complete row fingerprints, versions, ordered source IDs, one-unit quantities, lower bounds and persisted precutover provenance, and excludes another workspace. Live central permits reject copied/foreign-workspace objects and wrong stage/page limit; exact200/201 lookahead behavior is asserted.

**Collector omission safety: fixed and natively demonstrated.** Unknown execute-result shapes now throw `intelligence_pilot_source_result_invalid`, instead of certifying an empty source. A real row is asserted present before injecting only the unsupported result shape into the issued collector query. Enrollment then rejects, and SQL shows zero grant/header/enrollment intent. Source manifest SHA256 matches actual collector bytes: `f89ecb0c3008a26c3b2bb32e9f268f31aa63d485e12a54d71b648f1cf3d0a453`.

**Proof boundaries: materially covered with real issued capabilities.** Added native transactions prepare actual capacity, reject a shallow-copied prepared object and forged proof, roll back, and reject the retained prepared object from a later scope. A separate successful proof is shallow-copied and rejected; a different live native transaction is rejected; the genuine pair commits once and a second commit rejects. Existing unit coverage also calls captured ports after wrapper return, exercising finally invalidation directly. Source still uses private WeakMaps, actual AppTx identity, per-scope records and consumption, not structural brands as authority.

**Audit/resource evidence rejection: covered representatively.** An actual archive preparation is followed by actual row transition, returned audit UUID, exact receipt insert and independent evidence reload. Altered evidence currentVersion rejects; an unrelated random audit UUID rejects. Explicit rollback leaves activev1, used1/held0 and no archive receipt. Source independently compares resource/version/active/receipt locator, exact receipt digest/result/current resource and audit workspace/actor/kind/action/target/closed outcome metadata. There is no newest-audit substitution or caller-supplied success verifier.

**Concurrency: substantially strengthened.** Same-key and archive-versus-create cases hold the actual Identity owner row, launch actual route calls, observe at least two distinct lock-waiting PostgreSQL backend PIDs and only then release the fence. Same-key returns the same resource201 twice with one competitor, binding, receipt and used unit. Archive versus create starts from ten actual active opening resources, returns archive200 and create201 or503 according to legitimate serialized order, and verifies final active count equals used9or10, held0, one archive effect and at most one create effect. This is real transaction contention, not Promise.all over a fake transaction. The original final-slot two-create test also remains and checks [201,503] and used10/refill, though that particular case itself has no explicit PID barrier.

**Late failure atomicity: materially covered.** Native trigger faults at resource insert, real audit insert, receipt insert, receipt evidence reload, effect insert, request-map insert, generation used transition and used projection execute against actual POST/default runtime. Each checks zero competitor/create audit/request receipt/reservation/effect/map and used0/held0 after rollback. SQL faults return500; deliberately invalidated receipt evidence returns503. The declaration of an initially deferred native constraint trigger on permanent binding insertion exercises the enclosing transaction's COMMIT boundary: actual route returns500 and SQL sees no competitor/receipt/binding, used0/held0. Source's `authenticated` helper awaits `withWorkspace` completion before returning any intended denial or success, and the fixed Billing wrapper does not catch COMMIT errors.

## Positive product/source assessment

Fresh explicit default enrollment is connected to the real storage and competitor collectors. Actual create now has one finite reservation/allocation/effect/permanent mapping; exact create replay consumes none, changed create intent409, ordinary PATCHv1→v2 then current-CAS archivev3 succeeds. A real ownership transfer permits the successor's archive while denying the former owner's archive403. SQL preserves original creator effect/audit identity and the successor archive actor separately. Exact archive replay returns200 without double release; ten admissions deny further capacity and proven archive permits refill.

The reviewed caller order remains preparation → prepared resource ID/domain mutation → actual audit UUID → exact committed request receipt → independently reloaded proof → settlement, all in the same actual AppTx. Identity current-owner/workspace locking precedes Billing quota/source work. HMAC/canonical intent remains server-owned; unexpired final proof and raw expiry-independent preflight serve distinct purposes. Permanent replay still binds immutable accounting lineage while loading retained current domain state. Immutable original creator provenance is not incorrectly reassigned to the current owner.

## Honest coverage limits

The prior verification finding was that the critical mechanisms lacked substantive execution, not that a test count itself could establish acceptance. The new native coverage addresses those mechanisms, but the following are bounded residual limits, not executed claims:

- Wrong audit **action, actor, actorKind, metadata and target** are not each independently injected. The test executes random wrong audit UUID and wrong evidence version; the remaining exact comparisons were source-reviewed.
- Every evidence/resource/digest/result/operation/intent mismatch is not separately injected. In particular a different receipt-locator string is not a dedicated native case. Exact four-column lookup/strict locator comparison and SQL final effect proof were inspected; no source bypass was found.
- Original creator's exact create replay **after ownership transfer** is not exercised. The current-owner guard would deny a former owner before replay. The test proves create replay before transfer, former-owner archive denial and successor archive/replay. It does not establish an exception letting former owners replay old requests. A separate reviewer-run native same-owner archive/expiry replay journey now covers that reachable behavior, as recorded below; it is not yet a committed regression-test case.
- The main route journey performs one ordinary PATCH, not separate multiple/no-op PATCH journeys. Source/SQL version ordering supports current CAS beyond immutable createv1, but those variants are not claimed as independently run.
- The fault loop's SQL assertions do not enumerate every allocation-generation column, every intermediate reservation-line value, cancellation record or archive-side fault analogue. It checks the named visible and accounting rollback outputs; same-AppTx rollback supplies the inspected atomic boundary. Deferred-COMMIT test configures a real deferred trigger but does not expose a separate callback-success marker or assert the precise server error text; the blocked-tombstone case is faulted at audit insertion, not in a separate scrubbed-map COMMIT-failure permutation.
- PID queries identify lock-waiting workspace transactions in the fixture DB, not parameter-bound workspace IDs (postgres-js sends bind values separately). The reviewer run had only these target route suites on that fixture; tests were executed without competing review runs there.
- The new collector suite does not inject every central-runner deadline/cap/unsupported-financial-backing branch. Existing runner guards and the honest unavailable path remain source-reviewed. Neither current native suite performs existing-grant recovery.

No additional blocker is inferred solely from untested permutations where the actual common rejection/rollback path is covered and the remaining guards are explicit. Root retains the approved plan's final acceptance accounting and affected broader regression gates; this bounded PASS does not rewrite that plan or represent all its individual scenarios as observed.

## Supplemental same-current-owner permanent replay — independently executed

Root correctly distinguished a former owner's denied request from a same still-current owner's planned replay. The committed25-test command did not execute same-owner create→archive→create-key replay. Treating the ownership-transfer journey as coverage would have been incorrect. The retained replay source looked correct, so I executed this missing finite journey without changing any source/test files.

Used Node24 + tsx inline script against authorized OID44704, supplied only the verified actor at the handler auth seam, and used the actual production Intelligence runtime, actual Identity authorization/AppTx, actual default enrollment/collectors, receipts/audits/Billing issuer and real handlers. An empty `server-only` import-marker shim allowed this standalone Node environment to load ordinary React/Next modules; no accounting, transaction or collector method was replaced. This supplements the actual exported-route tests; the inline call invoked the actual handlers directly, not the exported Next wrapper. No provider, DDL or cleanup occurred.

Observed and asserted:

```text
workspace: 849f2e00-2fe3-44a9-bda0-c03afd16d5e4
current owner: ad70d7c3-4f24-43e8-a9b4-969561691e43
resource: 543719bf-84aa-4e8b-90fc-53bcc05ef9ff
create201 -> expire ordinary create receipt -> exact create replay201
-> archive200 v2 -> exact original create-key replay201 with archivedAt/v2
-> changed create intent after expiry/archive409
```

SQL before/after the archived exact replay and changed-intent attempt stayed identical: one resource, two effects, two permanent bindings, one reservation, one permanent actor slot. Final used0/held0. The exact create replay returned the same retained archived resource atv2, without requiring an unexpired ordinary receipt, new hold or reactivation. This establishes the requested same-owner behavior natively; it does not grant a former owner any replay exception. Permanent unique lineage was retained. The journey is supplemental reviewer evidence, not counted as another committed Vitest test or claimed as a lasting regression test.

## Independent commands/results

From `apps/web`, Node24.22.2 (`/opt/homebrew/opt/node@24/bin`) and actual pnpm:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_capacity_20261105 \
PILOT_INTELLIGENCE_OWNER_FAULT_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 \
PILOT_COMPETITOR_CAPACITY_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 \
pnpm exec vitest run \
 src/modules/billing/infrastructure/pilot-first-owner-capacity.postgres.integration.test.ts \
 src/modules/billing/infrastructure/pilot-first-owner-capacity.commit-failure.postgres.integration.test.ts \
 src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts \
 src/modules/intelligence/presentation/pilot-owner-binding.test.ts \
 src/modules/billing/infrastructure/pilot-runtime.test.ts
```

**5files,25tests passed,0skipped**,7.91s wall time. Capacity fixture OID44704 retains permanent unique test lineage; it performs no cleanup/install. Fault and collector fixtures use distinct exact test-owned schemas on authorized OID126576 and their cleanup succeeded. No provider calls, database drop, product edits or other-owner schema mutation.

`pnpm exec tsc --noEmit --pretty false`: passed, no diagnostics. `git diff --check`: passed; final worktree remained clean. Broader read-only Biome check of eight relevant source/test/manifest files exited0 with four warnings: one non-null assertion in runtime test, optional-chain style in evidence reader, two unused imports in the orchestration test. No fixes applied. The worker's narrower three-owned-file clean check is not contradicted by these broader warnings.

## Migration boundary retained

Candidate SQL body remains exact SHA256 `026ed852620a7a8796c3ff8087a0fa3cc5698a7571b3e36fb333ce66f1484991`. Earlier migration-only PASS in `/tmp/mvp-capacity-migration-review-20261105.md` applies to the current pre-terminal chain and its recorded fresh/populated fixture evidence. Other-owner draftPR95 claims0020/0014metadata and is not merged main. Root will serialize its adoption and renumber this unapplied capacity migration/metadata afterward. This report does not approve conflicting migration numbers or claim the eventual combined terminal chain has been rehearsed. Root retains that later delta review, regression/CI and merge gate.

Existing unavailable-grant recovery is still required finite follow-up, with its separate plan awaiting Root review. G01/G03/provider/browser/commercial deferrals remain as agreed. This increment is fresh-enrollment competitor capacity, not whole-MVP completion.
