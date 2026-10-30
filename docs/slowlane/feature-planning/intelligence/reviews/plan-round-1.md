# Independent implementation-plan review — round 1

Reviewer: `/root/plan_reviewer`, independent subagent separate from author `/root`.
Date: 26 October 2026 Australia/Sydney. Planning-only review; no code changes, tests, migration, provider calls or live effects. Launch inherited routing; actual backend model/effort was not introspected or certified.

Reviewed SHA-256:

- implementation-plan.md v1: `724f0f2fef18769f663f2c31f5b302bb6585237f5142c55430061064c1dd401b`
- technical-spec.md v2: `708e811398644e79d3aed7570da40b7dda9bdbf66dcce1a305c7404c4bd82ad9`
- prd.md: `caadcb0d360200ab2552e60f369e070125f130b9f9e60fd2ec97b1cb01a00fe4`
- source-and-coverage.md: `b5600c5f5c49c131caae0473b6eb363e4d4099c030c1968d2d8dd065e59b36d7`

## Verdict

**NEEDS REVISION — two actionable plan findings; implementation-plan and final cross-document consistency gates remain open.** The PRD/specification gates are not revoked: the defects below concern executable ordering and explicit validation coverage in their implementation plan.

## Evidence inspected and cross-document checks

Read the full actual plan, PRD, technical specification, coverage inventory, PRD review, both specification reviews and specification dispositions. Independently inspected I `app/api/intelligence/internal/worker/route.ts`, `application/worker.ts`, worker-runtime service entry/authorization and current-membership wrappers, actual `AudienceClient` export, plus R shared-contracts and M web package scripts.

The overall design is consistent: one explicit target/call/job/reservation, legacy/v2 Radar transition, manual analysis distinct from unavailable synthesis, owner/member scope, current-owner dispatch versus narrow revoked-terminal cost reconciliation, no unknown-usage capture/release/redispatch, all-revision erasure, opportunity staleness, consumer acknowledgements and root-owned migration/producer boundaries. Source pins distinguish main from blocked unmerged recovery work. Existing AudienceClient export and plan test scripts match actual source. No historical GO, implementation approval, model identity or runtime pass is invented.

## Findings

### INT-PLAN-01 — P2: extension-migration ownership is ordered after a slice that requires its schema

Location: Slice 0 exit, Slice 1 migration dependency, Slice 3 schema/API/UI work, Slice 4 first paragraph.

Slice 3 requires `sourceClass`, trend window/limitations and insight method/sampleCount persisted fields and runs real route/repository acceptance checks. The plan's explicit allocation of the additive migration containing sourceClass/windows is in Slice 4, after Slice 3. Slice 0 only exits with migration correction ownership/test-target/export matrix, and Slice 1's admission concerns existing competitor baseline. Following the slices literally either runs Slice 3 against absent columns or leaves that vertical slice non-executable until later work while describing it as complete.

**Required change:** Assign preparation, root allocation and fresh/upgrade application/testing of the extension schema to a prerequisite before the first dependent slice. Prefer separate additive schema packages by consuming slice or explicitly prepare the reviewed superset in Slice 0/1 with feature flags kept disabled. List that migration dependency in Slice 3 and its exit, and leave no schema-using acceptance pass before its actual admitted disposable migration. Keep root ownership/canonical-history restrictions unchanged.

### INT-PLAN-02 — P2: internal worker authority/body denial checks lack an explicit acceptance task

Location: Slice 6 runner implementation and acceptance/tests; AC1/AC13 coverage.

Specification S3/S4 requires genuine purpose capability, only bounded runner controls and zero work for missing/wrong capability. The plan says the runner is bounded/guarded and heavily tests tenant/proof/revocation races, but its acceptance tasks never explicitly exercise the actual internal HTTP route and CLI for missing/invalid/wrong-purpose service capability, attempts to supply actor/workspace/completion overrides, invalid/oversized controls, or route/CLI delegation parity. User-session route tests in Slice 1 do not cover the bearer-auth exception. Actual I route parses `workerRequestSchema` and delegates to `runIntelligenceWorker`, with maxOutbox currently25 and maxRuntimeMs100–60000, making this a concrete boundary that must be revalidated as the proposed runner changes.

**Required change:** Add an explicit Slice 6 route/CLI validation task with exact schema/default/bound decisions matching or deliberately tightening the spec, error/no-work expectations and tests asserting zero job claims/provider calls/reservations/outbox delivery for every denied case. Exercise the actual route/runtime guard, not only a mocked worker lifecycle. Show valid HTTP and CLI paths reach the same bounded runner with no actor/tenant authority override. This need not change the already-reviewed specification's upper caps.

## Closure requirements

Verify both findings, document fixes or evidence-backed rejection, and request a full independent re-review of the actual revised plan and final PRD/spec together. No finding is rejected, waived or deferred here. A source-only planning PASS later will not constitute migration/native/browser/provider acceptance or implementation authority.
