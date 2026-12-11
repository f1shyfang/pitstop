# Captured-output deletion native verification handoff — 11 December 2026

Implemented only the two assigned new test files in the Creative checkout. No application/schema/other-owner edits, installs, commits, real provider/storage calls or browser effects. Root's explicit exclusive workflow database lease covered native execution; returned after final attestation.

## Final source

- `apps/web/src/modules/creative/infrastructure/generated-output-deletion.native-fixture.ts` SHA256 `a3e446617b1ae0a2db495dd0dce80e1cd656c8f2458359e812285561fc4b1fdc`
- `apps/web/src/modules/creative/infrastructure/generated-output-deletion.postgres.integration.test.ts` SHA256 `3b8e30c2772879bd885ae3fb45702d97c9f03b530b499c0ea9f79e579d650cf2`

Final Biome and full direct TypeScript checks PASS. Type log `/tmp/creative-deletion-native-types-final-20261211.log`. Final test source frozen; no native execution after lease return.

## Meaningful execution boundary

The suite imports actual exported quote, approval, internal runner, DELETE, media-access and job-GET route handlers; they use the real default `getCreativeRuntime` composition, actual Identity/member transaction guards, repositories, Pilot funding/byte admission and terminal settlement, SQL proof/visibility guards and original default cleanup runner. It does not install a replacement runtime or fabricate positive action/hold/dispatch/maintenance/delete proof rows.

Clerk transport is controlled to a seeded owned Actor; this is not live sign-in. Actual OpenAI/Replicate adapter classes use controlled fetch. Actual R2 generated-output SDK adapter uses controlled HTTP transport, including genuine adapter metadata/hash/identity validation and exact ACK/absence semantics. Synthetic JPEG/video bytes and controlled probe do not prove production decoder safety or live provider/storage readiness. Image uses a real controlled upload/finalize handler plus actual Brand profile PATCH and asset association route, then actual captured Brand reference input; its uploaded reference bytes remain charged when only generated output bytes are deleted.

Each case now owns a separate schema, database client, default runtime/module instance and transport map. The target is validated through the shared `creative-deletion-native-target` helper and actual server/database/role/OID/extension identity BEFORE schema creation. Required=true with missing URL fails. Namespace replay adapts all32 registered SQL files and skips only already-installed/attested public extension CREATE IF NOT EXISTS statements; it never creates/changes public extensions. This functional namespace proof is distinct from Root's unmodified guarded CLI fresh/rerun/upgrade/schema parity evidence.

## Current evidence and exact limits

All logs below are under `/Users/mf/.codex/verification/backend-planning-20261211/`.

1. `creative-deletion-native-isolated-matrix.log`: **13/13 native PASS, zero skips,330.34s** on SQL `e5bca99d2901dd8c25110497c50eeea56f2fa2c44c4cb4d16adb92784a38fe05`. This baseline precedes the later job-GET assertion, member-positive strengthening and early-SET sentinels.
2. `creative-deletion-native-job-read-red.log`: actual video generation/capture→DELETE202→job GET attempted private storage once; expected zero, **one actual native RED**. Exposed the missing public job-output visibility fence, not a mocked successful read.
3. `creative-deletion-native-reader-guards-green.log`: after independently owned read fix, **3 affected native cases PASS**: full image, full video (both actual job GET200/outputs[]/zero storage issuance after admission), and actual current-member admission/replay/tenant/CAS. The same run's strengthened early-SET case failed because the test used the stale static audit registry after module reconstruction. This failure remains recorded.
4. `creative-deletion-native-half-admission-guard.log`: after test-only dynamic current-audit import, **strict early-SET case PASS,12.86s**. It proves a valid immutable row actually inserted (count1/reached sentinel), then SET CONSTRAINTS itself threw (returned sentinel false), and request/audit/projection rolled back.

The final-source affected evidence is the **3+1 focused passes**, combined with the separately qualified13-case baseline. Do not call this a fresh full13/13 pass at the final test hashes. Root's exact-head CI remains required.

## Finite13-case coverage

