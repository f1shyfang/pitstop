# Social Account Provisioning — Product Requirements

Status: Draft for independent review  
Owner: Social Account Provisioning  
Migration reservation: `0011`  
Base branch: `MichaelF/slowlane-backend`  
Owned branch: `MichaelF/slowlane-provisioning`

## 1. Purpose

Replace the warmed-account placeholder in Settings with a workspace-safe account provisioning flow that can present verified offers, record order intent and provider-confirmed outcomes, track stock, and assign delivered accounts to a workspace. This domain manages supplied warmed accounts; it does not connect social accounts for publishing or publish content.

The existing interface is under `/settings/warmed-accounts`. It currently shows TikTok and Instagram tabs, an empty state, a placeholder “Get a warmed account” notice, and a link to Billing. The adjacent `/settings/integrations` page manages ordinary connected publishing accounts and must remain a separate concept.

## 2. Users and jobs

- Workspace owner or authorized member: inspect available warmed-account offers, understand the offer and availability, and see orders and accounts assigned to their workspace.
- Workspace owner: initiate a request for an offer and choose a destination workspace when an account is ready to assign, subject to finalized role and billing rules.
- Provisioning operator/provider integration: reconcile incoming stock and order fulfillment with auditable source references. This is an integration responsibility; no operator console or supplier behavior is assumed to exist today.

## 3. Outcomes

1. A user can distinguish a verified offer, an order awaiting payment/provider action, a fulfilled account, and an unavailable integration.
2. Orders and assignments are durable, scoped to a verified workspace, and reflect only confirmed state transitions.
3. Available stock cannot be promised twice; concurrent reservations are safe and reversible when an order expires or is cancelled.
4. No supplier, payment, account-delivery, warming, reach, or performance success is claimed without evidence from a configured provider or verified operator action.
5. A delivered account can be assigned to one workspace at a time and can be reassigned only through an authorized, audited transition.

## 4. MVP scope

- Catalog offers for TikTok and Instagram with platform, descriptive attributes, price/currency, fulfillment notes, supplier/source reference, active state, and availability derived from verified inventory or an authoritative supplier feed.
- Workspace-scoped order records and a clear order lifecycle: `pending_payment` → `submitted` → `accepted` → `fulfilled`, with supported terminal outcomes `cancelled`, `rejected`, `expired`, and `refunded`. Only the billing/provider contract may confirm payment; only supplier evidence may confirm acceptance and fulfillment.
- Inventory units with a platform, supplier reference, provisioning status, and optional credential secret reference. Credentials must not be stored in plaintext, returned in general account/catalog responses, or written to logs.
- Explicit assignment from a fulfilled, unassigned inventory unit to a workspace and release/reassignment with owner authorization and audit history.
- UI states for loading, verified availability, no offers, unavailable supplier/checkout, order status, inventory assignment status, and recoverable failures.
- Idempotency for order submission and provider event/reconciliation processing. Enforce atomic inventory reservation, uniqueness of active assignment, and validated state transitions.
- Migration `0011` for provisioning-owned tables and indexes only. Shared migration metadata edits are serialized by the program coordinator.

## 5. Out of scope

- Ordinary publishing account OAuth/connect/disconnect, publishing, scheduling, post labeling, analytics, or access to credentials used by publishing. Publishing owns those capabilities.
- Implementing a supplier marketplace, manufacturing/warming accounts, supplier selection algorithms, live supplier APIs, payment processing, refunds, or billing plans inside this domain.
- Any live purchase, payment, external order, or paid effect during development or verification.
- Guaranteeing reach, audience quality, account longevity, compliance, or sales results. Copy may describe only verified supplier attributes and must avoid outcome guarantees.
- Using fabricated/demo stock or hard-coded provider success in production.
- Cross-workspace assignment, account sharing, and bulk purchases for MVP.

## 6. Acceptance criteria

1. The warmed-account page shows only offers backed by current verified source data; if no supplier/catalog source is configured, it shows an explicit unavailable state and does not invent offers or quantities.
2. A user without authenticated membership in the target workspace cannot view its orders/inventory or request changes. A browser-selected workspace identifier alone grants no access.
3. Catalog and order queries are workspace-safe; source offers may be global only when curated as public catalog data and contain no customer credentials or tenant-private details.
4. Creating an order is idempotent for a client-supplied request key. Replays return the original order and do not duplicate a supplier request or charge.
5. An order cannot be treated as paid, submitted, accepted, fulfilled, or refunded unless the matching billing/supplier/operator evidence has been validated and recorded.
6. A unit cannot be reserved by two open orders or assigned to two workspaces. Reservation and assignment operations handle concurrent requests atomically.
7. A delivered unit cannot be assigned until fulfillment is confirmed. Assignment and reassignment require finalized role checks, record actor/time/reason, and preserve prior assignment history.
8. Platform, offer identifier, price/currency, quantity, and destination workspace are validated server-side; out-of-stock and stale-price requests fail without side effects.
9. UI actions communicate when checkout or a supplier is not configured, and never say an account was ordered, purchased, or delivered when only local intent exists.
10. Acceptance includes automated coverage for membership isolation, idempotency, inventory contention, transition validation, and assignment history, plus UI verification of empty, unavailable, and configured states.

## 7. Dependencies and decisions requested

- **Identity:** finalize the shared server-side actor/workspace resolver, membership/role contract, error envelope, and frontend workspace context. Provisioning must not define a second auth path.
- **Billing:** define entitlement/limit checks, checkout initiation and payment confirmation contract, cancellation/refund handling, and idempotency ownership. Until available, checkout remains unavailable; an order intent is not a paid order.
- **Publishing:** define the durable contract for making an assigned warmed account available to publishing, including account lifecycle, ownership linkage, and disclosure/label behavior. Provisioning must not implement connected-account publishing behavior or expose credentials through publishing reads.
- **Supplier operations:** identify actual supplier(s), catalog/stock authority, order/fulfillment callback or reconciliation mechanism, and secure credential-delivery method. None are confirmed in the inspected repository. Without them, live order/fulfillment criteria are blocked.
- **Policy and legal review:** confirm platform and supplier terms for transfer/resale of prepared social accounts before enabling real sales or assignment.

## 8. Success measures

- Share of orders that reach a provider-confirmed terminal state with complete evidence and no duplicate request.
- Zero cross-workspace reads or assignments in authorization verification.
- Zero double reservations or double assignments under concurrent requests.
- User can identify whether availability and fulfillment are confirmed, unavailable, or still pending without inferring success from a toast or empty state.
