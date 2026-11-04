# Brand Kit PR64 continuation

Branch: `MichaelF/brand-kit-pr64-fixes-20261104` (updates existing PR64 head branch). Date: 4 November 2026.

## Stages

- [x] Reconcile PR64 `0ed36380` with main `00cbfc50`: clean merge `db8aab5b`; no canonical migration edits.
- [x] Repair the Planning test-driver contract and formatting; independent Sol medium review passed both focused tests.
- [ ] **CURRENT: verify quota/recovery and persisted refresh, fix confirmed failures, and review each slice.**
- [ ] Run current-head quality/native/browser verification; publish commits to PR64 and record remaining acceptance boundaries.

## Source review

The Luna high author supplied the Planning driver bridge. It unwraps PGlite's `{ rows }` result at the test boundary while preserving real transaction execution and ORM operations. The corrected fixture retains both latest-base tests, including ordered photo/demo/audio snapshots and future exclusion of revoked media without rewriting old snapshots. Independent Sol medium review passed; the two focused tests and scoped Biome passed.

A separate Sol medium reviewer passed quota integration at merge `db8aab5b753524c0278607bab97bc62dc2c48753` against main `00cbfc50384bd698ca5540bd00124b64f30fb8a5`. The reviewed scope covers same-transaction upload hold/readiness/audit, workspace/Pilot-before-media lock order, persisted ledger-family routing, cleanup evidence and lease fencing, and real Billing reservation plus enqueue rollback. This is source approval, not provider acceptance.

## Verification in progress

Node 24.22.2 and pnpm 12.14.0; isolated task-owned loopback PostgreSQL 18.6 with vector. The initial focused native quota/Pilot/generation-reservation group passed 49 tests, with three PGlite-only skips; native alternatives executed. This differs from hosted PostgreSQL 16 and does not replace its old-data upgrade gate.

## Remaining dependencies

BK11 generation remains disabled. The configured Replicate adapter has no approved concrete media-input model/version or authorized private-media transfer contract. The user has been asked which immutable model version to support. Do not guess provider field names or remove the pre-preparation media guard.

Generated-output capacity is also a structural dependency: current Pilot allocation/effect schemas are bound to real `creative_media` uploads. A separate job-bound public Billing capacity/evidence API and additive schema work are needed; a job must not be represented as a synthetic upload. The existing scaffold reserves up to ten outputs while Pilot permits one, so it cannot be enabled unchanged. Commercial credit settlement is separate from measured storage evidence.

No production migration, deployment, paid provider execution or merge is part of this continuation. Browser/provider fixtures and real acceptance must remain separately labeled.
