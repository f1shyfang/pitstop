# Brand Kit canonical migration checkpoint

Date: 26 October 2026. Status: canonical SQL and generated registry candidate prepared; catalog/prefix parity and native PostgreSQL acceptance remain open.

## Canonical source inventory

The checkout contains canonical SQL `0000` through `0012`; their bytes were frozen before the Brand edit and rechecked after. Recovery documentation and read-only GitHub verification of PR 24 confirm that the journal on both the base `5da34ed4d1a660ce29014e3d9881120649bd74a1` and head `63e85146909de729fd77718bccebc2115f3cf3d8` had entries only through `0002` (remote journal blob `3980e8af74430df980fcc6106853bd2ca1629781`). No `.git` directory is present locally, so local commit ancestry could not be rechecked.

| File | SHA-256 |
| --- | --- |
| `0000_create_users.sql` | `f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f` |
| `0001_sudden_salo.sql` | `7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070` |
| `0002_identity_foundation.sql` | `cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e` |
| `0003_brand.sql` | `0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea` |
| `0004_intelligence.sql` | `8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b` |
| `0005_planning.sql` | `82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330` |
| `0006_creative.sql` | `562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749` |
| `0007_publishing.sql` | `563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef` |
| `0008_advertising.sql` | `2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4` |
| `0009_performance.sql` | `fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3` |
| `0010_billing.sql` | `a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce` |
| `0011_provisioning.sql` | `6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe` |
| `0012_billing_resource_allocation_workspace_id_unique.sql` | `643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de` |

The next dynamic identifier is `0013`. Prior Publishing and Performance drafts using that number remain unapproved and untouched; this is a local candidate allocation for Brand Kit and does not assert a global reservation.

## Draft DDL and schema changes

`apps/web/drizzle/0013_brand_demo_refresh_admission.sql` is an additive draft (SHA-256 `5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825`). It allows product-linked demos while keeping general demos in their own collection, scopes product media asset/order uniqueness by usage, enforces one product demo, repairs duplicate active refresh jobs by retaining the oldest and failing/fencing later jobs, and adds the active-job and workspace history indexes. It adds nullable Brand snapshot/hash/revision columns and integrity/size checks to Planning briefs, requests, and attempts, plus Creative's durable Brand preparation table and optional composite quote reference.

The matching Brand typed schema adds the partial one-active-job unique index and `(workspace_id, created_at)` history index. Planning's schema owner confirmed that revision zero is valid for an empty Brand kit; the migration uses explicit non-null guards and `brand_knowledge_revision >= 0` for populated snapshot tuples. Creative and Planning declarations remain owned by their domain teams.

Before ranking refresh rows, the migration takes `LOCK TABLE brand_refresh_jobs IN SHARE ROW EXCLUSIVE MODE`. This conflicts with claim/admission writes and remains held until commit. Run the entire migration in one transaction and pause refresh claim/admission workers during migration. The installed PostgreSQL Drizzle dialect (`drizzle-orm` 0.44.7, `pg-core/dialect.js`) wraps its pending migration loop in one `session.transaction`; do not execute the statements with an auto-commit runner. The focused regression asserts the lock occurs before the repair query. The repair preserves the oldest active job per workspace and changes each later duplicate to `failed` with `SUPERSEDED`; a running duplicate also gets a new claim token, a cleared lease, and an incremented job revision so a late worker cannot complete it.

Do not run `db:migrate` against any existing or production database based on this reconstructed journal until its migration ledger and catalog have been separately reviewed and reconciled. This applies even where operators believe earlier SQL files were manually applied: the new registry timestamps are not historical application evidence. No database or application migration command was run in this task.

## Generated Drizzle metadata

The full current-source schema was loaded through installed Drizzle Kit `0.31.11`. Drizzle Kit's snapshot serializer needs bigint-mode defaults converted to JSON; ordinary invocation previously failed with `TypeError: Do not know how to serialize a BigInt`. `apps/web/scripts/drizzle-bigint-json.cjs` now supplies `BigInt.prototype.toJSON` only in the generator process, and `db:generate` explicitly preloads it before invoking the installed `drizzle-kit/bin.cjs`. The app runtime and migration commands do not load this hook. The new test verifies decimal-string serialization in a child CLI process and verifies the test/application process remains unpatched.

