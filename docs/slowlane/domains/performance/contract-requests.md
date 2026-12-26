# Performance consumer contracts and wiring status

This file records the exact consumer types exported by this branch and the runtime owner bindings still required. Names/signatures below mirror the current TypeScript sources. Billing now resolves analytics access through its approved catalog on the caller's AppTx; Publishing verifies YouTube placements for signed touchpoint imports. Advertising placement authority remains open.

## Billing entitlement

Performance exports `PerformanceEntitlementPort` from `infrastructure/identity-runtime.ts`:

```ts
type PerformanceEntitlementPort = (input: {
  transaction: AppTx;
  workspaceId: string;
  userId: string;
  serviceContext?: ServiceWorkspaceContext;
}) => Promise<{
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
  policyVersion: string | null;
  effectiveAt: string | null;
}>;
```

`createPerformanceWorkspaceRoute` defaults to `performanceBillingEntitlement`, which calls Billing's `resolveAnalyticsEntitlementInTransaction` against its exact identity consumer context on the supplied transaction. The identity actor or genuine fenced service context is resolved on that same `AppTx`; no Performance-specific plan-name inference is used. A denied or unavailable Billing decision is not entitled. Performance preserves Billing's `policyVersion` string and decision verbatim in its request context.

## Provider connections and placements

Performance exports `PerformanceConnectionLookupPort` from `infrastructure/worker.ts`:

```ts
type PerformanceConnectionLookupPort = {
  resolve(input: {
    transaction: AppTx;
    context: PublishingOwnerContext;
    sourceId: string;
  }): Promise<ProviderConnection | null>;
};
```

`ProviderConnection` is exported by `infrastructure/provider-adapter.ts` with fields `sourceId`, `provider`, `externalAccountId`, `accessToken`, optional `apiVersion`, and optional `reportingTimeZone`. Performance exports `createPublishingPerformanceConnectionLookup(accounts)` from `infrastructure/publishing-connection.ts`, which adapts Publishing's `PerformanceAccountPort.resolve(tx, PublishingOwnerContext, {sourceId})`, retaining the genuine fenced service context and rejecting incomplete provider bindings. Publishing's current branch declares `PublishingOwnerPorts.performance` as a nullable slot and the port's result includes provider, external account ID, access token, API version and reporting timezone; no resolver implementation/runtime binding is present in that branch snapshot. `unavailablePerformanceConnections()` therefore remains the production job handler default until Publishing supplies that implementation and wires the slot. Provider adapters themselves are implemented for Meta Graph Insights and YouTube Analytics with deterministic protocol tests.

`ProviderObservation.counterEpoch` is an optional opaque value for cumulative counters. A provider adapter must keep it stable for a continuous counter and change it when the provider resets that counter. Performance computes a cumulative delta only from exact query-start and query-end snapshots with the same provider, metric, definition, dimensions, currency and epoch; missing boundaries, mismatched epochs and negative deltas remain unknown. Current Meta and YouTube adapters return interval observations and do not claim cumulative support.

Performance exports `PerformancePlacementPort` from `domain/contracts.ts`:

```ts
assertPlacements(context: PerformanceActorContext, sourceId: string, clicks: readonly {placementId: string; clickedAt: Date}[]): Promise<void>;
```

The signed touchpoint handler uses the current workspace owner service context to verify the configured YouTube Analytics account and credential binding under the import transaction. Publishing checks every distinct placement against the current approved, published YouTube Shorts snapshot on that account. Approval, scheduled time and the local observation of a public result must precede or match the click time. The YouTube worker stamps the published placement with the database clock. This conservative bound can exclude clicks while public confirmation is pending. An unknown or unrelated placement rejects the entire batch. Coverage-only imports still require an active binding. Sources without a supported placement authority, including Meta, remain unavailable (503). Operators must supply a matching source token namespace and grant. This path does not provision an external event producer.

## Conversion and touchpoint imports

Performance exports `PerformanceImportAuthorityPort` from `domain/contracts.ts`:

