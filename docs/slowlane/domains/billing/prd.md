# Billing, credits, entitlements and referrals — PRD

Status: Sol-authored revision for independent PRD review; specification and implementation not authorized by this document.

Author: GPT-6.1 Sol, medium reasoning, billing planning assignment. This revision independently defines the product requirements from repository evidence, coordinator decisions and review B1–B6. The earlier Luna-authored PRD and dispositions were inputs, not Sol-authored deliverables. The existing `prd-review.md` reviewed that earlier draft; it is not approval of this revision.

Repository: `f1shyfang/fastlane-proj`; inspected ref `MichaelF/slowlane-backend`. Program baseline supplied by coordinator: `b5849e0486fff6822d02d465f566d65da8d1bbbe`. Owned branch: `MichaelF/slowlane-billing`. Migration reservation: `0010`.

## 1. Outcome and scope

Replace billing fixtures with durable, authorized subscription state, credit accounting, entitlement decisions, usage and referral records. An actor sees truthful plan and capacity information; an authorized owner can initiate configured commercial operations; a product domain can obtain a price and reserve funds before starting work. Successful billable delivery consumes credits once. Unknown financial or provider state remains explicitly pending or unavailable.

Scope includes account/workspace billing links, subscriptions, plan and extra credit lots, atomic reservation and settlement, distinct usage meters, server entitlement checks, referral attribution and commission accounting, and existing billing/referral UI integration. Billing does not implement authentication, generation, publishing, ad execution, affiliate payouts or API keys. Those domains consume billing decisions. Payment and affiliate adapters must be real when enabled; absence of configuration is a supported unavailable state, not a completed live integration.

## 2. Observed experience and required behavior

The inspected UI is a replica. Its prices, balances, counters and limits are evidence of intended surfaces rather than commercial authority.

| Surface | Evidence | Required behavior |
|---|---|---|
| Sidebar and Home | 610 credits, shared by two workspaces, Plan ended | Authorized scope, actual available credits and plan status; no fixture fallback after load failure |
| Settings billing | Starter/Growth/Pro; monthly/yearly selector; Enterprise sizing; Choose plan | Configured server catalog, owner authorization, pending checkout, verified activation; unsupported offerings disabled with reason |
| Your spend | Plan/extra split, credit history, separate Relay fuel and storage | Available/reserved breakdown, expiration information, scoped history and separate meter units/periods |
| Manage billing/invoices | Replica modal says payments are disconnected | Configured provider portal/invoices for administrator; unavailable state otherwise |
| Members | Members use credits; owner changes plan or buys credits | Server authorization reflecting §3 |
| API/integrations | Paid-plan copy and connection-limit upgrade links | Shared server entitlement result; no access inferred from copy |
| Refer | Hardcoded personal link, zero totals, first-year promise and authoritative-totals claim | Authorized referrer link and verified totals only; pending/unavailable distinct from zero; remove authority claim when unreconciled |
| Feedback | Non-upgrade choices saved locally | Persist authenticated billing feedback if exposed as saved; do not imply external transmission |

Preserve the visual design and entry points. Loading, empty, permission-denied, insufficient-capacity, pending, provider-unavailable and failed states must be distinguishable. Displaying a price or opening a return URL cannot activate a subscription or grant credits.

## 3. Account ownership and privacy — B1

Provisional product decision, subject to root's final identity contract: one owner billing account may fund multiple explicitly linked workspaces. Joining a workspace does not join any pool. Workspace links require an authenticated owner with authority over both the billing account and workspace. Do not link workspaces owned by someone else by default.

| Actor | Permitted billing access |
|---|---|
| Billing account owner/authorized administrator | Account plan, aggregate credits, linked-workspace usage, financial history, checkout/portal/invoices, links and approved commercial changes |
| Current member of a linked workspace | Consume through authorized product operations; view that workspace's usage and a minimal applicable plan/capacity decision; no other workspace names/usage, account transactions, personal financial or referral details |
| Authorized referrer | Own referral link, attribution/commission summaries and approved payout-dashboard entry |
| Non-member or former member | No workspace billing read or spend access |

