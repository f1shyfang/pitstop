# Billing revised independent code review

Reviewer: GPT-6.1 Sol, medium reasoning. Reviewed immutable snapshot `e72a09c98f1c8d712028b387ae753cd6173b1b7c`. Result: **CHANGES REQUESTED; accepted scope incomplete. No partial PASS.** Main worker remained active on integration evidence, and this review requires another stable-snapshot recheck after fixes.

Read reviewed PRD, technical specification and implementation plan, shared foundation contract from origin/MichaelF/slowlane-backend, apps/web AGENTS, full billing application/infrastructure/presentation/client code, migration and tests. No implementation files changed. Diagnostic tests ran in an extracted scratch snapshot.

## Blocking correctness findings

### R1 — P1: Unauthorized purchase lookup returns financial evidence and mutates payment state

`application/purchase-payments.ts lookupPurchasePayment` catches every failure from refresh, including FORBIDDEN raised by authorize, then returns persisted evidence and changes pending state to unknown. Known operation UUID plus invalid/wrong capability is enough to obtain amount, currency, workspace/order IDs and provider references. Authorization must run before reading/projecting financial state and outside provider-failure recovery; propagate identity/binding failures.

**Verified actual repository/PGlite reproduction:** lookup with authorization:'' resolves complete payment evidence and increments state/version instead of rejecting FORBIDDEN. Diagnostic source: `review-notes/revised/apps/web/src/modules/billing/application/reviewer-revised.test.ts` (outside repository).

### R2 — P1: Occupancy reconciliation does not enforce allocation scope

`application/occupancy.ts reconcile` finds allocations by domain/resource/meter globally but selects no workspace/account/link and performs no comparison against authorized evidence scope. It then changes occupancy in scope.workspaceId and mutates the globally found allocation. Valid service evidence for one workspace can target another workspace's resource ID; with sufficient local counters it subtracts the wrong tenant's capacity and marks foreign allocation deleted/live. Scope allocation query and compare immutable account/workspace/original link, preserving legitimate original-account settlement after unlink. Database FK does not prevent a scoped counter being changed separately from a foreign allocation.

### R3 — P1: Measured resource growth strands held capacity

When pending reservation is10 and creation measures15, reconcile adds delta5 to reserved, then subtracts original10 and adds15 used. Result reserved5 remains forever; subsequent deletion only removes used15. Correct atomic transition must release all held reservation/extra allowance exactly once.

**Verified actual service/PGlite reproduction:** result `{used:'15', reserved:'5'}` instead of `{used:'15', reserved:'0'}`. Diagnostic test alongside R1; both tests fail without any snapshot source modifications.

### R4 — P1: Financial outboxes have no concrete effect processing/recovery

Purchase repository now writes cancel/refund outboxes, and webhook acceptance writes stripe_event_process. Snapshot contains no handlers for purchase_checkout_create, purchase_cancel, purchase_refund or stripe_event_process, no worker dispatch mapping and no authenticated bounded runner route/CLI. createBillingOutboxRunner takes an arbitrary handler; only tests instantiate it. Exact effect replay returns current evidence instead of executing unfinished work, so crash recovery still cannot happen in actual implementation. Subscription checkout has one create effect function but is not dispatched. These are billing-owned workflow implementations; an identity binding cannot supply their business logic.

### R5 — P1: Refund capacity is reconciled by aggregate delta rather than correlated effect truth

`postgres-purchase-repository.ts save` subtracts any increase in provider refunded_minor from pending_refund_minor and marks oldest pending_verification/unknown requests confirmed by size. No providerEffectId or refund economic-source correlation is checked; pending requests are skipped. An external/manual refund or differently ordered refund may retire another pending reservation, leaving its outbox able to execute an extra refund. Partial delta can release capacity without confirming any effect. Persist provider refund identity/result and reconcile each requested effect exactly once, retaining unresolved capacity. Normalized evidence also permits paid/refunded counters to regress on a later stale retrieval with larger local version; add authoritative ordering/fencing and monotonic verified financial counters.

