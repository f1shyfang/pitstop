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
  Intelligence currently rejects a trusted `billable: false` result before
  enqueue with `nonbillable_research_not_supported`; the reservation transaction
  rolls back. There is no producer-approved nonbillable dispatch or settlement
  path, and no provider is presumed free. Billing must publish an explicit
  authorized nonbillable research contract before Intelligence can support one.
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
exports `IntelligenceInvalidationConsumer.deliver(tx, event)`. Events contain only
`id`, `workspaceId`, `generation`, `eventType` (`corrected` or `redacted`),
nullable `evidenceId`/`insightId`, and `destination`; they contain no source
claims or excerpts. The consumer runs inside the caller's `AppTx` after Identity
has locked and authorized the workspace. It must atomically apply the correction
or redaction in Planning and return `{ receiptId, appliedGeneration }`. The
receipt must be stable and idempotent by event ID; `appliedGeneration` must be at
least the source event generation. Intelligence records the receipt ID and
generation in the durable outbox row and appends a content-free audit event in
that same transaction. Transaction rollback retries the same event without
partially accepting or acknowledging it. Planning must define how accepted
claims are revoked, drafts are cancelled, and generation fences reject stale
events.

Planning should publish the destination-specific adapter and specify its
generation/claim invalidation semantics. Until then, pending outbox work remains
durable and is reported as pending; it is never counted as delivered. Public
Meta/Tavily discovery is not blocked only because this private-claim consumer is
absent.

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

## Planning audience client handoff

The existing component export is
`AudienceClient({ notify: (message: string) => void })` from
`apps/web/src/modules/intelligence/presentation/client.tsx`. It uses the shared
Identity `WorkspaceProvider` and `useWorkspaceApi`; it does not export the
planned `AudienceDrawer` or `AudienceList` names. The API is
`GET /api/intelligence/workspaces/:workspaceId/audiences` for members, returning
`{ setVersion, items: [{ id, name, description, position, version }] }`, and
owner-only atomic `PUT` to the same path with
`{ expectedSetVersion, items: [{ id?, clientRowKey?, name, description? }] }`.
The response has the new set version and stable IDs/versions for every saved
row. `clientRowKey` is client-only correlation for a newly drafted row. The
client keeps drafts local until Done, sends the whole ordered set once, and
Discard drops local edits. A set-version conflict requires a fresh read and
explicit user resolution; it must not silently overwrite the newer set.

Planning owns the strategy workspace integration and should use stable audience
IDs plus the returned set/version snapshot. A referenced ID that is absent from
the latest member-visible set must be treated as missing (404/stale selection),
and archived rows are omitted from the current audience response. Root owns the
shared shell/provider mount; Intelligence does not own `strategy.tsx`.
