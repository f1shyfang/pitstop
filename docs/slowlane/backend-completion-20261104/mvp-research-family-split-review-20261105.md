# Independent research producer/full-family split review

**PASS — bounded source factoring.** No lost invariant or new verifier circularity found in the adopted producer function plus thin full-family wrapper. This does not accept canonical migration assembly, actual registered verifier or runtime activation.

## Exact reviewed artifacts

- `/tmp/mvp-research-family-wrapper-draft-20261105.sql`: SHA256 **`55d9f09d2018f0a725c3429665943de373d5e42c8af7ca62f4e18e1f29e6f5d2`**.
- `/tmp/mvp-research-producer-facts-draft-20261105.sql`: **`a62f0318db14b89cc6935459ac9c58e017c4a2d1960f437492ad9a7bfdc1bee7`**.
- Previous full-family draft compared: **`aeb5281940f0f755bdc21997dd640a067c8158ba8ed6b4b229474d51726887c4`**.

Read all three in full and the prior producer-facts proposal review. Root checkout HEAD observed `b42b60768609696b79999887a4b8a6467c39f277`; its concurrent migration/model/journal work was preserved.

## Parity checked

The adopted producer function is byte-identical to the previously reviewed proposal, including its original plan/reservation/intent binding, fixed requested-one/growth-zero shape, authorization/finality/delivery identities and hashes, complete child count, derived delivery-based capture/release, exact aggregate pointer/version/epoch/hash, and ordered workspace→grant→usage→operation lock prefix. Unknown facts forbid an aggregate and return held. It does not reread erased content or require post-settlement Billing state.

The wrapper calls that single producer implementation, then always asserts required audits, strictly reloads the original operation/reservation/research line and asserts grant-level research usage sums. It contains no second copied producer predicate. Thus missing audit inserts and quota-versus-line mismatches remain checked from producer family events, not only from audit/usage row events.

For held, producer facts enforce no aggregate/final pointer; the wrapper retains original reservation held, exact committed0/held1/released0/producer_version0 tuple, and no settlement evidence. No unknown outcome can be converted into a partial capture/release by the split.

For final outcomes, the wrapper strictly loads the already validated aggregate, then retains the previous complete terminal Billing conditional. I independently compared that entire conditional-to-function-end source tail: it is **byte-identical** to the old full-family draft. Reservation captured/released state, line quantities, exact producer version/revision/hash/resource/evidence IDs, sole settlement evidence and Billing family-wrapper hash are therefore preserved. The requested-one/growth-zero condition remains in the shared plan assertion.

The explicit assert_usage call is additional local completeness in this wrapper, matching the selected bidirectional quota rule; it does not introduce a second quota arithmetic implementation.

## Pre-settlement verifier boundary

Actual verifier may call only producer facts before Billing settlement. held remains unresolved and cannot produce the final one-unit verifier line. capture/release is derived from persisted history, with exact command reservation/operation/revision binding and genuine capability validation still supplied by the forthcoming registered verifier. Full wrapper remains the COMMIT constraint, so producer finality/aggregate without correct Billing/usage/audits cannot commit; failed settlement rolls back the whole last-finality transaction.

This factor does not authorize provider calls, trust caller hashes, require a currently retained owner for original-hold reconciliation, move settlement to another transaction or insert fake terminal Billing rows to satisfy the verifier. Birth/current authority and historical fact integrity remain separate guards and retain their separately tracked findings/verification gates.

## Checks and next integration gate

Performed read-only source comparison, exact hash checks and in-memory equality assertions: adopted producer equals reviewed proposal; terminal Billing tail equals previous full function; held/audit/usage checks present. No SQL/native execution occurred, so no native regression PASS is inferred from this factoring alone.

Canonical assembly must define producer facts and this wrapper exactly once in dependency-safe order, retain all existing producer/Billing/audit/usage mutation scheduling and append-only/birth guards, and replay actual held/capture/release/unknown/replay/rollback tests. Then review actual registered-verifier source and real composition. Existing source/native acceptance boundaries do not disappear because a smaller SQL helper now exists.

No source/index/ref, DB, browser, auth/provider or process action occurred. Only this requested report was written. No whole-feature or CI/merge acceptance is claimed.
