# Foundation reconciliation

Source pin: `40bf2b62a65cf4f9e2710d49426d1a42ebc3616a`. Forty finite rows cover Identity R1–R13, Billing B1–B13 and Provisioning A1–A14. Authority: `authority.md`. No source edits or tests were run; all runtime verification remains unverified. No missing credential is inferred from lack of inspection.

## Critical workflow gaps

- Identity Account signout/profile and invitation422/throttle/capability/telemetry completion
- Billing+Provisioning actual atomic admission with workspace/order/payment lock protocol and same-tx refund invalidation
- Provisioning generation-bound Publishing handoff and current-source publish guard
- Billing all-meter/funding continuity and missing invoice/referral/reversal journeys
- Exact-pin migration/native/route/authenticated-browser independent release evidence

Historical fixes retained: actual GET /me preferenceVersion contract, request status/already-aborted fencing, Billing default persisted-delivery verifier and capture projection already exist. Do not repeat old missing-binding claims.

## Finite acceptance matrix

### IDENTITY-01 — Authenticated subject foundation
Requirement: docs/slowlane/feature-planning/identity/prd.md:17 (R1)
Acceptance: Current Clerk session binds one actor by subject; preserve unclaimed identical-email legacy users; authenticated bootstrap and retired arbitrary-email API.
Status: implementation **implemented**; runtime verification **unverified**.
Evidence:
- apps/web/src/lib/auth/actor.ts:14 verified session; :30 provision; :57 conflict target Clerk subject, optional verified email.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:133 tests preserved legacy rows; :172 multi-connection create; native suite skipIf at42.
Dependencies: none beyond shared integration gate.
Next increment: Execute exact-pin actor/API/native negative and concurrency checks; do not rewrite subject adoption.

### IDENTITY-02 — Account profile and signout
Requirement: docs/slowlane/feature-planning/identity/prd.md:19 (R2)
Acceptance: Use supported Clerk profile/security UI; both signout entries clear context, await provider, show failure without restoring tenant state.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/client/settings.tsx:174 account displays app actor; :196 clears then signs out; :200 refreshes after failure, contrary to no tenant restoration.
- apps/web/src/modules/identity/client/settings.tsx contains useClerk but no openUserProfile/security binding in inspected account component.
Dependencies: IDENTITY-01.
Next increment: Wire supported profile/security capabilities and keep failed signout context cleared; verify both shell/account entry points with real development Clerk.
External/dependency qualification: Controlled live Clerk configuration/identity not verified in this read-only audit; this is an unverified prerequisite, not a proven absent credential.

### IDENTITY-03 — Persistent workspace create and pagination
Requirement: docs/slowlane/feature-planning/identity/prd.md:21 (R3)
Acceptance: Atomic owner/defaults/audit; same operation replay; duplicate names allowed; any actor may create; first/additional create reachable desktop/mobile including account-menu overlap.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/core.ts:156 paginated list; :253 operation lookup; :308 audit.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:172 tests serialized create/replay; no current runtime/browser execution.
Dependencies: IDENTITY-01.
Next increment: Verify persisted create/replay and real signed-in menu-overlap first/additional create; fix only failures.

### IDENTITY-04 — Selection and canonical recovery
Requirement: docs/slowlane/feature-planning/identity/prd.md:23 (R4)
Acceptance: Server selection CAS; deterministic earliest joined/UUID fallback; selected off-page retained; switch clears old tenant.
Status: implementation **implemented**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/core.ts:49 microsecond cursor, :72 off-page lookup, :90 preferenceVersion, :151 bootstrap version.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:224 bootstrap selection race; :669 tied-timestamp pagination.
Dependencies: IDENTITY-03.
Next increment: Run native selection/fallback and actual route/provider pagination journey.

### IDENTITY-05 — Tenant and client isolation
Requirement: docs/slowlane/feature-planning/identity/prd.md:25 (R5)
Acceptance: Reads scope membership/resources together; writes reauthorize under workspace lock; discard stale success/error/toast on switch/signout.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/lib/auth/workspace.ts:22 workspace lock; :58 transaction membership helper; :74 mutation wrapper.
- apps/web/src/lib/client/api-fetch.ts:51 status-aware scope; :94 already-aborted signal; :121/125 stale completion fences; :128 auth recovery. These historical request-scope gaps are repaired.
- apps/web/src/modules/identity/client/settings.tsx:200 signout error refresh still risks tenant restoration.
Dependencies: IDENTITY-02, IDENTITY-04.
Next increment: Preserve repaired request scopes; verify delayed mutation/error matrix across domain callers and repair signout failure.

