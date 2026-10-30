# Billing source and coverage

Planning-only, 26 October 2026. Source: published recovery integration `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`; branch `MichaelF/billing-feature-planning-20261026`. Default remote HEAD is the starter `eaae7b4b8094db91cfeb40950d5f0081ae82d206`; it is not the Slowlane application. Main is `61486fb99e470f2a72a39458cdc6be040989d7d4`. Recovery integration was selected because it contains current program/contracts and reconciled recovery accounting. No implementation-lane branch reused.

Read apps/web/AGENTS.md (Next.js guide obligation applies before code), PRODUCT.md, domain-brief.md, shared-contracts.md, program.md, recovery/2026-10-26-verified.md, received/billing.md, existing billing PRD/spec/plan and runtime-composition/implementation-evidence. Historical GO does not apply to this assignment. UI inspected as actual JSX in BillingSettings.tsx, app.tsx, settings.tsx, extras.tsx and ApiEntitlement.tsx; no authenticated browser journey has been run. Reference screenshots/Product facts are provenance, not executable financial authority.

| Check | Feature/subfeatures | Current evidence relative to source | Dependency / remaining obligation | PRD |
|---|---|---|---|---|
| [x] | Plan/catalog/monthly/yearly/Enterprise/top-ups | application/queries.ts approved catalog; client/BillingSettings.tsx offers/checkout; no approved commercial defaults | Catalog authority; Enterprise/custom packages unavailable until configured | B1 |
| [x] | Spend/balance/plan-extra/expiry/history | credit-ledger.ts, queries.ts, ledger route; summary conceals account totals from members | Finish complete spend UI, accurate period/unit labels | B2 |
| [x] | Quotes/reserve/capture/release/unknown/replay | consumer-runtime.ts, consumer-contracts.ts, credit-ledger.ts | Creative/Research persisted terminal proof and dispatch binding | B3 |
| [x] | Fuel/renewable buckets/all-meter atomicity | schema.ts usage buckets; readBillingUsage; implementation-evidence calls fuel unfinished | Relay/Planning/Creative consumers and approved meter policy | B4 |
| [x] | Storage bytes/upload/commit/release/delete/occupancy | media-quota.ts, occupancy.ts; transaction-aware cap resolver | Creative immutable media/probe/storage completion proof; native races | B5 |
| [x] | Subscriptions/grants/annual/cancel/plan changes/refunds/debt | subscriptions.ts, stripe-subscription-events.ts, checkout.ts; plan changes/debt unfinished per evidence | Verified provider state and immutable catalog mapping | B6 |
| [x] | Portal/invoices/payment links | BillingSettings controls disabled; no portal/invoice HTTP route in billing tree | Provider configured retrieval, owner UI | B7 |
| [x] | Account/workspace links/unlink/transfer/bridges | identity-runtime.ts funding resolution; evidence marks link bridges unfinished | Identity ownership fence; no implicit financial transfer | B8 |
| [x] | Referrer code/attribution/reward/reversal/payout dashboard | referrals.ts arithmetic/authority; queries summary disabled without authority; extras unavailable message | Approved policy, personal authorization and payout authority | B9 |
| [x] | Entitlements/API/connection/campaign/member/workspace caps | entitlements.ts only five capability keys; publishing-capacity.ts separate; ApiEntitlement.tsx | Complete explicit registry, reject unknown; domain-owned admission | B10 |
| [x] | Cash purchase authorization/capture/cancel/refund | purchase-payments.ts, stripe-purchase-provider.ts, runtime-composition.md | Provisioning order authority + delivery proof; default outbox gap C1; new order gap C2 | B11 |
| [x] | Feedback, loading/errors/privacy/switch | HTTP strict schemas; feedback persisted; client hooks use workspace fetch | Browser/role/switch journeys not verified | B12 |
| [x] | Durable jobs/webhooks/recovery/migrations | outbox-runner/effect-runtime/webhook; recovery source-review distinctions | Native exact-pin races; 0012 source-reviewed unapplied, 0013 Publishing draft | B13 |

Coverage is inventory completion, not implementation acceptance. Existing historical passes are pinned slice evidence only. The recovery snapshot lists Billing composition ef5ab1aec07666e25d1eba94a701e31521093eed and domain ba8540272340c9b7872eacc66c751f4402b31765. This plan does not merge either newer head or claim inaccessible ba69a40/6fbd008 recovered. Before implementation compare exact producer heads, adopt only independently admitted deltas and refresh this inventory.

Ownership: Identity owns auth/workspaces/shared foundation; Brand/Brand Kit own brand knowledge; Intelligence owns Research jobs; Planning owns Relay/campaign workflow; Creative owns generation/media; Publishing owns social connections/OAuth; Advertising owns cash ad budgets; Performance owns analytics; Provisioning owns supplied-account orders/supplier evidence. Separate LinkedIn Outbound Generator remains a consumer, never billing-owned execution. Billing owns financial truth and gates only. No edits outside this item directory.

## Published UI versus recovery backend

Pinned main `61486fb99e470f2a72a39458cdc6be040989d7d4` was separately inspected using git show: settings.tsx Billing contains fixture Starter/Growth/Pro 500/2,000/7,500 monthly credit copy and Enterprise sizing; extras.tsx referral branch promises first-year share with zero fixture totals. Recovery integration replaces those surfaces with configured/unavailable components and partial backend bindings. The recovery branch is unmerged program/backend evidence, not a claim these behaviors are published on main. Both UI states are evidence; no fixture commercial value is authority.
