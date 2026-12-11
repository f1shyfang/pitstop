# Independent native fixture/test delta review — 11 December 2026

Read-only review; no source edits, tests, database/native/provider effects. Compared the two Planning test files with saved reviewed branch `d7dd756c`; compared the shared protocol fixture with current main `2b883ab0`/HEAD baseline. Inspected current actual collector/audit/projection source and root-provided first/fixed run logs.

## Verdict

**Scoped source PASS: no concrete defect or weakened guard found in the three-file adaptation.** The repair supplies current real Planning capacity and Publishing scope prerequisites instead of bypassing them. Existing workflow/rollback/currentness assertions remain. This is independent source review of the delta, not an independently executed native test run or production readiness approval.

## Exact reviewed current-file SHA256

| File under `apps/web/src/modules/intelligence/infrastructure/` | SHA256 |
|---|---|
| `planning-research-schema.postgres.integration.test.ts` | `c4514a3746075fbf671af3dbf26cb79063b777d5f22e39fdb469345f9200e014` |
| `planning-research-workflow.postgres.integration.test.ts` | `98580bb4d99df94ba377e68661a490fee564af15295db7960c8cebbd93d829aa` |
| `pilot-research-protocol.test-fixture.ts` | `8130ae9325274b99224ea9b9260fad93f1c8c17d68a2d1f00b4fc0f4f05db2da` |

These identify the bytes reviewed now. The native logs establish their reported invocation outcome; this report does not manufacture a missing before/after byte receipt for those prior invocations.

## Capacity collector and actual same-transaction audit

The shared fixture adds only opt-in `ownerFixture({includePlanning:true})`. Existing callers retain the previous default. Before opting in it hashes the actual `pilot-campaign-opening.ts` bytes against the registered source manifest (`66dea2062974afed84a5bedc3a1e84f28fb3fc39299d354377a208b6ad5154f2`), then supplies `createPlanningPilotCampaignOpeningCollector` to actual explicit owner enrollment. It does not fake verified usage or add arbitrary ledger rows.

The real collector checks its permit, pages actual Planning campaign rows, calculates the existing fingerprint, and classifies actual archive consistency. Both test producers now create the campaign through `PlanningPostgresRepository.createCampaign` with actual Identity workspace context, supplied AppTx, and `createPlanningCampaignAuditRecorder` rather than raw insertion/missing audit. The actual recorder appends a real audit UUID and calls `planning_pilot_settle_campaign` with the exact request key/digest inside the same transaction. Native capacity guards remain installed, including original held allocation/effect/request receipt completion. No policy/guard/drop/permission bypass is introduced.

The workflow helper keeps the audit recorder optional for non-create patch/read uses, matching repository semantics; its sole seed create now passes context. This does not disable a create/archive guard.

## Canonical30→31 and immutable existing history

Schema suite changes old18→19 fixture lengths to actual30→31 and expects31 ledger entries. The actual fixture reads the registered journal, selects its prefix, copies the real SQL with only fixture namespace/extension setup adaptations, and runs the real migrator fresh/repeat and upgrade/repeat. It does not splice a permissive schema substitute.

Canonical30 has no research-use table, so only the pre-upgrade seed uses a direct audience-metadata/version UPDATE **after** genuine capacity admission; the post-upgrade case uses actual repository patching. This is explicit historical fixture construction, not a current runtime mutation shortcut. Brief source versions derive from the actual created/patched campaign version instead of hardcoded1/2.

The retained populated-upgrade assertions compare every historical outbox row's full JSON before/after after removing only the three new columns, including acknowledged legacy non-UUID receipt data. They also require protocol=`legacy`, selected-use NULL and epoch0 for the old brief, allow safe attempt increments on old acknowledged rows, and check migration count31. The retained no-locator legacy test inserts its actual historical row at30 then upgrades, rather than forging a forbidden v1 row under31. Existing pending ambiguous events and explicit no-link markers are therefore exercised, not silently erased.