### IDENTITY-06 — Roles and membership
Requirement: docs/slowlane/feature-planning/identity/prd.md:27 (R6)
Acceptance: Exactly one owner; member leave; owner remove/rename/invite/transfer; transfer/removal serialized and confirmed UI targets.
Status: implementation **implemented**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/workspaces.ts:189 remove; :236 leave; :281 transfer; :333 atomic audit.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:509 exercises transfer/stale removal/member leave/foreign reads.
Dependencies: IDENTITY-03.
Next increment: Run native owner integrity and rendered confirmation/role matrix.

### IDENTITY-07 — Invitation consent and lifecycle
Requirement: docs/slowlane/feature-planning/identity/prd.md:29 (R7); docs/slowlane/feature-planning/identity/technical-spec.md:104 (S6 hourly throttle); docs/slowlane/feature-planning/identity/technical-spec.md:106 (removed replay422)
Acceptance: Owner paginated reads; explicit verified-email acceptance;14-day expiry; duplicate pending no resend; removed accepted replay must fail;20 new invites/owner/workspace/hour.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/invitations.ts:217 owner list; :52 create checks known-member no-op, pending duplicate and token but no hourly count before :114 insertion.
- apps/web/src/modules/identity/application/invitations.ts:594 returns already_accepted and membershipActive:false after removal instead of422.
- apps/web/src/modules/identity/client/settings.tsx:1333 still consumes false-active success contract.
- apps/web/src/modules/identity/application/invitation-create.test.ts:648 normal create and :862 native verified-member no-op; these do not implement hourly throttle.
Dependencies: IDENTITY-06.
Next increment: Implement20/hour persisted creation bound and atomic422 replay contract across API/client/tests; preserve known-member no-op.

### IDENTITY-08 — Durable invitation delivery
Requirement: docs/slowlane/feature-planning/identity/prd.md:31 (R8); docs/slowlane/feature-planning/identity/technical-spec.md:118 (completion capability)
Acceptance: Truthful persisted queued/accepted/failed/unavailable/unknown; genuine purpose capability for claim and completion; no blind unknown retry; terminal invite never revived.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/run-deliveries.ts:288 checks entry capability; :403 claim uses service workspace fence; :48430-second lease; :546 settles after network.
- apps/web/src/modules/identity/application/run-deliveries.ts:186 reconcile accepts db/candidate/lease/outcome/providerId but no capability; locks and latest sequence guard exist at193/237.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:847 busy workspace progress, :933 concurrent runners/late sequence; unexecuted.
Dependencies: IDENTITY-07.
Next increment: Bind genuine capability to terminal reconciliation and privacy-safe queue/outcome telemetry; execute restart/lease tests then controlled live delivery.
External/dependency qualification: Live delivery requires controlled recipient/provider verification and scheduler operational proof; neither was inspected/run here.

### IDENTITY-09 — Persistent preferences
Requirement: docs/slowlane/feature-planning/identity/prd.md:33 (R9)
Acceptance: Actor timezone/region,16 workspace languages, owner email flags, personal membership flags; versioned all-or-nothing mixed auth; removal resets personal preferences.
Status: implementation **implemented**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/preferences.ts:38 actor preference update; actual GET /api/identity/me returns top-level preferenceVersion at apps/web/src/app/api/identity/me/route.ts:35.
- apps/web/src/modules/identity/client/settings.tsx:1204/1210 reads preferenceVersion and :1245 PATCH response preferences.version; DTO historical mismatch repaired.
Dependencies: IDENTITY-05, IDENTITY-06.
Next increment: Run route-to-rendered CAS/default/mixed-role/rejoin tests with actual adapters.

### IDENTITY-10 — Real identity activity
Requirement: docs/slowlane/feature-planning/identity/prd.md:35 (R10)
Acceptance: Atomic safe audit for state changes; stable persisted identity-only activity pagination with current labels; no fake events/secrets.
Status: implementation **implemented**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/application/workspaces.ts:349 listAudit; core.ts:308 and workspaces.ts:333 append atomic audit.
- apps/web/src/modules/identity/client/settings.tsx:859 paginated activity; infrastructure/native-postgres.integration.test.ts:1322 verifies inserted UUID and rollback; :669 microsecond pagination.
Dependencies: IDENTITY-06, IDENTITY-09.
Next increment: Execute audit rollback/privacy and actual Activity pagination/labels journey.

