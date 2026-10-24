# Social Account Provisioning — Product Requirements

Status: Revised after independent GPT-6.1 Sol medium review  
Owner: Social Account Provisioning  
Migration reservation: `0011`  
Base branch: `MichaelF/slowlane-backend`  
Owned branch: `MichaelF/slowlane-provisioning`

## 1. Purpose

Replace the warmed-account placeholder in Settings with a workspace-safe account provisioning flow that can present verified offers, record order intent and provider-confirmed outcomes, track stock, and assign delivered accounts to a workspace. This domain manages supplied warmed accounts; it does not connect social accounts for publishing or publish content.

The existing interface is under `/settings/warmed-accounts`. It currently shows TikTok and Instagram tabs, an empty state, a placeholder “Get a warmed account” notice, and a link to Billing. The adjacent `/settings/integrations` page manages ordinary connected publishing accounts and must remain a separate concept.

## 2. Users and jobs

- Workspace member: inspect verified offers, understand availability and order status, and view accounts assigned to their workspace.
- Workspace owner: initiate and cancel an eligible order request, and assign an eligible delivered account to the same workspace as the order, subject to finalized role and billing rules.
- Trusted supplier integration/operator: add source-backed inventory, reconcile ambiguous outcomes, and record supplier-confirmed fulfillment or cancellation. An ordinary workspace owner cannot create stock or assert payment/provider state. The operator authentication and authorization mechanism requires an Identity contract.

## 3. Outcomes

1. A user can distinguish a verified offer, an order awaiting payment/provider action, a confirmation pending reconciliation, a fulfilled account, and an unavailable integration.
2. Orders and assignments are durable, scoped to a verified workspace, and reflect only confirmed state transitions.
3. Available stock cannot be promised twice; local reservations are atomic and released only when external commitment rules permit.
4. No supplier, payment, account-delivery, warming, reach, or performance success is claimed without evidence from a configured provider or authorized, auditable operator action.
5. A delivered account is assigned only to its order workspace. Transfers between workspaces are deferred.

## 4. MVP scope

- TikTok and Instagram catalog offers with platform, descriptive attributes, price/currency, fulfillment notes, supplier/source reference, active status, source verification timestamp, and availability from verified inventory or an authoritative feed. A configurable freshness limit makes stale offers unavailable for ordering and requires current price/stock verification before commitment.
- One account per order. Workspace-scoped order records follow a validated lifecycle: `pending_payment` → `submitted` → `accepted` → `fulfilled`, with terminal outcomes `cancelled`, `rejected`, `expired`, and `refunded`; an ambiguous external result uses `confirmation_pending` or `reconciliation_required`. Only a finalized billing contract can confirm payment; supplier evidence can confirm acceptance/fulfillment; trusted operator action can record source-backed reconciliation.
- Reservations have an explicit expiry. Before external submission/commitment, cancellation or expiry releases local stock. After submission or acceptance, stock remains unavailable until supplier cancellation or reconciliation confirms release. A refund alone does not make a delivered account reusable; it remains unavailable until separately reconciled.
- Inventory units have platform, supplier reference, provisioning status, source evidence, and optional secret reference. Credentials are never stored in plaintext, returned in general catalog/account responses, or written to logs.
- Assignment of a fulfilled, unassigned unit to the order workspace; owner-authorized release or reassignment is limited to that same workspace and creates auditable history. Transfer to another workspace is out of scope.
- UI states for loading, verified availability, no offers, stale/unavailable offer, unavailable supplier/checkout, ordinary pending, confirmation pending, reconciliation required, terminal order state, inventory assignment, and recoverable failure.
- Idempotency for client order requests, supplier operations, inbound events, reconciliation, and assignment. Reuse of an idempotency key with changed input is rejected. Duplicate events and repeated assignment/release requests have no repeated effect; stale events cannot regress confirmed state.
- A timed-out or otherwise uncertain checkout/supplier request retains its existing operation reference, blocks duplicate attempts for that operation, and exposes a pending/reconciliation state. Retry is permitted only after authoritative lookup/event confirms the prior operation did not commit.
- Atomic local inventory reservation and unique active assignment. If a supplier cannot guarantee an atomic reservation, displayed availability is indicative and no specific account is promised until supplier confirmation.
- Migration `0011` for provisioning-owned tables and indexes only. Shared migration metadata edits are serialized by the program coordinator.

## 5. Actor/action rules

| Actor | Read catalog | Read workspace orders/accounts | Initiate/cancel order | Assign/release account | Add inventory or confirm provider state |
|---|---|---|---|---|---|
| Authenticated workspace member | Yes | Own workspace only | No | No | No |
| Authenticated workspace owner | Yes | Own workspace only | Yes, within eligible lifecycle | Yes, within the order workspace | No |
| Trusted supplier integration/operator | Source-backed operations only | Only as required for reconciliation | No customer-authorized purchases | No user assignment unless an audited provider action requires an explicit contract | Yes, with validated evidence |
| Unauthenticated/non-member actor | Public catalog only if product policy permits | No | No | No | No |

