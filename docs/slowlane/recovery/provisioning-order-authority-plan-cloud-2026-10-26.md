# Persisted purchase-order authority predecessor — proposed

GPT-6.1 Sol medium central planning inspected accepted436b4775b479fdfb26d7c7ba09ba64203ee8b122. Status: independent PLAN review/root ratification required. No implementation, tests or native grant.

## Boundary and exact scope

Default customer purchase admission remains unavailable. Full eight-file HTTP wiring is held: pending purchase_checkout_create outbox is executable financial work, and current createOrder lock graph would acquire Payment after Unit/Reservation if Billing reservation were appended. Initial capture send linearization/supplier/activation gates remain unratified. This predecessor adds a concrete read-only verifier, unbound in HTTP/runtime/default Billing composition.

Exactly three NEW files under apps/web/src/modules/provisioning/adapters/:
- purchase-order-authority.ts
- purchase-order-authority.test.ts
- purchase-order-authority.postgres.integration.test.ts

No existing production source, Billing/shared contracts, flags, schema, migration0013 or provider changes. Test fixtures may call actual existing Billing APIs only in explicitly isolated test transactions.

## Proposed verifier contract

Implement Billing existing PurchaseOrderAuthority. Read actual order and checkout operation using supplied genuine AppTx; no new transaction, writes, locks or provider I/O. Require exact workspace/order, persisted creator matching initiatorUserId, positive exact scalar amount/currency consistent with stored immutable quote snapshot. Bind checkout kind/namespace purchase-payment/workspace/order and operation ID equal both requested binding and stableOperationId("purchase-payment:"+orderId). Derive return values from actual rows, never echo submitted proof or accept verified flags. Inspect actual stored types/quote shape rather than invent fields/coercions. Missing/malformed/inconsistent proof fails closed with existing typed errors and no financial effect.

Caller must hold actual Billing Identity workspace owner fence on this same transaction before verification. No Order/Unit locks introduced. This verifier establishes immutable tuple/provenance only; initial-state eligibility/progressed-order replay, terminal lookup, capture/refund/supplier assignment are separate orchestration contracts. Keep default composition unbound.

## Existing sequence and blocked orchestration

Billing reservePurchaseIntentOnAppTx validates binding → real Identity scope/funding authorization → supplied verifier → Payment lookup by operation OR order → exact replay OR pending Payment + checkout outbox insertion. Identity rechecks authenticated actor/current workspace owner/membership/active funding ownership and account, with resolveScope(...,false), no bootstrap.

Provisioning currently Workspace → request → Offer FOR UPDATE → new Order → local Unit SKIP LOCKED → Reservation → checkout Operation → Provisioning outbox → Audit → request completion. Existing replay must not repair absent financial evidence or create work merely on retry. Full admission requires central graph/replay/dispatch/sendfence acceptance first.

## Required evidence

Pure/embedded actualverifier and actual createBillingConsumerRuntime().reservePurchaseIntentOnAppTx with real Identity/funding rows and explicitly implemented PGlite adapter/resultshape boundary. Inject only authenticated actor boundary; no affirmative authorization stub. Canonical unchanged fixture prerequisites explicitly pinned; if extra source/schema needed return to root.

Positive fresh order/checkout tuple + payment/outbox same transaction commit; injected failure after reservation rolls back all staged rows; exact binding replay no duplicatepayment/outbox. Changed initiator/operation/workspace/order/amount/currency/namespace fail. Missingmembership/nonowner/absent-stalefunding/changedauthenticatedactor fail. Malformedscalar/quotesnapshot/stableoperation mismatch failclosed. Default actualHTTP admission remains unavailable, zerowrites/outboundcalls. Reject every outboundcall.

Guarded native test source covers genuine transaction rollback/replay and competing same-key reservations using root-approved local-only URL, exact database/name/role/owner/OID/version/timeouts/owned schema cleanup. SOURCE ONLY now; later root grant required for any native execution. No inherited DATABASE_URL or production configuration.

Independent PLAN PASS → root exactthreefile ownership/new isolated Luna high branch → independent Sol exact-source review → root scheduled embedded/native/type gates → integration. No whole-domain or live-customer acceptance.
