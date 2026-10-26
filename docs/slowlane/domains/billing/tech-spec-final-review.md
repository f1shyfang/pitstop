# Final independent billing specification review

**Reviewer provenance:** GPT-6.1 Sol, medium reasoning, independent billing reviewer assignment.  
**Reviewed:** revised Sol-authored `tech-spec.md` and `tech-spec-dispositions.md`, checked against the final reviewed PRD and findings T1–T5. Earlier review artifacts retain their original provenance.  
**Gate: PASS for Sol medium implementation-plan drafting and review.** Root's explicitly listed shared-contract, commercial, provider and isolated-database prerequisites remain implementation/enablement blockers. This pass is not implementation GO.

| Finding | Final disposition |
|---|---|
| T1 — persistent occupancy | Closed. Period-independent occupancy/resource allocations now survive renewal, compare existing usage on downgrade, and account for late create/delete and link/transfer bridges. Renewable fuel remains separate. |
| T2 — dispatch authorization | Closed. A worker lease grants no dispatch authority. Transactional creative admission under the shared authorization fence is the explicit linearization point; revocation before admission blocks/reconciles the intent, while admission before revocation preserves settlement. Enabling this path requires root agreement with identity/creative. |
| T3 — annual cancellation grants | Closed. Cancel-at-end preserves approved monthly grants within the paid annual interval; effective termination and partial-refund allocations are distinct. Original-anchor month clamping remains explicit. |
| T4 — checkout ambiguity | Closed. A single account-locked durable intent binds target/client keys, owns an outbox and stable provider key, and survives ambiguous success. Unsafe adapters remain disabled; external duplicates are reconciled rather than concealed by local uniqueness. |
| T5 — replay ordering | Closed. Current access is checked first, exact accepted-operation replay precedes new quote/catalog/cap checks, and changed intent or revoked membership is rejected. |

No remaining P1/P2 specification findings. Required race, calendar, reversal, idempotency and privacy cases are carried into §9 verification. The implementation plan should preserve those cases and the dependency order, identify exact owned versus root-assigned shared edits, and keep provider-dependent/live acceptance clearly blocked when unavailable.

The final implementation and code review must verify that SQL constraints, transaction lock ordering, creative admission, worker leases/CAS and occupancy bridges actually satisfy these mechanisms; document review cannot prove executable concurrency behavior. No implementation, migration or provider call was performed in this review.
