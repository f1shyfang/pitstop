# Brand media atomicity validation ledger

Date: 30 October 2026 UTC  
Repository: `f1shyfang/fastlane-proj`  
PR: #54, draft (historical 042-based continuation; current c0 candidate assembly tracked below)  
Historical validated source head: `dbd0dd8b3fd85215010b202ee61082cc11bd57b1`  
Historical base: `042b7d5daa6f3efdb6af21994b668a8bb855a379`  
Historical hosted run: Actions run `41048560569`, native job `124038652180`

## Scope and verdict

This ledger records source and execution evidence for the Brand Kit media-atomicity continuation. The head adds retry-safe media uploads, quota and recovery atomicity, and a guarded signed-in Brand browser journey. It does not complete the Brand Kit release gates. In particular, real private storage bytes/probing/previews, media provider materialization/dispatch, and browser execution remain unaccepted.

The historical workflow on `dbd0dd8` completed with **failure**. Its database and focused integration steps passed, but repository Biome reported 17 errors and TypeScript reported two errors in an existing Creative media service test. No build step appears in that workflow. The new Brand Playwright journey was not part of the workflow and was not executed. These results do not describe current c0 or the current-base candidate assembly.

## Current c0 source review and execution status

No hosted quality, native PostgreSQL, or browser acceptance run for the current c0-based candidate assembly is recorded here. The historical runs below stay attached to their exact old-base source heads; their results do not transfer to c0.

Reviewed source references for the pending current-base assembly:

- Main baseline: `c0bfc78e5abf4dd9fb2bc5e8a622bc1d9235d8b9`.
- Creative upload/quota/recovery core candidate: `589477026a0defdb22f5cde3e2a6e36c6049e4a1`, five-file SOURCE PASS against c0. It is source evidence only; no tests, typecheck, or Biome run are claimed for it.
- Quota runtime/native workflow source components: `d96c15b928ab6c120048363ac43982b517b31dd1`; reviewed blobs include quota runtime integration test `0a123160026621be9cba55c6299f9a2e586bca0e`, native workflow `3db1e1ecfe47dd1184c05e033902bbcc42fd6663`, and Brand 0013 legacy fixture `e37ba21d71372469e90b8c1f4e03907838ece2bc`.
- Pilot storage quota lock-barrier test: `1b71fcc4f9baf4c03aa71f205041899e9c07649d`, blob `0433c46e26bc9409c73833cbb2e2c6305a0e8cbf`, SOURCE PASS only; hosted execution remains pending.
- Guarded signed-in Brand browser journey: `426b1ec5b2018327d79df0a71c2dac65ece393cb`, SOURCE PASS only; browser execution remains pending.

These source approvals do not establish an integrated current-c0 run. The current c0 runtime audit also found integration gaps beyond provider media schemas. The default Creative runtime sets generated-output quota to `null`, disables all generation capabilities, reports operations unavailable, and binds Billing methods that throw or return unknown. The default Planning relay runtime binds an unavailable Billing port whose reserve returns unavailable and whose capture, release, and reconciliation methods throw. Therefore snapshot persistence and source-tested stubs are not evidence that either default runtime can execute an operational relay/generation request. A separate generation/runtime Billing adapter is in progress; it has not been approved or executed in this ledger.

## Historical frozen inputs and source review record at dbd0dd8

The PRD, technical specification, implementation plan, shared contracts, ownership records, recovery/ownership instructions, and application instructions were unchanged at the validated head. Exact Git blob pins:

| Input | Blob SHA |
|---|---|
| `docs/slowlane/domains/brand/brand-kit-prd.md` | `aa0f2ead4a0761c536e4222c2a4bcccf4c0a378e` |
| `docs/slowlane/domains/brand/brand-kit-tech-spec.md` | `802d098e3f45ec86997b2f024007828223ea9241` |
| `docs/slowlane/domains/brand/brand-kit-implementation-plan.md` | `1da956ca7ec1f53fcb26bfb578a5c77ca0827ff2` |
| `docs/slowlane/shared-contracts.md` | `ff2cc60f2e8804dfbfe4176b24d7378e3dae0a34` |
| `docs/slowlane/ui-ownership.md` | `06304896c0ab348ed4f305471357227f8c13b6cb` |
| `docs/slowlane/recovery/environment-and-ownership.md` | `22b658585290d3a45b44b77152ff1316b203b8b4` |
| `apps/web/AGENTS.md` | `af3b7c84114bafeee578bf1adff2ef74af2cc6a2` |