- Real default image and video capture; actual DELETE admission; charged/unavailable pending state; exact byte-only decommit; original used action stays1; no paid Billing rows for Pilot; immutable manifest remains; exact replay and one PUT/DELETE with no extra provider generation; original cleanup outbox done.
- Actual media-access400 NOT_READY and actual job GET200/empty outputs after admission, with private-storage call counter0. A thrown500 cannot satisfy denial assertions.
- Foreign actor/workspace denial, stale version conflict, genuine current non-owner member admission and exact replay, changed body/key/different requester conflicts.
- Real R2 physical DELETE followed by lost response: no confirmation, byte charge/action retained, absent-object retry cannot invent ACK or issue another DELETE.
- Already-admitted cleanup after requester membership removal/owner transfer; new requests denied.
- Actual injected quota-projection fault before finalizer, exact controlled fault observed, storage/action rollback, committed deletion confirmation reused after real module/runtime reconstruction without another DELETE.
- Actual injected outbox-finish fault after terminal commit, exact controlled fault observed and outbox not done before fault removal; reconstructed runtime finishes from completed binding without duplicate DELETE or action settlement.
- Direct no-request archived/committed rejection and admitted media resurrection denial.
- Real set and persona reference callbacks acquire workspace/producer locks first; concurrent DELETE is observed blocked then denies live holds without storage IO. Inverse actual set writer waits behind admitted deletion and rechecks archived media after commit. pg_blocking_pids observations are filtered to the owned workflow database.
- Immutable request UPDATE/DELETE/TRUNCATE denial; strict valid half-admission/early constraints rollback.

Real Brand/Publishing/Instagram consumer race matrices, existing paid captured-output native compatibility, uploaded-media cleanup, all Creative families, browser rendering/live auth and live provider/storage/decoder acceptance remain unproved by this increment. Existing preauthorized read/URL cutoff is preserved: a new job GET after admission gets no output access; a read authorized before admission can finish under the existing bounded URL/inflight policy. This is not immediate revocation of all previously issued URLs.

## Retained REDs and harness repairs

- `creative-deletion-native-first.log`: original requests omitted sec-fetch-site; actual origin guard rejected403. Added actual same-origin header, no guard waiver.
- `creative-deletion-native-origin-fixed.log`: actual pinned image model required genuine captured Brand reference; added real controlled upload/finalize plus Brand routes. Video exposed admission500.
- `creative-deletion-native-brand-fixed.log`: wrong root-cwd invocation failed alias import before tests/no DB acceptance.
- `creative-deletion-native-brand-focused.log`: both genuine image/video reach actual DELETE and PostgreSQL42703. Author repaired incorrect billing_accounts.workspace_id lookup using actual original paid-operation/account relationship.
- `creative-deletion-native-account-fixed.log`: actual DELETE succeeds, real cleanup ACK persists, finalizer fails exact projection; atomic rollback leaves charged bytes/action. Author repaired the released allocation/job quota intermediate predicate while preserving exact release proof and strict deferred commit invariant.
- `creative-deletion-native-transitional-fixed.log`: obsolete shared-schema/fresh-transport test design timed out and contaminated later cases;13 FAIL retained. Replaced with per-case owned schema/client/runtime/transport, not fabricated state cleanup.
- `creative-deletion-native-isolated-focused.log`: video PASS; image hit60s harness deadline during parallel heavy native work. `creative-deletion-native-isolated-image.log`: image PASS31.72s after contention ended. Only the complete positive cases receive120s harness budget; other cases60s; production runner/provider/lease/SQL/race deadlines unchanged.

## Cleanup and lease

Exact disposable workflow identity: data directory `/Users/mf/.codex/verification/backend-planning-20261211/data17`, PostgreSQL170012, database `test_planning_workflow_20261211`, role `backend_test`,127.0.0.1:55486,OID16384. Public pgcrypto1.3/vector0.8.7 were only verified, not modified.

`creative-deletion-native-orphan-cleanup.json` records removal of the single exact owned namespace left by the obsolete timed-out shared fixture, after guard/owner verification; no application proof or pending obligation was fabricated. `creative-deletion-native-final-cleanup.json` independently attests unchanged allocation, zero creative_deletion_* namespaces, zero other workflow sessions and closed own connection. Canonical/model databases and server configuration were untouched by this agent. **Workflow native lease returned to Root.**
