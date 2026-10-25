# Billing server consumer contract

`apps/web/src/modules/billing/infrastructure/consumer-runtime.ts` is the server-only composition boundary for domain consumers. Each operation receives the caller's `AppTx`, resolves either the authenticated Identity actor or a capability checked `ServiceWorkspaceContext` on that same transaction, then calls Billing's existing transaction-aware application API. The facade never starts a transaction.

## Consumers

| Consumer | Facade entry point | Authoritative implementation |
| --- | --- | --- |
| Configured action quote | `quote(tx, principal, input)` | `issueConfiguredActionQuoteInTransaction` reads the current approved catalog price and writes quote evidence in `tx`. |
| Generation reservation lookup | `lookupGenerationReservation(tx, principal, operationId)` | A membership-only Identity context resolver and `lookupGenerationReservationInTransaction` permit the caller to read the old operation projection after the original funding link closes or the same workspace is rebound. The projection contains no other account's balance or account identifier. |
| Analytics | `analyticsEntitlement(tx, principal)` | `resolveAnalyticsEntitlementInTransaction` returns the approved catalog policy version. |
| Media quota | `mediaQuota.reserve/commit/release/lookup(tx, principal, ...)` | `createMediaQuota` transaction methods share existing storage occupancy and default to `resolveStorageCapForAuthorizedScope`, which reuses Billing's approved-plan entitlement rules. A test-only override is optional. |
| Publishing capacity | `publishing.requireEntitlement/reserveConnection(tx, principal, ...)` | `createPublishingCapacity` transaction methods enforce the approved publishing plan and shared connection occupancy. |
| Research | `research.reserve/capture/release/reconcile(tx, ...)` for authenticated calls; `researchForService(context)` for jobs | `createResearchBillingAdapter` issues the configured `intelligence.research` price and verifies Intelligence-owned job evidence. The service adapter is pinned to its genuine `ServiceWorkspaceContext`. |

Terminal media and publishing operations are intentionally separate from user-scoped calls. Their typed facts include a live service capability, and the required verifier callbacks must reload the consuming domain's persisted operation, workspace, provider request, lease, and fence and append the terminal audit using the same `AppTx`. Research's required resolver has the same same-transaction evidence responsibility. The facade does not manufacture evidence, an authority string, or a service capability.

## Identity and transaction rules

- For user requests, pass `{ kind: "identity", actor, workspaceId }`. The shared Identity resolver confirms that the actor is current, locks the workspace row, reads the current membership and owner version, and checks the active Billing link in the supplied transaction.
- For service work, pass `{ kind: "service", context }` from `withServiceWorkspaceMutation`. The shared service resolver validates the capability, initiator membership, current role and owner version, and active Billing link in the supplied transaction.
- For reservation lookup, the shared operation-lookup authorization checks current membership and the original workspace owner version without requiring an active funding link.
- Do not pass a transaction that has already been closed. Do not call transaction-opening `.forWorkspace()` media methods from this boundary; the facade uses the corresponding `*InTransaction` methods.
- Provide actual domain evidence resolvers in production composition. Test stubs that throw are not production evidence sources. The storage entitlement resolver is supplied by Billing and reads the approved catalog on the same transaction.

## Research evidence producer binding

The Billing adapter requires an Intelligence-owned `ResearchEvidenceResolver<Tx>` with this contract:

```ts
(tx: Tx,
 input: {
   reservationId: string;
   usageReference?: string;
   intent: "capture" | "verified_not_dispatched" | "reconcile";
 },
 capability: ServiceCapability) => Promise<{
   operationId: string;
   workspaceId: string;
   initiatorUserId: string;
   providerRequestId: string;
   jobId: string;
   evidenceId: string;
   outcome: "billable" | "zero_capture" | "not_dispatched" | "unknown";
   leaseToken: string;
   fenceVersion: number;
   provider: string;
   purpose: ResearchPurpose;
   reason?: string;
   units?: string;
 } | null>
```

The producer must load provider, purpose, operation, initiator, workspace, provider request, and current lease/fence from the persisted Research job on `tx`; it must not copy these from caller input. It must prove exact evidence freshness and return `null` or `unknown` when proof is stale or ambiguous. Only `stale` or `cancelled` zero-capture results permit release; no-billable-usage and unknown outcomes do not release a hold automatically. Billing compares the proof again within the settlement transaction and updates the actual credit ledger there. For service jobs, construct a request-scoped adapter with `researchForService(genuineServiceWorkspaceContext)`; do not retain a service context across requests.