The PR body pins the original 21-blob source assembly and its independent reviews: core commit `dae13b0de224c8927e8dc8fb6f60134bd74ad845` (10 files), storage/client commit `6b956959a1930f120ee6466677c4dff54e45f9c6` (7 files), native tests/workflow commit `17cb28e20d5ef38cfcd0e696d4a28e8b23d224dc` (3 files), and BK11 evidence commit `009f1babdfb19cbe740ae67027538f9e856610d5` (1 file). Each is recorded there as independent gpt-6.1-sol/medium SOURCE PASS. The subsequent exact-head repair is `dbd0dd8b3fd85215010b202ee61082cc11bd57b1`; the PR body records five changed follow-up blobs independently reviewed before assembly, including the guarded browser journey. Authors used accepted gpt-6-luna/high requests; source approval was separate from implementation.

The PR body's independent source-review record is not a formal GitHub review. The GitHub review and review-comment collections were empty when inspected. No GitHub approval was inferred.

## Historical hosted execution on dbd0dd8

Run `41048560569` checked out exactly `dbd0dd8b3fd85215010b202ee61082cc11bd57b1` on the pull request event. The job used a disposable `pgvector/pgvector:pg16` service; its PostgreSQL log reports 16.15 on Debian. The workflow installs with `pnpm install --frozen-lockfile` and reports the frozen lockfile hash `7cfd7cf3edc27952da8211f801254843519ba160c2f83b1a38760322de6690ec`.

Executed successfully in that job:

- Canonical Brand old-to-new PostgreSQL migration acceptance: 1 test passed.
- Brand suite: 181 passed, 2 skipped (28 files; the gated migration and public extractor cases were invoked in dedicated workflow steps).
- Creative PostgreSQL suite: 28 passed.
- Media quota runtime suite: 33 passed, 3 skipped (36 cases). The test file declares 15 shared cases in both backends and three native-only cases. Thus PGlite ran 15 shared cases successfully and skipped the three native-only cases; the native backend ran 18 successfully. This is a combined backend total, not 33 native-only passes.
- Planning PostgreSQL suite: 15 passed.
- Public website extractor acceptance: 1 passed.

The same run failed on:

- Repository Biome: 17 errors at `--diagnostic-level=error --max-diagnostics=100`, including formatting/import-order findings and two unsafe optional-chaining diagnostics.
- Typecheck: `TS2554` at `src/modules/creative/application/media-service.test.ts:207` (2 arguments where 0 expected) and line 228 (1 argument where 0 expected).

Because these checks fail, Actions run 41048560569 is not green. The workflow has no build command. No local execution or browser execution was available in this offline cloud environment.

Historical context: the earlier run at `ec3ca1e23f551f62d20d0c35894aef54fbce2d72` also failed Biome (17 errors); it did not reach typecheck, broad tests, or build in its quality job. Its native run passed migration (1), Brand (181 with 2 skips), Creative (28), and public extractor (1), then recorded quota integration as 7 failed, 26 passed, 3 skipped; Planning was skipped after that failure. The validated `dbd0dd8` rerun fixes the quota failures and reaches Planning, but still fails the static checks above.

A subsequent historical run at `26d67b9bcc706c7e28fa8b95932daef5f0b3c7b8` (Actions run `41050174708`, native job `124043981994`) passed migration (1), Brand (181 with 2 skips), Creative (28), quota integration (33 with 3 native-only skips across backends), Planning (15), and the public extractor (1). Its static checks still failed with nine Biome errors and one TypeScript error. The `26d67b9` and `dbd0dd8` results are historical pins on the earlier base, not current-c0 evidence.

## Historical BK acceptance ledger at dbd0dd8

“Source reviewed” means the relevant source slice was independently reviewed as recorded in the PR evidence. “Hosted evidence” lists only actual run results that are relevant; a broad suite is not proof of every acceptance point. “Blocked” describes required acceptance still outstanding.