### IDENTITY-11 — Failure and accessible identity surfaces
Requirement: docs/slowlane/feature-planning/identity/prd.md:37 (R11)
Acceptance: Bounded inputs, safe errors/origin/cache; loading/empty/unavailable,401 clears,403/404 refresh,409 preserves draft; keyboard/mobile labels and errors.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/lib/client/api-fetch.ts:128401 clears, :129403/404 refresh.
- apps/web/src/modules/identity/client/settings.tsx:183 loading, :208 alert; live account/menu/profile and signout failure gaps remain.
Dependencies: IDENTITY-02, IDENTITY-07.
Next increment: Close affected Account/invite errors and run genuine authenticated mobile/keyboard/settings contract journeys.

### IDENTITY-12 — Shared foundation and integrated recovery
Requirement: docs/slowlane/feature-planning/identity/prd.md:39 (R12); docs/slowlane/feature-planning/identity/implementation-plan.md:45 (observability adapter); docs/slowlane/feature-planning/identity/implementation-plan.md:87 (integrated gate)
Acceptance: Consumers reuse typed actor/AppTx/audit/capability/client contracts; preserve migrations; native multi-connection and actual route/UI integration; content-free operational outcomes.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/drizzle/meta/_journal.json:23–86 uses active0002_wakeful/0003_identity/0006_recovery_domains and0013–0017; alternate historical0002_identity and0003_brand etc still exist, so old plan filenames cannot be replayed.
- apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:1133 supplied-AppTx capability; :1322 receipt rollback; skip guard at42.
- Pinned tree has no identity/infrastructure/observability.ts and no queueAge/oldest-queued monitoring implementation found in domain source.
Dependencies: IDENTITY-08, IDENTITY-10.
Next increment: Reconcile actual active migration chain plus generated parity; implement approved content-free telemetry and exact-pin native/domain integration evidence.

### IDENTITY-13 — Owned boundaries and adjacent handoffs
Requirement: docs/slowlane/feature-planning/identity/prd.md:41 (R13)
Acceptance: Own shell/provider and Account/Workspaces/Members/Activity/Language/Notifications; unsupported classic/deletion truthful; adjacent domains keep ownership.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/identity/client/settings.tsx extracted identity components exist; main shell/settings integrations must remain leased.
- PR26 currently touches lib/auth/actor.ts and lib/jobs/service.ts plus Billing contracts; collision requires ownership reconciliation, not merging excluded LinkedIn scope.
Dependencies: IDENTITY-12.
Next increment: Inspect rendered unsupported controls and document producer/consumer shared-file leases while closing assigned identity slices.

### BILLING-01 — Approved catalog and quotes
Requirement: docs/slowlane/feature-planning/billing/prd.md:17 (B1)
Acceptance: Versioned approved offers/tax/currency/cadence/limits; immutable owner-confirmed quote; unmapped offers unavailable; never seed fixture credits.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/queries.ts:272 catalog unavailable without enabled mapping; :320 catalog output.
- apps/web/src/modules/billing/application/consumer-contracts.ts:393 missing approved price unavailable; :443 persisted quote.
- apps/web/src/modules/billing/client/BillingSettings.tsx:228 checking catalog state.
Dependencies: IDENTITY-12.
Next increment: Reconcile approved policy registry and freeze quote/offer snapshot; keep unresolved commercial options unavailable.
External/dependency qualification: Approved commercial prices/tax/cadence/top-up policy remains decision dependency per PRD:41; no substitute values inferred.

### BILLING-02 — Scoped balances and ledger
Requirement: docs/slowlane/feature-planning/billing/prd.md:18 (B2)
Acceptance: Owner lot/balance/expiry/history and usage; member only workspace usage; integer conservation, earliest expiry plan then extra; no negative available.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/queries.ts:38 account unavailable; :100 summary; :432 ledger cursor scopes workspace/account.
- apps/web/src/modules/billing/application/credit-ledger.ts:175 ordered locked lots and :198 reserve transfer; complete lot-split customer UI is not established by summary component.
Dependencies: BILLING-01.
Next increment: Finish scoped owner lot/history views and account-context read boundary; prove native balance/tenant matrix.

