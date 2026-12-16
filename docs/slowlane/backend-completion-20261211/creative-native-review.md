# Provisional independent deletion native-test credibility review — 11 December 2026

Read-only source review of C's actively iterating native fixture/suite. No test/DB/provider/browser execution, source edits or other effects. Own worker changes excluded. **Three material proof gaps require correction before these cases support their claimed boundaries; no final frozen-source attestation or native pass is claimed.** Findings sent directly to C/root.

Provisional inspected hashes (not final freeze):

- `generated-output-deletion.native-fixture.ts`: `baa3ab201b25f692ba199ce99d714b26404da541824592ef63ebb23b52c51e56`
- `generated-output-deletion.postgres.integration.test.ts`: `960c7976de1325b75f37f1f3035db2ed6a614040e95d8d120b863ef66d17fafb`

## Required finite credibility repairs

1. **Private-access assertion can pass after an unintended storage call/500.** The private-storage factory's issueRead always throws. The positive deletion case accepts any access status>=400. A regression that reaches issueRead rather than denying archived media would throw500 and still pass. Track calls to issueRead/read/download hooks, assert no storage access invocation and the actual expected404/409/code after admission. Keep the deny-by-default throw.
2. **Fault tests do not establish the controlled fault was reached.** runDefault returns200 even when the worker catches/reschedules an unrelated error. Both injected fault cases lack assertion of the exact injected PostgreSQL code/message. Capture actual transaction error causes and assert the unique controlled fault. The finishWork fault case must also assert target cleanup outbox is still unfinished before dropping the trigger; otherwise an already-complete outbox plus no-op rerun can look like recovery. Existing byte/action/receipt assertions are useful and should remain.
3. **The claimed restart does not reconstruct runtime.** vi.resetModules occurs only in beforeEach; subsequent runDefault imports cached route/runtime/repositories/materializer. Reset/reconstruct the actual default runtime between the failed-finish/terminal-commit run and the completion run, preserving only real database/storage evidence. Then retain exactly-one DELETE, exactly-one release_used, action captured and outbox done assertions. The separate committed-confirmation retry case benefits from the same real reconstruction if reported as crash recovery.

These are proof-quality issues, not requests to mock finalizer/proof or replace actual worker logic. C owns the fixes and exact-source reruns.

## What the current setup does establish in source

- Actual mounted quote/approval/DELETE/internal runner modules are invoked. DB getDb redirects to owned native AppDb; Clerk auth subject is controlled, while actual actor/workspace membership/AppTx and DB constraints execute. No Ready/job/action/maintenance success rows are seeded as the positive generation/deletion proof.
- The image prerequisite now uses actual media upload/finalization service and quota, followed by actual mounted Brand profile/media association before image quote. Its upload storage/probe are controlled adapters; this is not live upload/decoder proof. The remaining uploaded Brand bytes are accounted separately from the generated output bytes.
- Actual provider classes use allowlisted deny-by-default controlled fetch; actual generated-output R2 SDK adapter uses a controlled request handler and retained metadata/object map. PUT/DELETE counts cover the generated output. There is no native S3 VersionId invention or HEAD404→success shortcut.
- Lost DELETE response physically removes the controlled object, then throws. Tests require zero confirmation and charged storage/action through retry, without a second DELETE. This is an appropriate unknown-state scenario; no later missing-object proof is manufactured.
- Quota-projection fault is placed on the actual job committed→released update before final media projection. Outbox fault is placed on the actual cleanup done update after terminal transaction. Both timings are meaningful once actual fault observation and reconstruction are asserted.
- Source sets/persona races use actual repository callbacks inside real workspace/AppTx and inspect pg_blocking_pids, with producer locks/readiness checks retained. Delete-first set uses a scoped admission barrier and requires waiting writer rejection. No synthetic generic retention row substitutes for these callbacks.
- New table immutable/half-admission negatives use actual canonical constraints; owned fault/barrier triggers are removed and entire owned namespace is dropped. Root separately owns actual unmodified migrator/parity; fixture namespace SQL rewriting is disclosed rather than presented as public-schema CLI proof.