| BK | Source implementation / review | Hosted evidence on `dbd0dd8` | Blocked acceptance |
|---|---|---|---|
| BK1 Profile | Profile fields, edits, audit and workspace scoping are present; source-reviewed. New UI journey covers empty state, Cancel, Save, reload, and workspace separation in source. | Brand suite 181 passed / 2 skipped. | Signed-in journey not run; remaining fields, second authorized session, concurrent conflict, and full Step 1 browser path unaccepted. |
| BK2 Voice | Ordered voice rules and normalization/limits are present and source-reviewed. | Brand suite included in the 181 passes. | Full ten-rule concurrent limit and browser acceptance not established by this run. |
| BK3 Promotion | Offer wording, expiry, and effective-context handling are present and source-reviewed. | Brand suite included in the 181 passes. | Inclusive-day/timezone boundaries, expiry races, and complete browser acceptance remain unproven here. |
| BK4 Pronunciation | Text confirmation and versioned audio association/upload paths are present and source-reviewed. | Brand and Creative suites passed; quota cases passed across backends as detailed above. | Real audio bytes, decode/probe, private access, replacement/revocation, and confirmation invalidation are not accepted by controlled fixtures. |
| BK5 Website | Validated URL and durable refresh/suggestion paths are present and source-reviewed. | Public website extractor acceptance passed (1). | Full authenticated enqueue/runner/status/suggestion acceptance and stale-result browser journey remain outstanding. |
| BK6 Selling mode | Product/service mode and retained service text are present and source-reviewed; the new browser journey exercises text restoration in source. | Brand suite included in the 181 passes. | Browser journey is unrun; complete state/offer behavior across both modes remains unaccepted. |
| BK7 Products | Text product, archive, and upload composition paths are present and source-reviewed; new journey covers a text-only product in source. | Brand suite included in the 181 passes. | Product limit race, retry/combined-upload behavior, full archive journey, and browser run remain outstanding. |
| BK8 Product assets | Ordered photo/main-image and optional demo association logic is present and source-reviewed. | Brand suite included in the 181 passes. | Actual private media upload/probe, ordering/fallback UI, and usable product demo acceptance remain outstanding. |
| BK9 Upload policy | Creative upload intent, quota, finalization, and recovery paths are source-reviewed; the exact-head follow-up repairs quota/recovery fixtures and state coupling. | Migration 1; Creative 28; quota 33 passed / 3 skipped across PGlite and native; PostgreSQL service ran. | Actual object storage multipart/bytes, decoder policy, configured S3/R2 private storage, and measured limits are not proven by controlled transport fixtures. |
| BK10 Media use | Usage labels, ready/missing/revoked handling, association detach, and workspace checks are present and source-reviewed. | Brand and Creative suites passed; media quota cases passed. | Real private previews, object-level access, detach behavior against real storage, and full UI state acceptance remain outstanding. |
| BK11 Shared context | Brand captures ordered ready refs and immutable snapshots; Planning/Creative persistence and readiness fencing are source-reviewed. The pinned BK11 note also records that default Creative generation/output quota is disabled and default Planning relay Billing is unavailable. | Historical Brand and Planning/Creative suites passed as above; this run does not establish current-c0 operational relay or provider media consumption. | Creative needs real authorized Billing/output-quota composition, private input materialization, reviewed per-model media schemas, and controlled adapter wiring. Planning needs its real public Billing adapter. Keep the pre-preparation/pre-Billing media rejection. No paid/provider call or live output acceptance occurred. |
| BK12 Access/state | Actual route authorization, workspace scoping, upload workspace fences, and guarded Clerk TEST browser journey are source-reviewed. | Brand, Creative, Planning and native migration/quota suites passed as listed. | The new signed-in browser journey is source-approved but unrun; second actor, revoked membership, stale response, and full cross-workspace acceptance remain outstanding. |

The earlier browser source test at the historical validated head was `.slowlane/e2e-tools/tests/brand/identity.spec.mjs` (blob `d50bf859c61598623175ec3294a8383eeaf417dd`). The current guarded journey source pass is commit `426b1ec5b2018327d79df0a71c2dac65ece393cb`, blob `4ec9879d5c68097af9ed36a84da13dad9b1d3668`. It uses the guarded synthetic Clerk TEST workspace and UI-driven writes; it does not use providers or direct database mutation. Its source PASS does not make it browser execution evidence and does not claim the full Step 1 journey.

