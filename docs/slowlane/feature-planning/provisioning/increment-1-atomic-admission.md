# Provisioning increment 1: atomic admission boundary

Implementation note for the bounded order-admission increment. This does not enable production
purchases or certify supplier/vendor integration.

## Behavior

- The authenticated owner workspace transaction remains the transaction owner and is typed as
  `AppTx` through the order service and repository boundary.
- The repository first claims or replays the canonical create request. An exact committed replay
  returns its original order before supplier readiness, entitlement, offer freshness, or stock
  checks. A changed body conflicts, and Identity still checks current owner access before replay.
- New admission checks versioned typed supplier, entitlement, and currency decisions. An explicit
  entitlement exclusion is forbidden; absent supplier, plan, or currency policy is unavailable.
  The default runtime binds the existing Billing supplied-AppTx purchase-intent producer but
  leaves those decisions unavailable because no approved mappings are configured.
- The real Billing producer writes the immutable pending intent and Billing checkout outbox on
  the same `AppTx` as the Provisioning order, request, stock hold, checkout operation, audit, and
  Provisioning outbox. No provider transport runs inside this transaction.
- Provisioning `payment.reserve` jobs only look up the already committed Billing intent. A
  pending Billing checkout stays `payment: pending`, finishes the reconciliation lookup, and
  does not create supplier submission work. The Billing checkout outbox remains the sole creator
  of the provider checkout intent.

## Current release boundary

New default-runtime admission remains unavailable until approved versioned supplier, Billing
purchase-entitlement, and supported-currency mappings are supplied. Missing configuration is not
interpreted as an eligible plan or currency. Existing owner-authorized order reads and exact replay
do not require those mutable dependencies. Existing settlement adapter operations remain separate
from atomic admission.

## Focused evidence

`runtime.atomic-order.postgres.integration.test.ts` exercises the actual Next POST route and
default handler runtime against isolated PGlite schema state, including outage replay, changed-body
conflict, owner removal, same-AppTx Billing intent/outboxes, and rollback after Billing writes.
`repository.integration.test.ts` retains PGlite lifecycle coverage and has guarded native PostgreSQL
tests that use random temporary schemas and drop them afterward.

The exact command logs for this increment are retained in `/tmp/backend-atomic-order-increment1-*`
for the implementation handoff. PGlite is semantic evidence, not proof of production configuration
or external provider behavior.