## Scope not yet covered by this snapshot

Observed hold-race cases cover set/persona reference-first and set deletion-first. They do not establish all required actual distribution, Publishing-review, Instagram parent/derived, Brand and submitted-input hold families or last-release races. Concurrent same-key/competing-key admission, all malformed input and full paid compatibility are also not established by selected cases here. Retain those as explicit separate acceptance leaves; do not call this provisional subset the complete zero-hold matrix or whole Creative/Pilot acceptance.

All source is still changing. Final review must compare the actual frozen inputs and root's retained native run output after finite repairs, with no live provider/decoder/browser readiness inferred from controlled transports.

## Independent CI target/helper and workflow review

Scoped **CI source PASS** for the reviewed target helper/workflow addition, pending actual hosted execution. No local/native/hosted commands executed by this reviewer.

Reviewed hashes:

- `apps/web/src/test/creative-deletion-native-target.ts`: `f76ddb7fde3abeefe7e9e0eba27562528fc63f15ecd07ca15872c5fdb2513955`
- `.github/workflows/brand-kit-native.yml`: `65b37de4fe4be337e4658cf033614864c5eea6b35c2f9179502899c475d2a9ba`

Checked:

- CI explicitly sets `CREATIVE_DELETION_NATIVE_REQUIRED=true` and an explicit disposable TEST_DATABASE_URL. The suite throws at module load if required target is absent; invalid target/identity throws before namespace creation. Optional portable skip remains explicit when native is not required. There is no fallback to application DATABASE_URL, no continue-on-error and no conditional bypass on the new required step.
- URL preflight requires explicit127.0.0.1 host, nonzero mapped port, test_ database, postgres protocol and no query/hash override, plus rejects application database collisions including localhost aliases and credentials differences. The CI branch additionally requires exact test_brand_kit_ci database and service username/password; mapped port must equal the workflow's actual service port. Missing CI attestations never fall through to an operator allocation.
- Workflow obtains actual service container ID from GitHub's service context, gets its private IPv4 through docker inspect, and queries identity/extensions through docker exec against that exact container/test database. Helper validates exact identity field set, `/var/lib/postgresql/data`, PostgreSQL16 server version family, expected database/role, internal5432 and actual OID, then compares the client-observed full identity including internal address. Local runs instead require exactly matching operator-manifest allocation; malformed/missing allocation fails closed.
- Required extensions are exactly public pgcrypto/vector. CI snapshots actual extension versions and helper compares observed names/schema/versions against that snapshot, rather than substituting the author's local version. Setup uses only idempotent CREATE EXTENSION in the explicitly disposable test database. The actual container image identity is separately logged by the earlier workflow step.
- Chronology is coherent with existing native fixtures: earlier preflight first validates fresh migration DB brand_kit_ci and creates separate fresh test_brand_kit_ci; canonical migration runs against the former. Existing free-Pilot/native generated-output suites then use owned namespaces in the test DB and clean those namespaces, leaving public extensions. New deletion step runs afterward, before Research/Planning suites, reattests extension identity, invokes only its own suite with no file parallelism and cleans its owned namespace. It neither drops/replaces the test DB nor assumes that public extensions are absent after earlier fixtures.
- New step has a finite5-minute timeout inside the existing20-minute job and inherits locked dependencies/pinned Node/actions/read-only repository permissions. Whether the complete hosted job fits the existing aggregate timeout and whether the actual GitHub service/container path behaves as expected require a real hosted run, not source inference.

The helper's new portable test source has controls for mapped/internal-port distinction, version/OID/address changes, missing/wrong CI fields, extension drift, noncanonical/prod URLs, app URL collision and exact local manifest matching. Reading those tests is not a claim they ran in this independent review.

### Provisional strengthened-native status

