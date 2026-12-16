# Legacy Performance migration-preservation seed

`legacy-performance-seed.mjs` opens no connection and changes no migration ledger. It exports `seedLegacyPerformance`, `captureLegacyPerformance` and `assertLegacyPerformancePreserved`. Pass the client and exact random namespace from the allocation-verified canonical research fixture, with a fresh genuine `ownerFixture` identity. It refuses `public`, non-test databases, non-loopback addresses, missing owned tables and an already upgraded schema.

After genuine prefix 23 has been registered, a fixture runner can use:

```ts
const h = await openResearchFixture(allocatedDatabaseUrl, 22);
try {
  const f = await h.ownerFixture();
  const seed = await seedLegacyPerformance(h.client, {
    namespace: h.namespace,
    workspaceId: f.workspaceId,
    actorId: f.owner.actor.userId,
  });
  await h.upgrade(23);
  const proof = await assertLegacyPerformancePreserved(h.client, seed);
  // Persist seed/proof with actual SQL/journal/source identities and run output.
} finally {
  await h.close(); // fixture verifies only this owned namespace is absent
}
```

The fixture's `upgrade` uses the actual registered SQL through the existing native migrator. An actual CLI-process upgrade remains a distinct coordinator verification. Do not manufacture journal entries, use unregistered SQL as registered proof, or reconstruct the lost CLI UUID by hand. Commands need the new explicit database allocation manifest and the shared outer `flock -w 60 /tmp/slowlane-native-20261115.lock`. The coordinator allocated a new isolated PG17.12 server at loopback port 55493, with full allocation identity checks. The existing OS PG18 server was untouched. The original temporary cluster and earlier temporary evidence disappeared during the reset; this is new persistent evidence, not a reconstruction of the lost run.

The seed creates eight rows across seven tables:

| Table | Rows | Preserved legacy values |
| --- | ---: | --- |
| `performance_sources` | 1 | YouTube flag, active state, generation 7, nullable upstream identity, capability JSON |
| `performance_sync_runs` | 2 | Completed history and a separate running range, fences 2/3, generation 7, cursor, exact lease/timestamps |
| `performance_metric_revisions` | 1 | `legacy-r7`, large native bigint value `9223372036854770000`, original payload hash and microsecond timestamps |
| `performance_metric_heads` | 1 | Exact same-workspace/source/logical-key revision pointer and order 7 |
| `performance_coverage_segments` | 1 | Legacy complete/baseline flags and exact interval/revision epoch |
| `performance_sync_coverage_staging` | 1 | Incomplete page coverage tied to the actual running fixture run |
| `performance_learnings` | 1 | Actual fixture revision UUID in evidence array, legacy ready state, numerator 3/denominator 11, epoch 2 and query JSON |

All rows are illustrative migration-preservation facts. They provide no provider, producer, current configuration, coverage or learning acceptance. The source's active flag does not supply a verified account or credential. No worker is invoked.

The module compares raw PostgreSQL JSON text and SHA-256 for every original field, preserving bigint digits and microseconds. After upgrade it excludes exactly nine added fields from that comparison and separately requires all of them to be NULL, except `metrics_configuration_version`, which must be zero. Learning and head rows are compared without any field exclusion. This checks preservation rather than treating a new configuration as backfilled authority.

Traps: use canonical `0006_recovery_domains.sql`, not the standalone unregistered `0009_performance.sql`; use a fresh workspace so the strict eight-row assertion cannot accidentally include other facts; keep the running range distinct because of the partial active-range UNIQUE index; maintain same-workspace FKs and the head's actual revision ID; keep amount/currency both NULL; do not parse and reserialize PostgreSQL JSON numbers through JavaScript; and apply only genuine registered prefix 23 for the upgrade claim. The nine nullable/default checks must not be replaced by a broad column ignore list.

Validation: canonical DDL inspection, `node --check` and scoped Biome pass (zero warnings/errors; four informational suggestions). The new allocation passed one native case without skips in 2.25 seconds: actual registered22 fresh/rerun, genuine owner fixture, eight seeded rows, both explicit combined candidate stages applied atomically only inside the owned namespace, exact legacy preservation, NULL/version-zero defaults, unchanged 22-entry ledger, empty new configuration/metadata tables, and verified cleanup. Six recorded source/stage/journal inputs remained byte-identical before and after. Primary persistent evidence is `/home/micha/.cache/slowlane-backend-acceptance-20261116/evidence/legacy-performance-candidate30-preservation.json` and its `.log`. The first auxiliary address guard used raw inet text (`127.0.0.1/32`) and failed before seeding; its separate setup-failure log is retained. The corrected guard uses native `host(inet_server_addr())` and still requires exact loopback, with the existing allocation/OID/role/port/data-directory checks unchanged. This remains candidate-only preservation, not an actual registered23/CLI-process or producer acceptance claim. No applied SQL, journal, schema model or frozen Performance source was changed.