### BILLING-03 — Exactly-once credits
Requirement: docs/slowlane/feature-planning/billing/prd.md:19 (B3)
Acceptance: Immutable reserve before work; current-authorized replay; owner verified durable terminal capture/release; unknown holds; revoked terminal recovery; expired held lots conserved.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/credit-ledger.ts:72 same transaction reserve; :98 replay lookup; :248 settlement; :321 capture and :331 expired release.
- apps/web/src/modules/billing/infrastructure/identity-runtime.ts:502 generic authorizeSettlement fails unavailable; real consumer adapters must provide trusted evidence.
Dependencies: IDENTITY-12, BILLING-01.
Next increment: Audit each actual Creative/Intelligence/Planning producer reserve+terminal binding, preserve existing ledger, add missing contradiction/debt and revoked-terminal cases.

### BILLING-04 — Atomic renewable meter bundles
Requirement: docs/slowlane/feature-planning/billing/prd.md:20 (B4)
Acceptance: Explicit units/periods/reset; all required meters reserve all-or-none; rollover preserves original held periods and persistent occupancy.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/queries.ts:353 reads usage buckets with period_start/end; individual occupancy and credit operations exist.
- git grep pinned apps/web/src found no reserveMetersOnAppTx or settleMetersOnAppTx; approved generic all-meter bundle facade not present.
Dependencies: BILLING-03.
Next increment: Implement shared all-meter reserve/settle in supplied AppTx and bind real consumers with rollover and mid-bundle rollback proofs.
External/dependency qualification: Complete meter policy matrix requires approved mappings per PRD:41; unknown meters remain unavailable.

### BILLING-05 — Measured storage lifecycle
Requirement: docs/slowlane/feature-planning/billing/prd.md:21 (B5)
Acceptance: Reserve used+held bytes atomically; commit actual bytes with growth cap; hold unknown upload; delete releases once on durable proof; retain read/export/delete after plan expiry.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/media-quota.ts:302 reserveInTransaction, :459 measured settle, :575 trusted terminal workspace fence, :620 deletion evidence and :650 free once.
- apps/web/src/modules/billing/application/media-quota.ts:217 requires explicit funding transfer; native media quota suite exists but not executed.
Dependencies: BILLING-08, IDENTITY-12.
Next increment: Verify real Creative upload/probe/delete consumer against current producer and preserve cleanup during expiry/relink.

### BILLING-06 — Subscription and reversal lifecycle
Requirement: docs/slowlane/feature-planning/billing/prd.md:22 (B6)
Acceptance: Verified subscription evidence grants once; due-only annual monthly UTC anchors; paid cancellation boundaries; approved plan changes; reversal unspent revoke/spent debt.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/subscriptions.ts:29 anchoredMonth and :50 annualGrantStarts; stripe-subscription-events.ts:382–404 persists annual schedules.
- apps/web/src/modules/billing/application/credit-ledger.ts and subscription paths have no inspected debt/reversal implementation satisfying spent reversal; no debt service file in domain inventory.
Dependencies: BILLING-01, BILLING-03.
Next increment: Retain durable checkout/grant schedules; close due-only/reversal/debt/effective-change behavior and native replay/reordering checks.
External/dependency qualification: Plan-change/refund/proration commercial policy remains explicitly unresolved PRD:41.

### BILLING-07 — Portal invoices and account authority
Requirement: docs/slowlane/feature-planning/billing/prd.md:23 (B7)
Acceptance: Owner verified paginated invoices and safe portal/download links; explicit account scope retains own former-owner invoices without new-owner leakage.
Status: implementation **missing**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/client/BillingSettings.tsx:336 View invoices is disabled.
- apps/web/src/modules/billing/presentation/http.ts:12–48 actual runtime bindings include summary/catalog/usage/ledger/quotes/reservations/checkout/feedback/referrals, no portal/invoices/account scope.
Dependencies: BILLING-01, IDENTITY-12.
Next increment: Implement provider adapter, explicit account authorization, normalized paginated invoice routes and owner UI; verify former/new-owner matrix.