C has added exact NOT_READY response+zero private-read call assertions, module reconstruction between recovery invocations, and unfinished-outbox/fault-message assertions. At the current intermediate read the transactionErrors array is initialized/reset/asserted but not yet populated by the real transaction catch. C confirmed this insertion mismatch and will retain the active full run before repairing that finite test instrumentation; no source is being edited during its active run. Therefore no final native-source PASS/hash attestation is issued yet. Recheck actual cause-chain collection, frozen hashes and the final native13 result after C's author repair.

## Additional confirmed case-isolation gap

Root flagged and source inspection confirms shared-state contamination: database/namespace is created once in beforeAll, while beforeEach creates a new provider/R2 transport and empty object/response/request maps. The unknown-delete case deliberately leaves real cleanup pending after retry. The actual default worker's due discovery is global across all workspaces and runDefault(limit20) cannot scope to the current test case. Once old next_attempt_at becomes due, later cases may process an earlier unknown/revoked/confirmed-but-unfinished job using a replacement transport that no longer contains that job's objects/responses. Current-case transport counters then cannot safely attribute all worker effects or unexpected retries.

This is an actual test-fixture isolation problem even if a selected run happens to finish before earlier work becomes due. It can cause time/order-dependent failure and weakens counter-based proof. Prefer a fresh owned namespace/database fixture per case, with real cleanup of only that case afterward. Keep genuine unknown cleanup pending for its entire scenario; do not mark old pending work done or rewrite production discovery to hide it. C/root own repair and native rerun; this reviewer made no source/database changes.

## Independent three-line existing-native fixture adaptation review

Scoped SOURCE PASS for Root's three changed lines; read-only, no tests/native effects by reviewer.

- `pilot-research-protocol.postgres.integration.test.ts`: current latest-prefix fixture title and migration-count assertion31→32 reflect the appended0045 entry. Current fixture continues using actual latest registered prefix and reruns it; full migration-row/catalog/deferred-relationship assertions are unchanged. This does not redefine its deliberately historical upgrade block.
- `planning-research-schema.postgres.integration.test.ts`: historical canonical30→31 test now explicitly invokes `h.upgrade(31)` instead of default latest. This preserves the test's existing31 count, exact old-row comparison and explicit legacy/no-link marker semantics after canonical32 was added. It avoids accidentally turning an isolated historical30→31 proof into30→32 or weakening its count assertion.
- The entire protocol block beginning `native("populated canonical 17 to 18 research foundation upgrade",...)` through EOF is independently byte-identical to this checkout's HEAD baseline. SHA256 remains `8748bf9e87fd21d76b501baf2ed4aa3be2e4563a98a0d18dd9f2515bad433b6f`.

Current file hashes:

- Protocol test: `a1c3d90f7be4f3f8452d5b193fddeaf30ad20607a1e2a658f24b494cbc079e9a`.
- Planning schema test: `dc0b8164b2586f641e67ebed3c43e0fdf68a15e5442f638b69a66570b3b0bf41`.

Root reports count failures retained before repair; final protocol10 passed, remaining6 suites83 passed/1 historical-count failure, then full corrected schema10 passed. Those are separate Root-executed results, not an independently rerun aggregate94 claim by this reviewer. C's separate new deletion-native freeze/attestation remains pending.


## Final frozen-source independent fixture and CI attestation

Read-only re-review after C explicitly froze source; no source edits, tests, database connections, provider requests or native effects by this reviewer. Own worker/read-fence production files are excluded from this independent verdict. The earlier provisional proof findings are now resolved in source. No further material fixture/CI source finding remains in this bounded review.

Exact SHA-256 values independently read from the checkout:

- native fixture: `a3e446617b1ae0a2db495dd0dce80e1cd656c8f2458359e812285561fc4b1fdc`
- native suite: `3b8e30c2772879bd885ae3fb45702d97c9f03b530b499c0ea9f79e579d650cf2`
- native target helper: `f76ddb7fde3abeefe7e9e0eba27562528fc63f15ecd07ca15872c5fdb2513955` (unchanged from prior review)
- brand-kit-native workflow: `84b8096055974c3a55903255ee26971821b7789a524b1fe7acf9e3289e5f7203` (supersedes previously reviewed five-minute-step hash `65b37de4fe4be337e4658cf033614864c5eea6b35c2f9179502899c475d2a9ba`)

