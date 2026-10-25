# Brand implementation authorization addendum

Date: 2026-10-25 Australia/Sydney. Author `/root/sol_planner`, retained dispatch `gpt-6.1-sol`, reasoning effort `medium`. This is a planning addendum only; code remains owned by the coordinator-assigned implementation worker.

The [independent implementation plan review](implementation-plan-review.md) is PASS, following the independent PRD and specification reviews. The coordinator's subsequent conditional GO and autonomous authorization supersede the earlier PLAN READY stop and stricter prerequisite ordering in the [implementation plan](implementation-plan.md). This addendum records those decisions without claiming acceptance completion.

The local program copy does not yet contain the latest autonomous-authorization append. The coordinator supplied its published program blob reference beginning `c6c6c820` and the following binding scope; this author has not independently retrieved that remote blob.

## Authorized work and boundaries

Domain-private backend implementation may proceed against explicit Identity, Creative and extraction ports while shared contracts remain pending. Do not duplicate Clerk or fabricate membership resolution. Real shared wiring must adopt the actual owning-domain contracts when available. Preserve workspace authorization, transactional revision/idempotency behavior and honest unavailable states.

Frontend ownership is granted only for `brand.tsx` Brand routing, Profile, Rules and Products. These owned sections may be extracted into `apps/web/src/modules/brand/client/` with thin imports in the existing component. Competitors remains Intelligence-owned; MediaUpload remains Creative-owned. This grant does not confer ownership of unrelated shared UI, authentication, app context, configuration or migration journal files. Migration reservation remains 0003; shared journal integration stays serialized under the coordinator.

Use real configurable provider adapters with deterministic transport tests. An unavailable-only adapter is not completed integration. Missing configuration must still report unavailable honestly, and deterministic tests must never be reported as a successful live provider call. Extraction uses PostgreSQL durable jobs and an authenticated, bounded internal runner, retaining safe-fetch, lease/fencing, permission-recheck and explicit suggestion-acceptance requirements. No production effects, deployment, live publication, purchases or ad spending are authorized for verification.

## Database evidence and remaining contracts

Native PostgreSQL initialization in this sandbox is blocked by its UID 0 environment. Do not pursue further setup workarounds. Use PGlite/embedded database evidence where applicable, label its limitations, and deliver native PostgreSQL tests accepting `TEST_DATABASE_URL` for the coordinator's isolated native PostgreSQL 18 environment. No usable native cloud test database or live configured provider has been established by this addendum. Never substitute production Neon.

The [specification contract ledger](tech-spec.md#contract-requests-for-coordinator-handoff) and [implementation plan ledger](implementation-plan.md#contract-and-environment-ledger) remain active: BR-ID-1/2 (Identity), BR-CR-1 (Creative), BR-ROOT-1 (coordinator/shared seams and snapshot), BR-EXT-1 (extraction owner/runner) and BR-DB-1 (isolated database evidence). This authorization changes which private work may proceed; it does not fabricate resolutions to those requests or waive blocked B1–B10 evidence.

Implementation remains assigned to `gpt-6-luna` high, with independent `gpt-6.1-sol` medium code review. Independent code review and tests are underway according to the coordinator's current status. This addendum asserts no passing code review, completed test run, live integration success or full-domain completion; final evidence must report actual outcomes and unresolved criteria.
