# Media storage quota contract

Media uploads use the approved `storage.write` cap and do not consume generation credits. The single storage accounting source is `billing_occupancy` with meter `storage_bytes`; `createBillingOccupancyMediaStorageAdapter()` locks and updates that same row used by occupancy admission and entitlement projections. Do not maintain a second used/reserved storage pool for media.

## API

`createMediaQuota(db, authorization, entitlements, evidence, storage)` exposes `forWorkspace(context)`. The returned facade offers:
- `reserve({ workspaceId, actorId, bytes, reservationKey }) -> { id }`
- `commit(reservationId, actualBytes)`
- `release(reservationId)`
- `lookup(reservationId)`

The facade binds operations to an authenticated `WorkspaceContext` and rejects reserve scopes that differ. Reservation keys are upload identities. The key, workspace, actor, original funding account, and initial byte amount are immutable across retries. Inputs are exact integers bounded by 9,000,000,000,000,000 bytes; initial reservations must be positive.

Transaction helpers accept an existing structural Drizzle transaction executor plus the caller's `WorkspaceContext`. Creative can persist its upload intent and reserve quota inside one Identity workspace fence. Public facade methods open their own transaction. The `MediaQuotaStorageAdapter` keeps quota admissions, use projections, and deletion adjustments on the same authoritative storage meter.

## State and accounting

A reservation begins `held`; holds have no automatic timeout because upload outcomes can be ambiguous. Matching retries return the original ID. Reuse with another owner, funding account, or byte count conflicts. A failed reserve or measured-size grow leaves accounting unchanged.

Commit converts the hold into measured used bytes. When measured bytes are within the original hold, settlement does not depend on the current plan cap, so downgrades or unavailable entitlement data cannot strand an already-authorized upload. Positive growth checks the current approved cap and fails closed if it is unavailable. Matching commit retries are idempotent. User release frees only a held reservation; committed reservations cannot be released through that API.

Terminal reconciliation requires a genuine `creative.jobs.run` service capability plus operation ID, workspace, original initiator, provider request ID, lease token, and fence version. The injected verifier must check the persisted upload/operation binding, immutable provider facts, and live dispatch lease/fence in the supplied application transaction, then append the terminal audit in that same transaction. Exact already-audited evidence replay may return its original result. This terminal service path does not fabricate a user context or recheck current membership, so a persisted, submitted upload can settle after the initiating user's access is revoked. New reservations and provider dispatch remain behind current Identity authorization.

Verified release facts free a held reservation; verified commit facts include measured bytes. Confirmed deletion is a separate trusted `deleted` outcome: it decrements used bytes once and records a workspace-scoped deletion tombstone. That tombstone is terminal: lookup reports `deleted`, and reserve replay, commit replay, or late materialization cannot return a usable allocation. Duplicate matching deletion evidence is idempotent; conflicting evidence is rejected. Ambiguous deletion keeps bytes counted.

Reservation and deletion records store exact `bigint` decimal values with workspace-scoped uniqueness. The shared occupancy row remains persistent across subscription periods.
