# Independent Billing composition recovery/adoption review

Reviewer routing: GPT-6.1 Sol, medium reasoning, read-only child assignment.
Pinned source: c8ed3b58359211029aebaffe31629667dc2258cb, MichaelF/slowlane-billing-composition.
Method: GitHub API source inspection only. Cloud execution remains unavailable. No tests or implementation edits were performed in this review.

## Recovery result

GitHub returned 422 No commit found for SHA for historical ba69a40 and 6fbd008. They cannot be byte-compared or cherry-picked from the remote. The composition pin is available; compare behavior and contracts instead of asserting historical commit adoption.

Root reports an earlier independent composition PASS, native ledger 2/2 and timestamp 3/3 at this pin. Those are root-provided scoped results, not tests rerun here. This review adds a narrow producer/recovery/adoption trace; it does not assert a full-program PASS.

## Findings

### C1 — P1: default Billing purchase-capture recovery lacks the actual supplier verifier

billing/infrastructure/effect-runtime.ts:27–41 creates default PurchasePaymentActions without supplierEvidence. createDefaultBillingEffects uses that instance at lines51–52. The reachable production chain is identity-runtime.ts:156–159,878–890, effect-dispatcher.ts:138, and purchase-payments.ts:1047. That action rejects missing supplier proof before capture recovery, so purchase_capture outbox work retries through outbox-runner.ts:90–104 without progressing.

Adoption action for the existing root-owned Luna writer: bind the real Provisioning verifyProvisioningDeliveryOnAppTx producer to this default Billing instance, passing the actual repository AppTx. Preserve current proof checks for new/uncertain capture, and the separately authorized exact-already-paid terminal reconciliation path. Do not fabricate a verifier or open another database connection.

### C2 — P2: atomic new-order API exists but actual Provisioning HTTP admission has not adopted it

provisioning/presentation/runtime.ts:134 still supplies unavailablePurchasePayment() to HTTP handlers. http-handlers.ts:192–197 intentionally rejects supportsAtomicAuthorization=false; its current createOrder flow at213–226 never invokes Billing atomic reservation. drizzle-provisioning-repository.ts:370–390 writes the Provisioning payment operation/outbox only.

This is fail-closed adoption debt, not an accidental claim of successful new purchases. Before enabling new orders, use the Billing atomic facade in the actual owner/order AppTx after order and operation insertion, with persisted-order authority; require order, Billing pending intent, and both relevant outboxes to roll back together. No provider request belongs inside this transaction.

## Verified distinctions

- Provisioning's existing-order capture producer is present: provisioning/presentation/runtime.ts:77–91 supplies verifyProvisioningDeliveryOnAppTx and runProvisioningJobs uses the configured port. Do not describe the verifier as globally absent.
- Missing purchaseOrderAuthority blocks creation of a missing Billing intent at purchase-payments.ts:537. Existing persisted intent replay returns at527–535, so an atomically admitted intent is not blocked on that new-order authority during checkout replay.
- consumer-runtime.ts:431–444 adapts reservePurchaseIntentOnAppTx(tx, principal, binding, orderAuthority) to the application input-object implementation at purchase-payments.ts:183. This establishes current source delegation, not equivalence to the unrecovered historical commits.
- Root retains exclusive implementation ownership through billing_composition_finish. No duplicate writer was launched.

## Owner OAuth contract amendment already assigned to root

The pinned owner proof currently requires auditId and outboxId. Root is amending this: real Identity audit UUID is mandatory; outbox receipt is optional when confirm/deny is a pure database capacity transition and no durable external work exists. Only require a real outbox receipt when follow-up work is actually queued, such as disconnect revocation. Do not fabricate an outbox row/ID to satisfy a receipt contract.

Publishing0012 is reserved for persisted owner operation/reservation/result/version. Billing allocation workspace text versus Publishing UUID is an unresolved physical type boundary: do not declare a strict composite foreign key without root's published compatible migration/type resolution.

## Review/adoption validation

1. Default Billing purchase_capture recovery invokes the real producer and can reconcile after process restart/unknown provider response.
2. Existing Provisioning lookup/cancel/refund/capture paths remain configured.
3. New-order admission stays disabled until actual owner AppTx atomic adoption and persisted-order authority are implemented.
4. The amended owner proof uses an actual audit UUID without demanding nonexistent follow-up work; worker lease/capability proof stays separate.
5. Root runs heavy/native/combined tests sequentially at the exact adopted pin; no skipped/killed run becomes a pass.

Overall narrow result: changes/adoption work required for C1/C2. No full-domain or whole-program acceptance claim.
