# Billing final-candidate independent review

Reviewer: GPT-6.1 Sol, medium reasoning. Immutable source SHA: **245f5f7e894f1eb6bb31d29304750b9551385cdd**. Result: **CHANGES REQUESTED — full Billing gate not passed.** Parent publication is a draft, not acceptance. Prior narrow quota/Publishing/consumer/runtime passes remain scoped to the enforcement/factory code reviewed, with explicit consumer proof/composition dependencies.

Read reviewed PRD/spec/plan, shared Identity foundation contract, complete Billing modules/migration/routes/client and new default financial composition. No implementation files changed. Tests ran on an extracted immutable snapshot with shared Identity/test alias/server-only overlay copied only into scratch; those shared files are not part of this Billing commit.

## Blocking findings

### F1 — P1: Nonexistent Stripe Subscription.updated makes real reconciliation unavailable

`application/stripe-subscription-events.ts processPaidInvoice` and reconcileSubscription require a positive integer subscription.updated. Stripe Subscription has no documented updated field. Official API: https://docs.stripe.com/api/subscriptions/object . Real retrieval therefore fails revision-incomplete before invoice entitlement processing or cancellation/past-due reconciliation. Tests invent updated and conceal the failure.

Use the implemented per-resource lease plus fresh retrieval after lease acquisition and a local serialized observation/version; do not invent a resource revision. Release leases in finally, including failure/stale paths.

**Independent reproduction:** adapted only scratch test fixtures to official shape (remove updated, use Basil pricing). Positive paid invoice fails `BillingError: Stripe subscription revision is incomplete`; reviewer suite result **1 failed,1 passed**. The passing negative trial/partial assertion does not verify the intended branch because the missing revision/held lease rejects earlier.

### F2 — P1: Invoice line pricing parser does not match pinned Basil API

Processor matches `line.price.id`/`line.price`. Pinned2025-06-30.basil invoice line uses `pricing.type='price_details'`, `pricing.price_details.price`; top-level price/plan removed in2025-03-31.basil. Official versioned reference: https://docs.stripe.com/api/invoice-line-item/object?api-version=2025-06-30.basil . After F1 is fixed, real invoices cannot match approved price and will enter financial hold. Parse exact documented pinned schema, including line pagination/completeness and subscription-line correlation. Test official-format responses, not old line.price fixtures.

### F3 — P1: Default purchase authority verifies token issuance but not owner/order authority

`infrastructure/effect-runtime.ts createDefaultPurchasePaymentActions.authorize` checks context operation/workspace/principal only. Dispatcher creates context via withServiceWorkspaceMutation required member; `issuePurchaseServiceContext` accepts member role. No current billing administrator/owner check or persisted Provisioning operation/order approved amount/currency check exists. A genuine issued service capability establishes service identity, not owner payment permission or quote authority. Cached issued contexts also do not recheck owner removal/transfer at each new payment intent.

Implement concrete persisted origin/order authorization in the same admission transaction, with owner payment authority under Identity fence; fail unavailable if required Provisioning origin authority is absent. Current authorize port is outside purchase repository transaction, so simply adding a precheck without shared tx will preserve revocation race. Existing supplier delivery verifier absence appropriately keeps capture closed, but it does not justify weak authorization of checkout/cancel/refund.

### F4 — P1: Subscription checkout initiation does not retain Identity mutation fence

`identity-runtime.ts checkout` calls startCheckout directly after earlier resolveWorkspace fence returns. startCheckout opens a new tx. Its billingAuthorization.lockAuthorizedBillingScope only resolveScope SELECTs workspace/membership; it does not acquire the Identity workspace mutation lock. Ownership transfer/removal can race new financial intent creation. Reservations correctly use withCurrentScope+reserveInTransaction. Provide analogous startCheckoutInTransaction and call inside current Identity fence, or enforce exact shared lock/recheck in the transaction-scoped authorization port.

### F5 — P1: Purchase cancel/refund outbox retry changes immutable expected version

Purchase methods now correctly compare exact replay prior.expectedVersion to input.expectedVersion. `effect-dispatcher.ts` still passes current evidence.version for cancel/refund, rather than persisted loaded.effect.expectedVersion. A lookup advances evidence version, so effect retry after uncertainty becomes IDEMPOTENCY_CONFLICT forever. Capture uses original version correctly. Use immutable persisted request version for every effect and test provider timeout → payment lookup → worker retry without minting a new economic request.

### F6 — P1: Synchronous refund verification can permanently strand outbox processing with NULL lease

`postgres-purchase-repository.ts setEffectState` maps pending_verification to processing, preserving current lease fields. Direct refund calls execute synchronously before runner claim, so lease_token/until are NULL. Provider refund success followed by receipt/read failure leaves processing+NULL lease; claim selects processing only when lease_until<now, excluding NULL forever. Keep a pending/retry verification job with due time, or establish a real lease and recovery state. Test actual repository provider-success→lookup-failure→claim/reconcile; current tests confirm only immediate receipt success.