The suite's row/marker assertions are narrower than whole-ledger/hash-prefix parity; root's broader canonical migrator/parity evidence remains separately necessary. No claim beyond the assertions is inferred.

## Real Publishing usability: negative control then genuine scope revision

The failing seed supplied upload-only YouTube permissions. Current `publishing/domain/youtube-scopes.ts` legitimately requires upload plus read access for publication. The repair keeps the original upload-only persisted account and first invokes real `listPlanningOrganicAccountsInTransaction` to assert `{connected:true,usable:false}`. It then adds `youtube.readonly` alongside upload, advances the persisted account revision and reprojects using the same real helper. Downstream campaign refs use the returned current source version.

There is no forced `usable:true`, mocked capability projector, suppressed expected error, changed production scope predicate or fake credential decryption/provider response. The credential row is an explicitly controlled prerequisite, documented as no OAuth/no usable ciphertext/no provider request. The tests prove Planning/Scheduling reference and policy behavior, not live OAuth or YouTube publication authority.

## Assertions and verifier integrity

Diff inspection found no removed behavioral `expect`/rejection/assertion beyond replacing historical migration count19 with31. Added negative upload-only usability assertion strengthens the current prerequisite contract. Real Intelligence evidence verifier registration and schema-qualified producer-facts namespace redirection remain unchanged from main; returned proof is never replaced.

Controlled retention readiness (`requireReady` test adapter) existed in `d7dd756c` and remains explicitly private/non-operational. It is not a new default readiness binding. Existing receipt/ACK/audit fault tests create and drop only their uniquely named owned failure-injection trigger/function, never production guards. Their assertions still require rollback of use state/ACK/receipt/audit, then successful real coordinator recovery. Existing early-flush/currentness/membership/old-brief assertions are retained.

## Root-run evidence inspected

- `/Users/mf/.codex/verification/backend-planning-20261211/planning-native-first.log`: two files;19 failed/11 passed. Workflow failures report `controlled account prerequisite not usable`. The original failure remains retained.
- `/Users/mf/.codex/verification/backend-planning-20261211/planning-native-fixed.log`: two files;30/30 passed, including10 schema tests and20 workflow/legacy tests. Log records actual isolated PostgreSQL17.12 allocation (`test_planning_workflow_20261211`, backend_test, localhost55486) and random fixture cleanup. Registered31 fresh/repeat and populated30→31 case are present.

Those are root-executed controlled native results, not this reviewer's own run. Broader native verification, full quality and browser/provider acceptance are outside this three-file source verdict; no live readiness or whole112 acceptance follows from30 passing tests.

## Additional root-owned four-line protocol test adaptation

Independently reviewed after root wrote the change; no edits or test execution by this reviewer.

File: `apps/web/src/modules/intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts`

Current SHA256: `3df572d870a355fe9c9f1c058157c581bc93679bc22783073f32d56300a404c8`.

Diff against main changes exactly four lines in the current canonical suite: `openResearchFixture(requiredUrl(),18)`→default latest registered prefix; test title18→31; expected migration count18→31; and `upgrade(18)`→default latest registered prefix. Thus current producer methods (including evidence scrubbing that now queries opportunities) execute against their real combined registered schema instead of a historical18-entry subset.

The actual before/after migration-row equality, catalog relation/constraint/trigger equality, deferred relationship checks, registered real verifier and all behavioral assertions remain unchanged. This adaptation neither bypasses the scrub path nor weakens an invariant to ignore the missing-table error.

The entire block beginning `native("populated canonical 17 to 18 research foundation upgrade", () => {` through EOF is byte-identical to main. Independently computed historical-block SHA256: `8748bf9e87fd21d76b501baf2ed4aa3be2e4563a98a0d18dd9f2515bad433b6f`. Its explicit17→18 historical upgrade remains genuine and bounded separately from current31 fresh/rerun.

Scoped source PASS for this additional delta. Root reported the prior broader integrated run as3 failed/91 passed with missing opportunity-table queries in the old18-only current fixture. Root's subsequent native rerun was active at review time; this addendum makes no claim about its eventual result.