A member-facing capacity result may reveal enough shared availability to explain a blocked action; it must not disclose account ledger history or another workspace's consumption. A shared-count label is administrator-only if it reveals other workspace associations. Referral administration requires a separate explicit authorization; ordinary workspace ownership or membership does not confer control of someone else's personal referral identity.

Ownership transfer must not transfer subscription, payment credentials or personal referral information implicitly. Pending root's identity contract, stop new funded dispatches during a transfer or missing/invalid link; existing reservations remain attached to the originating account and are reconciled by trusted workers. On unlink/removal, deny new reservations immediately. Already dispatched jobs retain their original reservation and may settle once without restoring user access. No transfer operation deletes financial audit history or merges accounts automatically.

## 4. Commercial catalog and entitlement policy — B2, B5

The authoritative source is a versioned, server-controlled catalog approved by root, including provider identifiers, currency, prices/tax presentation, grant schedule, feature mappings, limits and effective dates. UI amounts are not executable defaults. Starter/Growth/Pro, monthly/yearly and Enterprise are candidate offerings; each is unavailable until its full mapping is approved. Yearly billing does not imply an invented annual amount, rounding rule or grant cadence.

Candidate generation actions are static/image generation and five-second video generation, based on the billing page. Their costs, output definitions and variant/retry rules remain unconfirmed. Relay chat/planning uses a separate fuel meter; storage uses bytes; campaigns, social accounts, workspaces and team members use separate capacity limits. No top-up package is currently confirmed. For every unconfigured billable action or package: show unavailable, issue no payable quote, perform no checkout or provider dispatch. Other domains may add action keys only through the agreed catalog contract. Advertising spend and social-account purchase prices are separate commercial flows, not implied generation-credit actions.

A valid quote binds the authorized account/workspace, action, cost-relevant inputs, units, catalog version, amount and expiry. The server revalidates it before reservation. Changed inputs, rate or expiry require a new quote and user confirmation before dispatch. A quote alone neither reserves funds nor guarantees later capacity. Idempotency reuse with a different payload fails explicitly.

All capacity allocation must be concurrency safe, including count limits and fuel where applicable. Existing resources survive a downgrade; new resource creation/gated execution is denied when over limit. Reading retained content and deleting/exporting one's authorized records must remain available without an active plan.

| Effective state | Read retained authorized content / workspace usage | New generation, Relay chat/planning, publishing or ads execution | Extra-credit use | API, connections, provisioning and numeric caps |
|---|---|---|---|---|
| Verified active plan, approved catalog | Allowed | Only explicitly mapped capability and sufficient meter/capacity | Only with approved action mapping and sufficient balance | Approved feature/limit mapping only |
| Verified cancel-at-period-end, paid period not ended | Allowed | Same as active until effective end | Same as active | Same as active |
| Checkout pending, unknown subscription state, no subscription, ended, canceled after effective end, unpaid or past due | Allowed | Denied; no implicit grace period | Retained but unavailable for gated execution | Deny new gated actions; show reason |
| Any state with missing mapping/cap/rate | Allowed within identity access | Affected operation unavailable | No guessed price | Unknown feature or limit unavailable, never unlimited |

Trial and grace policies are unconfigured and disabled. Captures for already dispatched operations continue under §5 even when new work is denied. The Starter/API contradiction (paid-plan API copy versus feature table exclusion) is unresolved: API access remains unavailable for any plan lacking an approved explicit mapping. Root must approve the final matrix and all numeric mappings before enabling them. A plan name or positive extra balance never bypasses the status gate.

## 5. Credits and successful delivery — B3

Credits are integer units with an auditable append-only financial history. Available spendable credits cannot be negative. Distinguish total unspent, held/reserved and available credits, and distinguish plan grants from purchased extras. Consume eligible plan lots before extras, earliest expiry first within plan lots; use a stable oldest-first order for equivalent extras. Extras do not expire under the intended UI policy. Plan expiration and monthly/yearly grant rules require approved catalog configuration; do not infer rollover or expiration from fixtures.