The actual getDb transaction proxy now pushes the thrown error plus its SQL cause message into the array inspected by both fault assertions and rethrows unchanged. The first trigger raises on committed→released job projection before finalizer; the test requires that exact injected message, preserved charge and a persisted actual delete-confirmation receipt before retry. The finishWork trigger raises only on cleanup→done; the test requires its exact message, a genuinely unfinished outbox, and already committed terminal deletion. Each then performs vi.resetModules before importing the actual runner again. Real database state and the controlled storage transport persist within that case; no production operation is replaced by a mock verifier.

Every case now creates its own freshly migrated owned namespace and transport. afterEach drops only that namespace, verifies its absence, ends the client and clears bound objects. This removes pending unknown-delete work from later global default-runner invocations without falsely marking it complete. The fixture independently checks actual allocation/server/extension identity before creating a namespace, executes all32 canonical migrations including0045, and installs genuine Pilot policy. Controlled transports remain synthetic network/decoder evidence rather than live provider evidence.

Both actual image/video positive workflows now invoke mounted GETJob after real DELETE202: exact200, outputs[] and zero private-storage issueRead calls are required. Mounted media access additionally requires exact400/NOT_READY and zero calls; an accidental issueRead/500 cannot satisfy either assertion. The genuine current-member case starts unauthorized, creates actual same-workspace membership, then requires positive admission and exact replay as that member; different actor/key/version mismatches remain rejected.

The early-constraint case dynamically imports the current audit module after module resets. It inserts an actual valid immutable request referencing the real capture receipt/current audit, checks count1 inside that transaction and sets an external reachedHalfAdmission sentinel before SET CONSTRAINTS ALL IMMEDIATE. An external constraintsReturned sentinel must remain false. After rejection it asserts ready/committed media, zero request/release rows, preserved bytes/action charge and no committed admission audit. An earlier audit/import/INSERT failure can no longer masquerade as this deferred-consistency proof.

The CI helper retains strict explicit isolated-loopback target checks and rejects application URL collisions. CI cannot fall back to local allocation mode or silently skip a required suite: missing required URL throws before describe.skipIf. Docker container address/server fields/OID and exact public extension identity are compared with actual client observations. The new required workflow step remains after existing Pilot/terminal native fixtures and before Research/Planning fixtures; it now has a ten-minute timeout instead of the earlier five-minute limit, inside the existing twenty-minute job. Actual hosted CI execution and aggregate job timing remain separate required runtime gates.

### Execution evidence and exact limits

This reviewer read the following retained log summaries; execution belongs to C/root, not this independent source reviewer. Directory: `/Users/mf/.codex/verification/backend-planning-20261211/`.

- `creative-deletion-native-isolated-matrix.log`: 13/13 PASS,330.34s, before later reader/sentinel strengthening.
- `creative-deletion-native-job-read-red.log`: 1 FAIL/12 focused skips,17.41s; actual post-admission GET attempted private storage (counter1).
- `creative-deletion-native-reader-guards-green.log`: 3 PASS,1 FAIL,9 focused skips,100.37s. Image/video mounted read fences and genuine member passed; stricter early sentinel exposed the old static audit-registry mismatch. This whole run is not described as green.
- `creative-deletion-native-half-admission-guard.log`: final dynamic-audit strict sentinel1 PASS/12 focused skips,12.86s.

Thus retained native evidence is one prior complete13-case baseline plus four affected-case passes across the later3+1 runs. No complete13-case execution at the final frozen suite hash is claimed. C separately attested returned native lease, zero owned namespaces/sessions, and final types/Biome PASS; those are author attestations. The existing preauthorized-read/inflight-read and prior five-minute signed-URL lifetime remain explicit production limits, not properties expanded by these tests.
