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
Tavily's real response `usage.credits` is carried as provider usage units; the
approved catalog independently sets Slowlane cost. No catalog price is inferred
from provider units and no credential value is persisted.

The current Billing resolver contract has an upstream mismatch: it requires
`providerRequestId`, `leaseToken`, and UUID `evidenceId` on all outcomes,
including `verified_not_dispatched`. Genuine pre-dispatch work has no provider
request ID or claimed lease. It also requires providerRequestId to equal the
usageReference for settlement. Tavily's current Search API can satisfy that
equality only because `request_id` and its actual `usage.credits` arrive in
one response; the reference ID is not the meter. Other providers with a
separate usage lookup key need these fields separated. The minimum correction
is a discriminated outcome proof: billable carries provider correlation,
independently verified usage facts, persisted batch and fence;
stale/cancelled zero-capture carries the exact terminal job/generation proof;
not-dispatched carries reservation/job and durable pre-dispatch status while
allowing absent request/lease fields; unknown forbids capture and release.

The Tavily adapter now requests `include_usage: true` and validates the
bounded positive integer `usage.credits` alongside the same response's
`request_id`; it persists the request ID as a reference to that response and
the provider-reported credits separately as provider usage units. The request
ID by itself is correlation only and never authorizes capture. The approved
Billing catalog action sets Slowlane cost independently; Tavily credits are
not converted 1:1 into Slowlane credits. Missing or malformed usage yields no
billable proof. This follows Tavily's official Search API reference
(“include_usage”, response “usage.credits” and “request_id”):
https://docs.tavily.com/documentation/api-reference/endpoint/search

Meta Ad Library still supplies no verified billable usage receipt and remains
unknown/unsettleable. Research reservation attempts fail closed if there is no
approved catalog action/quote. Ordinary workspace CRUD does not depend on
Billing. No paid/live research acceptance is claimed.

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

Current provider reference evidence: Tavily's fixed Search endpoint supports
`include_usage: true` and returns `usage.credits` with `request_id` in the
same response. The adapter opts into the usage block, strictly validates its
positive bounded credit count, and carries the ID and meter separately through
the persisted settlement proof. Missing usage, missing request ID or invalid
meter values leave the job unbillable/unknown. Meta still has no independently
verified usage reference. No vendor usage unit is assumed to equal a
Slowlane/Billing credit.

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

## Identity: terminal service transaction after initiator revocation

The inspected `apps/web/src/lib/jobs/service.ts` helpers `withServiceWorkspaceMutation` and `tryWithServiceWorkspaceMutation` both require the recorded initiating user's current membership; worker completion, failure reconciliation, and expiry cleanup in Intelligence call the owner path. Once the initiator is revoked or removed, the worker cannot persist a terminal state or resolve the Billing service context even though the job and reservation were validly created. Intelligence does not fabricate an actor or bypass membership checks. Identity needs a narrow purpose-capability API for terminal work that locks the workspace, loads the immutable persisted job/reservation binding, and allows only completion, failure reconciliation, cancellation, or safe expiry reconciliation against that exact record. It must reject acceptance/new work, caller-selected initiators, and cross-workspace records. Billing must accept the corresponding service-context/evidence contract. Until those source-owned changes are available, affected reservations remain unknown; the code here does not claim revoked-initiator recovery.