Reserve the quoted amount atomically before dispatch. The reservation binds a stable operation identity to an account, workspace, actor, action, input/rate version and resource/job reference. Concurrent attempts cannot overspend or reserve the same operation twice.

Capture exactly once only when the owning domain supplies verified successful billable delivery under the root-approved creative contract: the promised usable output is durably available to the authorized workspace. Provider acceptance, queue acceptance, elapsed time and a browser success claim are insufficient. Until this contract is finalized, generation charging cannot be enabled. Retries for the same promised output do not create a second charge; separately requested additional output requires a new quote and operation.

Release exactly once on verified definitive failure or confirmed cancellation before billable delivery. Cancellation after capture does not release or refund automatically. A timeout, worker crash, missing callback or ambiguous provider state moves the reservation to reconciliation hold; it is never automatically released merely because time passed. Reconciliation must query/correlate authoritative job evidence, retry safely, alert on aged holds and permit audited authorized resolution. The customer must see pending held funds rather than a false failure or spend.

Late successful evidence against a held reservation captures once. Definitive canceled/failed jobs must be fenced against later delivery; contradictory late success after a recorded release is quarantined for reconciliation rather than creating a new unapproved debit or exposing output for free. The implementation specification must define fencing and settlement recovery with creative. No ordinary client may submit settlement evidence.

If a reserved plan lot expires while work is pending, retain its hold until outcome. A successful originally authorized delivery captures that reservation; a release after expiration returns units to expired status, not new spendable credit. Expiration cannot release a hold and permit double use. Renewal never invalidates the reservation's original provenance or price.

## 6. Subscriptions, grants and reversals — B4

One active subscription per billing account. Duplicate checkout requests, duplicate provider deliveries and semantically duplicate payment/grant events must not yield duplicate subscriptions or credits. Payment activation, renewals and refunds derive from verified provider state, tolerate replay/reordering and support reconciliation. A signed event alone does not supersede a newer known provider state without checking its effective period/version.

Grant once per approved entitlement period and source; annual subscriptions require an explicit approved monthly grant schedule if that advertised behavior is retained. No annual multiplication or repeated grant on every webhook. Until approved, plan changes take effect at the next period boundary, with no immediate credit grant or proration. Provider adapters must enforce that policy or mark the change unavailable. Immediate upgrades, prorated grants and credit replacement remain unavailable until root approves their precise rules. Cancellation-at-period-end retains approved access through the paid period, then stops new gated work and retains content and extras.

Refund/chargeback treatment: revoke unspent credits from the reversed source; hold disputed reservations for reconciliation and deny new spend where a financial hold applies. If originating units were already spent, record the unrecoverable amount as an auditable debt/adjustment separate from spendable credits and block further paid consumption pending authorized resolution. Never make spendable balance negative, silently delete spends or confiscate unrelated extra lots. Reversal of a reversal requires verified source evidence and is idempotent. Commission reversals follow the same underlying payment provenance. Refund eligibility and cash payout execution remain provider/policy responsibilities, unavailable without approved authority.

## 7. Referrals — B6

Referrals belong to an explicitly eligible referrer identity/account, separately authorized from workspace membership. Generate an opaque stable code and canonical link only when attribution authority is configured. No copied hardcoded personal alias. First valid eligible attribution wins; no self-referral, overwrite or duplicate attribution. Attribution window, qualification and abuse review policy require approved configuration; until then new commission accrual is unavailable.

Provisional first-year policy for root approval: eligibility starts at the referred customer's first verified paid subscription service-period start, not every renewal or signup; use the half-open interval from that timestamp through its first UTC calendar-year anniversary. Eligible net subscription revenue is allocated to service within that interval; an annual invoice crossing the boundary cannot earn on later service. Exclude taxes, discounts, refunded/charged-back amounts, failed/unsettled invoices and credit top-ups unless explicitly approved. Commission rate, currency/rounding, provider identity mapping and settlement authority remain unconfigured; calculate no amount until approved. Preserve rule version and source evidence, and reverse proportionally on refund/chargeback without calling pending money paid.

