# Independent technical specification review — round 2

Reviewer: `/root/spec_reviewer`, independent child agent, separate from document author. Model/effort inherited session metadata, not independently verified. Planning review only; no source implementation, tests, migration or provider effects performed.

Full revised spec SHA-256: `6147b132ae78c25a68d7467c12c32fe1939d9ffc43ad391e0ab5b6321f773013`.
PRD SHA-256: `e1223e635ae76f3e4d9929bcbf9e647d98dec9e2dbb0f5ae5edc5b6613ecda7e`.
Coverage SHA-256: `f8abce60b24e1772a6175ef2e4be6369e4572bddb784a1eb4ea39a97ff3555da`.
Exact spec snapshot: reviews/versions/spec-round-2.md.

## Full re-review scope

Re-read the entire revised specification, coverage, PRD A1–A14 and reviews/dispositions.md, not just the three amendments. Reassessed all PRD traceability, reuse versus proposed changes, current Identity/workspace boundaries, atomic local admission, orthogonal payment/fulfillment/recovery, supplier evidence and missing-protocol gates, concurrency and idempotency, cancellation/expiry/late evidence, assignment/origin/generation, canonical outbox/receipt/fencing, secrets, migration/backfill, authenticated customer/runner/CLI, honest UI states and rollout/recovery/observability.

Direct source evidence from round1 remains pinned at `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`: shared-contracts.md; Billing purchase-payments.ts reserve/capture/refund actions; postgres-purchase-repository.ts; effect-runtime.ts; Provisioning delivery verifier and repository assignment/outbox/runner topics. No claim that the newly proposed exports exist. No historical program GO expands this planning-only assignment.

## Dispositions verified

1. Capture lock-order conflict resolved in design. The specification now identifies the actual Billing payment-first defect and requires a Billing-owned `PurchaseTransactionScope.beforePaymentLock` supplied-AppTx boundary, genuine workspace authorization/terminal fence and Provisioning prelocks before payment FOR UPDATE. Binding revalidated after lock. Both default effects and Provisioning runtime, intent and completion transactions are included. Network runs after committed intent, never under an outer transaction. Ratification/native opposing-path proof remain explicit integration gates rather than an invented existing export.
2. Refund-intent revocation window resolved in design. All paid refund/cancellation effect acceptance and unsolicited verified reversal ingestion require same-AppTx idempotent Provisioning invalidation plus Billing intent/evidence commit, including default/service/operator/retry paths. Unknown/failed transport retains invalidation. Missing hook fails closed. Assignment/Publishing guards additionally consult authoritative pending Billing effects for recovered/legacy windows. Crash and concurrent refund-vs-assign/publish tests now cover the requirement.
3. Superseded handoff receipt resolved. Exact authenticated event/digest/generation receipt may finish only its matching old fenced outbox row, preserving current eligibility and current ack. Stale applied result is revalidated as superseded on retry; legitimate supersession cannot cause infinite retry by design.

## Result

**PASS — full independent round returned zero new findings and zero unresolved technical-specification findings.** The specification is consistent with the reviewed PRD and permits implementation-plan drafting. Cross-owner transaction/refund/handoff/vault contracts, supplier protocol and live credentials remain explicit implementation/integration dependencies; this pass does not ratify other owners' APIs, approve implementation, or establish actual runtime/browser/provider readiness.
