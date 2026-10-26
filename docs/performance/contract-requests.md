# Cross-domain runtime contracts Performance needs

The Performance branch has no Billing, Publishing, or Advertising application modules at the time of this implementation snapshot. Connected GitHub branch inspection found Billing planning only (no GO/runtime integration); Publishing's technical specification describes owner contracts but no exported Performance lookup; the Advertising specification path was not present. The Performance API therefore fails closed where those authorities are required.

## Billing entitlement

Billing's branch defines `createEntitlementResolver(db, auth)` and `resolveEntitlements(context)` for `creative.dispatch`, `creative.static`, `creative.video`, `storage.write`, and `api.access`. It does not define an analytics capability. Performance must not map another capability to analytics or infer eligibility from plan name.

Required reviewed export:

```ts
type AnalyticsEntitlementContext = {
  actorId: string;
  workspaceId: string;
  role: "owner" | "member";
  membershipVersion: string;
  ownershipVersion: string;
};
type AnalyticsEntitlementSnapshot = {
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
  version: string;
};
checkPerformanceAnalyticsEntitlement(
  tx: AppTx,
  context: AnalyticsEntitlementContext,
): Promise<AnalyticsEntitlementSnapshot>;
```

The checker must consume the caller's shared transaction and Identity authorization fence, recheck current workspace-account linkage and paid/approved capability state, and return a monotonic snapshot version. Unknown or unconfigured billing data returns `unavailable`; only `allowed` enables Performance reads/writes. Service jobs must recheck the same initiating actor and entitlement under their tenant transaction before fetching or committing provider data.

## Provider connection and placement authority

Publishing/Advertising must supply a server-only export which looks up an already authorized workspace connection and returns a short-lived secret capability only after the caller's Identity service transaction has locked/rechecked workspace membership and persisted initiator authority:

```ts
resolvePerformanceConnection(
  tx: AppTx,
  input: { workspaceId: string; sourceId: string; initiatorUserId: string },
): Promise<{
  provider: "meta" | "youtube";
  externalAccountId: string;
  accessToken: string;
  tokenExpiresAt: string;
  timeZone?: string;
  connectionVersion: string;
} | null>;
```

The provider adapter consumes that capability for one bounded read and must not persist it in Performance. Placement lookup must similarly verify a stable placement belongs to the authorized connection/workspace. No browser body, workspace owner, request header, source row, or provider event can establish this authority. Expired/missing grants return unavailable and no HTTP fetch is attempted. Identity owns the caller's shared transaction; Performance's worker receives `AppTx` rather than opening another database session.

## Planning handoff alignment

Performance uses transactional `acceptRecommendation(tx, context, command)` from the root contract freeze. Runtime composition should inject the actual Planning command; otherwise decision acceptance remains unavailable. The shared `AppTx` must be the exact workspace-fenced transaction used by Identity and the Performance repository.