Show separate referred signups, eligible paid customers, accrued/pending/reversed/paid commissions when authoritative data exists. Unknown totals are unavailable, not zero. The external affiliate dashboard may be linked only when configured and authorized; do not claim reconciliation or allow payout management without actual provider authority. An authorized referrer can see own data; members cannot see another person's attribution, commission or payout details. Account administrators see referral details only through explicit referral authority.

## 8. Acceptance and verification gates

1. Two linked workspaces may consume one authorized owner account without a member seeing the other workspace's identity, usage, finances or referrals. Membership in an unlinked workspace never funds it. Transfer/unlink blocks new dispatch and preserves recoverable existing settlements.
2. Sidebar, Home, billing and referral surfaces load persisted authorized state; no 610-credit or zero-commission fallback. Owner-only financial operations reject members server-side. Feedback success reflects a durable write.
3. Unknown plan, rate, action, cap, subscription or affiliate configuration produces an explicit reason and no provider dispatch, checkout, grant, accrual or fabricated success. API access obeys an approved mapping rather than conflicting fixture copy.
4. Concurrent reservations and capacity allocations cannot overspend/exceed limits. Same-key retries settle once; changed-payload retries fail. Balance and history reconcile to source events.
5. Verified usable delivery captures once; confirmed failure releases once. Cancel-after-capture does not release. Worker crash and timeout retain holds; aged holds surface for reconciliation. Late outcome, expiry during hold and renewal races preserve funds and audit provenance.
6. Checkout return cannot activate a plan. Duplicate/reordered events, parallel checkout and semantic payment duplicates produce one effective subscription/grant. Boundary plan changes and annual grant periods follow approved configuration only.
7. Refund of spent credits creates a financial hold/debt record without negative spendable balance; partial/unspent reversals and repeat deliveries do not over-revoke. Content retention and read access survive plan end.
8. First-year start/end, partial refunds, self-referral, duplicate attribution and referrer isolation are verified. Unconfigured affiliate integration remains unavailable; payout is never inferred from accrual.

Use isolated development/test PostgreSQL only. Do not migrate production, make live purchases, publish posts, run ad spending or exercise paid provider effects for verification. Automated local adapter fixtures may test transitions but must be identified as test evidence, never completed live acceptance.

## 9. Ownership, dependencies and next gate

Own `docs/slowlane/domains/billing/`, `apps/web/src/modules/billing/`, `apps/web/src/app/api/billing/` and migration prefix `0010`. Shared migration journal and UI integration ownership must be assigned/serialized by root. No branch switch or implementation now.

Root must finalize identity account/workspace links, role/transfer/removal semantics and minimal member-visible capacity projection; shared errors/database/auth contracts; creative operation, delivery proof, idempotency and cancellation/reconciliation contracts; commercial catalog/status matrix and financial/referral authority. Safe provisional policies above allow review and later specification planning, not production enablement.

Sequence: independent Sol medium review of this PRD → dispositions → Sol medium technical specification → independent Sol medium review/dispositions → Sol medium implementation plan persisted on owned branch → root GO → Luna high implementation → independent Sol medium implementation review and verification. Do not draft the specification until the coordinator returns the PRD gate result.

## 10. Evidence and provenance

Read independently through GitHub tools at program ref: `docs/slowlane/program.md` (including binding model correction), `docs/slowlane/domain-brief.md`, `apps/web/AGENTS.md`, and actual UI `apps/web/src/components/fastlane/{settings,app,extras,ui}.tsx`. Settings blob `a8f5babb109921c1a27a64c71d17d0e0515fcd7b`; app blob `11b25a466e56e8cdb62de75756d3b5277ef2e1cb`; extras blob `6157f5fbf81ce42aa0985fdd8b27f572b360094a`; ui blob `05d81e2cb935efba4109a2ac71b1b274d9484922`.

The earlier draft and independent `prd-review.md` were read as inputs. This revision replaces their unresolved scope and charging alternatives with explicit provisional rules, disabled unknowns and acceptance cases. No implementation, live adapter verification or repository mutation was performed by this author.
