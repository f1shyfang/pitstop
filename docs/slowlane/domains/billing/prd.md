# Billing, Credits & Entitlements — PRD

**Status:** Draft for independent review  
**Domain branch:** `MichaelF/slowlane-billing`  
**Repository baseline:** `f1shyfang/fastlane-proj`, program branch `MichaelF/slowlane-backend`  
**Migration reservation:** `0010`  
**Scope:** subscriptions, atomic credits, entitlements/usage, and referrals

## 1. Purpose

Replace the billing replica's hardcoded subscription and credit displays with workspace-safe persisted billing state. Users must see accurate plan status, balances, usage and referral totals; eligible workspace owners must be able to manage a subscription or buy credits through a real provider integration. Metered product actions must be priced before commitment and charged exactly once. No UI may imply a purchase, renewal, credit grant, referral or provider operation succeeded until verified by the backend/provider.

## 2. Evidence and current UI journey

The existing interface is local/fixture driven; payment actions explicitly report that payments and subscriptions are not connected. This PRD retains its visible journey while defining real states and behavior.

| Journey | Existing entry / evidence | Product behavior required |
|---|---|---|
| Discover balance/status | Sidebar account card shows 610 credits and “Shared by your 2 workspaces”; “Relay · Stopped / Plan ended.” Home repeats 610 credits and offers “Choose plan.” | Resolve authorized actor and workspace server-side. Show a balance with plan/extra breakdown, shared-scope explanation, current plan/status and next renewal/ended state from persisted billing records. No client-provided workspace grants access. |
| Pick/restore plan | Sidebar or Home → `/settings/billing` → ended banner → Monthly/Yearly selector → Starter/Growth/Pro or Enterprise → Choose. Plans list $29/$79/$199 monthly and 500/2,000/7,500 credits; yearly UI advertises 30% savings. Enterprise slider spans $999–$4,999 in $50 steps, adding 2,000 monthly credits each step. | Show catalog from trusted configuration, localized USD/tax note as appropriate; require owner permission; create provider checkout session only on server. Verify webhook/provider event before changing subscription/entitlements. Pending, canceled, failed, past-due, ended and active states must be explicit. |
| Inspect / buy credits | Billing → “Your spend”: 610 total = 510 plan + 100 extra, extra never expire and used after plan credits; “Recent credits”; generation price shown before spend. Owner-only plan/credit changes stated under Settings → Members. | Display ledger-derived balances and history. Define package/top-up selection and real checkout if supported; no successful state without provider confirmation. Credit spend is atomic, idempotent and auditable. |
| Consume credits / limits | Home, Studio and composer entry points can initiate creative work; UI claims card shows price before spend. Billing describes Relay fuel separately from post credits, and storage separately from credits. | One shared metering contract for supported actions. Quote cost before confirmation, reserve/charge atomically on accepted work, release reservations on failure/cancel, prevent concurrent overspend, and enforce plan entitlements/usage caps server-side. Keep fuel, credits, storage and feature limits distinct meters. |
| Refer / track commission | Sidebar → Refer and earn → `/refer`; hardcoded URL `?atp=michael`, “share of every referral’s first year,” zero static referrals/customers/pending commission; note says embedded dashboard remains for aliases/sales/payouts/coupons/resources. | Issue a stable opaque referral code/link per eligible referrer; attribute signup once with documented attribution window/rules; display only verified referral and commission ledger data. Commission accrues on eligible settled subscription revenue, handles refund/chargeback reversals, and is not presented as payout unless actually paid. Preserve external affiliate dashboard as source/entry point only where the integration is real. |

Other billing-linked entry points in Settings are `/settings/integrations/ad-account` (“Available on paid plans”), `/settings/api` (“Keys come with a paid plan”), warmed accounts, and connection-limit upgrade buttons. Their gates must use the same backend entitlement decision rather than static plan labels.

## 3. Users, actors and authorization