### BILLING-08 — Funding continuity
Requirement: docs/slowlane/feature-planning/billing/prd.md:24 (B8)
Acceptance: Dual-authority explicit link/unlink/transfer; no implicit financial identity transfer; old holds keep origin, sorted-account occupancy bridge prevents free quota.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/infrastructure/identity-runtime.ts:256 rejects changed ownership version; :284 requires explicit link; :322 reconciliation unavailable.
- apps/web/src/modules/billing/application/occupancy.ts:90 and media-quota.ts:217 reject funding transfer; no link-management service/routes in pinned inventory.
Dependencies: IDENTITY-06, BILLING-03.
Next increment: Implement audited explicit funding-link bridge in same ownership transaction with destination cap rollback and old-hold recovery.

### BILLING-09 — Personal referrals
Requirement: docs/slowlane/feature-planning/billing/prd.md:25 (B9)
Acceptance: Opaque code/immutable first valid attribution, approved paid-year integer commission, cumulative reversal and paid-reward debt; personal authorized totals/provider dashboard.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/referrals.ts:15 anniversary, :25 overlap math, :69 cumulativeReversal, :135 attribution, :204 settled line recording.
- apps/web/src/modules/billing/application/referrals.ts:354 exposes only attributeReferral/recordSettledInvoiceLine/ownSummary; :348 payout unavailable; queries.ts:493 authority unavailable.
Dependencies: BILLING-06.
Next increment: Add durable issue/revoke and reversal/recovery application paths, genuine invoice authority and approved provider UI; retain unavailable pending policy.
External/dependency qualification: Referral window/rate/authority/payout dashboard provider remain explicit decisions PRD:41.

### BILLING-10 — Capability registry and admission
Requirement: docs/slowlane/feature-planning/billing/prd.md:26 (B10)
Acceptance: All named gated actions have explicit versioned feature/meter mapping; current paid interval/catalog; missing unavailable, exact-cap positive delta denied; admission rechecks.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/queries.ts:130 entitlement resolution and :208 unavailable; consumer-contracts.ts:413 missing feature mapping unavailable.
- apps/web/src/modules/billing/application/publishing-capacity.ts and media-quota.ts provide specific consumers; full all-action registry/atomic bundle is not established.
Dependencies: BILLING-01, BILLING-04.
Next increment: Reconcile named action registry across producers and bind all missing admission gates without inventing policy.

### BILLING-11 — Separate cash purchase proofs
Requirement: docs/slowlane/feature-planning/billing/prd.md:27 (B11)
Acceptance: Atomic persisted order/payment intent/outbox; exact current full authorization; delivery verified before capture; safe partial refund/recovery; both runners bind genuine proof.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/purchase-payments.ts:215 reservePurchaseIntentOnAppTx producer exists; purchase-intent-app-tx.test.ts:57 asserts3 mocked executes and authority calls, not actual order route.
- apps/web/src/modules/billing/infrastructure/effect-runtime.ts:42 binds actual Provisioning verifier; historical missing binding repaired.
- apps/web/src/modules/provisioning/presentation/runtime.ts:136 actual order API still binds unavailable payment; http-handlers.ts:213 never invokes reserve producer.
- apps/web/src/modules/billing/infrastructure/postgres-purchase-repository.ts:83 locks payment before Provisioning verifier order locks at adapters/billing-purchase-payment.ts:310; requested prelock hook absent.
Dependencies: PROVISIONING-03, PROVISIONING-06, IDENTITY-12.
Next increment: Deliver one shared atomic admission/prelock/refund-invalidation increment with Provisioning; retain repaired verifier/projection work.

### BILLING-12 — Complete truthful billing experience
Requirement: docs/slowlane/feature-planning/billing/prd.md:28 (B12)
Acceptance: Settings/sidebar/Home/referrals/API preserve layout and scoped real summary; distinct unavailable/pending/errors; stale keys/data cleared; saved feedback only persisted.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/client/BillingSettings.tsx:73 summary hook; :336 invoices disabled; :396 sidebar link.
- apps/web/src/modules/billing/presentation/http.ts:43 feedback binding exists; actual authenticated multi-surface journey not run.
Dependencies: BILLING-02, BILLING-07, BILLING-09.
Next increment: Connect remaining approved self-service/referral/history states, verify Home consumer removes fixture banner on success/failure and keyboard/workspace switch.

