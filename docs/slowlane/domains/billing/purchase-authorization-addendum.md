# Provisioning purchase authorization and verified capture addendum

Author: GPT-6.1 Sol, medium reasoning, billing planning assignment. Date: 2026-10-25. Status: root-requested planning addendum for independent Sol medium review; documentation only. This is independently authored from current technical specification §10, root's new manual-authorization binding and the official Stripe reference below. It does not claim the earlier specification review approved this change. Luna implementation may proceed only under root's explicit concurrent amendment authorization; this author changes no code.

This addendum supersedes prepaid-cash assumptions for Provisioning orders. Keep generation-credit accounting entirely separate. Billing first obtains a cash authorization; it captures only after a trusted Provisioning verifier establishes the promised supplier delivery. Authorization is not payment, delivery or permission to expose a supplied account as delivered. No automatic capture on checkout completion, webhook arrival, elapsed time or approaching authorization expiry.

## Proposed compatible server-only contract

Publish from `modules/billing/application/purchase-payments.ts` and align with Provisioning before binding:

```ts
type PurchaseBinding = {
  operationId: string; workspaceId: string; orderId: string;
  amountMinor: string; currency: string;
};
type PurchaseEvidence = PurchaseBinding & {
  evidenceId: string; version: number;
  state: 'pending' | 'authorized' | 'paid' | 'canceled'
    | 'partially_refunded' | 'refunded' | 'unknown';
  authorizedMinor: string; authorizationExpiresAt: string | null;
  paidMinor: string; refundedMinor: string;
  provider: string; providerPaymentId: string | null; observedAt: string;
};
reservePurchase(serviceCtx, binding: PurchaseBinding): Promise<{
  checkoutUrl: string | null; evidence: PurchaseEvidence;
}>;
lookupPurchasePayment(serviceCtx, operationId: string): Promise<PurchaseEvidence>;
captureVerifiedPurchase(serviceCtx, {
  operationId, expectedVersion, requestId, supplierEvidenceId
}): Promise<PurchaseEvidence>;
cancelPurchasePayment(serviceCtx, {
  operationId, expectedVersion, requestId
}): Promise<PurchaseEvidence>;
refundPurchasePayment(serviceCtx, {
  operationId, expectedVersion, refundMinor, requestId
}): Promise<PurchaseEvidence>;
```

Operation/order/workspace IDs are UUIDs; amounts are bounded decimal integer strings in minor units, never floats; currency is canonical validated provider-supported currency; versions are positive integers. Preserve `createPurchaseCheckout(serviceCtx,binding)` as a compatibility alias to `reservePurchase`, returning the same checkout/evidence shape with authorization-only semantics. Existing lookup/cancel/refund signatures remain compatible. Additive `authorized` state and authorization fields require all consumer state switches to be updated; compatibility never means retaining automatic capture.

`authorizedMinor` is the latest authoritative currently capturable amount, not a second spendable credit balance. It can become zero after capture, cancellation or expiry; retain historical authorization observations separately. `authorizationExpiresAt` is the verified current provider deadline or null if not established. Null never permits supplier dispatch/capture. `paidMinor` and `refundedMinor` are cumulative verified cash amounts. Evidence version advances monotonically for meaningful normalized state/authorization/effect changes, with append-only observations and immutable binding. Capture queued/unknown status must remain visible through persisted effect/reconciliation state; never represent queued capture as paid.

## Provider protocol and expiry

For Stripe payment-mode Checkout set `payment_intent_data[capture_method]=manual`. Retrieve its PaymentIntent and charge: authorization requires `requires_capture`, matching currency/amount, sufficient `amount_capturable` and a verified future `payment_method_details.card.capture_before`. Use the provider-returned deadline; never assume seven days. Capture through the PaymentIntent capture endpoint, cancel uncaptured authorization through PaymentIntent cancellation; expire an uncompleted Checkout session separately. Disable automatic/automatic-delayed capture, overcapture and unsupported payment methods. Partial capture releases remaining authorization, so the initial contract captures the exact immutable full order amount once; partial authorization cannot fund this order. Consult the pinned API version's fields and response expansions in implementation. Source: [Stripe: place a hold on a payment method](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method), independently read 2026-10-25.

A checkout return or signed event triggers authoritative lookup; neither alone proves a usable authorization. Provisioning may start the supplier operation only against current full authorization with sufficient remaining validity for its approved workflow. Billing exposes the deadline; Provisioning owns supplier timing/expiry safety and must pause when validity cannot be established. Approaching expiry never bypasses delivery verification. Expired/insufficient authorization fails closed: do not capture or silently create a new paid intent. Reauthorization requires an explicit new approved authorization attempt with customer action while preserving original order/effect provenance and prohibiting concurrent collectible intents.

## Capture verification and authorization fence

