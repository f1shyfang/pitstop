# Review dispositions

## PRD round 1 — /root/prd_reviewer
- P2 refund-pending eligibility: accepted. PRD A6 explicitly revokes on accepted refund intent, keeps unknown/failed refunds blocked. Evidence: R provisioning domain/transitions.ts money/fulfillment separation.
- P2 delivery after auth expiry/capture failure: accepted. A6 preserves delivery and holds/quarantines unit, forbids automatic replacement payment/resale/assignment; later owner-authorized payment outside automatic settlement. Evidence: R recovery handoff authorization-before-dispatch and delivery-proof capture rules.
No findings rejected. Full independent re-review requested.

## Spec round 1 — /root/spec_reviewer
- P2 capture lock order: accepted after actual purchase-payments capture/tx.find source inspection. Added concrete Billing-owned beforePaymentLock hook for every capture/refund transaction, same workspace/provisioning prelocks then Billing row; network after commit, distinct completion transaction. Required contract ratification and native two-path proof are integration gates.
- P2 refund-intent window: accepted. Added same-AppTx invalidateEligibilityOnAppTx helper with idempotent effect receipt, atomic Billing effect reservation plus source invalidation for every paid refund/cancel path and reversal ingest; authoritative pending-effect check also guards legacy rows.
- P3 superseded ack: accepted. Exact superseded receipt terminates only old fenced row, never current acknowledgement/eligibility; test requires no endless retry.
No findings rejected; full re-review requested.

## Final closures
- PRD full round2: /root/prd_reviewer, zero new and zero unresolved findings; reviews/prd-round-2.md.
- Technical spec full round2: /root/spec_reviewer, zero new and zero unresolved findings; reviews/spec-round-2.md.
- Implementation plan full round1 and combined consistency: /root/plan_reviewer, zero new and zero unresolved findings; reviews/plan-round-1.md.
All five findings were accepted/fixed; none rejected or waived. No implementation authorized or performed.
