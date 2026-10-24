# Social Account Provisioning PRD
Status: Sol-authored review candidate; implementation gated on coordinator GO.
Author provenance: GPT-6.1 Sol, medium reasoning, final planning author. Earlier GPT-6 Luna draft and its dispositions are inputs only, superseded by this independently authored PRD. Base MichaelF/slowlane-backend; owned branch MichaelF/slowlane-provisioning; migration 0011.

## Problem and evidence
Settings /settings/warmed-accounts currently offers TikTok/Instagram tabs, an empty account list, a local notice on “Get a warmed account”, and a Billing link. app.tsx delegates to settings.tsx; its browser workspace string is not authorization. Integrations links here but owns connected publishing accounts. Existing copy promises audience reach without evidence; replace it with factual supplier attributes. domain-brief.md defines ordering and assignment separately from publishing. apps/web/AGENTS.md requires installed Next.js guidance before code work.

## Users and outcomes
Members read their workspace orders and supplied accounts plus a curated, non-secret catalogue. Owners may request quantity-one orders, eligible cancellation, and assignment/release inside the order workspace. A trusted service/operator may ingest evidence and reconcile suppliers; workspace ownership never grants stock creation, payment confirmation or reconciliation authority. Operator actions require separately authenticated capabilities from Identity and audited evidence. No administrative UI is required.

MVP persists verified offers, immutable order quotes, inventory, reservations, supplier operations, evidence, assignments and audit history. It cannot manufacture accounts, simulate purchases, or claim an integration works without configuration. No configured supplier means catalogue unavailable and purchase disabled. Verified zero stock is a different state. Missing Billing means checkout unavailable, without creating a paid order.

## Product rules
1. All customer reads/writes require server-resolved authenticated workspace membership. Owner checks apply to mutations. Orders bind permanently to that workspace; delivered units can only be assigned there. Cross-workspace transfer is deferred. No client-selected ID grants authority.
2. Offers require source, verification time, freshness deadline, platform, price in integer minor units/currency, and factual attributes. Order submission revalidates offer version, price, entitlement and stock. Stale or changed quotes fail before commitment. One account per order.
3. Local verified units are reserved atomically. Supplier feed availability without guaranteed reservation is labelled indicative; no specific account is promised before authoritative confirmation. Expiry only releases a reservation when no external operation could have committed.
4. Model fulfillment separately from money and uncertainty. Fulfillment: pending, submitted, accepted, fulfilled, cancelled, rejected or expired. Payment: pending, confirmed, failed, refund_pending or refunded. Recovery: clear, confirmation_pending or reconciliation_required. Refund does not rewind fulfillment or free inventory.
5. Owner cancellation before external dispatch fences dispatch and requests Billing cancellation/refund as applicable. After possible dispatch, cancellation is a request only; supplier-confirmed cancellation/noncommitment is needed before release. Fulfillment winning a cancellation race stays fulfilled and needs reconciliation; no automatic resale.
6. External timeouts retain the operation ID and reservation. Repeated user actions return the existing operation, never another purchase. Retry dispatch only with the same supported supplier idempotency key or authoritative proof that the original never committed. Unknown, contradictory and out-of-order events are durable and reconciled rather than guessed successful.
7. A fulfilled unit can be assigned once, only with confirmed payment or explicit Billing authorization. Release disables its publishing eligibility but does not return it to general stock; same-workspace reassignment requires eligibility recheck. No plaintext credentials in browser responses, database general columns, or logs; only restricted secret references.
8. Assignment means provisioned ownership, not publish readiness. Publishing separately establishes connection, consent and disclosure eligibility through a coordinator-approved contract. No implicit posting or OAuth success.

## Acceptance
- Reloads show persisted workspace orders/accounts; workspace switch cancels old reads and cannot display prior workspace data.
- Non-members cannot enumerate objects; members cannot mutate; owners cannot act as operators. Service callbacks cannot select arbitrary workspace ownership.
- Concurrent orders cannot reserve one unit twice; concurrent assignments cannot activate two bindings.
- Equal idempotent requests replay the original result; changed payload with the same key conflicts. Retries and duplicated events cannot duplicate purchases, refunds, assignment history or handoff.
- Cancellation, expiry, payment failure, late payment, late fulfillment and refunded fulfillment preserve the above invariants. Late paid evidence for a cancelled/expired order creates a refund/reconciliation task and never dispatches it.
- Missing/stale source, sold out, missing checkout, loading, forbidden, pending, uncertain, cancellation requested, refund pending, fulfilled-unassigned, assigned and recoverable errors have distinct UI states. A toast alone is not durable success.
- Verification includes isolated PostgreSQL contention tests, authorization tests, event permutation/recovery tests and browser UI checks. Development uses explicit test fixtures only; no supplier purchases, payments, production migrations or publishing.

## Dependencies and limits
Coordinator must finalize Identity actor/workspace/owner and trusted operator capabilities, error envelope, database and frontend context; Billing quote/entitlement/payment/refund evidence and idempotency contracts; Publishing assignment eligibility/revocation and secret boundary. Actual supplier, freshness policy, reservation guarantee, signed events, lookup and credential delivery remain unspecified. Adapter contracts and unavailable states can be implemented after GO; live supplier acceptance remains blocked until these are supplied. Shared UI edits and migration journal ownership require coordinator allocation. No new auth or billing implementation belongs here.
