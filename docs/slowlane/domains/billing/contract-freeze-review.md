# Independent root-contract amendment review

**Reviewer provenance:** GPT-6.1 Sol, medium reasoning, independent billing reviewer assignment.  
**Reviewed:** current `tech-spec.md`, especially revised §§3–4 and new §10, against the previously passed specification, final PRD and root's supplied contract-freeze requirements.  
**Gate: PASS.** Identity/creative bindings and approved commercial configuration remain conditional enablement dependencies. No new P1/P2 blocker identified.

The amendment preserves T1–T5 resolutions while assigning generation jobs/provider dispatch exclusively to Creative. Billing creates the reservation and exposes transactional `authorizeReservedDispatch`; Creative admits its unique job and outbox under the same authorization fence. Billing owns financial effects and reserve/capture/release/reconciliation, with no second generation dispatcher. Crash and revocation ordering retain the previously reviewed linearization guarantee.

Provisioning receives distinct server-only `createPurchaseCheckout`, `lookupPurchasePayment`, `cancelPurchasePayment` and `refundPurchasePayment` contracts. The immutable operation UUID/workspace/order/amount/currency binding, capability-scoped internal authorization, monotonic authenticated evidence, authoritative provider lookup, per-order durable intent and refund-capacity reservation meet the root freeze. These methods explicitly cannot mutate generation-credit lots/ledger and do not reuse subscription-wide checkout limits. Cancellation cannot represent a refund; ambiguous outcomes retain reconciliation state/capacity.

Implementation and its independent code review must confirm that `paid` evidence requires authoritative full payment for the bound order amount/currency, partial/refunded states preserve original paid provenance, and provider anomalies never appear as completed order payment. This follows the immutable expected-amount binding and verified-payment requirement; a browser redirect, lesser paid amount or unexpected currency is insufficient. Verify the documented tampering, duplicate/reordered evidence, paid-after-cancel and concurrent refund tests against the exported contract.

The reviewed amendment is sufficient for implementation planning through ports. It does not claim identity integration, a live Stripe charge, real affiliate authority or tested concurrent PostgreSQL acceptance. No implementation, migration, provider operation or repository mutation was performed by this reviewer.
