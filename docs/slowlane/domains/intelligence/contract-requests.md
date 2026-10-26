# Intelligence integration contracts requested

Status: partial source binding checkpoint; no paid execution or Planning invalidation is accepted as complete. Billing has a real quote/reservation and same-AppTx worker adapter wired. The source/provider and non-dispatch gaps below remain blocked.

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

The concrete Billing API at the inspected integration pin is
`createResearchBillingAdapter` / `createServiceResearchBillingAdapter` plus
Billing Identity authorization and service-context factories. Intelligence now
calls its approved `intelligence.research` quote/catalog reserve in the
caller-owned AppTx and wires worker capture/reconcile to the verified service
capability. The repository writes an immutable settlement proof with the
fenced result batch and reloads it through the resolver in the supplied AppTx.
No catalog price, units, provider usage, or credential values are inferred.

The current Billing resolver contract has an upstream mismatch: it requires
`providerRequestId`, `leaseToken`, and UUID `evidenceId` on all outcomes,
including `verified_not_dispatched`. Genuine pre-dispatch work has no provider
request ID or claimed lease. It also requires providerRequestId to equal the
usageReference for settlement. The minimum correction is a discriminated
outcome proof: billable carries independently verified provider request and
usage references plus a persisted batch and fence; stale/cancelled
zero-capture carries the exact terminal job/generation proof; not-dispatched
carries reservation/job and durable pre-dispatch status while allowing absent
request/lease fields; unknown forbids capture and release. Request correlation
must remain distinct from usage reference.

The Meta/Tavily adapters currently return no `billingUsageReference`, so
positive capture remains unavailable/unknown even with the real quote binding.
The existing producer protects against fabricated usage: it never treats
Tavily `request_id` as a meter. Research reservation attempts fail closed if
there is no approved catalog action/quote. Ordinary workspace CRUD does not
depend on Billing. No paid/live research acceptance is claimed.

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

Planning source at the root integration pin
`8ebb082bd36b2afc8c05270ae981445c58bdb7a9` exposes no destination-specific
consumer. Its current ports omit invalidation; the Identity runtime returns
null from `createVerifiedSnapshot` and marks approval verification
unavailable. No Planning persistence path for evidence/insight invalidation
was found. The exact needed producer is
`deliver(tx,event) -> { receiptId, appliedGeneration }`, atomically accept or
revoke affected claims, cancel dependent drafts, and reject stale events using
the generation fence. Until it is supplied, pending outbox work stays durable
and is never counted as delivered. Public Meta/Tavily source discovery and
ordinary CRUD remain independent of this private-claim consumer.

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
