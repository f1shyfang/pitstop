# Partial research SQL guard repair review — 2026-11-05

**PASS for the repaired source delta; all three prior P2 findings closed.** No new confirmed issue in these changes. STATUS: COMPLETE for this narrow read-only review. The original report `/tmp/mvp-research-partial-guard-review-20261105.md` remains retained. No SQL/DB/native/browser/provider execution, source/index/ref changes or branch switching; DTO dirty tree untouched.

## Closed findings

1. **Accepted input mutation/restoration:** `intelligence_research_guard_job_identity` now permits v1 input_refs only when unchanged or replaced with the complete JSON array `[]`. Changed query/target JSON, SQL NULL and restoring nonempty content after clear are rejected by the DISTINCT predicates (input_refs is also NOT NULL in the existing model). Exact no-op remains legal. This closes arbitrary mutation without blocking the specifically proposed pilot whole-array privacy clear. Opaque commitments remain in immutable child records. The actual pilot privacy caller must adopt that clear shape; this review does not certify privacy implementation or retrofit existing legacy callers.

2. **Reconciliation authority epoch reuse:** assigning a distinct nonnull token now requires strictly larger epoch. Advancing epoch requires a distinct nonnull token. Combined with existing nondecrease, pair-nullability and sealed-authority constraints, same-epoch replacement/reacquisition is rejected; same-token lease renewal at the same epoch is allowed; clearing token/lease without advancing epoch is allowed; subsequent acquisition must advance. Sealed operations still reject authority changes. This closes the previously accepted token-A→token-B/epoch4 and clear→reacquire/epoch4 transitions. It does not impose an unapproved +1-only rule or renewal duration.

3. **Canonical plan domain parity:** assertion now rejects generation≤0 and config_revision outside64 lowercase hex. Existing NOT NULL declarations and integer upper bound complete the TypeScript intent domain at `pilot-research-plan.ts:114–124`. The checks occur after v1 job discrimination, preserving legacy generation/config compatibility. Internally consistent but noncanonical generation/config JSON/hash no longer passes this helper.

## Native follow-up still required

Source inspection only; neither PostgreSQL parser/trigger execution nor actual transactional rollback has been tested here. Before canonical integration, execute positive/negative native transition cases: input no-op/clear/restore/replacement; first acquisition/same-epoch replacement/clear/reacquisition/renewal/decrement/sealed updates; valid and zero/negative generations; valid and malformed/uppercase/short config hashes. Include full actual canonical row checks, deferred FKs and real COMMIT rollback. Verify the adopted privacy caller clears the complete array and does not require partially rewriting accepted inputs.

Original review boundaries remain: these two unallocated helpers are intentionally not the entire deferred admission/finality/delivery/audit/usage guard package. Hash helper implementations, scheduling, remaining cross-family guards, runtime authority and canonical/native vertical acceptance require their own integration validation. No migration allocation, product activation or whole-feature PASS.

Reviewed SHA256:
- immutability draft `0315419d49fbd1cb78cfad3c10b8fbcc8372b21bb56b69e6f80d0973d4896141`
- plan guard draft `5dd8231331c4ff13033ee60517eda2f7ac8174f895361537d92c87fd3714e385`