### BILLING-13 — Durable financial recovery and rollout evidence
Requirement: docs/slowlane/feature-planning/billing/prd.md:29 (B13)
Acceptance: Persistent jobs/inbox/idempotency/lease fences; inspect aged holds with capability-bound evidence repair; preserve migration/history and unknown effects; bounded execution.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/billing/application/outbox-runner.ts:44 claims whole bounded batch, :47 same45s-default lease, :89 processes sequentially without inspected heartbeat/deadline.
- apps/web/src/modules/billing/infrastructure/effect-runtime.postgres.integration.test.ts:10 skipIf missing dedicated DB; :145 actual persisted verifier/native recovery test with transport fixtures.
- No native/test command executed here. Current journal uses consolidated recovery chain, not blindly old0010/0012 filenames.
Dependencies: BILLING-03, BILLING-06, BILLING-11.
Next increment: Fix bounded per-effect claim/deadline, add aged-hold/unknown safe telemetry and evidence repair; run exact-pin native/migration/browser/review gates.

### PROVISIONING-01 — Warmed persisted paginated experience
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:20 (A1)
Acceptance: Preserve tabs/links/design; persisted reload; immediate tenant-clear/late response discard; bounded next page for older orders/released accounts; accessible controls.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:16–20 declares nextCursor; :73–79 loads first pages; no next-page action in inspected client.
- apps/web/src/modules/provisioning/presentation/http-handlers.ts:137–150 accepts cursor under membership transaction.
Dependencies: IDENTITY-05.
Next increment: Add scoped cursor state/load-more for offers/orders/accounts and real delayed-switch/signout keyboard journeys.

### PROVISIONING-02 — Factual verified catalogue
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:21 (A2)
Acceptance: Verified supplier facts with freshness/deadline/exact currency/stock; distinguish stale/soldout/empty/unconfigured; indicative never specific-unit promise.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:132 filters active and unexpired offers; :138 supplier/platform scope.
- apps/web/src/modules/provisioning/adapters/supplier.ts:24 allows arbitrary short attribute map; :79 generic HTTP adapter; supplier ratification absent.
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:472 universally divides by100.
Dependencies: BILLING-01.
Next increment: Quarantine unratified HTTP adapter, implement allowlisted factual DTO/freshness and exponent metadata with unavailable states.
External/dependency qualification: Supplier identity/protocol/currency/freshness/transfer terms explicitly unknown in approved PRD:41.

### PROVISIONING-03 — Atomic quantity-one order admission
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:22 (A3)
Acceptance: Explicit immutable quote; revalidate stock/freshness/entitlement; atomic order+reservation+Billing intent/outboxes; current-authorized replay survives outage with original request.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/presentation/runtime.ts:65 supportsAtomicAuthorization=false; :136 default API binds it.
- apps/web/src/modules/provisioning/presentation/http-handlers.ts:192 availability precedes persisted replay; :213 createOrder only, no Billing reserve.
- apps/web/src/modules/provisioning/presentation/http-handlers.test.ts:167 tests503 and no repository writes, not successful default route.
- apps/web/src/app/api/provisioning/[workspaceId]/orders/route.ts:21 delegates actual POST to getProvisioningHandlers.
Dependencies: BILLING-11, PROVISIONING-02, IDENTITY-12.
Next increment: Compose same-AppTx reservePurchaseIntentOnAppTx using persisted order authority; replay before availability; prove full route/native rollback and contention.

### PROVISIONING-04 — Evidence-backed stock
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:23 (A4)
Acceptance: Trusted provenance only; no double local reservation; expiry only releases proven noncommitment; delivered/released/quarantined never resold; indicative no fake unit.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:383 durable payment.reserve after local admission; domain lifecycle persists units/reservations.
- apps/web/src/modules/provisioning/infrastructure/repository.integration.test.ts:836 embedded lifecycle; :863 optional explicitly local native lifecycle, not current run.
Dependencies: PROVISIONING-03, PROVISIONING-07.
Next increment: Verify native stock contention and cancellation/expiry noncommitment with ratified intake; close source identity/freshness gaps.

### PROVISIONING-05 — Durable independent history
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:24 (A5)
Acceptance: Member-scoped order/detail with immutable quote and separate lifecycle/money/recovery/cancel/assignment/handoff; provider outage cannot hide history.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/presentation/http-handlers.ts:141 member read in same mutation transaction, :159 scoped detail; runtime.ts:96 lazy repository preserves non-provider history.
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:381 shows coarse payment/recovery; missing full handoff/money state DTO.
Dependencies: PROVISIONING-01, PROVISIONING-06.
Next increment: Extend redacted status DTO and paginated partial/unavailable UI while keeping lazy history dependencies.

