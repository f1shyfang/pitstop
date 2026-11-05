# Pilot Tavily execution native verification result

Verdict: **PASS21/21 on the corrected native fixture**, with original20/21 RED preserved and explained below. This is real canonical PostgreSQL/service/Billing/verifier proof using controlled lowest-seam HTTP, not live Tavily or default product activation. Sole native lease was released to Root after final cleanup; no further native actions are pending from this reviewer.

## Source and authorized execution

Boundary source HEAD450caee27cae5f5c6309592eeff7b8fd32132a75, reviewed execution service SHA30a01c5fea22b0ee427325bb2b57a5e759acf40e0b1215ce0c11029ec557bc5d and unchanged production repository. Only new native test was corrected, final SHA256 `9193e3172d384200c2b03a9fd491d8cf8212b1665eaf62ed348f6067c5a01947`. Root separately reviewed and authorized the correction, focused run then fullrun. Fullweb TypeScript, Biome and diff checks passed after correction. No production source, canonical constraint, shared fixture or provider adapter was changed.

Direct Node24.22.2 invoked actual Vitest with only the explicit protocol test URL and native-required flag. Fixture independently attests PostgreSQL170011, `/tmp/fastlane-backend-native-20261104/data`,127.0.0.1:55484, test_identitycanonical_20261105, backend_test, databaseOID126576; all migrations/writes were scoped to generated owned namespaces. Every provider call used the unchanged adapter with synthetic fetch; no real HTTP/auth/browser/provider/key effect.

## Retained first RED and fixture correction

`/tmp/mvp-research-source-execution-native-first-20261105.log`:20/21 passed; membership-contentloss case failed before a private retry handle existed. Original callback attempted to delete the current owner's membership while retaining that owner. Canonical0003's deferred owner-membership FK makes that transition invalid; callback error becomes transport uncertainty before complete response/handle creation. Exact nested PostgreSQL code was not retained, so23503 is source-derived expectation, not falsely claimed observed. `/tmp/mvp-research-source-execution-native-first-red-20261105.md` preserves classification.

Root-authorized test-only repair uses one real transaction: lock owner, create distinct synthetic user/member, checked ownerCAS/version increment, remove former owner membership, then independent postcommit owner/member readback. Callback mutation failures are explicitly surfaced outside the adapter catch. This is legitimate fixture-state construction, not proof of the HTTP Identity transfer flow. No constraint was disabled; assertions were not weakened.

Corrected focused test `/tmp/mvp-research-source-execution-native-ownership-fixed-20261105.log`:1passed,20filteredskip. Corrected full suite `/tmp/mvp-research-source-execution-native-fixed-full-20261105.log`:**21passed/0failed/0skipped**, exit0. Native skipped-import results were not counted.

## Actual proof exercised

- Real coordinator admission and original Billing prefix; separately reserved observer sees committed sole authorization/request binding/running attempt before fetch, distinct executing backend idle and xact_startNULL. No SQL transaction surrounds synthetic HTTP.
- Normal usable source capture, complete empty/filterable knownzero release, actual unchanged dedup delivery associations, immutable historical delivery despite later marker tombstone, no content resurrection. Marker test is not full erasure acceptance.
- Lost authorization COMMIT acknowledgment sends zero HTTP and cannot resend. Unknown malformed/non-OK/transport work stays held without finality or second send.
- Real P0001 faults at terminal audit and Billing evidence prove rollback of source/batch/revision/association/delivery/finality/aggregate/evidence/audit changes with original authorization/hold retained. Private-handle retry is DB-only. Lost terminal acknowledgment replays the exact persisted revision without duplicate quota/delivery.
- Grant/privacy/valid ownership-transfer-and-removal/erased-input loss suppresses content; original known response reconciles using persisted epoch/token without restored authority/content. Foreign workspace/job and forged handles leave both families unchanged.
- Actual beforeCOMMIT gates and pg_blocking_pids establish duplicate/cancel-first/authorization-first ordering. One send for duplicate, zero when cancel wins authority, authorizedunknown/held when cancellation follows authorization. No claim that later physical sends are always prevented.
- Real canonical assert_family verifies settled producer/Billing/usage/audit conservation; no mock delivery counts or substitute verifier settlement were used.

## Cleanup and limits

First RED cleanup independently attested exact first namespace absence and zero fixture/other sessions. Focused and full corrected runs were each followed by independent read-only exact-target attestation and catalog/session readback. Retained JSON files:

- `/tmp/mvp-research-source-execution-native-first-cleanup-20261105.json`;
- `/tmp/mvp-research-source-execution-native-ownership-cleanup-20261105.json`;
- `/tmp/mvp-research-source-execution-native-fixed-full-cleanup-20261105.json`.

Final readback at lease release: all research_foundation-prefixed namespaces absent, fixture sessions0, all other database sessions0. Readback client ended in finally. Successful focused/full Vitest logs omit captured fixture stdout; actual assertions ran and independent catalog closure is retained. No shared server/public schema was dropped or written by cleanup. Root may now own later isolated suites; this report does not claim the server remains idle after handoff.

Remaining gates: default legacy/pilot selector separation and composition, actual privacy consumer/readiness, authenticated product journey and separately authorized live-provider acceptance. This execution test is on its declared branch/base, not W01/current-main acceptance or exhaustive lease/capability/privacy matrix proof. Original failed W01 runs and native RED remain retained. Root requested committing only this exact reviewed native file; commit identity is reported separately.
