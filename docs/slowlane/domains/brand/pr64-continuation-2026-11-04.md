# Brand Kit PR64 continuation

Branch: `MichaelF/brand-kit-pr64-fixes-20261104` (updates existing PR64 head branch). Date: 4 November 2026.

## Stages

- [x] Reconcile PR64 `0ed36380` with main `00cbfc50`: clean merge `db8aab5b`; no canonical migration edits.
- [x] Repair the Planning test-driver contract and formatting; independent Sol medium review passed both focused tests.
- [x] Verify quota/recovery and persisted refresh, fix confirmed failures, and review each slice.
- [x] Publish the CI fixes and verify quality/native gates at `5088ba885d08c808e705e5cba56d399febb2c7cf`.
- [x] Verify signed-in Brand core and implement/review the bounded first-reference-image consumer path.
- [ ] **CURRENT: finish independent review, publish the generated-output capacity hold slice, reconcile the latest main, and verify hosted gates.**

## Source review

The Luna high author supplied the Planning driver bridge. It unwraps PGlite's `{ rows }` result at the test boundary while preserving real transaction execution and ORM operations. The corrected fixture retains both latest-base tests, including ordered photo/demo/audio snapshots and future exclusion of revoked media without rewriting old snapshots. Independent Sol medium review passed; the two focused tests and scoped Biome passed.

A separate Sol medium reviewer passed quota integration at merge `db8aab5b753524c0278607bab97bc62dc2c48753` against main `00cbfc50384bd698ca5540bd00124b64f30fb8a5`. The reviewed scope covers same-transaction upload hold/readiness/audit, workspace/Pilot-before-media lock order, persisted ledger-family routing, cleanup evidence and lease fencing, and real Billing reservation plus enqueue rollback. This is source approval, not provider acceptance.

## Verification in progress

Node 24.22.2 and pnpm 12.14.0; isolated task-owned loopback PostgreSQL 18.6 with vector. The initial focused native quota/Pilot/generation-reservation group passed 49 tests, with three PGlite-only skips; native alternatives executed. This differs from hosted PostgreSQL 16 and does not replace its old-data upgrade gate.

The Luna high test reconciliation covers explicit upload intent scope, required idempotency headers, valid ready descriptors, R2 browser-safe headers with retained signed content-length binding, and synthetic terminal-reconcile failure rollback. A fresh Sol medium review passed the four-file slice; all 49 focused tests passed. No production behavior was changed to satisfy these tests.

The new persisted refresh test applies the canonical relevant Identity/Brand/Planning/Creative migrations and Brand 0013 in a unique schema, rejects non-loopback/non-test database URLs before constructing clients, and uses genuine service capabilities and transaction-bound membership checks. It proves audit failure rolls back the claim before extraction, then runs the real extractor parser over controlled DNS/HTTP, persists sourced suggestions, applies only the selected subset, and captures future versus unchanged earlier snapshots. Fresh independent Sol medium re-review passed; local PostgreSQL execution passed one test without skips. These snapshots are capture return values, not persisted consumer outputs. Real public networking, scheduler operation and browser refresh acceptance remain separate.

Global TypeScript found three fixture-only typing errors after the initial focused tests: unbranded workspace IDs in the new refresh test and the Planning proxy's transaction-options type. Luna corrected both using the existing Identity ID constructor and the actual AppDb transaction signature. Fresh Sol medium source review passed; both focused suites (three tests), full web typecheck and scoped Biome passed. The full repository lint command also passed with existing warnings.

The first local full-suite run was interrupted after reproducing stale upload expectations. A subsequent run began while unrelated tracked video files were temporarily excluded to make room for an isolated browser launch; the repository-wide source-pin preflight therefore failed. After restoring those files with copy-on-write clones, its focused preflight passed within the unchanged deadline. This environment failure is not counted as a full-suite pass. Hosted current-head results are authoritative for the complete quality gate.

### Green published checkpoint

Main `dc3f7c2c` was subsequently merged cleanly. CI now uses separate application and test databases in its disposable PostgreSQL service, preserving the generation test's refusal to use an application URL as its destructive test target. Luna authored this configuration fix and an independent Sol medium reviewer approved it.

