# Brand Kit PR64 continuation

Branch: `MichaelF/brand-kit-pr64-fixes-20261104` (updates existing PR64 head branch). Date: 4 November 2026.

## Stages

- [x] Reconcile PR64 `0ed36380` with main `00cbfc50`: clean merge `db8aab5b`; no canonical migration edits.
- [x] Repair the Planning test-driver contract and formatting; independent Sol medium review passed both focused tests.
- [x] Verify quota/recovery and persisted refresh, fix confirmed failures, and review each slice.
- [ ] **CURRENT: run current-head quality/native/browser verification; publish commits to PR64 and record remaining acceptance boundaries.**

## Source review

The Luna high author supplied the Planning driver bridge. It unwraps PGlite's `{ rows }` result at the test boundary while preserving real transaction execution and ORM operations. The corrected fixture retains both latest-base tests, including ordered photo/demo/audio snapshots and future exclusion of revoked media without rewriting old snapshots. Independent Sol medium review passed; the two focused tests and scoped Biome passed.

A separate Sol medium reviewer passed quota integration at merge `db8aab5b753524c0278607bab97bc62dc2c48753` against main `00cbfc50384bd698ca5540bd00124b64f30fb8a5`. The reviewed scope covers same-transaction upload hold/readiness/audit, workspace/Pilot-before-media lock order, persisted ledger-family routing, cleanup evidence and lease fencing, and real Billing reservation plus enqueue rollback. This is source approval, not provider acceptance.

## Verification in progress

Node 24.22.2 and pnpm 12.14.0; isolated task-owned loopback PostgreSQL 18.6 with vector. The initial focused native quota/Pilot/generation-reservation group passed 49 tests, with three PGlite-only skips; native alternatives executed. This differs from hosted PostgreSQL 16 and does not replace its old-data upgrade gate.

The Luna high test reconciliation covers explicit upload intent scope, required idempotency headers, valid ready descriptors, R2 browser-safe headers with retained signed content-length binding, and synthetic terminal-reconcile failure rollback. A fresh Sol medium review passed the four-file slice; all 49 focused tests passed. No production behavior was changed to satisfy these tests.

The new persisted refresh test applies the canonical relevant Identity/Brand/Planning/Creative migrations and Brand 0013 in a unique schema, rejects non-loopback/non-test database URLs before constructing clients, and uses genuine service capabilities and transaction-bound membership checks. It proves audit failure rolls back the claim before extraction, then runs the real extractor parser over controlled DNS/HTTP, persists sourced suggestions, applies only the selected subset, and captures future versus unchanged earlier snapshots. Fresh independent Sol medium re-review passed; local PostgreSQL execution passed one test without skips. These snapshots are capture return values, not persisted consumer outputs. Real public networking, scheduler operation and browser refresh acceptance remain separate.

Global TypeScript found three fixture-only typing errors after the initial focused tests: unbranded workspace IDs in the new refresh test and the Planning proxy's transaction-options type. Luna corrected both using the existing Identity ID constructor and the actual AppDb transaction signature. Fresh Sol medium source review passed; both focused suites (three tests), full web typecheck and scoped Biome passed. The full repository lint command also passed with existing warnings.

The first local full-suite run was interrupted after reproducing stale upload expectations. A subsequent run began while unrelated tracked video files were temporarily excluded to make room for an isolated browser launch; the repository-wide source-pin preflight therefore failed. After restoring those files with copy-on-write clones, its focused preflight passed within the unchanged deadline. This environment failure is not counted as a full-suite pass. Hosted current-head results are authoritative for the complete quality gate.

## Remaining dependencies

BK11 generation remains disabled. The configured Replicate adapter has no approved concrete media-input model/version or authorized private-media transfer contract. The user has been asked which immutable model version to support. Do not guess provider field names or remove the pre-preparation media guard.

Generated-output capacity is also a structural dependency: current Pilot allocation/effect schemas are bound to real `creative_media` uploads. A separate job-bound public Billing capacity/evidence API and additive schema work are needed; a job must not be represented as a synthetic upload. The existing scaffold reserves up to ten outputs while Pilot permits one, so it cannot be enabled unchanged. Commercial credit settlement is separate from measured storage evidence.

No production migration, deployment, paid provider execution or merge is part of this continuation. Browser/provider fixtures and real acceptance must remain separately labeled.
