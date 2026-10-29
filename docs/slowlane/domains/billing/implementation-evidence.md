# Billing implementation evidence

Snapshot basis: local billing implementation after `e53c610` plus purchase recovery, subscription reconciliation, consumer quote/reserve and Publishing capacity updates. This records implementation evidence and remaining acceptance gates; it is not a production-readiness claim.

## Verification

- `pnpm exec vitest run src/modules/billing --pool=threads --maxWorkers=1` from `apps/web`: **12 files passed, 2 skipped; 59 tests passed, 2 skipped**.
- Focused recovery command `pnpm exec vitest run src/modules/billing/application/purchase-payments.test.ts src/modules/billing/infrastructure/stripe-purchase-provider.test.ts --pool=threads --maxWorkers=1`: **2 files passed; 16 tests passed**.
- Focused SQL/provider processor runs: `credit-ledger.pglite.test.ts` **6 passed**; `stripe-subscription-events.pglite.test.ts` **2 passed**; `identity-runtime.test.ts` **5 passed**; `consumer-contracts.pglite.test.ts` **8 passed**. Each PGlite suite was run in a separate process to stay within memory limits.
- A combined five-file PGlite invocation was terminated with SIGKILL; the subsequent full Billing command above completed successfully.
- A later repeat of the full Billing command after formatting was also terminated with SIGKILL before Vitest reported file results. The recorded 12-file pass is from the completed full run immediately before formatting; the formatter changed layout only.
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: Billing files type-check. The whole web package remains blocked by the shared Identity source mismatch in `src/modules/users/infrastructure/drizzle-user-repository.ts:8`: nullable `email` does not satisfy the legacy `User.email: string` contract.
- Root's isolated PostgreSQL 18.6 run of migration `0010` plus `credit-ledger.postgres.integration.test.ts` and `media-quota.postgres.integration.test.ts`: **2 tests passed** across independent sessions for insufficient-credit serialization, cross-workspace replay, quota contention and held-reservation settlement. No other native provider or webhook race was verified.
- Native purchase, subscription, and additional media-quota PostgreSQL integration cases require explicit `TEST_DATABASE_URL`; local PGlite runs are not evidence of multi-session PostgreSQL locking.
- No live Stripe credentials or paid provider effects were used.

## Revised review dispositions

| Finding | Disposition |
|---|---|
| R1 unauthorized purchase lookup | Fixed: validate the issued service context before evidence reads; only provider retrieval errors enter uncertainty recovery. Wrong scope/capability tests assert rejection. |
| R2 cross-workspace occupancy reconciliation | Fixed: verified allocation evidence must match immutable workspace/account scope before mutation; regression test covers a foreign allocation. |
| R3 held bytes stranded after measured growth | Fixed: settlement releases the full held reservation and accounts measured bytes; PGlite covers 10 reserved/15 measured. |
| R4 missing durable effect recovery | Partially fixed: concrete dispatcher branches cover subscription checkout, Stripe invoice processing, purchase checkout/cancel/refund and capture; bounded authenticated internal runner and lease-based outbox are wired. Purchase effects remain unavailable in default composition until trusted Provisioning origin/service-context and supplier-verifier adapters are bound. |
| R5 refund capacity not correlated to provider result | Fixed for implemented refund flow: receipt IDs are correlated to persisted effect IDs and pending capacity is released per confirmed receipt; monotonic paid/refunded counters are retained. |
| R6 referral window blocks renewals | Fixed: attribution qualification applies to first paid service only; later invoice lines use the persisted first-paid service interval. |
| R7 referral totals mix currencies/unqualified customers | Fixed in projection: totals are grouped by currency, qualified customers are distinct, and unavailable referral authority is not represented as zero-valued accounting. |
| R8 provider idempotency retention | Mitigated: Stripe calls have bounded timeout; aged ambiguous checkout creates are quarantined before Stripe's idempotency retention window. Metadata-based recovery for lost remote IDs is still absent. |
| R9 subscription intent/catalog replay | Improved: exact immutable key replay occurs before current-catalog validation; unresolved aliases are rejected. An approved plan-change/effective-boundary workflow and immutable provider price snapshot remain unimplemented. |
| R10 future paid interval/effective catalog | Fixed in entitlement and summary reads: current interval, approved catalog, and enabled time are checked. |
| R11 bounded HTTP/error contract | Fixed for Billing routes: bounded streamed JSON, strict schemas/UUIDs/integer limits, and shared Identity error mapping are applied. |
| R12 runner/network lease bounds | Partially fixed: Stripe HTTP timeout is 8 seconds and runner batch is bounded at 25. No heartbeat or overall runner time budget exists; lease-expiry fencing and multi-session runner races need more native tests. |
| R13 unbound UI and inert feedback | Fixed for owned UI paths: workspace-scoped shared API hooks feed sidebar/settings; feedback persists in the same audited workspace transaction. Portal/invoice actions remain disabled without provider binding; UI journeys were not browser-tested. |

