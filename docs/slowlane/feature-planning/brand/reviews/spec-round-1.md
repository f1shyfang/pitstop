# Independent technical specification review — round 1

Reviewer: `/root/spec_reviewer`, separately spawned and not the document author. Date: 26 October 2026. Planning-document review only; no implementation, migrations or runtime tests performed. Model/provider routing was not independently attested.

Reviewed commit: `bb57032ed2a083aff7ad8f44c5a999ce3cda7764`.

| Artifact | Actual SHA-256 verified |
| --- | --- |
| technical-spec.md | `0f348165360a2f2d27ff33df0fca00ea0fcde973f8852189c87e58a14e91ef4d` |
| prd.md | `63954aab54f6fe99c0a6f84514f5d3355f844ec7dc5dbcdf735d9c947bd0f723` |
| coverage.md | `0936bc734eba63dc35fe552b928de1eced6b9b7432aa5b681418d2c75497f660` |
| evidence.md | `63c036e8e87b536849d76bb12414f603ae3a5bf27b91a59dafec1caac45b263b` |

## Review performed

Read the full technical specification, approved PRD and PRD round-2 closure, coverage/evidence register, actual main UI source inherited in context, and relevant pinned recovery source: Brand domain model/media, service/repository/HTTP/runtime, profile/product/media/context/refresh routes, job repository/runner/extractor and Creative association adapter/policy. Rechecked shared foundation contract, program/recovery constraints and UI function ownership. Evaluated all K1–K15 against data integrity, concurrency/idempotency, authorization, state transitions, provider/storage limits, migration safety, testing, unavailable behavior and workstream boundaries.

The specification correctly distinguishes planned deltas from existing code, preserves the member/owner competitor exception, defines name-aware pronunciation invalidation, retains the current video-only past_ad policy, avoids duplicate Brand Kit/generation ownership, and does not treat historical test results as current acceptance.

## Findings

1. **P2 — Durable refresh recovery remains coupled to execution availability in the retained composition; the design does not explicitly split it.** Specification HTTP table and website recovery text (lines 68–72, 109–115) promise persisted job reads, dismiss, and delayed-queue recovery when the scheduler/configuration is unavailable. The actual retained `presentation/runtime.ts:206–221` makes the entire `extraction` port undefined when runner capability configuration is absent. `app/api/brand/[workspaceId]/refresh/[jobId]/route.ts:34–41`, `:68–73`, and `:175–181` gate GET/apply/dismiss on that same port. Simply adding the proposed scheduler-health gate to this composition would make admitted jobs impossible to inspect/dismiss after a configuration outage, contradicting K5/K12. **Fix:** define an always-available DB-only authorized job store/read/apply/dismiss boundary, distinct from enqueue/runner health; gate only new execution admission/provider dispatch on health. Keep existing succeeded-result apply and current-member dismiss/replay available during scheduler/token outages, subject to ordinary revision/membership checks. State exact affected composition/interface/route seams and test enqueue-then-disable-runner → read/dismiss/apply/replay outcomes.

2. **P2 — Scheduler health and delayed-queue behavior are required, but their data/API contract is deferred beyond the specification gate.** Line 115 leaves the source as “proposed producer-owned health record or approved operations check” and says exact persistence/integration will be settled in slice1. That is not enough to implement the required ≤5-minute freshness gate or reliably display queue delay after reload; the actual job GET DTO at `refresh/[jobId]/route.ts:42–48` exposes no queued/created time or health observation. The existing runtime only verifies token/scope configuration, and the recovery handoff lists scheduling as open. **Fix:** choose and define one concrete proposed health contract (owner, fields/key, server clock/freshness semantics, authenticated update path, bootstrap/first-run behavior and failure behavior), plus the bounded job-view timestamps/status needed for delayed-state rendering. It may remain a proposed future interface with enablement blocked pending owner agreement, but its shape/algorithm must be reviewable now. Explicitly trace the health persistence/migration and enqueue-health-race/reload/delayed-status tests; do not leave the core design to the implementation planner.

## Verdict

**CHANGES REQUIRED — 2 unresolved findings.** No specification closure or implementation-plan gate is approved by this round. Re-review the entire revised specification with dispositions and evidence, not only the modified paragraphs. These are planning completeness/recovery findings, not a claim runtime implementation is authorized or that missing operational credentials are supplied.
