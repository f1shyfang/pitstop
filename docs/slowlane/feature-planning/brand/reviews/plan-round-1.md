# Independent implementation-plan and cross-document review — round 1

Reviewer: `/root/plan_reviewer`, a separately spawned reviewer, not the author. Date: 26 October 2026. Planning-only review; no implementation or runtime tests performed. No model/provider routing independently attested.

Reviewed authoring commit: `24255c1`.

| Artifact | Verified actual SHA-256 |
| --- | --- |
| implementation-plan.md | `44f9e89978eeb714a931839dcfb940c95d5ddcc9459ec1b7d0a4172408642c56` |
| technical-spec.md | `b5804ef59aa4b9736d832f472101f9b88a41f2dc7ba96a6bba3ae7045a251f01` |
| prd.md | `63954aab54f6fe99c0a6f84514f5d3355f844ec7dc5dbcdf735d9c947bd0f723` |
| coverage.md | `0936bc734eba63dc35fe552b928de1eced6b9b7432aa5b681418d2c75497f660` |
| evidence.md | `63c036e8e87b536849d76bb12414f603ae3a5bf27b91a59dafec1caac45b263b` |

## Review performed

Read the entire actual PRD, technical specification and implementation plan together, coverage/evidence, and prior PRD/specification round-2 closure records. Checked K1–K15 traceability, staged delivery, exact modules/interfaces, migration/recovery and authorization/concurrency/idempotency risks, test requirements, real-versus-fixture evidence and cross-domain ownership. Rechecked pinned main AGENTS/PRODUCT and recovery shared contracts, UI ownership, relevant program/domain/recovery handoff sections, latest appended root handoff, Brand runtime/ports/client workspace/upload helper/product route/runner/extractor/audit surfaces, Creative Brand media policy, Intelligence owner gate and current package scripts. No deployment commit or live provider behavior is newly attested.

The slices substantially preserve prior review fixes, existing implementation reconciliation, member/owner competitor exception, name-driven confirmation invalidation, DB-only job recovery, concrete health protocol, media readiness ownership and separate Brand Kit/Outbound boundaries. Historical GO remains explicitly outside this assignment.

## Findings

1. **P2 — Required outcome instrumentation and observability have no actionable implementation/check slice.** PRD outcomes explicitly require content-free save success/failure/conflict, refresh queue age/outcome, association failures and suggestion acceptance/correction tracking. Specification section “Observability, migration, testing and rollout” defines sanitized operational logs/counters and proposed queue/health alerts. The plan's S1–S7 only mentions existing audit, avoiding token logs and the final evidence ledger; it never assigns implementation of these counters/event boundaries or tests their redaction/replay semantics. Existing `modules/brand/presentation/audit.ts` registers mutation audit events; those are not evidence the specified operational counters/outcome signals exist. A future executor can finish every listed slice while silently omitting this approved design and measurable-outcomes requirement. **Fix:** add concrete Brand-owned telemetry/audit integration work in relevant slices (HTTP/command save, media boundary, refresh admission/runner/apply, with an explicitly proposed telemetry module if needed), safe event payloads/outcome semantics and acceptance checks. Ensure retries/replays do not count as new committed saves or accepted suggestions, content/secrets/signed URLs never enter telemetry, and the final acceptance/runbook records queue/health alert behavior without claiming existing monitoring is configured. Keep downstream rewrite feedback conditional on its consumer owner as the PRD specifies.

2. **P2 — S0 turns optional provider setup into a prerequisite for every executable check.** Plan line 32 says root verifies isolated DB **and sandbox storage/probe/quota/auth setup before executable checks**. This conflicts with the staged core design and S2's explicit fixture-only-versus-media acceptance distinction: pure domain/client unit tests need no live storage, native core persistence checks need an isolated DB but not configured storage/probe, and provider-dependent media/signed-in acceptance has its own prerequisites. A missing sandbox provider would unnecessarily stall the core's meaningful tests even though PRD/spec allow independent manual Brand delivery. **Fix:** scope environment gates by check class: pure unit/deterministic contract checks proceed without external setup; native SQL checks require verified isolated DB; actual signed-in/storage/probe/quota/provider acceptance requires its specific verified sandbox resources. Keep those latter criteria blocked rather than waived, but do not gate unrelated checks on them. Reflect the per-slice unblock dependency and exit evidence clearly.

3. **P3 — Cross-document source reconciliation names a nonexistent existing upload factory.** Specification line 102 states the existing helper is `createCreativeMediaUploadPort`. Actual recovered `modules/brand/client/creative-media-upload.ts:17` exports **`createBrandMediaUploadPort`**, and `client/brand-workspace.tsx:7,18` imports/calls that name. The implementation plan points to the correct files but does not correct this specification interface claim. **Fix:** correct the specification to the actual existing factory and name it in S2's reuse seam. This is a documentary interface correction, not authorization to rename the working producer. Record the corrected spec hash and obtain independent re-review of that actual version before plan closure.

## Verdict

**CHANGES REQUIRED — 3 unresolved findings (2 P2, 1 P3).** Plan gate and final cross-document consistency gate have not passed. Re-review the full revised plan and supporting final PRD/specification, not just these paragraphs. If the approved specification is changed, preserve prior bytes/approval and record independent review for the revised actual bytes. Runtime dependencies remain delivery gates, not planning failures or implicit completion.
