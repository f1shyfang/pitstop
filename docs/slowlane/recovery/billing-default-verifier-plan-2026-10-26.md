# Billing default supplier verifier plan — C1a

Date: 2026-10-26. Author: continuation planning coordinator, GPT-6.1 Sol / medium. **Proposed bounded plan; this document grants no implementation, native execution, integration or acceptance authority.** The new master remains sole integration owner. Root reports a separate independent C1a plan PASS and a separate Luna high assignment; those authorizations do not originate in this document. Fresh independent Sol medium review of exact source/tests remains necessary before admission.

## Base and evidence boundary

Plan inspected exact master `49c28b535e14049ac63bc78f8ab96661f5a6be15` in `/workspace/slowlane-cloud-master`. Application source, canonical SQL and default Drizzle configuration match reviewed application source `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`. This author performed source/document inspection only, with no tests, dependency installation, credentials, provider, network or database operations.

Historical transfer evidence is 542 tests passed / 76 skipped, typecheck/build PASS and scoped native/UI evidence. Fresh root-relayed results are **539 passed / 3 timeout failures / 76 skipped** in the full baseline run, followed by **4 passed** in the focused rerun; Identity native **12 passed** and Billing summary native **7 passed**. These are root execution reports, not this author's results. The focused rerun does not convert the full run into a combined PASS. No all-domain acceptance follows.

Root has established a separate PostgreSQL18 master container on loopback port55432 for future explicitly scheduled native tests; the original stopped PostgreSQL17 instance is preserved. Container availability is not permission to execute this plan's native tests. Root owns target provisioning, guards and scheduling.

## Problem and intended behavior

`createDefaultPurchasePaymentActions` in `apps/web/src/modules/billing/infrastructure/effect-runtime.ts` constructs the real PostgreSQL repository and optional Stripe provider but omits `supplierEvidence`. Consequently default capture rejects with missing supplier-verifier configuration. Provisioning's configured runner already supplies `verifyProvisioningDeliveryOnAppTx` from `modules/provisioning/adapters/billing-purchase-payment.ts`.

Bind that existing authoritative verifier into the default factory. Direct default capture and the default Billing effects runner should then consume actual Provisioning proof on Billing's transaction. This slice repairs composition; it does not complete atomic customer order admission or general terminal recovery.

## Ownership and exact write allowlist

Root reports the assigned C1a author owns `/workspace/slowlane-billing-capture-binding`; no native execution is granted until root schedules it. Use GPT-6 Luna / high for implementation and a fresh independent GPT-6.1 Sol / medium reviewer. No substitution.

Only these source/test files are in the implementation allowlist:

1. `apps/web/src/modules/billing/infrastructure/effect-runtime.ts`.
2. `apps/web/src/modules/billing/infrastructure/effect-runtime.postgres.integration.test.ts` — new.

The production delta is a server-only import of `verifyProvisioningDeliveryOnAppTx`, a `supplierEvidence.verifyDeliveredOrder` binding forwarding the exact supplied transaction and evidence unchanged, and correction of the nearby stale unbound-capture comments. Preserve factory signatures and unrelated behavior.

No application, dispatcher, repository, Provisioning runtime, customer HTTP admission, schema, migration, shared contract or environment-key change belongs in C1a. New master alone integrates reviewed exact commits. Do not overlap other domain owners.

## Existing transaction and dependency contract

`captureVerifiedPurchase` already calls `supplierEvidence.verifyDeliveredOrder(tx.appTx, input)` inside the locked payment transaction. `createPostgresPurchasePaymentRepository` exposes its actual Drizzle transaction as `appTx`. `createDefaultBillingEffects` consumes `createDefaultPurchasePaymentActions`, so one binding covers both default paths.

A direct import has no identified eager runtime cycle. The Provisioning adapter's purchase-actions and ServiceContext dependencies are type-only; its Billing runtime dependency is `purchase-service-context.ts`, which depends on Identity service/contracts and does not import `effect-runtime`. Its other runtime dependencies are server-only service helpers, validation/model and schema. Importing the verifier performs no database/provider operation. Source review must reconfirm this graph at the exact implementation pin. Extracting a new verifier module or contract is unnecessary for this bounded repair.

## Security and provenance invariants