### PROVISIONING-06 — Authoritative money and immediate revocation
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:25 (A6)
Acceptance: Only Billing owns money; full live authorization before dispatch, verified delivery before capture; no replacement charge; refund intent/evidence immediately revokes eligibility, failed/unknown never restores.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/adapters/billing-purchase-payment.ts:236 actual persisted delivery verifier; default Billing and Provisioning runtime both bind it.
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:690 assignment trusts coarse confirmed; no authoritative pending-refund read.
- apps/web/src/modules/billing/application/purchase-payments.ts:953–1022 reserves refund effect/capacity without same-AppTx invalidateEligibility hook.
- Pinned source has no beforePaymentLock/invalidateEligibilityOnAppTx symbols.
Dependencies: BILLING-11, PROVISIONING-10.
Next increment: Implement common workspace/order-before-payment prelock plus atomic refund invalidation at every Billing money entrypoint and pending effect guard; native opposing lock/crash proof.

### PROVISIONING-07 — Ratified supplier evidence lifecycle
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:26 (A7)
Acceptance: Correlate authenticated supplier evidence to immutable operation/offer/platform/provenance; retain/quarantine mismatched/early/duplicate/contradictory evidence; no invented endpoints.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/adapters/supplier.ts:79 configurable generic HTTP adapter and schema:5; configured runtime uses supplierFromEnvironment at40–53.
- apps/web/src/modules/provisioning/application/runner.ts:298 sends supplier operation; no approved vendor contract established in approved source.
Dependencies: IDENTITY-12.
Next increment: Build bounded evidence intake and semantic fixtures; keep real supplier registry unavailable until actual protocol ratified.
External/dependency qualification: Approved PRD:41 explicitly records unknown supplier identity/auth/idempotency/status lookup/noncommitment/secure handoff; cannot claim vendor integration.

### PROVISIONING-08 — Safe cancellation and uncertain recovery
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:27 (A8)
Acceptance: Fence predispatch cancellation; after possible dispatch record request/hold stock; no timeout release; fulfilled race wins with contradictions quarantined and money independent.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:474 and578 treats dispatching/unknown/confirmed specially and :601 enqueues cancel/refund.
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:383 displays cancel only for pending, omitting post-submitted requested-cancellation journey.
Dependencies: PROVISIONING-06, PROVISIONING-07.
Next increment: Complete visible after-submit cancellation and prove native submit-vs-cancel/expiry/contradictory evidence behavior.

### PROVISIONING-09 — Durable identity and crash recovery
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:28 (A9)
Acceptance: Same actor/workspace/action/key replays exact result; changed input conflicts; pending key/body/version survives reload/timeouts; no non-idempotent retry absent noncommitment.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:144 persists fingerprint/key; :168 clears key for all<500 including429 and unresolved conflicts; payload rebuilt from current offer at137.
- apps/web/src/modules/provisioning/application/runner.ts:4 durable job union; existing capture-projection-runner/store supplies recovery, but no complete handoff/operator lifecycle.
Dependencies: PROVISIONING-03, PROVISIONING-08.
Next increment: Persist original pending command body/version and explicit resolution; do not discard ambiguous4xx/429; finish fenced native permutations/recovery.

### PROVISIONING-10 — Captured origin-safe assignment
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:29 (A10)
Acceptance: Only delivered fully captured clear same-origin unit; one active assignment; release retains origin/revokes; reassignment rechecks current authoritative eligibility.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:688 coarse eligibility guard; :702 origin binding; :712 assignment insert; :819 versioned release.
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:738 per-assignment version used, lacks order-level monotonic generation/pending-refund guard.
Dependencies: PROVISIONING-06.
Next increment: Add authoritative captured/payment-effect guard and order eligibility generation; native assign/refund/release contention and migration/backfill.

