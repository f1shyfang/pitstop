# Initial purchase capture send admission — central design proposal

Planning source: GPT-6.1 Sol medium continuation_planning, inspected93fa00e4db7dac36ce8055838695b4764409738a; Billing/Provisioning equal436b477. Status: DESIGN PROPOSAL, not schema reservation/source GO. Publishing0013 stays reserved. Original migrations/metadata/history are immutable. No implementation/tests/database/provider calls are claimed.

## Existing failure and planning decisions

captureVerifiedPurchase checks an earlier service context, locks Payment, verifies delivery, reserves CaptureEffect/BillingOutbox, commits, then calls provider. Context lacks a durable workspace/membership/job-fence snapshot. Existing effects and outbox claims do not establish initial-send admission. Direct replay can GET then POST again; accepted C1b default outbox recovery correctly remains lookup-only.

Root accepts these two conservative planning semantics, subject to independent contract review: (1) a committed single-use send_started transition is the authorization linearization point, before HTTP; revocation winning the workspace fence before that commit denies sending, while later revocation cannot recall an already admitted request; (2) after send_started every crash/replay is uncertain and lookup-only, including a genuinely unsent process death. A missing commit acknowledgement yields no in-process permit. No promise of revocation-before-actual-HTTP prevention or remote cancellation is made.

Prepared admission grants no POST permission. A second transaction must revalidate current authority, financial/proof state and live job lease, CAS prepared→send_started, and commit; only its winning caller obtains a one-use in-process permit. Any persisted replay/restarted worker never receives another initial-send permit. Direct capture entrypoints must lose GET→POST fallback or they bypass this fence.

## Prospective representation, not reserved

Existing columns do not prove the complete tuple. Consider a separate future0014 table billing_purchase_capture_admissions after central metadata/schema gates. Field mapping and constraints need independent review before any reservation:

- Exact payment/operation/effect/request/Billing-outbox identity, workspace/order/original initiator, effect key.
- Current workspace version, owner/member identity and service purpose, derived from real Identity checks.
- Payment evidence version, positive exact amount/currency, verified authorization expiry.
- Provider, Checkout Session ID, separately verified PaymentIntent ID, exact current key purchase-capture:${operationId}:${requestId}.
- Original supplier event/revision/hash/timestamp and current order revision, derived from actual persisted proof.
- Actual dispatch job/outbox/event identity, handoff operation, lease owner/fence/expiry; callers cannot invent a job flag.
- Prepared/expiry times and monotonic state prepared/send_started/abandoned with send token/time set together only for send_started.

One original capture must never receive two send permissions. Exact uniqueness, historical retention/FK deletion behavior, expiry/replacement of abandoned preparation and whether separate attempt records are necessary remain open decisions. No fabricated admissions for legacy effects and no alteration of historical SQL/snapshots/ledgers. Identity membership is historical provenance rather than a deletion-cascading authority shortcut.

## Required lock and proof work

Candidate graph begins Identity workspace → Payment → CaptureEffect → Billing capture Outbox → Admission → Provisioning Order → operations/outbox → delivery witnesses → Unit. This is NOT ratified: current joined Event/Operation/Order FOR UPDATE plus later Payment/Unit/Reservation/Event locks must be replaced or proved explicitly against actual writers. Reservation release and event processing have writers; do not assume immutable MVCC witnesses. No acquisition after Unit may reverse an accepted graph. Preserve accepted terminal projection and C1b lookup contracts.

Before final send commit: genuine enabled service capability; current original initiator owner/member; exact current workspace version/owner/member; original Payment initiator/Order creator; locked Payment/effect/outbox/proof tuple; no cancellation/refund/quarantine; verified authorization and database-time expiry; exact live dispatch lease/fence; unchanged provider observation binding.

Provider GET observation occurs outside locks and must establish exact Checkout→PaymentIntent identity, capturable amount/currency and verified deadline. Current provider_payment_id is Checkout Session, not PaymentIntent. A typed observation contract is needed. Result persistence uses admitted identity and financial CAS. UNKNOWN stays lookup-only; cumulative paid/refunded facts remain monotonic. No new assignment/refund/publishing authority.

## Gates before source GO

Independently review actual field/producer availability and full lock graph. Ratify admission expiry/replacement, actual dispatch owner, Identity provenance producer, exact provider observation and supplier timing/protocol, table constraints/retention and new migration ownership after schema admission. Require atomic order composition separately. Keep default customer purchase unavailable.

Native acceptance needs independent-session barriers for revocation/admission, cancellation/refund, lease replacement, proof/workspace-version changes, duplicate send CAS, rollback and both crash sides of send commit. Test expired prep/auth, uncertain POST, success with lost response, zero POST from every recovery path, commit-ack loss and no provider I/O inside database transactions. A fresh guarded local target and explicit root scheduling are mandatory; none is granted here.
