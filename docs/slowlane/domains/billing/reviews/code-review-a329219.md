# Billing corrective source gate

Reviewer GPT-6.1 Sol medium. Exact reviewed source **a329219ec2e4dc842c08020fb3551bea3cd90e5b**. Follow-up9d09cd6 default storage-cap binding is included in its ancestry and reviewed by diff.

**SOURCE GATE: PASS for the implemented Billing slice and previously identified corrective findings.** No unresolved P1 source defect remains from245/ec review in the corrected paths inspected. This is **not full PRD completion, native concurrency acceptance, consumer producer integration or UI/browser acceptance**. Those separate gates remain open below. No production enablement is authorized by this review.

## Corrective findings closed

- Real Stripe Subscription.updated dependency removed; serialized local observations use a per-resource lease with post-lease fresh retrieval and finally release.
- Basil invoice pricing uses pricing.price_details.price; unsupported price expansion removed from retrieveInvoice. A transport contract test checks plain invoice retrieval and pinned version.
- Purchase owner-issued context and persisted order authority required. New purchase creation verifies exact order binding on actual underlying repository AppTx; missing producer authority fails unavailable before insert/provider call. Supplier capture verifier also receives that same actual callback tx. rawTx as AppTx is a narrowing of real Drizzle callback transaction, not a substitute object/db; unit fixtures remain fixtures.
- Checkout starts on supplied transaction inside current Identity owner mutation fence.
- Purchase effect retries use immutable persisted expectedVersion/amount; pending refund verification uses scheduled retry and clears leases; known refund receipts confirm matching source and outbox. No NULL-lease processing strand in new paths.
- Raw native timestamp parameters converted to ISO strings/timestamptz casts for quote expiry, ledger cursor and nullable grant expiry. Native regression suite present; execution still required.
- Research context/facade uses genuine current Identity/service principal with derived row versions and same caller transaction. Original operation lookup uses membership-only resolver independent active funding.
- Research real reserve writer calls reserveInTransaction against lots. Settlement compares persisted job key/canonical provider-purpose intent/quote economics, re-resolves trusted proof, and writes ledger/audit on same tx. Reconcile performs actual capture/release before settled result; unknown holds remain unknown.
- Research lock order now discovers immutable account without locking operation, locks account, then locks/rechecks operation+quote scope. Scheduled grant discovery no longer holds schedule/subscription locks before account-ordered grant service; grant service rechecks financial hold/current paid service under locks. Previous inversions resolved by inspection; native competing-session validation remains required.
- Media quota uses shared storage occupancy, <=held settlement survives lost cap, terminal deleted tombstone blocks recreation, genuine Creative terminal capability/proof/audit enforcement retained. Default quota entitlement resolves approved current Billing storage policy on suppliedtx.
- Publishing capacity uses shared social_connections count, overcap deny, canonical UUID keys, genuine Publishing terminal capability and exact verifier result. No generation credit charge.
- Quote input schema is bounded, exact and rejects reserved/inherited property keys, requires approved feature/fixed-output policy and immutable account/link binding; live reserve enforces those fields.

## Independent cheap verification at exact source

Extracted a329219 into scratch with shared Identity/test aliases/server-only overlay (shared files outside Billing commit). Ran:

`./node_modules/.bin/vitest run src/modules/billing/application/purchase-payments.test.ts src/modules/billing/infrastructure/stripe-purchase-provider.test.ts src/modules/billing/infrastructure/stripe-adapter.test.ts --pool=threads --maxWorkers=1`

**3 files passed,22 tests passed.** This closes exactEC unit fixture failures: explicit approved-order fixture verifier and missing-authority negative test now execute intended service paths. These are deterministic fixture/transport tests, not real provider effects.

No new PGlite/full/native suite launched due root's explicit shared-memory coordination (8GB near limit). Earlier245 independent59pass2skip is historical evidence only and is **not carried forward as current candidate pass**. New Research/facade/processor and native timestamp/lock tests require coordinated root execution at this exact pin. Typecheck not independently rerun here; root/main reports shared legacy nullable User.email mismatch only.

## Open integration and completion gates

1. Root must run exact-pin migration/native timestamp and competing-session ledger/quota/grant/Research/effect recovery checks, plus revised PGlite suites sequentially as resources permit. Fixture proof callbacks do not prove actual consumer-owned operation/livelease/audit correctness.
2. Provisioning's concrete persisted order authority and delivered-order verifier exports remain unpublished root-assigned dependencies. Default creation/capture fails closed when absent. Bind actual current owner/order state inside supplied AppTx; do not replace missing producer with caller echo or fabricated proof. Check cancel/refund current owner admission and originating effect continuity with real producer.
3. Creative/Intelligence/Publishing terminal proof producers must bind persisted job/provider-request/livelease/fence and audit on same tx; server consumer facade provides Billing-owned accounting/runtime composition but cannot invent provider truth. Creative authorizeReservedDispatch/job-correlation integration remains separately incomplete.
4. Accepted PRD scope still includes renewable fuel/multi-meter allocation, credit reversals/debt/dispute recovery, funding transfer/relink bridge operations, subscription plan-change boundary, referral creation/reversal/recovery, and portal/invoice/UI details not completed by this slice. Evidence must remain explicit about partial implementation; source-gate PASS is not all-domain feature acceptance.
5. Separate API/UI worker changes were not part of this core gate. Actual owner/member/loading/error/pending/checkout journeys need final combined client review and browser validation. Commercial catalog/rate/authority approvals absent => unavailable; no live paid effects were performed.

Source recheck is complete for known corrective paths at stated SHA. Merge/program acceptance remains with root after the explicit test/integration/completion gates; this review does not silently convert safe disabled boundaries into implemented live features.