- The canonical `apps/web/drizzle/meta/0013_snapshot.json` has 159 tables and 4 enums, ID `d7ac505c-994c-4b4b-9c9d-5f050c23e029`, and `prevId` `267fe7e1-2ab5-4726-bb8b-7b5ad5179324` (the existing `0002_snapshot.json` ID). The preserved raw generated source at `/tmp/slowlane-final-meta-current/drizzle/meta/0003_snapshot.json` has SHA-256 `4678570dd494e6413dbfdffd05b3622813b76f853a3cc6345a284d5b2775d252`; the current canonical file has SHA-256 `f182d8503a18891229d39e3863254bd087fc0b89117c5fceab58c3b5d719c70a` after formatting. A Node `assert.deepStrictEqual` comparison of parsed JSON confirmed the current file is structurally identical to the preserved generated snapshot. No snapshot regeneration or metadata write occurred during this final verification.
- Existing `0000_snapshot.json`, `0001_snapshot.json`, and `0002_snapshot.json` remain byte-identical at their pre-edit hashes listed above. The recorded formatting operation targeted `0013_snapshot.json`, but its original byte preimage was not retained. The available proof is parsed equality to the preserved generated source, matching id/prevId, and the no-change generation check; there is no claimed full pre/post comparison to the missing pre-format file.
- The journal now registers canonical SQL tags `0003`–`0012` and the new `0013`. Entries 3–13 received increasing registry-reconstruction `when` values from `1793009098991` through `1793009108991`, one second apart. These values record this registry repair ordering; they are not recovered historical generation times, migration acceptance evidence, or evidence that any database applied those files. No per-step snapshots were invented.
- `src/lib/db/schema.ts` exports the complete domain union, including Brand's media schema, while preserving Identity and Users exports. This is the single schema used by `AppDb`/`AppTx` and by `drizzle.config.ts`; the config's path did not need to change. Verified the supported package entry point with an isolated dummy URL (`postgres://local:local@127.0.0.1:5432/no_connect`, used only to satisfy config validation; the generator does not connect): `pnpm --filter @repo/web db:generate` loaded all 159 tables and printed `No schema changes, nothing to migrate`. This command loads the CLI-only preload itself; no external `NODE_OPTIONS` or app-wide hook is required. A parsed JSON deep equality comparison against the preserved generated source and this no-change run are the available metadata parity evidence. `pnpm --filter @repo/web exec tsc --noEmit` passed after widening `AppDb`/`AppTx` to the full union.

### Old-prefix differential experiment

To compare the migration delta, a separate read-only stage used the exact schema files from upstream base `5da34ed4d1a660ce29014e3d9881120649bd74a1` with the original `0002_snapshot.json` as generator input. It produced a cumulative typed snapshot of 158 tables/4 enums (ID `a4533073-1eee-4610-ae2f-ceec44824ebe`, `prevId` `267fe7e1-2ab5-4726-bb8b-7b5ad5179324`, SHA-256 `9398b6cb0d4937ce12e6bfff02a5ed3ad33db8f44badb240710b670f40489b67`). That generated checkpoint was reindexed to `0012_snapshot.json` only in `/tmp/slowlane-prefix12-reindexed`, then the full-source Drizzle generator emitted `/tmp/slowlane-prefix12-reindexed/drizzle-prefix/0013_generated-0013-delta.sql` (SHA-256 `00f666e2d315e5f12018841daa93ce3aa68ca993d5bf276b69be8c239050d885`). Its Brand demo, refresh index, Planning snapshot, and Creative preparation DDL match the corresponding model changes in the canonical draft; the draft additionally contains the intentional duplicate-active refresh repair/fencing DML. The temporary repair timestamps in this isolated comparison stage were discarded. This does not prove the 158-table typed baseline equals the catalog produced by canonical SQL `0003`–`0012`.

## Verification and remaining integration gate

The focused PGlite migration test ran actual `0000`–`0003`, `0005`, `0006`, and draft `0013` SQL against real dependency tables (without table stubs) and passed: one file, two tests. It verifies the refresh lock precedes repair, demo/photo coexistence, one demo per product, duplicate-active repair and fencing, active-job uniqueness, history index presence, revision-zero Planning snapshots in all three persisted tables, rejection of partial snapshot tuples, and the Creative preparation/quote foreign key.

The CLI preload regression passed 2/2 tests; the test launches child Node processes to check decimal-string serialization and isolation. Scoped Biome checks on `package.json`, the preload, and its test pass. The supported `db:generate` run produced no SQL or metadata changes.

A separate in-memory replay of canonical `0000` through `0013` without stubs passed `0000`–`0008` and stopped at `0009_performance.sql`: PGlite reports `extension "pgcrypto" is not available`. Migrations `0010`–`0013` were not reached in that full replay. No extension workaround was applied.

No native PostgreSQL executable/service is installed in this environment (`postgres`, `pg_ctl`, `psql`, Docker, and Podman were not found), so native migration execution and overlapping-session/race acceptance remain unrun. The Brand native test setup now applies `0013` after `0003` when a verified isolated native test database is supplied, and its two-session active-refresh test verifies the partial unique index under concurrent inserts. That native test file skipped 4 tests because no test database URL was present. No database URL or production target was used here.

This is a generated metadata candidate, not proof that canonical SQL `0000`–`0012` were applied or that their catalog exactly matches the current typed schema. Existing databases that manually applied any of those SQL files need separately reviewed migration-ledger reconciliation before using the repaired journal; no existing database was inspected or modified. Preserve known SQL/model drift, including Publishing's Drizzle-unrepresentable deferred FK, and complete independent review and native PostgreSQL prefix/catalog checks before integration approval. No SQL migration was applied.