## Review follow-up dispositions

| Finding | Disposition |
|---|---|
| Internal subscription row ID passed to monthly grant | Fixed: invoice processing uses the UUID returned by `INSERT ... RETURNING id`; PGlite exercises the real processor and grant repository. |
| Annual grants issued ahead of time | Fixed: persist a monthly grant schedule and make only due schedule rows eligible for the outbox worker. |
| Trial/partial or unrelated invoice granting a full period | Fixed: only active subscriptions and paid invoices with exact approved price, amount, currency, and line period can schedule grants; bad bindings commit financial hold before returning a retryable review result. |
| Stale subscription event overwrote current state | Fixed in the current processor: serialize per Stripe subscription, refetch provider state after the lease, use a local row revision under the serialized lock (Stripe Subscription has no `updated` field), and preserve the existing paid interval on status-only reconciliation. |
| Refund idempotency age reset by refreshed payment observation | Fixed: age checks use immutable purchase-effect creation time; aged ambiguous effects are quarantined. |
| Capture replay omitted proof revision/fingerprint | Fixed for unconfirmed effects: persist and compare supplier evidence ID, revision, request version, initiator, and SHA-256 proof fingerprint; revalidate proof before uncertain retry. Provisioning verifier binding remains required. |
| Expired/unknown capture window prevented cancellation | Fixed: cancellation targets a Stripe PaymentIntent in `requires_capture` regardless of whether the card authorization window is still current; paid intents remain refund-only. |

## Provisioning manual authorization extension

The purchase protocol now requests Stripe manual capture, records `authorizedMinor` and `authorizationExpiresAt`, and recognizes only a current full-amount/current-currency authorization. `captureVerifiedPurchase(context, { operationId, expectedVersion, requestId, supplierEvidenceId })` requires an issued service context and a trusted `verifyDeliveredOrder(tx, …)` result bound to operation/workspace/order/evidence ID before reserving the durable capture effect. It marks payment paid only after authoritative full-amount `succeeded` evidence. Provider capture is preflighted against current PaymentIntent state, so a remote success followed by a lost response/local commit failure is retried by retrieval without sending another capture. Unit and PGlite repository tests cover capture and refund behavior.

The default runtime composes the real purchase repository/provider and derives the service context from the immutable persisted initiator through Identity's current workspace/member service fence. Checkout, lookup, cancel, and refund effects are connected when Stripe settings are valid. Capture remains fail-closed until Provisioning supplies its current delivered-order verifier. The four public purchase operations are `reservePurchase`, `lookupPurchasePayment`, `captureVerifiedPurchase`, `cancelPurchasePayment`, and `refundPurchasePayment` (the compatibility checkout alias `createPurchaseCheckout` is retained).

Provisioning must provide `supplierEvidence.verifyDeliveredOrder(tx: AppTx, input: { operationId: string; workspaceId: string; orderId: string; initiatorUserId: string; supplierEvidenceId: string }): Promise<{ verified: true; operationId: string; workspaceId: string; orderId: string; supplierEvidenceId: string; revision: number; deliveredAt: string }>`. The implementation must load the supplier order/evidence inside that supplied transaction, enforce current delivered state and immutable workspace/order ownership, and reject stale revisions; Billing persists the returned proof fingerprint with the capture request. The Billing default intentionally has no substitute verifier. New purchase creation also requires `purchaseOrderAuthority.verifyPersistedOrder(tx, binding)` against the persisted Provisioning order; until that producer is bound, the default fails closed before creating a payment or calling Stripe.

