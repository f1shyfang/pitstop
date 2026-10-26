# Billing cloud recovery and adoption handoff

Coordinator: GPT-6.1 Sol. Recovery check: 2026-10-26 Australia/Sydney.
Status: coordination/recovery only; no implementation edits or tests in this recovery turn.

## Verified access and ownership

No cloud_environment.environment_status or task-actor usage tool is exposed in this chat. One harmless checkout read failed with: "No usable execution environment is available. Wait for an environment to become available before using this tool." No environment values, credentials, proxy settings, or TLS settings were read or changed.

GitHub API is available. The verified Billing branch head before this documentation addition is f1e28d47fed1004f07802ab2bd7734763737cd63. GitHub returned 422 "No commit found for SHA" for ba69a40 and 6fbd008. These are historical reported local commits, not remotely recovered artifacts. The composition branch MichaelF/slowlane-billing-composition returned 404; its reported local commit 38d72db returned 422. Therefore this handoff does not claim inspection of the composition implementation.

Root's local Luna billing_composition_finish exclusively owns facade/generation/purchase/capacity implementation on that branch, with a lock-order correction in progress. Do not start another implementation writer or overwrite its work. Intelligence and Planning are active elsewhere; do not clone/restart their workers. Root's separately owned test/schema corrections (a88 and reviewed successors when relayed) must be adopted, not independently recreated.

## Recovery candidates, not adoption instructions

- ba69a40 was reported to add reservePurchaseIntentOnAppTx(tx: AppTx, context: IdentityWorkspaceContext, binding: PurchaseBinding): Promise<PurchaseEvidence>, in modules/billing/infrastructure/effect-runtime.ts, plus transactionOnAppTx. It reportedly verifies current owner/membership and persisted Provisioning order/payment-operation binding, then writes pending cash intent/outbox in the caller transaction with no provider request.
- 6fbd008 was reported to bind Provisioning's verifyProvisioningDeliveryOnAppTx to the Billing purchase-capture retry runner using the actual repository AppTx.
- Interrupted generation adapter and owner-flow Publishing capacity work have no verified recoverable file/commit in this chat. Do not label them completed or reviewed.

If root can recover local objects, compare each patch against the composition branch before adoption. Do not blindly cherry-pick: these paths are now owned by the active composition writer and may already be superseded.

## Independent review packet for the forthcoming published composition pin

Launch a read-only GPT-6.1 Sol medium reviewer after root publishes a stable exact SHA. Implementation/fixes remain GPT-6 Luna high. Record pin, files inspected, findings, dispositions, and test provenance.

1. Atomic cash intent: genuine current-owner Identity context, same supplied AppTx, immutable workspace/order/operation/amount/currency/initiator binding, no nested client/transaction, no provider I/O, one pending intent and outbox, rollback together. Pending is never authorization. Exact replay validates immutable intent without requiring obsolete initial order eligibility.
2. Capture and recovery: real Provisioning delivery verifier receives actual typed AppTx; manual authorization amount/expiry comes from provider; persisted supplier proof is checked before new/uncertain capture. Exact already-paid effect can reconcile without another charge. Cancel/refund replay uses original effect version. Unknown effects remain recoverable with a lease/schedule. New commands require current authority; narrow submitted-operation completion after revocation must not grant new dispatch/spend.
3. Generation: actual purpose-specific quote/reserve/capture/release/lookup facade, not Research routing or string authority. Preserve Creative operation/quote/reservation/idempotency-key mapping and the caller's real AppTx. Require persisted Creative terminal proof and a genuine capability/live fence for submitted completion; do not cast an unsafe-only transaction into a Drizzle executor.
4. Publishing: distinct current-owner interactive OAuth attach/deny/disconnect methods with persisted operation/version CAS, real provider/local transition authority, capacity/audit/outbox in the same AppTx. Keep separate stronger worker capability/live-lease reconciliation. No fabricated worker proof for interactive requests.
5. Consumer scoping: analytics-only and media-only clients need no unrelated dummy verifier. Billing owns entitlement/price/capacity policy. Missing purpose-specific proof fails closed only for that invoked terminal path. Historical operation lookup must not accidentally require the latest active funding link.
6. Persistence: global account/operation lock order, quote account/link binding, integer money/credits, separate cash and generation credits, no native raw Date/array/JSON serialization regressions. Check pinned Stripe Basil response/request shapes and due-only monthly grants.
7. Adoption: preserve root-owned test/schema fixes and assigned UI regions. Verify scoped patches are actually applied; patches alone are not UI completion.

## Verification still required

No new test result is claimed by this recovery. Earlier root-reported passes are scoped to their exact pins and do not establish the unpublished composition candidate. Root runs heavy/native/PGlite suites sequentially locally. Use cheap unit/transport checks and source review in cloud if available; never count killed/skipped runs as passes or kill another domain's processes.

Re-read the current root program and runtime contracts at adoption. The fetched program blob in this recovery is 0c418c850e219abc597ac2ce2e2d6adc95f8c101; shared-contracts blob ff2cc60f2e8804dfbfe4176b24d7378e3dae0a34 describes the integration target and is not proof that the unpublished runtime satisfies it.