- Preserve genuine issued purchase contexts, Identity service purpose and current-owner authorization. Never fabricate Actor, service context or AppTx.
- Load operation/workspace/order/initiator identity from persisted payment/effect records. Outbox JSON cannot authorize an origin or new economics.
- Preserve immutable full amount/currency/provider authorization matching.
- Use the real verifier's processed authenticated supplier event, confirmed supplier operation, source-version ordering, delivered unit/quote provenance, fulfillment/recovery and payment-state checks.
- Verify supplier proof on the exact Billing AppTx and atomically persist admitted proof ID/revision/hash and capture effect/outbox. No nested proof transaction or unsafe facade.
- Keep external Stripe calls outside database locks. Preserve stable effect-derived idempotency keys, lookup-before-retry behavior and conservative unknown outcomes.
- Missing Stripe configuration must continue to disable capture and return no default effects runner. Verifier composition does not enable customer order creation.
- Do not expose payment secrets, raw supplier credentials or delivery material in errors/logs. No real credentials, provider effects or live charges are needed for verification.

## Native test design

Use real canonical0000–0012 schema, actual PostgreSQL repository, actual verifier, purchase actions/default factories, genuine service-context issuance and actual Identity authorization. Mock only external Stripe HTTP transport using synthetic TEST-shaped settings and reject every unexpected URL. No internal auth/repository/verifier/settlement mock.

Root must approve a new local-only target, proposed `slowlane_test_capture_20261026`, with uniquely owned schema, exact loopback/name guards, explicit connection variables, bounded statement/lock timeouts and owned cleanup. Do not use the Billing summary database. Direct canonical replay creates a test fixture; it does not establish registered migration acceptance. Seed workspace and owner membership together to satisfy deferred canonical constraints; use correct native JSONB serialization.

Required cases:

1. **Default-factory regression:** actual persisted fulfilled order, supplier evidence and full authorization reach paid/confirmed through `createDefaultPurchasePaymentActions(db)`. Before the repair, the case must fail on missing-verifier configuration. Assert persisted exact proof ID/revision/hash and amount.
2. **Default runner after restart:** controlled Stripe uncertainty creates a real unknown capture effect; reconstruct default runner and reconcile persisted work while owner proof remains unchanged. Exact already-paid provider state confirms without another capture POST.
3. **Valid authorization retry:** matching original proof and current full authorization require lookup before retry capture; preserve the original provider idempotency key.
4. **Proof negatives:** wrong event/workspace/order/initiator, superseded/unauthenticated evidence, authorization/quote mismatch and changed proof revision/hash cannot produce unauthorized capture/effect/payment transitions.
5. **Actual AppTx and lock composition:** an independent holder locks supplier evidence; capture waits while the Billing transaction is active and performs no provider request. Use bounded barriers/lock observations. After release it progresses. At the external transport boundary another connection can acquire relevant payment/proof locks, proving I/O is outside those locks.
6. **Atomic failure:** a test-owned persistence failure leaves no partial capture-effect/outbox commit and performs zero provider requests.
7. **Configuration/authority:** missing Stripe configuration, unissued context, disabled service scope and foreign persisted identity remain fail-closed. Default runner retains current authorization behavior.
8. **Completed replay:** exact paid replay produces no further capture POST.

Native execution is root-only in the exclusive heavy-test window. Proposed focused command from repository root after dependency and target validation:

```sh
pnpm --filter @repo/web exec vitest run src/modules/billing/infrastructure/effect-runtime.postgres.integration.test.ts --maxWorkers=1 --fileParallelism=false
```

Run relevant existing purchase-payment/provider regression suites and scoped formatting after implementation. Root schedules typecheck, combined suite/build and integration checks. Record actual commands, exact source/dependency pins and executed/pass/fail/skip counts; authored tests are not executed evidence.

## Explicit C1b limitation

Capture retry currently runs the Provisioning verifier before provider lookup. That verifier requires recovery `clear`, unexpired local authorization and a proof revision derived from mutable order version. Provisioning `recordPaymentCapture(unknown)` calls `markOperationUnknown`, changes recovery to `confirmation_pending` and increments order version. Default effect context issuance also requires current owner membership.

Therefore C1a cannot claim cross-runner unknown recovery, expired-authorization reconciliation, changed-order proof recovery or revoked-initiator terminal settlement. Its recovery proof is limited to original owner proof remaining valid and unchanged. See `billing-capture-terminal-plan-2026-10-26.md` for the separate proposed amendment.

Admission wording after exact-source review and scoped tests: **Default supplier verifier binding repaired; scoped default-factory/native capture evidence passed. Atomic order admission and broader terminal recovery remain open.** No default-factory change is accepted merely because this plan or author report exists.
