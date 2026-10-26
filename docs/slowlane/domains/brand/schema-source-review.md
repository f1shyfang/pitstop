# Brand Kit canonical schema independent source review

Date: 2026-10-26 UTC. Reviewer `/root/review_reconciliation`, no model substitution, delegated reviewer, author source edits, native database, browser or external provider operation.

**Historical initial SOURCE verdict: NEEDS CHANGES** on the pre-correction SQL `6645eab64dd6201b7fb960b4c0bcfac086e4dccfce11a2c9b872a3cd95710223`. The final verdict below supersedes this finding history. This is a source/metadata review, not native migration, canonical-prefix catalog, integration or production adoption acceptance.

## Source finding

**P2 — Refresh duplicate repair does not lock out claims/admissions before ranking.** `0013_brand_demo_refresh_admission.sql` initially begins refresh repair with a ranked CTE/UPDATE. UPDATE's ROW EXCLUSIVE relation lock is compatible with other claim/admission writes; the first refresh index DDL only follows the repair. The required no-refresh-claims window is documented but not enforced by the migration. Request: acquire a transaction-held table lock conflicting with ROW EXCLUSIVE before ranked repair, execute the complete migration in one transaction, retain paused-claim operational prerequisites, and assert lock ordering. Oldest preservation/new unique-index correctness must cover that same boundary. No concurrent native execution was performed; this conclusion follows the actual SQL lock modes/order, not a claimed race reproduction.

Also requested explicit operational language prohibiting automatic `db:migrate` adoption of this repaired journal on existing/production databases until their actual catalog and migration ledger have been independently reconciled. Reconstruction timestamps must remain distinguished from historical application times. Existing evidence already describes the reconciliation prerequisite; the requested language makes the deployment boundary unambiguous.

## Independently verified source and metadata

- Actual 0000–0012 SQL SHA-256 values all match the frozen evidence inventory. Existing SQL is preserved. No local `.git` exists, so supplied remote/base attribution is not independently asserted through local objects.
- Actual0013 DDL preserves tenant/profile/product FKs and separates product photo/demo uniqueness/order by usage, with a one-demo partial unique index. The repair ranks by workspace and created_at/id, preserves the oldest active row, fails later duplicates with SUPERSEDED, increments revision, changes running claim tokens, clears leases, and retains creation history. The upfront-lock gap above remains pending.
- Planning's three populated tuples explicitly require non-NULL snapshot/hash/revision, lowercase64hex hash and revision>=0; serialized canonical JSON size is bounded at2097152bytes. Legacy NULL tuples remain valid. Creative preparation identity/status/hash checks and the optional workspace-scoped quote/preparation unique+composite FK agree across actual SQL, declarations and generated snapshot.
- The aggregate schema preserves Identity/Users exports and adds the complete domain union through the actual config path. The current snapshot has159tables/4enums, IDd7ac505c-994c-4b4b-9c9d-5f050c23e029 and genuine0002prevId267fe7e1-2ab5-4726-bb8b-7b5ad5179324. It is byte-identical to the preserved author-generated `/tmp/slowlane-final-meta-current/drizzle/meta/0003_snapshot.json`. Files0003–0012snapshots are absent, so no invented intermediate history is represented. Journal entries0–13 are contiguous/increasing; new3–13timestamps are explicitly reconstructed registry ordering, not recovered application evidence.
- Independently loaded the full aggregate schema with installed Drizzle Kit0.31.11 against a copy of current metadata in `/tmp/brand-schema-independent-zmq6tq0o`. It enumerated159tables and reported **No schema changes, nothing to migrate**. The isolated CLI used a decimal-string BigInt JSON hook only in its own process; no source declaration or canonical metadata was changed. This demonstrates current declaration/snapshot parity, not that the full canonical SQL prefix produces the same catalog. The known Publishing deferred-FK limitation remains excluded from typed representation, not silently fixed.

## Reviewer checks and limits

