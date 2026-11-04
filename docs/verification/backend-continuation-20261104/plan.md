# Backend continuation, 4 November 2026

Baseline: c5ddf4479ee8b08655f4b414122f72750e20326b (current main at start).
Integration branch: MichaelF/backend-continuation-20261104.

## Checklist
- [x] Read poteto-mode Principles and runtime adapter.
- [x] Phase A: Frame current code and distinguish historical acceptance reports.
- [x] Phase B: Design isolated units and verification gates before edits.
- [ ] Phase C: Capture baseline; implement and verify each unit.
- [ ] Phase D: Append decisions and evidence as units advance.
- [ ] Phase E: Review integrated artifacts and disclose acceptance gaps.

## Scope and done predicate

Continue the implemented review/confirm flow with safe pre-claim cancellation, plus a separately scoped cloud Publishing delivery increment and a Performance gap assessment. Each accepted increment must have real behavioral regression evidence, passing relevant tests and type checks, an inspected diff, and independent review. No claim of whole-backend or real-provider completion follows. Rescheduling and unrelated domain completion remain separate future increments.

High rigor applies because publishing writes are durable and can trigger irreversible provider effects. Preserve current membership checks, workspace locking, command idempotency, revision checks, lease fences, immutable snapshots and honest unknown outcomes. Existing reviewed Publishing implementation-plan section 5 supplies cancellation design; no new provider architecture or schema migration is authorized by this run's unit plan.

## Work partition

1. Local worker owns additive safe cancellation command and HTTP wiring/tests in scheduling files. Separate worktree and MichaelF/publishing-cancel-20261104 branch. No repository worker primitive changes.
2. Cloud chat owns a bounded Publishing dispatch/worker increment. No scheduling/approval/schema/UI changes. Cloud availability and concrete deliverable must be observed before accepting work.
3. Read-only local assessment identifies an independent Performance gap; a concrete unit will be recorded before implementation.
4. Root integrates only reviewed commits, reruns selected combined tests/type checks, and records evidence. Another active user chat owns verification skill documentation.

## Verification workflow

For each unit, capture existing tests first, add a behavior assertion that exposes the gap, implement the smallest coherent change, run targeted tests, and obtain independent source/evidence review. Isolated local DB fixtures are permitted; no production DB, provider posts, deployment, paid operations or secret copying. PGlite is SQL behavior evidence, not native concurrency proof. Native tests and real-provider checks remain explicitly unverified unless actually run. Reassess scope after the first completed unit or after roughly one hour; do not expand into a multi-hour domain rewrite silently.

## Baseline environment

The original checkout is dirty and remains untouched. Dependencies may be reused read-only for local verification; actual Node and dependency resolution will be recorded. Cloud and local artifacts must name their source pins.
