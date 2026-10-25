# Intelligence integration contracts requested

Status: implementation dependency request, not an activation claim. Current
production composition keeps research unavailable until the contracts below are
implemented and bound by the owning domains.

## Billing: provider research reservation and usage settlement

Current Intelligence port: `apps/web/src/modules/intelligence/application/research.ts`
exports `IntelligenceBillingPort` with these caller-transaction methods:

- `reserve(tx, { jobId, workspaceId, actorId, provider, purpose })` returns a
  stable `reservationId` and whether the request is billable. It must be called
  in the same idempotent transaction as durable job insertion so a failed queue
  insert rolls the reservation back, and a replay cannot reserve twice.
- `capture(tx, reservationId, usageReference)` settles only usage independently
  verified by Billing. Intelligence passes opaque provider usage references;
  the implementation must resolve those references to a trusted provider
  receipt/catalog rule and must not accept client-supplied amounts or arbitrary
  prices. Captures run in the same `AppTx` as fenced persistence of the resulting
  evidence batch. A stale/no-op fence performs no capture; any capture failure
  rolls back that batch and job completion.
- `reconcile(tx, reservationId)` returns `settled`, `release_safe`, or `unknown`
  after checking the provider outcome. Release is permitted only for the
  `release_safe` result and uses `release(tx, reservationId,
  "verified_not_dispatched")`. Unknown remains unresolved and is never treated
  as free or refunded.

Billing should provide the research-specific quote/catalog mapping and trusted
usage-reference lookup for the supported `meta_ad_library` and `tavily`
providers. There is no Intelligence quote ID, research price, unit count, or
creative-credit assumption today. Ordinary workspace CRUD does not depend on
Billing. Research submission and worker dispatch remain disabled until the
owner supplies this binding; setting environment readiness flags is
insufficient.

## Planning: correction and redaction invalidation consumer

Current Intelligence port: `apps/web/src/modules/intelligence/application/research-worker.ts`
exports `IntelligenceInvalidationConsumer.deliver(event)`. Events contain only
`id`, `workspaceId`, `generation`, `eventType` (`corrected` or `redacted`),
nullable `evidenceId`/`insightId`, and `destination`; they contain no source
claims or excerpts. The consumer must be idempotent by event ID and acknowledge
only after Planning has invalidated affected drafts/derived claims. Intelligence
marks the durable outbox row acknowledged and appends a content-free audit event
only after `deliver` succeeds, in a separately fenced workspace transaction.
Delivery followed by acknowledgement failure can retry the same event, so
idempotency is required. The consumer must preserve generation fencing so stale
events cannot overwrite newer accepted edits.

Planning should publish the destination-specific adapter and specify its
generation/claim invalidation semantics. Until then, pending outbox work remains
durable and the worker reports `invalidation_consumer_not_configured`; it does
not claim delivery.

## Performance/privacy boundary

No Performance-marketing consent or attribution contract is needed for ordinary
competitor/audience CRUD or public Meta Ad Library and Tavily source discovery.
The required private-data boundary is Planning's correction/redaction
invalidation contract above. Intelligence does not ingest ad-account data,
attribute conversions, or claim sentiment/trend synthesis from source discovery.

## Provider usage reference gap

The current Meta and Tavily adapters return source observations and request
identifiers, but do not return independently verified billable usage references.
Those request IDs are not silently treated as Billing receipts. Each future
Billing/provider adapter must document which response field or trusted server
lookup yields a stable verified usage reference. Until that exists,
`verifiedUsageReferences` is empty and a worker cannot settle the reservation.