### PROVISIONING-11 — Durable secure Publishing handoff
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:30 (A11)
Acceptance: Assignment/release/refund durable generation-bound event with exact ack; stale never revives; provisioned/handoff/connected distinct; restricted vault refs only.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:737 writes eligibility_requested and :851 revoked outbox; event UUID at740 differs from row default identity unless explicitly correlated.
- apps/web/src/modules/provisioning/application/runner.ts:4–125 union has payment/supplier jobs only, no handoff job/receipt.
- Pinned grep no acceptProvisioningEligibility or invalidateEligibilityOnAppTx; no new handoff service in Provisioning tree.
Dependencies: PROVISIONING-10, PROVISIONING-06.
Next increment: Implement canonical event/semantic key, dedicated fenced handoff runner, Publishing current-generation receipt/source guards and restricted credential ingestion contract.
External/dependency qualification: Publishing consumer/current-source/vault capability is an internal owner dependency; supplier secure credential delivery protocol is externally unresolved PRD:41.

### PROVISIONING-12 — Current authorization and terminal capability
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:31 (A12)
Acceptance: Member reads, current owner commands; no owner inventory/payment assertions; revoked initiator denies new dispatch but exact immutable submitted operation can settle.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/presentation/http-handlers.ts:141 member scope, :186 owner mutation; runtime.ts:183 genuine provisioning.jobs.run capability.
- apps/web/src/modules/provisioning/presentation/runtime.ts:186 ordinary runner uses current-owner withServiceWorkspaceMutation; narrow revoked terminal behavior needs explicit integration proof.
- apps/web/src/modules/provisioning/infrastructure/ordinary-job-tuple.postgres.integration.test.ts exists; not executed or equated to full A12.
Dependencies: IDENTITY-12, PROVISIONING-09.
Next increment: Verify actual route/runner role matrix and implement narrow persisted-operation revoked settlement without new effect authority.

### PROVISIONING-13 — Complete exact user states
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:32 (A13)
Acceptance: Distinct quote/checkout/authorization/capture/refund/uncertainty/cancel/unassigned/handoff states; allowed reasons; exact currency exponent; persisted success only.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:355 direct request action, :381 coarse money/recovery, :383 pending-only cancellation, :472 divide100.
- apps/web/src/modules/provisioning/client/warmed-panel.tsx:153 request and161 stale generation fence; current feature lacks complete quote/checkout/handoff state UI.
Dependencies: PROVISIONING-01, PROVISIONING-03, PROVISIONING-11.
Next increment: Deliver quote confirmation/verified checkout URL, exact money formatter, allowedActions/reasons and complete status journeys with original request recovery.

### PROVISIONING-14 — Audit recovery metrics and release evidence
Requirement: docs/slowlane/feature-planning/provisioning/prd.md:33 (A14)
Acceptance: Audit all transitions; zero duplicate money/supplier/assignment effects; handoff/unknown backlog/age; exact native/DB/UI evidence; live enablement only ratified contracts.
Status: implementation **partial**; runtime verification **unverified**.
Evidence:
- apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts:726 assignment audit/outbox; :842 release audit; capture-projection store provides durable reconciliation.
- apps/web/src/modules/provisioning/infrastructure/repository.integration.test.ts:836 embedded vs optional native:863; delivery-verifier-lock-order.postgres.integration.test.ts inspects native locks but uses test transport and is not executed here.
- No exact-pin runtime evidence admitted; journal consolidated recovery layout requires generated parity/backfill reconciliation.
Dependencies: PROVISIONING-03, PROVISIONING-06, PROVISIONING-11, BILLING-13, IDENTITY-12.
Next increment: After coherent fixes, native migration/backfill plus route/browser/independent review; content-free uncertainty/handoff metrics and explicit live blockers.

## Open PR ownership

- {'number': 26, 'url': 'https://github.com/f1shyfang/fastlane-proj/pull/26', 'scope': 'Excluded LinkedIn workstream nevertheless touches Identity actor/service, Billing consumer-contracts/credit-ledger, migration0018 and meta; coordinate shared ownership, do not absorb feature.'}
- {'number': 77, 'url': 'https://github.com/f1shyfang/fastlane-proj/pull/77', 'scope': 'Relay pricing touches0018_relay_pricing_validation, journal/snapshot and shared service-route; fresh migration reservation inventory required.'}
- {'numbers': [76, 64, 60, 54, 52, 46, 72], 'scope': 'Inspected changed-file API returned no direct Identity/Billing/Provisioning/shared auth/jobs/drizzle matches for these PRs; consumer-only overlap still exists. PR76 source projection already in pin.'}

No domain completion claim. The machine artifact contains one row per approved acceptance ID and precise remaining increments.
