# Performance consumer contracts and wiring status

This file records the exact consumer types exported by this branch and the runtime owner bindings still required. Names/signatures below mirror the current TypeScript sources. The API currently fails closed when an owner integration is not injected or Billing has no analytics entitlement capability.

## Billing entitlement

Performance exports `PerformanceEntitlementPort` from `infrastructure/identity-runtime.ts`:

```ts
type PerformanceEntitlementPort = (input: {
  transaction: AppTx;
  workspaceId: string;
  userId: string;
}) => Promise<{ entitled: boolean; version: number }>;
```

`createPerformanceWorkspaceRoute({ entitlement })` calls it inside Identity's shared tenant `AppTx` and workspace fence. If the checker is omitted, the route defaults to `entitled: false`, version `0`. Billing planning currently defines resolver capabilities for creative, storage and API access, but not a `performance.analytics` capability. Root/Billing must add and bind a server checker for this exact consumer; Performance does not infer analytics access from another capability or plan name. Service jobs also need this checker bound and must re-evaluate it for the persisted initiating actor before provider fetch/commit.

## Provider connections and placements

Performance exports `PerformanceConnectionLookupPort` from `infrastructure/worker.ts`:

```ts
type PerformanceConnectionLookupPort = {
  resolve(input: {
    transaction: AppTx;
    workspaceId: string;
    sourceId: string;
    initiatorUserId: string;
  }): Promise<ProviderConnection | null>;
};
```

`ProviderConnection` is exported by `infrastructure/provider-adapter.ts` with fields `sourceId`, `provider`, `externalAccountId`, `accessToken`, optional `apiVersion`, and optional `reportingTimeZone`. Publishing/Advertising must implement this lookup using its authorized connection and short-lived secret capability inside the supplied tenant transaction. `unavailablePerformanceConnections()` currently supplies the job handler default. Provider adapters themselves are implemented for Meta Graph Insights and YouTube Analytics with deterministic protocol tests.

Performance exports `PerformancePlacementPort` from `domain/contracts.ts`:

```ts
assertPlacement(context: PerformanceActorContext, placementId: string): Promise<void>;
```

Publishing/Advertising must verify the stable placement is in the actor's active workspace connection. The handler returns 503 for touchpoint imports until this resolver is supplied.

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

The current default is `unavailableImportAuthority`; browser sessions, including workspace owners, are not source-import authority. Conversion, touchpoint and adjustment imports fail closed until the signed source-grant route is configured. The implementation design requires a server-only source grant bound to workspace, source, token namespace, initiator and allowed operations, plus the Identity `performance.jobs.run` capability and owner service fence. Each request signs the source ID, method, exact pathname, bounded timestamp, nonce and raw-body SHA-256 with a fixed 32-byte HMAC key. The shared `AppTx` must recheck the persisted active source, namespace and current consent generation and atomically bind a unique `(source, nonce)` to the idempotency key and request hash. There is no cookie/actor fallback. The exact import port above remains the consumer API; the configured server grant adapter is not implemented in this checkpoint.

## Planning recommendation acknowledgement

Performance exports `PlanningHandoffPort` from `domain/contracts.ts`:

```ts
acceptRecommendation(input: {
  transaction: AppTx;
  workspaceId: string;
  requestKey: string;
  actorId: string;
  payload: unknown;
  evidenceHash: string;
  authorizationVersion: number;
}): Promise<{ acknowledgmentId: string; replayed: boolean }>;
```

Decision acceptance passes the exact shared transaction from Identity, but `createPerformanceHandlers` has no Planning adapter by default. Root/Planning must bind its current-authorized transactional `acceptRecommendation(tx, context, command)` to this consumer; decision acceptance stays unavailable until then. Performance marks a recommendation handed off only after the same-transaction durable acknowledgment.

## Identity service jobs and erasure

The runner uses Identity's `requireServiceCapability(request, "performance.jobs.run")`, `serviceCapabilityForCli("performance.jobs.run")`, and `withServiceWorkspaceMutation(capability, { workspaceId, initiatorUserId }, "member", run(tx))`. It accepts persisted job IDs and bounded limits only. Billing entitlement and connection lookup still need producer bindings as described above.

Identity should call Performance's exported `erasePerformanceWorkspace(tx: AppTx, workspaceId: string)` inside the same fenced workspace-erasure transaction before removing the workspace. The method deletes Performance-owned metric, conversion, attribution, consent, decision, job, outbox, request-key and retention data without opening a second transaction. The export exists; Identity has not wired the hook in this checkout.
