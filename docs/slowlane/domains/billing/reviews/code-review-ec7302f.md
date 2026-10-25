# Billing corrective-candidate source review

Reviewer GPT-6.1 Sol medium. Immutable source **ec7302f** (parent remote publication57f468c6083d4d399f3aff8139d0c1ece2ade174). Follow-up9d09cd6 storage-cap default reviewed separately by diff. **CHANGES REQUESTED; no full Billing PASS.** Resource coordination explicitly prohibited new heavy engines; no baseline59 result carried to this changed candidate.

## Prior245 P1 disposition by source

| Finding | Corrective disposition |
|---|---|
| F1 nonexistent Subscription.updated | Fixed by inspection: local serialized revision under real resource lease/fresh retrieval; finally releases leases on failure/stale paths. Official-format processor tests changed, not independently rerun here. |
| F2 obsolete Basil line.price parser | Corrected pricing.price_details.price parser. New transport expansion blocker below remains. |
| F3 purchase owner/order authority | Owner role required for context issuance and default effect service fence; creating new payment requires purchaseOrderAuthority.verifyPersistedOrder on exact tx.appTx and exact immutable binding. Default missing verifier fails closed, not arbitrary checkout. Concrete Provisioning producer remains root-assigned dependency. Current owner/order admission must be verified by that supplied tx callback; context minting alone is not permanent authorization. |
| F4 checkout Identity fence | Fixed by inspection: startCheckoutInTransaction called within withCurrentScope owner fence, no nested transaction in this path. |
| F5 dispatcher mutable version | Fixed by inspection: loads persisted effect.expectedVersion and validates payload/amount before exact replay. |
| F6 NULL-lease refund strand | Fixed by inspection: pending_verification becomes scheduled retry and clears lease; known receipt verification avoids a new refund POST; legacy NULL-processing also reclaimable. Receipt confirmation completes matching outbox. |

Three native raw-Date parameter failures corrected by explicit ISO timestamp params/casts: consumer quote expiry, ledger cursor timestamp and nullable grant expiry. New native timestamp suite is present; root must execute against isolated TEST_DATABASE_URL. Native execution not claimed here.

## Outstanding concrete findings

1. **P1 — Basil transport requests non-expandable price field.** stripe-adapter.retrieveInvoice sends `?expand[]=lines.data.pricing.price_details.price`, while API version remains2025-06-30.basil. That field became expandable only2025-12-15.clover; official changelog https://docs.stripe.com/changelog/clover/2025-12-15/expandable-price-details-price states string→expandable. A real Basil request can400 before corrected parser. Remove expansion (only price ID is required), or explicitly review/retest whole API-version upgrade. Add transport assertion matching pinned version.

2. **P1/P2 — Financial lock order inversion.** Research settlement authorizeSettlement locks billing_operations FOR UPDATE before ledger then locks billing_accounts; reserve/replay locks account→operation. Concurrent reserve replay/settlement can deadlock. processScheduledGrant locks schedule→subscription→account, while grant service and invoice update take account→subscription. Preserve one order via immutable discovery then account lock and scoped row recheck; add native competing-session regression or bounded recognized-serialization retries. Root forwarded fix pending.

3. **Tests fail at newly required authority boundary.** Independent cheap unit/transport run on exactEC (shared Identity/test alias overlay only): purchase-payments.test.ts12tests has10 failures `Provisioning order authority is not configured`; Stripe adapter/provider two files8tests pass. Total **10 pass,10 fail**,3files. Unit fixture never supplied newly required purchaseOrderAuthority, so intended immutable binding/manual-capture/refund recovery branches no longer execute. Add explicit approved order fixture authority and negative missing/mismatched authority tests. Do not relax real fail-closed check or claim previous59pass forEC.

## New facade/Research mini-findings disposition

- Original-operation lookup facade now calls identity.resolveLookupContext (membership-only, no active funding), then operation lookup fence. Prior regression resolved by source.
- Research now checks persisted job idempotency key and canonical actor/workspace/job/provider/purpose hash, quote economics/accepted operation/account scope before settlement. Repeated resolver results alone are no longer treated as original intent proof.
- Research reconcile now actually captures/releases verified outcomes on supplied transaction before returning settled; unknown holds remain unknown. Prior unsafe status-only result resolved by source.
- Actual Research credit adapter uses reserveInTransaction and wraps legacy settlement API around callback work(tx), not a new database transaction; audit writes use that same tx. Production evidence remains mandatory resolver supplied by Intelligence, not fabricated. Exact AppTx is the underlying Drizzle transaction in PostgresPurchaseRepository.appTx; this is a type narrowing of the actual callback tx, not a fake db object. Do not replace real consumer verifier with test-proof fixtures.
- Server facade uses genuine current request actor or real service context, derives membership/owner versions from Identity rows under caller workspace lock; no synthetic versions. No nested transaction in facade methods. Real persisted consumer terminal proof callbacks remain explicit integration dependencies.
-9d09cd6 default media storage cap resolves Billing's current approved storage entitlement on suppliedtx; unavailable→null, disabled→0, finite approved cap→bigint. Quota <=held settlement bypasses fresh cap as required. Source review finds no new narrow blocker in that default.

## Scope/gate limits

Prior narrow quota/Publishing/consumer/runtime enforcement passes remain valid for reviewed functions, not blanket completion of all PRD services. Concrete Creative admission/job correlation, debt/dispute/reversal and renewable meter allocation, funding transfer/relink bridge workflows, subscription change boundary, referral creation/reversal and portal/invoice surfaces remain partial/disabled as documented. Consumer-owned authoritative Creative/Intelligence/Provisioning verifiers are legitimate external dependencies; Billing-owned financial writers/factories must still exist and be exercised against real lots/transactions (Research writer now supplied).

No new heavy tests were launched after root memory stop instruction. EC Research/facade/processor/new native timestamp suites need coordinated sequential verification; previous24559pass2skip is historical only. Cheap result above is exactEC and currently failing. No production/provider effects, native migration or browser acceptance performed by reviewer. Another stable immutable fix snapshot and meaningful regression evidence required before full gate decision.