At `5088ba885d08c808e705e5cba56d399febb2c7cf`, [full CI](https://github.com/f1shyfang/fastlane-proj/actions/runs/41823869122), [native PostgreSQL](https://github.com/f1shyfang/fastlane-proj/actions/runs/41823869040), and [Dataset image build](https://github.com/f1shyfang/fastlane-proj/actions/runs/41823869034) all passed. Local production build also passed. These results apply to that checkpoint, not automatically to subsequent slices.

### Signed-in Brand core

The isolated live Clerk development journey at source `5088ba88` passed: empty kit, cancel without write, name/service save and reload, ordered voice-rule add/remove, expired promotion save/reload/clear, text-product save/reload/archive, empty secondary workspace, and primary-workspace restoration. The final run recorded 14 actions, 83 successful scoped Brand/Identity responses, zero page errors, and 13 hydrated screenshot/ARIA pairs; read-only state confirmed primary revision 12 and secondary revision 0. The exact owned Clerk fixtures and local app/database scratch were cleaned. Evidence remains at `/tmp/slowlane-brand-evidence-TKtRSo`; the repeatable runner and recipe are checked in under `.cursor/skills/verify-slowlane/`.

Fresh Sol medium review approved the final harness and evidence. This is one actor/two workspaces, not second-session, membership-revocation, real-media, or refresh-browser acceptance. Earlier harness attempts with premature screenshots or selectors are retained as failed attempts and are not acceptance evidence.

### First reference-image consumer slice

After the user delegated the model choice, the implementation selected the documented immutable FLUX Kontext Pro version in [the provider contract](../creative/brand-image-provider-contract.md). It supports one JPEG/PNG/WebP reference up to 750 KiB on a bounded transient data-URI transport. Other media/cardinalities remain unavailable on this path; Brand upload limits are unchanged.

The optional consumer port permits a complete captured image only through the strict configured predicate. It rechecks the quote-derived capability pin, exact ready asset/version, private immutable bytes/checksum and decoder measurements, current membership, and current job lease before submit. External storage/decoder work occurs outside database locks. The runner revalidates again, passes transient bytes only to the provider, rejects multiple/duplicate outputs, and retains the original snapshot and hash without private keys or data URIs. The public `aspectRatio` option maps explicitly to the model's `aspect_ratio` field.

The final independent Sol medium review passed the Creative slice. Its five focused files pass 59 tests, including five native PostgreSQL cases. The new native case executes real Brand capture, durable preparation, public Billing quote/member reservation, real worker repository and source revalidation, private-byte materialization, and controlled Replicate HTTP serialization. Ready producer metadata, storage, probe, output-capacity hold, and provider transport are explicit fixtures. It proves guarded first submission, not completed generation, real media acceptance, output settlement, or a production price.

### Generated-output capacity admission

Luna high implemented a separate job-bound public Billing hold/lookup API using the existing authoritative Pilot `storage.bytes` usage row. It permits one 10 MiB image/persona-base object or one 50 MiB video object within the shared 1 GiB limit. Same-transaction membership checks, workspace/grant/usage-before-job locks, exact persisted job/hash/actor/bytes binding, audit rollback and idempotent replay protect admission. It does not use synthetic upload rows or a second meter, and production composition leaves it unwired.

Independent review found and drove fixes for schema declaration ordering, nullable binding checks, replay byte drift, SQL/Drizzle mismatches and an unused terminal SQL path. Named hold-only constraints now reject used/released allocations and non-hold effects, including fabricated terminal receipts. Canonical additive migration `0019_generated_output_capacity` follows main's `0018_relay_pricing_validation`; its new snapshot preserves every prior table and links to the prior snapshot. Main's canonical migrations and snapshots are unchanged. The unmerged capacity migration was renumbered from 0018 during the 5 November review fixes to avoid colliding with main's pricing migration.

The actual canonical Drizzle/PGlite fresh-install, preceding-history upgrade and rerun gate passes alongside quota and baseline tests: 21 tests. The native PostgreSQL fixture seeds a real 1 MiB upload reservation before 0018 and checks its media, reservation, allocation, effects and usage remain unchanged after upgrade. Its concurrent holds share that same usage row: twenty 50 MiB video holds plus the old 1 MiB upload fit; the observed contending transaction waits for the lock and then receives the precise capacity denial with no partial allocation/audit. A separate case proves same-AppTx job/hold rollback. This native fixture retargets canonical SQL to an owned schema; it is distinct from the actual Drizzle migration gate. Fresh independent Sol medium re-review approved both the final hold-only safeguards (including missing/null audit transition rejection) and the native fixture/CI wiring. The final native suite passed three tests; the combined existing-upload and generated-output native suites passed six tests. Local web TypeScript and repository lint passed, and a fresh task-owned PostgreSQL database passed the actual Drizzle migration runner and rerun.

## Remaining dependencies

BK11 production generation remains disabled. The image adapter and optional consumer port above now exist, but default composition leaves the port unwired and capabilities unavailable. Video/audio and larger/multiple-image materialization are not provided by this bounded model contract.

Generated-output terminal settlement remains a structural dependency. The separate job-bound hold API below avoids synthetic uploads, but the current Creative producer lacks authoritative output/no-output/deletion receipts and a monotonic lease fence. Capture/release must wait for those durable contracts; generic job revisions, failed status, empty intents or completed cleanup are insufficient evidence. Commercial credit settlement also remains separate from measured storage evidence. Production generation stays disabled.

No production migration, deployment, paid provider execution or merge is part of this continuation. Browser/provider fixtures and real acceptance must remain separately labeled.

## 5 November PR review corrections

Fixed all four confirmed review findings: the image materializer accepts the version-8 IDs generated by upload intents; the Brand media library retains an upload intent scope across retry wrappers; a confirmed cleaned upload returns `UPLOAD_SESSION_ENDED`, allowing one bounded client restart with a new key; and Creative quote, approval and media handlers preserve typed Billing error codes and HTTP statuses. Pending cleanup, unknown responses and unconfirmed quota projections retain the original key. Regression coverage uses the real client helper and real Billing/recovery transactions; the native image consumer now uses an upload-derived ID.

Before reconciling latest main, 613 broader tests and 52 native integration tests passed. After reconciling main `18020e5a`, canonical migration/baseline/capacity tests passed 21/21 and native capacity/Pilot/image-consumer tests passed 17/17. TypeScript and repository Biome checks passed. The actual Drizzle migration runner applied the reconciled journal to a fresh task-owned PostgreSQL 18 database and reran safely; snapshot checks preserved main's schema and the original capacity SQL. Re-review found no remaining confirmed issues in these corrections. PostgreSQL-16-only upgrade acceptance, hosted current-head checks and live browser/provider acceptance remain separate gates.


## Follow-up after PR #64 merged

The terminal producer, original-credit settlement and bounded image composition work continues in the [5 November settlement plan](terminal-settlement-plan-2026-11-05.md) and [current runtime contract](../creative/generated-output-terminal-runtime.md). Earlier disabled/unwired descriptions above record the PR #64 checkpoint; they are not acceptance claims for the follow-up. Live provider/media acceptance remains separate.