- Authenticated workspace members can view usage/balance/plan status and consume workspace credits subject to entitlements.
- Workspace owners alone can change plans, purchase credits, access billing portal/invoices, and manage referral payout settings. This matches the current UI's “Only you can … Change the plan or buy credits.”
- Billing ownership and credit scope must be unambiguous. Current UI says credits are shared across two workspaces, while billing owner is described per workspace. **Coordinator decision required:** Should billing account, subscription and pooled credits belong to a user/account and span all owned/member workspaces (as the current badge suggests), or should each workspace have its own billing account and balance? Default for spec pending decision: workspace billing account, with explicit shared-pool entity only if owner confirms cross-workspace pooling.
- Every read/write resolves membership from authenticated identity on the server and scopes records through the chosen billing account. Never trust workspace id, role, price, credit amount or entitlement claims from browser state.

## 4. Functional requirements

### Subscriptions
1. Maintain a server-owned plan catalog: Starter, Growth, Pro, configurable Enterprise sizing; monthly/yearly intervals; currency, included credits, feature caps, effective dates and provider price identifiers. Avoid deriving a charge from client-submitted plan/amount.
2. Support checkout, active subscription state, renewal/grace/past-due/cancel-at-period-end/ended transitions, plan change, cancellation/reactivation, customer portal and invoices when provider configuration permits.
3. Use provider checkout and signed webhooks. Verify signatures, deduplicate event ids, tolerate out-of-order delivery, reconcile provider truth, and audit transitions. No payment credentials stored by product database.
4. Plan credits grant monthly (including monthly grants on yearly plans, per UI wording), expire by grant policy, and do not roll over unless explicitly configured. Ended plan retains purchased extra credits and user content; Relay/gated actions stop according to entitlement state.

### Credits and usage
1. Append-only credit ledger: grants, purchases, reservations, captures/spends, releases, expirations, reversals and administrative corrections. Store integer units; balance is derived or transactionally maintained with reconciliation.
2. Every metered operation has idempotency key, workspace/billing scope, actor, action/resource, quoted price, status, timestamps and correlation id. Prevent duplicate charge on retries and concurrent overspend using a database transaction/locking or equivalent atomic conditional update.
3. Quote cost and relevant plan/usage caps before execution. Charge only at the documented point of accepted work; failed provider jobs release reserved credits. No negative balance unless a future explicit policy approves it.
4. Distinguish subscription “fuel”/chat-planning usage, generation credits, storage and feature/account limits. Enforce entitlement gates in server action/API path and present actionable upgrade/exhausted states.
5. Credit order: plan grants before non-expiring purchased credits, consistent with current copy. Define whether multiple plan grant lots consume oldest first; require expiry transparency.

### Entitlements and usage
1. Resolve feature access and quotas from active plan plus account/workspace overrides using one shared server service. Include plan status, feature flags, numeric quotas, usage period and remaining capacity.
2. Track usage by billing period and meter. Provide workspace owners a current usage view and members enough information to understand blocked actions; do not expose other workspaces' usage absent confirmed pooled scope.
3. Handle plan downgrade at period boundary or configured immediate rule; existing records remain, while new action gates follow effective entitlements. Communicate quota/feature loss.
4. Integrate paid-plan gates on ad account, API access, social connection limits, warmed accounts, workspace/member limits and storage only where current catalog defines exact caps. Do not invent unspecified quotas.

### Referrals
1. Persist referral code, referring billing account/user, attributed signup/customer, attribution timestamp/source, eligible settled invoices, commission rate/rules/version, accruals, reversals and payout status.
2. Attribution must be immutable after first valid attribution, fraud-resistant and idempotent. Do not self-refer. Commission calculations must use settled eligible net revenue and reverse/refund proportionally.
3. Reconcile with existing affiliate dashboard/provider before claiming authoritative totals. If unavailable, show a clear unavailable state and do not fake counters or commission.

## 5. Data and migration boundary

