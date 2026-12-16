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
