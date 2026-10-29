# Performance sync database-clock lease fencing — proposed

GPT-6.1 Sol medium planning confirmed transaction-start now() defect at720e8d6/03be02e; PC0 explicitly deferred post-wait lease correctness. Status: independent PLAN review/root GO required. No implementation/tests/DB execution.

## Exact two-file scope

apps/web/src/modules/performance/infrastructure/repository.ts (ONLY sync methods below) and NEW sync-lease-clock.postgres.integration.test.ts beside it. Preserve BOTH existing native fixtures byte-for-byte, including PC0 source-state-fencing and bigint corrections. No schema/provider/configuration/upstream port or receipt changes.

## Exact authority clocks

- listRunnableSyncIds: queued next_attempt_at and expired-running eligibility.
- claimSyncBatch: expired-running predicate and granted lease expiry; retain scope/limits/SKIP LOCKED.
- claimSyncRun: exhausted/reclaim/retry-due predicates and new lease, evaluated after an explicit required exact run-row SELECT FOR UPDATE, followed by subsequent fresh-time statements.
- persistProviderPage: initial and post-run/source-lock live lease, cursor renewal eligibility/expiry and final-page CAS.
- finishSync: live lease terminal/retry guard and retry backoff, current database time.

Use clock_timestamp() for those lease/due/backoff predicates/calculations. Preserve workspace/run/source/status/attempt/fence/generation checks and run→source page-save lock order. Mechanical replacement is INSUFFICIENT: UPDATE may qualify then wait on an unchanged row lock. finishSync must lock exact run then check live current DB time in a subsequent statement; claimSyncRun must add an explicit SELECT FOR UPDATE on the exact run before eligibility and lease calculation in subsequent fresh-time statements; page save revalidates after run/source locks and final CAS failures throw through caller transaction so all page effects roll back. Add no lock class/cross-domain edge or claim global deadlock freedom; existing queue/source→run ordering concern is separate.

Leave created_at/updated_at/audit/receipt, request TTL, observation/coverage timestamps and retention cutoffs unchanged. Attribution, retention and legacy handoff lease sites are inventoried but EXCLUDED, requiring later packages. Default unavailable connection composition and missing upstream revision/owner contracts stay unavailable.

## Required native evidence

New root-reserved target proposedslowlane_test_performance_sync_clock_20261026; exact loopback host/port/name/role/owner/OID/PG180006 and separately attested server identity. Use exactly the ten canonical0000–0009 inputs pinned below. Verify original bytes before the same owned-schema-only qualifier adaptation used by the preserved PC0 fixture: replace quoted "public". and bare public. schema qualifiers with the quoted owned schema. No other SQL transformation or file mutation; executed SQL is not byte-identical, and the adaptation must preserve canonical constraints/defaults and FK targets. Genuine postgres-js Drizzle AppTx, actual performance.jobs.run and Identity owner fence, rejecting outbound sentinel, restore environment/globals, bounded queries/cleanup. No native grant now.

1. Independent session holds actual source row; page save starts live and actual lock wait/PID is observed. Release only after independent DB-clock query proves expiry. Cursor and final branches reject, unchanged run and all page-effect tables.
2. Hold unchanged exact run row FOR UPDATE; finishSync starts live, blocks past DB expiry, release without updating row. No terminal/retry mutation. This rejects mechanical now→clock replacement.
3. Hold actual Identity workspace fence until old lease expires; reclaim uses current DB time after acquisition and grants full new duration with existing attempt/fence increment. Also hold the unchanged exact run row in another session while reclaim starts, observe its real wait, release after database-time expiry, and prove a full lease is calculated only after acquiring the explicit run lock.
4. Live page renewal/final completion/terminal positives; stale/duplicate fences, superseded generation and inactive source negatives; caller failure after valid page save rolls back every effect/renewal.

Use actual observed waits/database conditions; sleeps or app-clock mocks alone are not evidence. Independent PLAN PASS/root ownership → isolated Luna high → independent Sol source review → root native/type/regression gates → integration. No provider activation or broader Performance acceptance.

## Exact canonical input hashes

- 0000_create_users.sql: f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f
- 0001_sudden_salo.sql: 7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070
- 0002_identity_foundation.sql: cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e
- 0003_brand.sql: 0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea
- 0004_intelligence.sql: 8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b
- 0005_planning.sql: 82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330
- 0006_creative.sql: 562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749
- 0007_publishing.sql: 563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef
- 0008_advertising.sql: 2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4
- 0009_performance.sql: fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3
