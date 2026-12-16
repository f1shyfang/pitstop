# Native test allocation, 15 November 2026

Research verification previously accepted one obsolete local database allocation
or its dedicated CI container. A new local database failed before any test case.
The fixture now also accepts an explicit allocation manifest. It verifies the
loopback test database URL, role and port before connecting, then checks the
actual database OID, server version, data directory, address, role and port before
creating its random schema. Historical and CI guards are unchanged.

The manifest has no credentials. Its version is `1`; `allocations` contains exact
objects with `directory`, `version`, `database`, `role`, `address`, `port` and
`oid`. All values except port are strings. The expected identity must come from
the operator's newly allocated disposable server/database, not an application
database or an arbitrary URL. Only `127.0.0.1` and explicit `test_` database names
are permitted; extra URL query/fragment state and duplicate allocations fail.

Root independently executed five allocation guard tests and the existing ten
canonical research native cases on PostgreSQL 17.12 with pgvector 0.8.7 and
pgcrypto. The real registered 18-entry migrator fresh/rerun and populated 17-to-18
upgrade cases passed. Guard tests reject changed URL/role/port, remote and
application database names, malformed manifests and every changed server identity
field, including database recreation with a different OID.

```sh
NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/absolute/path/allocation.json \
PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL=postgres://role@127.0.0.1:port/test_owned \
PILOT_RESEARCH_NATIVE_REQUIRED=true \
pnpm --filter @repo/web exec vitest run \
  src/test/native-database-allocation.test.ts \
  src/modules/intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts \
  --no-file-parallelism
```

The executed source used `/tmp/slowlane-evidence-20261115/parity-allocation.json`
and the newly created `test_backend_parity_20261115` database. The ten native cases
and five portable cases passed with zero skips. The original rejection and all
commands remain in that evidence directory. This is fixture portability and
bounded native verification, not whole-schema parity or live research acceptance.

Refs #12, #13.