## Acceptance-scope blockers and material limits

- Concrete same-AppTx credit reserve exists, quote account/link are persisted/enforced, and HTTP quote/reserve now call real SQL. However Research createResearchUsageBillingPort remains factory only (no production composition with reserveInTransaction/real evidence), and tests reserve by inserting operation without lot hold. Add Billing-owned production factory/ledger adapter and fail-closed terminal resolver wiring rather than presenting mocked routing as complete integration.
- Creative authorizeReservedDispatch is still interface only; no operation/job/link correlation admission implementation. Missing Creative authoritative terminal verifier is a legitimate external dependency; missing Billing-owned admission/accounting factory is not solved by that dependency.
- Media quota and Publishing concrete transactional factory enforcement passed narrow review; actual consumer persisted operation/provider/livelease/audit verifier remains consumer-owned and explicitly absent. No fabricated proof is acceptable.
- Renewable fuel/multi-meter allocation, debt/refund-credit reversals and disputed settlement, explicit account link/transfer/relink bridges, next-boundary subscription plan change, billing portal/invoices and referral code/reversal/recovery services remain missing from accepted PRD/spec implementation scope. Evidence document calls them outside implemented slice; that accurately describes partial completion, not full gate PASS. Commercial approvals/provider credentials can block enablement/live verification but do not implement those modules.
- Subscription semantic grants now use local UUID and durable monthly due schedules, preserving paid invoice interval; no upfront future grants. However bad-policy/duplicate hold behavior, real invoice line pagination and effective cancellation/refund allocation require genuine branch tests. Status-only reconcile now preserves paid interval and does not activate trial; these e53 findings improved.
- Purchase immutable effect age/proof/version/fingerprint and same AppTx supplier verifier interface corrected. Unknown-expiry authorization cancellation now targets requires_capture PI. R1 unauthorized lookup fixed; scoped owner-only financial read projections fixed.
- Default financial dispatcher exists, but business result updates lack outbox lease-token fencing. External/provider idempotency and resource lease must supplement outbox completion CAS; native stale-worker/uncertainty tests remain limited.
- Checkout still rejects same-target new client keys instead of spec alias reuse and does not persist immutable provider price snapshot; catalog enablement/effective approval and config price drift require final policy handling.
- Client shared requests/feedback now connected. Checkout retains one ref key for every offer/workspace until remount, so choosing another offer after error can conflict with previous key; reset/bind key by immutable target/scope or explicitly hold UI on original pending intent. UI permission/provider/pending failures collapse to generic text; no browser journeys verified. Fuel/storage/history/referral/portal surfaces remain partly unavailable.

## Independent verification

Requested full command in extracted apps/web:

`./node_modules/.bin/vitest run src/modules/billing --pool=threads --maxWorkers=1`

Full one-process invocation terminated137 before aggregate results. To avoid memory contention, ran all baseline Billing files in sequential scoped processes with identical pool/max-worker flags:

| Baseline scope | Result |
|---|---:|
| Purchase, Stripe adapter/provider, referral/calendar unit group |25 pass|
| Subscription processor PGlite |2 pass|
| Consumer contracts PGlite |8 pass|
| Credit ledger PGlite |6 pass|
| Identity runtime PGlite |5 pass|
| Media quota PGlite |8 pass|
| Publishing capacity PGlite |3 pass|
| Stripe webhook PGlite |2 pass|
| Native ledger/media quota suites without TEST_DATABASE_URL |2 skipped|

**Independent baseline total59 passed,2 skipped**, all same immutable Billing source + shared test overlay. This matches worker baseline count, but is sequential-process evidence, not a successful reviewer full one-process run.

Additional reviewer official-format Stripe fixture: **1 failed,1 passed**; positive paid path fails F1. Scratch diagnostic source at `review-notes/final245/apps/web/src/modules/billing/application/reviewer-real-stripe.test.ts`. It modifies fixture only, not implementation. Earlier first attempt was137; subsequent isolated run completed with stated failure.

Tests currently omit default production purchase origin/owner authority, checkout revocation race, dispatcher version replay and NULL-lease refund verification recovery. Trial/partial processor test may pass on retained resource lease rather than reaching intended branches. Shared Identity overlay/tests use some reduced mocked schemas/fences; actual root integration must verify shared sources and migration. Native isolated ledger/quota results reported by root are separate narrow evidence, not proof of payment/provider races.

No live Stripe credentials, paid effects, production migrations or deployment performed. Typecheck/build/browser acceptance not independently claimed by this reviewer; worker reports only shared legacy User.email mismatch for whole-package TypeScript.

Fresh immutable re-review required after fixes. Full Billing gate remains CHANGES REQUESTED.