Domain owns `apps/web/src/modules/billing/`, `apps/web/src/app/api/billing/`, `docs/slowlane/domains/billing/`, and Drizzle migration prefix `0010`. Exact tables and provider contracts belong in technical specification. Expected concepts: billing account/scope, catalog/plan, subscription/provider customer reference, entitlement snapshot or resolver inputs, usage period, credit ledger/operation, webhook inbox, referral attribution/commission. Migration journal edits are serialized per program instructions; no production migration. Use an isolated development database, and document unavailable provider credentials as blocked criteria rather than using fake success.

## 6. Acceptance criteria

- A member in workspace A cannot read or mutate workspace B billing, credits, usage or referrals unless a confirmed shared billing scope grants it.
- Owner/member authorization matches every billing operation.
- Billing views and sidebar/home balance derive from server state and stay consistent after plan/credit/usage changes.
- Checkout, subscription lifecycle and credit purchase statuses only change from verified provider responses/events; webhook replay is safe.
- Concurrent metered requests cannot overspend or double-charge; retrying an idempotent action creates one ledger effect.
- Failed/canceled work releases reservations; successful work is charged once at displayed price.
- Plan feature/quota checks are server-enforced and synchronized with UI messaging.
- Monthly/yearly grant cadence, non-expiring extra credits, expiry, ordering and ended-plan behavior are tested at boundary cases.
- Referral counts/commissions are traceable to attributed customers and settled invoices; reversals are represented; absent integration is plainly unavailable.
- No live purchase, provider charge, public launch, or production DB migration in verification.

## 7. Open decisions / risks

1. **Resolve billing scope and pooled credits** (see §3) before schema design. The current UI's “shared by your 2 workspaces” conflicts with owner-centric per-workspace controls and needs a single domain rule.
2. Confirm payment provider, price identifiers, supported currencies/tax handling, webhook secret availability, and invoice/portal capabilities. These are not established by the reviewed program/brief; provider-dependent acceptance remains blocked without credentials.
3. Confirm precise yearly invoice amount/discount semantics (the UI rounds 70% monthly display and says SAVE 30%), Enterprise credit grant mapping, and treatment of unused plan credits at renewal/downgrade.
4. Confirm affiliate source of truth, attribution window, commission rate, refund/chargeback rules and payout responsibility.
5. The UI is fixture/localStorage driven, so its example amounts (610/510/100, dates and zero usage) are reference copy only, not actual customer billing data.

## 8. Evidence inspected

- `docs/slowlane/program.md`: billing domain ownership/reservation 0010; domain gate sequence; workspace authentication; isolated DB and no production migration/provider side effects.
- `docs/slowlane/domain-brief.md`: billing responsibility includes subscriptions, credits, plan limits; examples include generation credits, campaigns, social accounts, workspaces.
- `apps/web/AGENTS.md`: current Next.js repo-specific instructions; no additional billing product rules.
- `apps/web/src/components/fastlane/app.tsx`: sidebar/account credit/status, Home plan-ended and choose-plan journey, workspace selector.
- `apps/web/src/components/fastlane/ui.tsx`: shared plan-ended Notice.
- `apps/web/src/components/fastlane/settings.tsx`: Billing page, plan cards, yearly selector, Enterprise slider, credit split/history, usage/storage, manage billing/invoices, non-upgrade feedback, member owner permissions, paid-plan gates.
- `apps/web/src/components/fastlane/extras.tsx`: `/refer` hardcoded link and static totals.
- Branch file references: [program.md](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/docs/slowlane/program.md), [domain-brief.md](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/docs/slowlane/domain-brief.md), [AGENTS.md](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/apps/web/AGENTS.md), [app.tsx](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/apps/web/src/components/fastlane/app.tsx), [settings.tsx](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/apps/web/src/components/fastlane/settings.tsx), [extras.tsx](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/apps/web/src/components/fastlane/extras.tsx), [ui.tsx](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/apps/web/src/components/fastlane/ui.tsx).
