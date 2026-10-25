# Publishing capacity contract

`createPublishingCapacity(auth)` exposes transaction-aware billing checks for the Publishing domain. Every method takes the caller's existing `BillingTransaction`; none opens a nested transaction. Identity's `lockAuthorizedBillingScope` and `authorizeOperation` run before admission so the current membership and workspace ownership fence applies to every new reservation.

## Exports

```ts
requirePublishingEntitlementInTransaction(tx, context)
reserveSocialConnectionInTransaction(tx, context, {
  connectionId,
  reservationKey,
})
confirmSocialConnectionInTransaction(tx, terminalEvidence)
definitiveSocialConnectionFailureInTransaction(tx, terminalEvidence)
releaseSocialConnectionInTransaction(tx, terminalEvidence)
```

`context` is the Identity `WorkspaceContext`. `connectionId` must be a UUID and is also the `reservationKey`; UUID casing is normalized to lowercase before persistence, so upper/lower forms identify the same allocation. A different key is invalid. The response from the entitlement check is `{decision: "allowed", capability: "publishing.publish", meter: "social_connections", cap, used}` where `used` includes current `used + reserved` units for that workspace. It denies new gated work when existing usage exceeds the approved cap after a downgrade.

## Approved capacity and credit behavior

Admission reads the current subscription and its immutable enabled, approved catalog snapshot. The feature mapping is `features.publishing`; its numeric limit is `caps.social_connections`. A missing, malformed, or unapproved mapping returns `CONFIGURATION_UNAVAILABLE`. An explicitly disabled feature or an inactive/ended subscription denies new work. The code does not provide fallback plan values or default quotas. Billing's catalog/approval process must configure these fields before Publishing can admit connections.

Organic publication and scheduling do not have an approved priced action in the current catalog contract. Connection admission uses only persistent `billing_occupancy` with meter `social_connections` and a `billing_resource_allocations` row with domain `publishing`; it does not reserve or capture generation credits and writes no credit ledger entries.

## State transitions and evidence

Reservation atomically increments `reserved` and creates a pending allocation. Trusted attached evidence moves one unit from `reserved` to `used`. Verified definitive setup failure releases the pending unit and marks the allocation `failed`. Verified deletion releases a live unit from `used` and marks it `deleted`. Replayed transitions leave counters unchanged. Terminal evidence carries the stable operation, initiator, connection, provider request, lease/fence, authority, evidence ID, and a live `ServiceCapability` for `publishing.jobs.run`. The injected `verifyAndAuditTerminalSocialConnection` port validates those facts against the persisted Publishing operation and returns a minimal proof bound to the original allocation. Terminal settlement does not synthesize an owner context or require current membership again. A timeout, missing callback, ambiguous outcome, or unverified client assertion is not a definite failure and must not call a release method; it remains held for explicit reconciliation. The API has no timer-based release.

The allocation remains bound to its original workspace/account. Cross-scope evidence is rejected, and a released/deleted connection UUID cannot be reused for another connection attempt. A replacement connection receives a new UUID. On deletion, use trusted deletion evidence and this API to return the shared occupancy exactly once.

The PGlite test covers unavailable catalog mapping, reserve/attach/delete replay accounting, no credit-ledger writes, and membership-fence behavior. It validates SQL behavior on PGlite; it does not replace native PostgreSQL multi-session contention testing.