## Remaining release gates

1. Resolve the 17 Biome and two TypeScript failures, then run the required current-head checks again. Record the new exact head and results; do not carry the current failure forward as green.
2. Run the guarded signed-in Brand browser journey and the remaining scoped Step 1 journeys, including second-session/conflict and workspace-switch cases. Browser execution is distinct from its source review.
3. Complete real Creative private-storage upload, byte validation/probing, authorized private preview, and recovery acceptance. The hosted tests here use controlled storage/probe ports and a disposable test database.
4. Bind Creative's real public Billing/output-quota consumer APIs to the actual authorized AppTx and current actor/workspace context; bind Planning's relay to its real public Billing consumer APIs. Keep the default generation and relay paths unavailable until those implementations are reviewed and tested.
5. Specify and independently review authorized worker-only private media materialization and exact media schemas for configured immutable provider versions. Add controlled no-paid-call tests for the real Creative consumer-to-provider adapter wiring before removing the current media guard. No model, input fields, price, or transport are inferred here.
6. Finish Step 3 website refresh browser acceptance and the cross-step Planning/Creative snapshot/output-retention journey. Full Brand acceptance remains blocked until all three step exits and BK11 consumers are evidenced.

No paid provider requests, merge, deployment, production database operation, or production migration were performed or authorized by this validation record.


## Current PR #60 checkpoint at 9d6aadb

The following evidence is for PR #60 head `9d6aadb82ec5140ab63f4a44f7d7442e20592d63`, not the historical c0 or 042-based heads above. GitHub Actions run `41065896889` (native PostgreSQL job `124097086896`) checked out that exact head and completed with failure.

The current native run confirms the identity/bootstrap fixture failure seen at `14fe728` is repaired: the Brand migration test passed (1), and the Brand suite passed 188 with 2 skipped. The public website extractor test passed (1). The focused Creative PostgreSQL selection passed 28 tests but failed 4 of 32, all in `generation-reservation.postgres.integration.test.ts`:

- The real Brand capture/replay case fails because its fixture idempotency key `native-brand-profile-command-001` is not a UUID, while `brand_command_receipts.idempotency_key` is stored as UUID.
- The other three cases fail when their path imports Clerk's `server-only` actor module in the test environment. The failing cases cover audit rollback, foreign/revoked members, and expired quotes.

Because the Creative step failed, the following native steps were skipped: Brand media request quota/revoked cleanup/lease contention; free-pilot byte quota/enrollment/recovery; and Planning PostgreSQL repository/relay regressions. The opt-in public website extractor step ran separately and passed.

Typecheck passed on this head. Repository Biome still reports 4 errors, including import organization in the generation service/adapter and formatting/import diagnostics in the new reservation integration fixture. This Actions run is therefore not green.

## Current BK11 consumer implementation boundary

The current PR source review now includes separate SOURCE PASS results for the public Billing generation quote and member-reservation adapter. Those are source-only approvals; they do not demonstrate complete generation execution. The Creative service settlement/evidence path and a supported public generated-output capacity reservation contract remain unimplemented. In particular, the current public output reservation path does not establish the required capacity hold, and no no-effect provider-dispatch proof has been accepted. The default Creative generation path must remain unavailable until those contracts and tests exist. No provider calls, private media materialization, or generated-output acceptance occurred in this checkpoint.

This checkpoint supersedes the earlier statement that no hosted run exists for the current PR #60 lineage. It does not change the historical outcomes or blob pins above, and it does not establish full BK11 or release acceptance.


## Current PR #60 checkpoint at 9b25517

This checkpoint supersedes the 9d6 run above and records PR #60 head `9b25517b38fd7aa750d432640f6b6166e5451a93`. Native PostgreSQL run `41068488430` (job `124106085391`) and CI run `41068488558` (job `124106086179`) both checked out that exact head; both completed with failure.