From `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/brand/infrastructure/brand-kit-migration.pglite.test.ts src/modules/brand/infrastructure/schema-parity.test.ts --maxWorkers=1
./node_modules/.bin/vitest run src/modules/brand/infrastructure/native-postgres-concurrency.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Focused migration/metadata: **2files4tests passed** (4.19seconds). The actual PGlite migration fixture applies real0000–0003,0005,0006,0013dependencies and exercises repair, demo coexistence/uniqueness, Planning tuple identity and Creative FK. Native suite: **4tests skipped**, no test database configured. Its native setup uses minimal Planning/Creative dependency stubs and therefore would establish Brand-specific native races, not full-prefix catalog parity. Typecheck at this point failed only on concurrent `src/components/fastlane/brand.tsx:74` missing `workspaceScopeKey`; no schema diagnostics were emitted.

A separate reviewer in-memory PGlite replay of all actual canonical SQL in order passed0000–0008and stopped at0009with `extension "pgcrypto" is not available`;0010–0013were not reached in that full replay. No extension workaround or stubs were used in this full-prefix experiment. No native PostgreSQL, production/existing database, live provider, or deployment was accessed. Bounded source review must remain separate from unapplied journal/catalog reconciliation and native prefix/overlap acceptance.

## Inventory captured while the requested correction was landing

| File | SHA-256 |
|---|---|
| `apps/web/drizzle/0013_brand_demo_refresh_admission.sql` | `5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825` |
| `apps/web/src/modules/brand/infrastructure/brand-kit-migration.pglite.test.ts` | `35652b9fe379baca5aaae7836f7a98f12b51a73e7890b252bb293034a00cc24c` |
| `apps/web/src/modules/brand/infrastructure/schema-parity.test.ts` | `e6d6f3733ae0a5818e4d55b2ac5dcde9b8bae0598f92ac7367d54f0c020b889b` |
| `apps/web/src/modules/brand/infrastructure/native-postgres-concurrency.test.ts` | `b3a2cbf6f29e0f88130b167101fb70122891ff6461f39e4b6999b9f7992dd674` |
| `apps/web/src/modules/brand/infrastructure/schema.ts` | `c0836efb7d65f3896f789faaacbb338608d8f6e02274a500eb66fbbe9af602ee` |
| `apps/web/src/lib/db/schema.ts` | `8e13c843514401430ea9b2139c60eb43bcd7ead30022179a717cae4472df7f32` |
| `apps/web/drizzle/meta/0013_snapshot.json` | `4678570dd494e6413dbfdffd05b3622813b76f853a3cc6345a284d5b2775d252` |
| `apps/web/drizzle/meta/_journal.json` | `b9f310cf87d70dd65ce77160fc07cd7b33b849af83a3a41dfdb0b9457f912115` |
| `docs/slowlane/verification/brand-kit-migration-integration.md` | `945d0e5f68980ef150338efc06c3da52e5c38edc59a46aea9087c087e8933ba0` |

Supporting complete-declaration inputs used by the generator (parity check, not a fresh semantic audit of unrelated domains):

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/identity/infrastructure/schema.ts` | `92944e3b0960db673f9c33b27c85a8028dc27057f7fba805cb0eacfd7eced0ac` |
| `apps/web/src/modules/users/infrastructure/schema.ts` | `07f3edb779e90159a77a95157a19b155a358542eef238b49fead346765427331` |
| `apps/web/src/modules/advertising/infrastructure/schema.ts` | `b0fe114a7b41c3013af518749e593c483bb01de0f6c79a70fa41bd8af5a74db8` |
| `apps/web/src/modules/billing/infrastructure/schema.ts` | `44c43d39bec96024cd375ebf987591077a7e65c703b23877da9d93b0f16f02d5` |
| `apps/web/src/modules/brand/infrastructure/schema.ts` | `c0836efb7d65f3896f789faaacbb338608d8f6e02274a500eb66fbbe9af602ee` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` |
| `apps/web/src/modules/intelligence/infrastructure/schema.ts` | `945cd508b669cf59da6a9269b3d7ee04512bddff96f69a22df98a042a9e60f36` |
| `apps/web/src/modules/performance/infrastructure/schema.ts` | `3d54187ed9d755af45a516fa70ce1efd9ae61ab5e4e69379f313ee737fc9001b` |
| `apps/web/src/modules/planning/infrastructure/schema.ts` | `3ef3ac245ef6395ebb48422b3c3d888b310d6a3a03f29ec66376da1ab42a8e85` |
| `apps/web/src/modules/provisioning/infrastructure/schema.ts` | `c6cbadac4297558df0e3f8574a96aa3553c6eaf169030bc6c7e8f8212148d833` |
| `apps/web/src/modules/publishing/infrastructure/schema.ts` | `758ae5ff15106d55eef309a43915970111125eee91aacd9688b51c59329b23a0` |
| `apps/web/src/modules/brand/infrastructure/media-schema.ts` | `87d6ac72c39966a3e13c7170226647381595f1e4a40772e1e7d6108393c6b6e0` |


## Final independent source re-review

**SOURCE PASS for the exact final candidate manifest below.** The source finding is closed. `LOCK TABLE brand_refresh_jobs IN SHARE ROW EXCLUSIVE MODE` now precedes ranked repair and remains held through migration commit, conflicting with claim/admission ROW EXCLUSIVE writes. The installed actual Drizzle PostgreSQL dialect `migrate` executes pending statements inside one `session.transaction`; evidence explicitly requires one transaction and paused workers, and forbids an auto-commit runner. The new always-runnable regression asserts lock-before-repair ordering; the full focused PGlite migration still passes. No native overlapping lock test ran, so native locking acceptance remains open.

Operational evidence now explicitly says **Do not run db:migrate against any existing or production database based on this reconstructed journal until its migration ledger and catalog have been separately reviewed and reconciled**, including manually applied prior SQL. The installed migrator bases pending execution on recorded created_at versus reconstructed journal `when`, making this boundary material; the report/journal do not claim historical application. No automatic deployment/adoption is approved by this SOURCE PASS.

Reviewer reran the migration+schema-parity command after correction: **2files5tests passed** (3.23seconds). Direct `tsc --noEmit` **passed** after the concurrent UI diagnostic was resolved. The generated snapshot and journal remain unchanged at their verified hashes. Full159-table declaration/snapshot no-change generation was independently verified as described above; changing the repair's imperative lock/DML does not alter that metadata. Actual SQL0000–0012hashes were checked unchanged against the evidence inventory. No fabrication of missing intermediate snapshots, no canonical-prefix catalog PASS, and no native/database/provider/integration acceptance is inferred.

### Final candidate exact manifest

| File | SHA-256 |
|---|---|
| `apps/web/drizzle/0013_brand_demo_refresh_admission.sql` | `5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825` |
| `apps/web/src/modules/brand/infrastructure/brand-kit-migration.pglite.test.ts` | `35652b9fe379baca5aaae7836f7a98f12b51a73e7890b252bb293034a00cc24c` |
| `apps/web/src/modules/brand/infrastructure/schema-parity.test.ts` | `e6d6f3733ae0a5818e4d55b2ac5dcde9b8bae0598f92ac7367d54f0c020b889b` |
| `apps/web/src/modules/brand/infrastructure/native-postgres-concurrency.test.ts` | `b3a2cbf6f29e0f88130b167101fb70122891ff6461f39e4b6999b9f7992dd674` |
| `apps/web/src/modules/brand/infrastructure/schema.ts` | `c0836efb7d65f3896f789faaacbb338608d8f6e02274a500eb66fbbe9af602ee` |
| `apps/web/src/lib/db/schema.ts` | `8e13c843514401430ea9b2139c60eb43bcd7ead30022179a717cae4472df7f32` |
| `apps/web/drizzle/meta/0013_snapshot.json` | `4678570dd494e6413dbfdffd05b3622813b76f853a3cc6345a284d5b2775d252` |
| `apps/web/drizzle/meta/_journal.json` | `b9f310cf87d70dd65ce77160fc07cd7b33b849af83a3a41dfdb0b9457f912115` |
| `docs/slowlane/verification/brand-kit-migration-integration.md` | `945d0e5f68980ef150338efc06c3da52e5c38edc59a46aea9087c087e8933ba0` |

### Preserved baseline and configuration hashes

| File | SHA-256 |
|---|---|
| `apps/web/drizzle/0000_create_users.sql` | `f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f` |
| `apps/web/drizzle/0001_sudden_salo.sql` | `7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070` |
| `apps/web/drizzle/0002_identity_foundation.sql` | `cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e` |
| `apps/web/drizzle/0003_brand.sql` | `0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea` |
| `apps/web/drizzle/0004_intelligence.sql` | `8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b` |
| `apps/web/drizzle/0005_planning.sql` | `82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330` |
| `apps/web/drizzle/0006_creative.sql` | `562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749` |
| `apps/web/drizzle/0007_publishing.sql` | `563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef` |
| `apps/web/drizzle/0008_advertising.sql` | `2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4` |
| `apps/web/drizzle/0009_performance.sql` | `fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3` |
| `apps/web/drizzle/0010_billing.sql` | `a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce` |
| `apps/web/drizzle/0011_provisioning.sql` | `6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe` |
| `apps/web/drizzle/0012_billing_resource_allocation_workspace_id_unique.sql` | `643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de` |
| `apps/web/drizzle/meta/0000_snapshot.json` | `1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb` |
| `apps/web/drizzle/meta/0001_snapshot.json` | `b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602` |
| `apps/web/drizzle/meta/0002_snapshot.json` | `ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e` |
| `apps/web/drizzle.config.ts` | `193b75d61add60de9c178d24646fe00baf6434b4c9c61da29a7db414fba2d6d3` |
