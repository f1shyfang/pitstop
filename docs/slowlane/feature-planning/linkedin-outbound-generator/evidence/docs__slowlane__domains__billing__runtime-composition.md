# Billing runtime composition contracts

Status: implementation contract published for root integration and independent Sol review. These exports are server-only and operate on an `AppTx` supplied by the owning domain. Billing opens no nested transaction for the consumer operations described here.

## Creative generation credits

`createBillingConsumerRuntime().generation` exposes `quote(tx, principal, configuredAction)`, `reserve(tx, identityPrincipal, { action, quoteId, inputs, idempotencyKey })`, `lookup(tx, identityPrincipal, operationId)`, `capture(tx, servicePrincipal, { operationId, jobId })`, and `release(...)`.

The quote result is Billing's `ConfiguredActionQuote` (`quoteId`, action, canonical input, input hash, units, catalog version and expiry). The reservation result includes `operationId`, state, units and replay status; `operationId` is the immutable `billing_operations.id` and the identifier Creative must persist with its job. Reservation also binds the original quote ID, action, normalized input hash, initiator, workspace, funding link, and credit amount. `lookup` accepts that precise operation ID and returns only its workspace-safe projection. Capture/release cannot accept caller-authored delivery strings: the runtime requires a genuine `creative.jobs.run` service capability and an injected Creative verifier that reads the persisted job, provider operation, provider request/evidence version, exact action and units, live lease/fence and terminal evidence on the same `AppTx`. Revoked users may settle only the already-persisted operation whose exact Creative proof passes; this path cannot quote, reserve, or dispatch.

The general transaction-aware `quote(tx, principal, input)` remains available to other configured actions. Catalog configuration is the only source of quote prices; this contract adds no commercial defaults.

## Provisioning cash purchase intent

`reservePurchaseIntentOnAppTx({ tx, identity, actor, workspaceId, binding, orderAuthority })` is the atomic local reservation primitive. It re-resolves current Identity membership on `tx`, requires current owner role, checks `operationId`, workspace, order, amount and currency against the immutable persisted Provisioning order through `orderAuthority.verifyPersistedOrder(tx, binding + initiatorUserId)`, then inserts `billing_purchase_payments` and its `billing_provider_outbox` row on the same transaction. Exact same-bound replay returns the existing evidence; changed operation/order/initiator/amount/currency fails closed. This function performs no payment-provider I/O. The later durable worker uses the already-stored intent and stable `purchase:<operationId>` provider key.

Generation credit operations and cash purchase intents use separate records and balances.

## Publishing connection capacity

The `publishing` runtime retains worker-only `confirmConnection`/`failConnection`/`releaseConnection`, requiring Publishing's genuine `publishing.jobs.run` capability and persisted lease/fence verifier. Interactive owner OAuth has separate `confirmOwnerConnection`, `failOwnerConnection`, and `releaseOwnerConnection` methods. They re-resolve the current owner on the supplied transaction and require the Publishing-owned `verifyAndAuditOwnerSocialConnection` callback to lock/check the persisted OAuth operation, connection, capacity reservation, provider result and connection version CAS and to append its audit on that same transaction. Its outbox receipt is nullable and must be present only when the transition actually queues durable follow-up work; pure database transitions do not manufacture one. Billing then transitions the matching capacity allocation and counters atomically. No worker capability or lease is created for an owner OAuth flow.

The Billing migration `0012_billing_resource_allocation_workspace_id_unique.sql` adds the non-deferrable unique constraint `billing_resource_allocations_workspace_id_unique` on `(workspace_id, id)`. Its SHA-256 is `643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de`. The Drizzle declaration uses the same constraint name. This preserves the existing UUID `id` type and key, and enables a tenant-scoped composite foreign key from Publishing without permitting cross-workspace references.

## Terminal proof adapters

Media upload and Research evidence verifiers are optional at composition time and are required only when their corresponding proof-bearing operation is invoked. Missing producer verification fails closed with `CONFIGURATION_UNAVAILABLE`; it does not prevent unrelated quote, entitlement or consumer composition. No adapter manufactures service identities or proof.

## Verification boundary

Provider calls remain outside database transactions. Deterministic provider fixtures exercise transport behavior; no live payment or publishing effects are part of this implementation. Real multi-session PostgreSQL verification remains root-owned and sequential. PGlite or mocked tests do not establish lock-contention acceptance.