Identity must finalize workspace role checks and trusted integration/operator authentication before implementation. A supplier API boundary alone does not confer operator authority.

## 6. Out of scope

- Ordinary publishing account OAuth/connect/disconnect, publishing, scheduling, post labeling, analytics, or access to credentials used by publishing. Publishing owns those capabilities.
- Implementing a supplier marketplace, manufacturing/warming accounts, supplier selection algorithms, live supplier APIs, payment processing, refunds, or billing plans inside this domain.
- Any live purchase, payment, external order, or paid effect during development or verification.
- Cross-workspace transfers, account sharing, bulk orders, and administrative supplier console.
- Guaranteeing reach, audience quality, account longevity, compliance, or sales results. Copy may describe only verified supplier attributes and must avoid outcome guarantees.
- Using fabricated/demo stock or hard-coded provider success in production.

## 7. Acceptance criteria

1. The warmed-account page shows only offers backed by current verified source data; if no supplier/catalog source is configured, it shows an explicit unavailable state and does not invent offers or quantities. Each offer records verification time and stale offers cannot be ordered.
2. A user without authenticated membership in the target workspace cannot view its orders/inventory or request changes. A browser-selected workspace identifier alone grants no access.
3. Catalog and order queries are workspace-safe; source offers may be global only when curated as public catalog data and contain no customer credentials or tenant-private details.
4. Each order is quantity one and bound to one verified workspace. The destination for assignment must be that same workspace; cross-workspace transfer is rejected.
5. Creating an order is idempotent for a client request key. Replays with identical input return the original result; changed input using the same key is rejected. No retry creates duplicate checkout/provider operation or charge.
6. An order cannot be treated as paid, submitted, accepted, fulfilled, cancelled after commitment, or refunded unless matching billing/supplier/operator evidence has been validated and recorded.
7. Before supplier commitment, cancellation/expiry releases local reservation. After commitment, stock is held until supplier cancellation or reconciliation confirms release. Refund alone does not release a delivered unit.
8. Unknown external outcomes remain visibly pending/reconciliation required, preserve provider operation references, and cannot be retried until authoritative reconciliation resolves them. Duplicate and out-of-order events cannot repeat side effects or regress state.
9. A unit cannot be reserved by two open orders or assigned to two workspaces. Reservation and assignment operations handle concurrent requests atomically; provider stock is never promised when the supplier cannot reserve it.
10. A delivered unit cannot be assigned until fulfillment is confirmed. Assignment/release requires finalized role checks, records actor/time/reason, and repeated requests do not duplicate history.
11. Platform, offer identifier, verified price/currency, quantity, and order workspace are validated server-side; out-of-stock and stale-price requests fail without side effects.
12. UI actions communicate when checkout or a supplier is not configured, and never say an account was ordered, purchased, or delivered when only local intent exists.
13. Acceptance includes automated coverage for membership isolation, key mismatch, idempotency, inventory contention, transition validation, external uncertainty/reconciliation, assignment history, plus UI verification of empty, unavailable, stale, and configured states.

## 8. Dependencies and decisions requested

- **Identity:** finalize the shared server-side actor/workspace resolver, membership/role contract, error envelope, frontend workspace context, and trusted operator/integration authentication. Provisioning must not define a second auth path.
- **Billing:** define entitlement/limit checks, checkout initiation and payment confirmation contract, cancellation/refund handling, and idempotency ownership. Until available, checkout remains unavailable; an order intent is not a paid order.
- **Publishing:** define the durable contract for making an assigned warmed account available to publishing, including account lifecycle, ownership linkage, credential access boundary, and disclosure/label behavior. Provisioning must not implement connected-account publishing behavior or expose credentials through publishing reads.
- **Supplier operations:** identify actual supplier(s), catalog/stock authority, source freshness limit, reservation guarantee, order/fulfillment callback or reconciliation mechanism, and secure credential-delivery method. None are confirmed in the inspected repository. Without them, live order/fulfillment criteria are blocked.
- **Policy and legal review:** confirm platform and supplier terms for transfer/resale of prepared social accounts before enabling real sales or assignment.

## 9. Success measures

- Share of orders that reach a provider-confirmed terminal state with complete evidence and no duplicate request.
- Zero cross-workspace reads or assignments in authorization verification.
- Zero double reservations or double assignments under concurrent requests.
- Zero state regressions or duplicate effects from repeated/out-of-order events.
- User can identify whether availability and fulfillment are confirmed, stale, unavailable, or pending without inferring success from a toast or empty state.