### R6 — P1: Referral qualification window incorrectly excludes eligible renewals

`referrals.ts recordSettledInvoiceLine` checks every lineStart against original qualifies_until before considering already qualified service_start. A customer who qualifies within30 days cannot accrue on monthly renewals beginning after day30, despite first-year service eligibility. Window should qualify initial conversion once; later settled service uses persisted first-paid anchor/end. Require authoritative first paid subscription anchor rather than first arbitrarily processed invoice.

### R7 — P1: Referral summary combines currencies and mislabels customers

`referrals.ts ownSummary` sums commission/reversal amounts over all currency rows and labels total min(currency), e.g. USD100 + EUR100 becomes EUR200. Group projections by currency and avoid cross-currency sums. customer_count counts all attributed customers, same as signup count, including unpaid/unqualified customers; return distinct qualified paid count. Verified totals/zero also require configured authority; ownSummary currently returns zero regardless of policy configuration after principal check.

## Other actionable findings

- **R8, P2 — Provider ambiguity after idempotency retention:** purchase/subscription remote-success/local-ID-loss retries only same POST key. No lookup by metadata/session/subscription correlation exists when ID was not saved. Stripe explicitly permits key pruning after24h; aged retries can create a second payable session. Retrieve authoritative matching resource or hold aged ambiguous creates; never assume same key is permanent dedup. Official reference: https://docs.stripe.com/api/idempotent_requests . Checkout effect currently does not use outbox lease token/version fencing in its state writes and may send even after terminal intent (it ignores the failed conditional state update).
- **R9, P2 — Subscription checkout intent/catalog replay:** startCheckout validates latest enabled catalog and hold before immutable request replay, so a valid existing intent becomes unavailable after catalog disable/change. Same-target new keys reuse unresolved intent but are not recorded/bound; that key may later be reused with different payload undetected. createCheckoutEffect resolves current config price key rather than immutable provider price snapshot and lacks approved-boundary plan change workflow.
- **R10, P2 — Future paid interval still allowed:** entitlements.ts now checks paid_period_start existence but never `start <= now`; future paid interval with active status can grant access. Most old unknown-cap/approval checks are fixed, but enabled_at effective time is not checked against now. Require full current interval/effective catalog.
- **R11, P2 — HTTP body/error contracts unresolved:** http.ts boundedJson reads entire body before actual size check, so missing/false Content-Length defeats resource bound. ZodError still gets HTTP500 with INVALID_INPUT; shared errors are not translated and identity errors may collapse to500. Route workspace UUID not validated here; ledger pagination accepts fractional/Infinity via numeric clamping and relies entirely on missing implementations to enforce scoped cursors. Use shared strict/bounded contracts or concrete adapter.
- **R12, P2 — Runner/network time fencing incomplete:** Stripe request has no timeout/AbortSignal, batch runner has no time budget/heartbeat. Claims25 items with one45s lease then executes serially, so later items may expire before start and stale handlers can execute concurrently. finish checks token but not expiry; business handlers must fence their writes/provider lookup after uncertainty. Stable provider keys reduce immediate duplicates but do not supply missing processing or permanent dedup.
- **R13, P2 — UI data/interaction scope not completed:** app renders BillingSidebarLink/BillingCreditBalance without request; settings renders BillingSettings without request/summary. Optional request injection is never composed, so actual surfaces always show unavailable. Checkout/portal/invoice are now safely disabled, but not implemented interactions. Send feedback can still enable with summary and has no handler. Fuel, storage, plan/extra split, history and referrals remain unavailable text. No owner/member UI journeys verified.

## Accepted-scope implementation inventory

