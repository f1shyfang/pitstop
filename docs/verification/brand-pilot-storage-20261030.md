# Brand Kit free-pilot storage

Owners can explicitly enroll a workspace in the existing `mvp-free-pilot-v1` policy. The workspace receives 1 GiB of shared private media storage. Enrollment permanently consumes one of the actor's two workspace slots. Revocation, deletion, and ownership transfer do not replenish slots.

Enrollment records a distinct immutable Identity operation, verifies current ownership, scans existing Creative storage, and grants access in one transaction. Active commercial funding, live legacy reservations, unknown inventory, missing measurements, and incomplete scans reject enrollment without consuming a slot. Reads never install policy or enroll a workspace.

New media persist their quota ledger family with the reservation in the hold transaction. Pilot holds and captures require an active grant and current creator membership. Verified crash recovery uses a service workspace context and current lease. Cleanup can release capacity after revocation only with the exact persisted provider deletion receipt and a current recovery fence. Unknown deletion retains its capacity. Releasing used bytes preserves the original committed reservation line.

Migration `0014_billing_pilot_storage_enrollment` adds the existing pilot schema, byte effects, media ledger family, and immutable Identity enrollment provenance. It explicitly installs the unchanged fixed policy. It creates no grants or actor slots. Historical migrations remain unchanged.

## Verification

An independent verifier passed 38 targeted tests with zero skips on disposable local PostgreSQL 17.11. These include actual public upload/finalize handlers through the default pilot composition, concurrent admission, exact 1 GiB capacity, capture replay, permanent slot limits, owner authorization, cross-origin mutation rejection, receipt immutability, revoked cleanup, real database-clock lease expiry, and rollback after final fence loss. Storage and decoding are deterministic fixtures in these native tests.

The existing legacy native quota suite passed 18 tests. The new Creative native suite passed 8 tests. Billing's native suite passed 3 tests, including eleven concurrent 100 MiB requests followed by the exact remaining 24 MiB and denial of another byte. Fresh and populated canonical migration tests passed.

The migration was rehearsed on a Neon branch of production. Both existing workspaces and the empty media inventory were preserved. No grant or slot was created. All 28 installed function body hashes matched the canonical migration applied to native PostgreSQL. The Neon tool required equivalent Unicode-escaped function literals because its statement splitter does not parse dollar-quoted function bodies.

Production R2 multipart, immutable object identity, signed private reads, and confirmed deletion were previously verified. The sandbox decoder was verified from a Vercel production host with supported media fixtures and bounded transport. Production browser enrollment and upload remain a separate release check.

CI runs the two new native suites against its disposable PostgreSQL service. Locally, provide explicit loopback test URLs to run them:

```sh
PILOT_STORAGE_TEST_DATABASE_URL=postgres://fixture@127.0.0.1:55439/test_brand_pilot_billing \
PILOT_CREATIVE_TEST_DATABASE_URL=postgres://fixture@127.0.0.1:55439/test_brand_pilot_creative \
pnpm --filter @repo/web exec vitest run \
  src/modules/billing/infrastructure/pilot-storage-quota.postgres.integration.test.ts \
  src/modules/creative/infrastructure/media/pilot-storage-runtime.postgres.integration.test.ts \
  --no-file-parallelism
```