## Scope still requiring implementation or integration

- Publishing capacity now has a transaction-aware feature/cap reservation adapter and PGlite tests; native multi-session verification remains pending.
- Creative's transaction-aware admission/credit-reservation adapter and generation job correlation still require the consumer-owned job repository's authoritative terminal proof verifier. The current Billing ledger can issue approved fixed-output quotes and reserve credits in the caller's AppTx, but does not fabricate Creative settlement evidence.
- Research quote/reservation plumbing and the credit-lot hold/capture/release adapter use the caller's supplied transaction. Production terminal settlement still requires Intelligence to bind `resolveResearchBillingEvidence(tx, { reservationId, usageReference?, intent }, capability)` returning a persisted-job proof with operation/workspace/initiator/provider request/job/evidence IDs, billable/zero-capture/not-dispatched/unknown outcome, lease/fence, and provider/purpose loaded from the job. The service-specific facade entry is `researchForService(ServiceWorkspaceContext)` and pins the genuine context per job request. Analytics entitlement resolves current paid-plan policy/version; there is no consent or generation-credit shortcut.
- Fuel/renewable meter allocation, debt/reversal policy, link-transfer/relink bridges, subscription upgrade/downgrade boundary handling, billing portal/invoice retrieval, and referral code creation/reversal/payout authority remain outside this implemented slice.
- Native PostgreSQL races for media quota, refund/capture, webhook replay, revocation and provider outbox leases remain unverified.

## Post-checkpoint follow-up

- Fixed subscription provider normalization to Stripe API version `2025-06-30.basil` (`pricing.price_details.price`); removed reliance on a nonexistent `subscription.updated`; serialized processing now releases its lease in `finally`, including partial/trial/error paths.
- Fixed effect replay to use the originally persisted expected version and compare it to the immutable effect payload. Pending refund verification returns to a reclaimable retry state with no blind second refund dispatch; NULL/expired processing leases are reclaimable for reconciliation.
- Subscription checkout now runs through `withCurrentScope(..., "owner")` and `startCheckoutInTransaction(tx, ...)`, so Identity authorization and intent/outbox writes share the supplied AppTx.
- Added `createServiceResearchBillingAdapter` and `researchForService` to bind a genuine service context explicitly; the adapter writes the real credit reservation and settlement through the caller's transaction and requires the Intelligence proof resolver described above.
- Media quota's production facade now defaults to `resolveStorageCapForAuthorizedScope`, which reuses the shared Billing entitlement projection against the caller's transaction and current approved catalog; injected cap resolvers are optional for tests only.
- Removed the Basil invoice `price_details.price` expand request; that field is a plain price ID under the pinned API version. The adapter returns the line's `pricing.price_details.price` ID without an unsupported expand.
- Reordered Research settlement locks to account then operation, validating the immutable operation/quote binding after the operation lock. Scheduled grant lookup no longer locks the schedule ahead of the account/subscription; the grant service serializes account then subscription, and the schedule is updated afterward idempotently.
- Cheap provider/unit command `pnpm exec vitest run src/modules/billing/application/purchase-payments.test.ts src/modules/billing/infrastructure/stripe-adapter.test.ts src/modules/billing/infrastructure/stripe-purchase-provider.test.ts --pool=threads --maxWorkers=1`: **3 files passed, 22 tests passed**, including fail-closed missing purchase-order authority and Basil invoice request shape.
- Normalized raw SQL timestamp parameters to explicit ISO strings with `timestamptz` casts for quote expiry, ledger pagination cursors, and scheduled credit-lot expiry. These need native PostgreSQL verification because PGlite accepts some Date encodings rejected by the production driver.
- Re-ran `pnpm exec tsc --noEmit` in `apps/web`: only the known shared nullable-email mismatch remains (`src/modules/users/infrastructure/drizzle-user-repository.ts:8`). The focused Research PGlite command was attempted twice after a reported test-fixture shape fix, but both attempts were terminated by SIGKILL before Vitest produced test output; no passing result is claimed for this new test yet.
