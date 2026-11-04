# Brand Kit PR64 continuation

Branch: `MichaelF/brand-kit-pr64-fixes-20261104` (updates existing PR64 head branch). Date: 4 November 2026.

## Stages

- [x] Reconcile PR64 `0ed36380` with main `00cbfc50`: clean merge `db8aab5b`; no canonical migration edits.
- [x] Repair the Planning test-driver contract and formatting; independent Sol medium review passed both focused tests.
- [x] Verify quota/recovery and persisted refresh, fix confirmed failures, and review each slice.
- [x] Publish the CI fixes and verify quality/native gates at `5088ba885d08c808e705e5cba56d399febb2c7cf`.
- [x] Verify signed-in Brand core and implement/review the bounded first-reference-image consumer path.
- [ ] **CURRENT: finish review and native verification of the separate generated-output capacity hold slice; preserve disabled production generation until terminal settlement exists.**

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

## Remaining dependencies

BK11 production generation remains disabled. The image adapter and optional consumer port above now exist, but default composition leaves the port unwired and capabilities unavailable. Video/audio and larger/multiple-image materialization are not provided by this bounded model contract.

Generated-output capacity is also a structural dependency: current Pilot allocation/effect schemas are bound to real `creative_media` uploads. A separate job-bound public Billing capacity/evidence API and additive schema work are needed; a job must not be represented as a synthetic upload. The existing scaffold reserves up to ten outputs while Pilot permits one, so it cannot be enabled unchanged. Commercial credit settlement is separate from measured storage evidence.

No production migration, deployment, paid provider execution or merge is part of this continuation. Browser/provider fixtures and real acceptance must remain separately labeled.