The native run passed the canonical migration check (1), the Brand suite (188 passed, 2 skipped), and public website extractor acceptance (1). The scheduled Brand jobs authentication/response-limits check also passed. The focused Creative PostgreSQL selection passed 28 tests and failed 4 of 32 in `generation-reservation.postgres.integration.test.ts`. All four fail with Billing's `The approved generation price mapping is invalid` error while issuing the configured action quote. The tests therefore do not establish successful generation quote/reservation, audit rollback, or membership/expiry rejection behavior.

After the Creative step failed, native steps for Brand media request quota/revoked cleanup/lease contention, free-pilot byte quota/enrollment/recovery, and Planning PostgreSQL/relay regressions were skipped. The typecheck step passed. The native Biome step still found one import-order error in `generation-reservation.postgres.integration.test.ts`.

The separate CI run failed during `pnpm lint`. Biome summarized 1 error, 768 warnings, and 35 infos, with diagnostics truncated at the configured cap. Visible warnings include `noNonNullAssertion` in Brand context and media route files, but the logs do not establish that those visible warnings were the fatal diagnostic. CI skipped typecheck, tests, and build. Neither workflow is green.

### Preserve the earlier successful native checkpoint

The earlier native run on `5b2a417ad05b98aa9736e19b988be32d84ade87b` (run `41055545458`, job `124062032286`) remains a distinct historical result. Its migration check, Brand suite (188 passed, 2 skipped), Creative suite (28), media quota suite (33 passed, 3 skipped across backends), free-pilot storage suite (12), Planning suite (15), public extractor (1), and scheduled-job authentication/response-limits step passed. That workflow still failed its static gates: Biome reported 8 errors and TypeScript reported `TS1355`. These successful native counts precede the new generation-reservation integration cases and do not transfer to 9b25517.

### Current acceptance boundaries

- **Scheduled jobs:** the bounded authentication and response-limit check passed. It does not establish the complete scheduled refresh/worker journey.
- **Browser:** the guarded signed-in Brand journey remains source-reviewed only; no browser run is recorded at 9b25517.
- **Storage and probing:** this checkpoint contains no real S3/R2 upload, byte-decoding/probe, or authorized private-preview acceptance. The native media-quota and Pilot-storage steps were skipped after the Creative failure.
- **BK11:** public generation quote and member-reservation adapter source reviews are separate source evidence. The four failing integration cases mean their current quote/reservation flow is not executed successfully here. The Creative service settlement/evidence path and a supported public generated-output capacity-reservation contract remain missing; the default generation/output path remains unavailable, and the pre-preparation/pre-Billing media guard stays in place. The default Planning relay also remains bound to unavailable Billing, as in the pinned BK11 source audit; its PostgreSQL/relay regression step was skipped in this run. No controlled provider no-effect proof, private media materialization, or media-input schema acceptance is recorded.

This checkpoint changes no historical source pins above. It does not establish a green run, full BK11, or full Brand acceptance.


## Current PR #64 integration candidate

The current integration candidate is PR #64 head `ced28c29446f641577b5e628ecc5284911c42069`, based on main `1c6bbe18bfd4adf3bd26448393f347cd12ba5399`. Its source integration review passed. Native run `41070448874` (job `124112815262`) completed successfully and explicitly checked out that exact PR head; its event SHA was `974dd6856131747f6e1dff7970d73455ad9af150`. CI run `41070448660` remains in progress, so this is not a full green CI result.

The completed native run passed: canonical migration (1), Brand (193 passed, 2 skipped), Creative (32), media quota (33 passed, 3 skipped across backends), Pilot storage (12), Planning (15), and public website extractor (1). The scheduled Brand jobs authentication/response-limits check, repository Biome check, and TypeScript typecheck also passed. It used disposable PostgreSQL 16.15 and lockfile SHA-256 `5f8c4232a9bde853e3e3c7b4e444187eef84bd6ab3196f2a2acce63f74c3719e`. These are native workflow results, not browser or external storage/provider acceptance.

The existing BK11 gap assessment still applies at this boundary: generation settlement/evidence and a public generated-output capacity contract are not yet complete, and no provider media-input/materialization proof exists. Keep the default generation path unavailable and the media rejection guard in place until those source contracts and their hosted checks are complete. The previous PR #60 run at `9b25517` remains a historical failed checkpoint; its four invalid-price-mapping failures and skipped native steps do not apply to this PR #64 run.
