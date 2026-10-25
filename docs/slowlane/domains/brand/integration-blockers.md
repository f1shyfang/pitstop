# Brand integration checkpoint — upstream dependency

Status: the Brand default runtime now binds the published Creative ready-association adapter. Native verification of this latest bound-route change, Creative upload/provider integration, policy reconciliation, and scheduler operation remain open; no full-domain completion claim.

Update: Identity runtime files used locally are pinned to `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`; the erased capability-symbol issue from earlier draft `e835c14` was fixed upstream. Creative's published checkpoint `1b91bdc` supplies the transaction-bound asset readiness engine and Brand policy factory. The lazy Brand composition now constructs that real factory through the Brand-owned adapter and uses the same AppTx as Identity. Shared Identity/Creative files remain upstream-owned. The new bound-route evidence is PGlite only; coordinator-native route verification remains pending.

## Identity capability fix status

Identity reference dependency at `c5ebf852` initializes the module-private service capability symbol and includes the bounded audit action registry. Identity owns these files and they are excluded from Brand changes. This records the pinned source dependency; native verification of the latest bound route is separate.

Brand's production runner calls the shared capability and service workspace mutation APIs. Bound route coverage verifies configured token acceptance, bad-token rejection and purpose-scope rejection using the actual shared service helper. The new Creative adapter converts `WorkspaceId` and `AppTx` at one Brand-owned boundary, keeps Creative row locks through association persistence, exposes only Creative's same-origin preview proxy path, maps stale versions to unavailable views, and converts Creative's known unavailable-asset error to a non-disclosing Brand 404. Ready product-photo/audio integration tests use the actual factory with a bounded `creative_media` test fixture; no asset adapter is mocked.

## Test evidence reported by root

Root reports an earlier native baseline for Brand routes and the native-concurrency suite. Those results predate the actual Creative binding and do not establish native route integration for the new photo/audio adapter. The new PGlite route test passes, but coordinator verification against native PostgreSQL remains required.

## Local integration method

Identity and Creative runtime reference files are materialized locally only for Brand compilation and testing. They remain upstream-owned and are excluded from Brand commits. The Brand adapter and tests are Brand-owned. Bound route tests mock only Clerk auth and use the real Identity route wrappers/AppTx and Creative readiness factory. Native PostgreSQL is not available in this worker's sandbox; native run status is tracked separately and must come from the coordinator.

