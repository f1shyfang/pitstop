# Billing independent code review checkpoint

Reviewer: GPT-6.1 Sol, medium reasoning. Snapshot: `33d249a9173032c253b324be62280e7c386d18f6`. Result: **CHANGES REQUESTED for reviewed core**. This is a checkpoint during active implementation, not a final scope gate. Remaining usage/referral/subscription workers were explicitly still in progress and are not represented as completed acceptance.

Reviewed PRD, technical specification, implementation plan, apps/web AGENTS, origin/MichaelF/slowlane-backend shared-contracts, migration, module application/infrastructure/presentation code, assigned UI and all snapshot billing tests. No worker implementation files modified. Immutable snapshot extracted outside repository for independent tests.

## Confirmed actionable findings

1. **P1 — Raw SQL timestamps are strings; money also needs explicit normalization.** `infrastructure/postgres-purchase-repository.ts:48` calls `row.updated_at.toISOString()` on raw execute results. An actual repository + PGlite + actions integration fails on first createCheckout with `TypeError: row.updated_at.toISOString is not a function`. Installed drizzle-orm postgres-js driver explicitly installs transparent parsers for timestamp OIDs as well, so this is relevant beyond PGlite. Raw timestamp Date annotations in credit-ledger quote expiry/expired release, entitlements paid-period expiry/toISOString, and subscription grant interval comparisons are likewise unsound. String <= Date becomes false and can accept expired state or return released expired units to available. Use explicit normalization or SQL comparisons. PGlite select * monetary columns are numeric; repository map returned amountMinor 100 instead of required '100', defeating exact string bindings. Normalize all serialized monetary fields at the boundary.

2. **P1 — Purchase cancellation/refund effects are not durably dispatched.** `postgres-purchase-repository.ts reserveEffect` inserts only billing_purchase_effects, with no financial provider outbox. Application code performs provider call after commit; exact request replay immediately returns current evidence. Crash after reservation and before call leaves pending refund capacity/effect indefinitely with no replay or runner that executes it. Persist outbox and implement handlers with stable provider effect keys and authoritative recovery.

3. **P1 — Confirmed refund reservations never clear.** reserveRefund increments pending_refund_minor, while save/setEffectState never reconcile or decrease it. After first refund is reflected in refunded_minor, capacity calculation subtracts it twice. Verified by actual repository/PGlite/actions integration after isolated scratch-copy timestamp/money normalization: paid100 → refund40 confirmed → refund remaining60 fails 'Refund exceeds remaining paid capacity'. Correlate authoritative provider refunds to effects and retire only confirmed reserved amounts exactly once; ambiguous amounts remain held.

4. **P1 — Incomplete provider money is fabricated as zero.** `stripe-purchase-provider.ts integerString` returns '0' for missing/malformed fields, including missing latest_charge.amount_refunded. Incomplete provider truth can erase known refunded counters or report zero paid, and missing charge is not distinguished from verified no refund. Reject incomplete/invalid authoritative responses into unknown/reconciliation, retain known counters, retrieve required charge/refund data, and validate immutable correlation/amount/currency.

5. **P1 — Grant key permits duplicate economic periods.** `subscriptions.ts` sourceKey includes subscriptionId+providerInvoiceId, so different invoice IDs for the same subscription/grantStart produce two lots. Required dedup is subscription+entitlement period/grant index, with invoice retained as provenance. Make semantic period unique and validate repeated economics.

6. **P2 — Checkout URL validation occurs after persistence and is bypassed on retry.** createPurchaseCheckout saves remote.url via saveCheckout before allowlist validation. A first invalid URL errors, but subsequent priorUrl path returns stored URL with no validation. Validate canonical URL before any save/return and revalidate stored URLs.

7. **P2 — Entitlements allow unknown caps/unapproved catalogs.** entitlements.ts considers rawCap undefined valid, yielding allowed/null cap for enabled capped capability, contrary fail-unavailable policy. Catalog query does not check approval/enabled fields; paid_period_start also absent, so future paid intervals can grant access. Require complete approved mapping, finite cap where applicable, and current paid interval.

8. **P2 — HTTP validation/error and body bounds gaps.** presentation/http.ts failure computes status500 for ZodError despite code INVALID_INPUT; shared foundation calls for VALIDATION_ERROR and consistent domain mapping. boundedJson reads entire body before checking actual size (untrusted/missing Content-Length bypasses memory bound). Reuse shared bounded reader/schema/route contracts or stream bound. Identity error classes are not mapped and may collapse auth failures to500 when runtime is integrated.

9. **P2 — Snapshot UI has enabled inert controls.** BillingSettings Choose plan, Manage billing, View invoices and Send feedback may be enabled when summary/offers are supplied, but have no event handler or runtime action prop. Current Settings passes no summary/request, so remains unavailable; production composition must not present enabled actions until handlers and owner authorization are connected. Current member/owner projection and load/error state tests absent.

## Test evidence and deficiencies

- Independently ran snapshot `./node_modules/.bin/vitest run src/modules/billing`: **3 files, 10 tests passed**. Parent/worker reported18 may include other suites; this snapshot contains10 billing tests.
- Added reviewer integration test only under scratch extracted snapshot; actual PostgresPurchaseRepository+actions test fails initially at timestamp map. Scratch-only normalization exposed numeric monetary mismatch, then confirmed partial-refund capacity bug. These edits are diagnostic, not proposed worker fixes.
- Purchase tests use expectedVersion2 after create changes1→2 and lookup changes2→3. The paid-cancel test reaches stale CAS rather than paid-state guard; capacity test reaches stale CAS rather than reserveRefund. Assert returned versions and provider/repository calls.
- PGlite low-cost test reuses an already accepted quote and fails before quote.units comparison. Use fresh quote to verify tampered cost.
- No snapshot tests exercise concrete purchase repository, outbox crash/expiry fencing, StripePurchasePaymentProvider malformed truth/refunds, authoritative webhook worker, grants semantic dedup, entitlement caps/intervals, HTTP validation or UI behavior. Multi-session PostgreSQL is known blocked here; root's TEST_DATABASE_URL suite remains necessary and no production fallback is acceptable.

## Material preliminary fixes already verified by inspection

SHA256 canonical hashing, scope/actor/quote replay checks, quote units check and entitlement hook, plan-first lots, valid source-key SQL, originating-account settlement authority port, processing lease reclaim, composite allocation/ledger FKs, purchase current-workspace checks, exact effect replay before stale CAS, canonical lookup CAS return and paid-after-cancel normalization were corrected since early snapshot.

## Final recheck still required

Recheck all confirmed fixes against stable final SHA and meaningful tests. Confirm real identity/composition bindings or explicit root integration dependency; creative transactional admission and trusted proof/reconciliation; persisted scope links/original provenance; usage/occupancy bridges and reversals; subscription checkout/reconciliation/grant handling; referral accounting/authorization; signed webhook route and processing; bounded authenticated financial runner; enabled UI actions. Interfaces/disabled boundaries alone do not satisfy requested durable implementations. No final PASS is issued by this checkpoint.