```ts
authorize(
  request: Request,
  operation: "conversions" | "touchpoints" | "adjustments",
  sourceId: string,
): Promise<{
  context: PerformanceActorContext;
  sourceId: string;
  tokenNamespaceId: string | null;
  consentGeneration: number;
  attributionAllowed: boolean;
}>;
```

The default is `performanceImportAuthority`, reachable only inside the dedicated signed import route; browser sessions, including workspace owners, are not source-import authority. `PERFORMANCE_SOURCE_IMPORT_GRANTS` is a server-only JSON array of `{sourceId,workspaceId,initiatorUserId,tokenNamespaceId,enabled,operations,secret}` records. `secret` is exactly 32 bytes encoded as 64 lowercase hex digits; disabled or missing grants fail closed. Each POST includes `Authorization: Bearer <INTERNAL_JOB_TOKEN>` scoped by Identity to its existing `performance.jobs.run` purpose, `X-Performance-Source-Id`, `X-Performance-Timestamp` (canonical Unix milliseconds), `X-Performance-Nonce` (16–128 base64url characters), `X-Performance-Signature` (64 lowercase hex digits), and `Idempotency-Key`. HMAC-SHA256 covers the protocol version, source ID, method, exact pathname, timestamp, nonce, raw-body SHA-256 and idempotency key, separated by LF. Requests have a five-minute clock window, reject query strings/duplicate-like combined headers/encoded bodies, and cap raw JSON at 1 MiB. The route binds the configured initiator as an owner through Identity's `withServiceWorkspaceMutation`; it rechecks the active persisted source, configured namespace, analytics entitlement and current consent generation in the same `AppTx`. `(workspace,source,nonce)` is durably unique and bound to operation, request hash and idempotency key; exact retries return the repository's stored idempotent result, while conflicting reuse returns 409. Native PostgreSQL replay/race validation remains pending.

## Planning recommendation acknowledgement

Performance's `PlanningHandoffPort` forwards the exact shared `AppTx`, genuine Identity `WorkspaceContext`, and typed Planning command to `acceptRecommendation(tx, context, command)` from `@/modules/planning/application/accept-recommendation`. The production adapter is bound by default; it does not create a nested transaction.

Accepted decisions use their immutable decision UUID as Planning's request key and recommendation ID. The payload carries the learning evidence hash as `sourceVersion`, the same evidence hash for receipt validation, a bounded evidence-backed objective suggestion, and the current locked workspace version as `authorizationVersion`. Planning rechecks the genuine actor inside that transaction and persists the campaign draft, receipt, and audit event. Performance marks the decision handed off only after it receives that durable acknowledgment. Native database verification of this latest adapter binding remains pending.

## Identity service jobs and erasure

The runner uses Identity's `requireServiceCapability(request, "performance.jobs.run")`, `serviceCapabilityForCli("performance.jobs.run")`, and `withServiceWorkspaceMutation(capability, { workspaceId, initiatorUserId }, "owner", run(tx))`. It accepts persisted job IDs and bounded limits only; the stored initiator is rechecked as a current workspace owner for every scoped operation. Billing's analytics entitlement implementation is available and bound to interactive and signed-import calls. The job runner still needs to call that entitlement for each persisted service initiator before connector work; the Publishing source/credential resolver remains unavailable until its producer runtime slot is implemented and bound.

## Browser sync

The Analytics dashboard selects an active persisted source, posts a bounded date range with a fresh `Idempotency-Key`, and exposes the persisted sync status. Queueing only records the request; it does not assert provider connectivity. The default job runtime still uses `unavailablePerformanceConnections()` until Publishing supplies and binds its `PerformanceAccountPort` implementation, so provider work remains unavailable in this checkout.

Identity should call Performance's exported `erasePerformanceWorkspace(tx: AppTx, workspaceId: string)` inside the same fenced workspace-erasure transaction before removing the workspace. The method deletes Performance-owned metric, conversion, attribution, consent, decision, job, outbox, request-key and retention data without opening a second transaction. The export exists; Identity has not wired the hook in this checkout.