Default capture verifier is unavailable. Inject a real server-only Provisioning verifier; never accept browser booleans, caller-supplied delivery payloads, supplier webhook text alone or an adapter fixture as production evidence. It must load authoritative evidence by `supplierEvidenceId` and prove immutable operation/workspace/order binding, current order revision, exact promised delivered item/quantity and final durable supplier-delivery status. Revoked, superseded, foreign-scope or stale evidence rejects capture. Evidence existence alone is insufficient. The verification interface must participate in the shared database transaction/fence or return a revision that is rechecked under that fence before effect authorization.

Use current Identity-issued trusted service context, scoped capability for Provisioning purchase capture, and current workspace/order authorization under Identity's transaction fence. Do not forge shared context from a browser workspace ID or duplicate Clerk auth. Follow workspace fence→billing account (if applicable)→purchase payment→purchase effect locks; coordinate Provisioning evidence/order lock acquisition in the same consistent order. Recheck context, binding, evidence revision and financial state when admitting the capture effect. If current authorization is unavailable or revoked, capture fails closed and order reconciliation requires an explicitly authorized resolution.

After access checks, resolve `(operationId, requestId, effectKind)` replay before new-version validation. Exact replay returns existing effect/evidence even after version changed; changed evidence/request payload conflicts. For a new request, expectedVersion must match, evidence must remain current, no cancel/refund/capture conflict may be unresolved, authorization must cover the full immutable amount/currency, and deadline must remain safely in the future at admission. Persist approved evidence ID/revision/hash and one unique full capture effect plus outbox atomically. Capture HTTP calls occur outside the transaction, so the runner must reread current effect/fence/evidence before sending; revocation before send fences unsent work. A send already authorized/in flight cannot be recalled: record its original fence/proof and reconcile the outcome rather than assume revocation canceled payment. The precise send-versus-revocation gate must use the same durable claim/fencing convention as other financial effects.

Use stable effect-derived provider idempotency key, lease token and CAS result. Unknown response/timeout retains the unresolved effect; authoritative lookup determines whether capture succeeded before any retry. A retry uses the original effect/key only, never a new capture. Before a not-yet-sent attempt revalidate expiry and proof; expired unsent effects cancel/hold as appropriate. A completed authorized send with ambiguous response remains unknown until lookup even if the deadline later passes. Capture amount mismatch/partial unexpected result is quarantined for reconciliation, not reported as a paid order. Confirm paid only from authoritative captured amount/currency and original binding.

## Cancellation, refunds and durable evidence

Serialize capture/cancel/refund intent creation under payment lock. Cancel before capture releases authorization only after verified provider cancellation; pending/unknown cancellation blocks capture. Paid purchases use refund, never a fabricated canceled authorization. Refund capacity is atomically reserved against verified paid minus refunded minus pending refunds. Existing unique request/economic-source keys, outbox retries, lease fencing and monotonic evidence CAS remain required. Refund and cancellation uncertainty retain pending effects and reconcile against provider truth; reordered events cannot revert newer captured/refunded evidence. Unexpected paid-after-cancel is an anomaly requiring reconciliation and approved refund handling, never silent suppression.

No purchase authorization/capture/cancel/refund mutates generation-credit lots, reservations, grants or ledger. Keep payment secrets and raw supplier credential/delivery material out of evidence responses and logs. Public endpoints cannot submit settlement evidence or invoke a trusted service capability.

## Required tests and root dependencies

Use deterministic transport/provider contract tests without live charges, plus real PostgreSQL competing-session tests at root integration; PGlite alone does not prove lock behavior. Cover:

- Checkout manual parameter and rejection of automatic/automatic-delayed capture; requires_capture/full amount/currency/provider deadline normalization; unknown/missing deadline and expired authorization deny capture.
- Partial/foreign-currency authorization, mismatched operation/order/workspace, stale/revoked evidence, supplier revision changing under the fence, absent verifier and forged internal context all fail closed without sending capture.
- Verified delivery admits one capture; same-key replay versus changed evidence conflict; stale new expectedVersion rejected; duplicate/reordered provider observations preserve evidence version/state.
- Unknown capture response, crash after provider success, lease expiry and retry use one effect/key and authoritative lookup; no second charge. Partial unexpected capture quarantines.
- Cancel/capture races, current Identity revocation before send versus in-flight ambiguity, authorization expiry during queued/unknown effect, partial/concurrent refunds and paid-after-cancel reconciliation.
- Purchase flow never touches generation credits; backward export alias retains authorization-only behavior and updated consumers do not confuse authorized with paid/delivered.

Root must confirm the exact trusted service capability names and transactional fence API; Provisioning must supply the real evidence verifier/order revision contract, approved supplier timing policy and paid-versus-delivered handoff; Billing/Provisioning must align exported types. Pin Stripe API version and configure real server credentials/payment-method restrictions before enabling. No supplier protocol or credentials have been established by this addendum. Missing verifier disables capture; missing provider configuration disables authorization; missing native cloud PostgreSQL leaves real concurrent-session verification pending root's isolated integration environment. No live purchase, capture, refund or production migration is authorized for testing.
