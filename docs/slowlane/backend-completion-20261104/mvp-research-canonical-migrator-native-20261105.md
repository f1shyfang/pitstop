# Canonical research migration fixture

PASS on first attempt: REAL drizzle-orm/postgres-js/migrator migrate() loaded and applied the 18-entry actual journal through0023_pilot_research_protocol, including its statement breakpoints. A second migrate() call retained exactly18 migration rows with identical IDs/hashes/timestamps and an unchanged739-object relation catalog snapshot (names/kinds/column metadata/constraint definitions).

Source: /Users/mf/dev/fastlane-backend-next-20261104/apps/web/drizzle. Canonical0023 hash `9042e8d8f829ccec3de4e000698a2ce2753211003981bbbfac526c8799c93a3c`; journal hash `f56b5e35df121384a0aea28829bf663894ee9134778397b23a1b9c9d9752ff3f`. Every canonical and transformed migration hash is logged. Actual journal bytes checked unchanged after execution. No source/index edits.

Copies retained in `/tmp/mvp-research-canonical-migrations-eii8W1`. The only SQL transformations were stripping CREATE EXTENSION IF NOT EXISTS vector/pgcrypto and replacing public. / quoted-public qualifiers with exact owned namespace. Search path owned,public; both preinstalled extensions verified. Drizzle migrationsSchema set to the same owned namespace, including its __drizzle_migrations table. No generic DB env fallback, public DDL or public table writes.

Catalog assertions passed: seven protocol tables; nullable revision source_class without default; nonnullable job accounting_protocol defaultlegacy; source_class/accounting_protocol/pilot_intent CHECK constraints; reservation and finalrevision operation FKs both condeferrable=true and condeferred=true.

Exact attestation: PostgreSQL170011; data_directory /tmp/fastlane-backend-native-20261104/data; server127.0.0.1:55484; DBtest_identitycanonical_20261105 OID126576; rolebackend_test. Unique schema `research_canonical_c50ab64728f7477480b2ea3270dce679` dropped in finally; to_regnamespace absence=true verified; connection ended. Statement timeout15s, lock timeout3s. No active DB/browser/provider/auth effects remain.

Evidence: `/tmp/mvp-research-canonical-migrator-native-20261105-attempt1.log` exit0. Script `/tmp/mvp-research-canonical-migrator-native-20261105.mjs`, SHA256 `80beeaedb1106fd5030ab900db25f506939684ded25c0db7ea6412861110cc8b`.

Limits: namespaced canonical migrator fixture, not production deployment. Empty fresh installation and rerun/catalog proof; not populated legacy upgrade/backfill, real application writer behavior, full family integrity or PR readiness. Plan function scheduling, bidirectional settlement/usage conservation and producer behavior remain pending. No claim that this installs complete pilot protocol enforcement.