| Required behavior | Snapshot evidence / gap |
|---|---|
| Current identity fence and admin authority | Ports only, no duplicate Clerk identity implementation (good). Root must provide concrete identity adapter; public routes fail unavailable until binding. |
| Quote issuance and persisted summaries/catalog/usage/ledger/feedback | BillingHttpBindings interfaces only; no billing-owned implementations, feedback table absent. |
| Creative atomic admission | CreativeAdmissionPort interface only; no authorizeReservedDispatch implementation, operation job/link correlation or admission state. |
| Credit reservation/capture/release | Real SQL transaction core implemented; quote/cost/scope checks improved. Missing trusted creative binding, held reconciliation state/worker/manual resolution, disputed reversals/debt processing. |
| Renewable meter/fuel and multi-meter atomicity | usage bucket table only; no allocation or atomic services. |
| Persistent occupancy and transfer bridges | Basic workspace service with R2/R3; account aggregate caps, link transfer/relink bridge services absent. |
| Subscription provider reconciliation | Durable checkout intent and create helper; no subscription/payment/invoice authoritative retrieval-normalization worker, semantic refunds, external duplicates hold or next-boundary transition service. |
| Grant schedule | Correct anchor arithmetic and period dedup helper; no scheduler/backfill/effective termination/refund allocation processing. |
| Purchase payments | Real SQL repository and Stripe adapter; R1/R4/R5 prevent acceptance. Immutable order authority still requires root Provisioning verifier/config. |
| Stripe webhook | Bounded signature-authenticated durable inbox route implemented and tested; no event processor. |
| Portal/invoices | Adapter/service/API absent, disabled UI only. |
| Referral accounting | Attribution/accrual SQL plus pure arithmetic; no opaque code creation/canonical link, persisted reversal/recovery workflow, rule-version schema or payout authority. R6/R7 affect enabled accounting. |
| Financial runner | Generic leased runner only, no concrete dispatcher or authenticated invocation. |
| Frontend | Fixture values removed, safe unavailable defaults; actual current-scope composition/data/actions missing. |

Missing commercial approval/credentials appropriately prevent enablement and do not require live paid testing. Missing identity exports are a root integration dependency. Neither exception makes absent billing-owned logic complete.

## Previous checkpoint disposition

1. Raw timestamps/money: fixed in inspected purchase repository, credit expiry and grant paths; actual purchase PGlite test now exists. Entitlement future-start gap remains.
2. Durable cancel/refund effects: outbox persistence added; effect execution/recovery absent (R4).
3. Confirmed partial refund reservation leak: common cumulative delta path fixed/tested; source correlation correctness unresolved (R5).
4. Missing monetary fields as zero: integerString now rejects malformed fields and succeeded intents without charge; improvements verified by inspection. Provider lookup authorization recovery introduced R1.
5. Duplicate grant across invoice IDs: source key now subscription+monthly+grantStart and PGlite test verifies semantic dedup.
6. URL allowlist: validates before persistence and validates prior URL; fixed by inspection.
7. Unknown caps/catalog approval: checks added; future interval/effective time still incomplete (R10).
8. HTTP contracts: unchanged deficiencies (R11).
9. Enabled inert UI: checkout/portal/invoice disabled; feedback remains inert, data composition unbound (R13).

## Verification

Independent immutable-snapshot command: `./node_modules/.bin/vitest run src/modules/billing` from extracted e72a09c apps/web. **6 files passed,1 native suite skipped;21 billing tests passed,1 skipped.** Worker/coordinator29 likely includes8 existing repository tests; do not describe29 as billing-specific evidence.

Additional independent diagnostic tests: **2 failures**, verified R1 unauthorized data disclosure and R3 occupancy overreservation, using concrete repository/service + migration + PGlite without modifying snapshot sources.

Known native PostgreSQL environment limitation retained. Test suite uses explicit TEST_DATABASE_URL with loopback/name guard; no production DB fallback. Native test covers one competing reservation scenario only; revocation/admission/settlement/refund/occupancy races still need meaningful concurrent-session tests. Snapshot tests do not exercise concrete provider event/effect workers because none exist, live provider effects, browser UI, authorization read races or cross-currency/referral SQL. No production/provider effects performed in this review.

Fresh review required after fixes at a new immutable SHA, including all worker additions and focused regression tests. This report is not final acceptance.
