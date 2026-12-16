# Registered Metrics migration 0030

The local chain has 23 entries and 213 public tables. Migration
`0030_configured_metrics` combines the frozen Advertising metadata and Performance
configuration staging bodies verbatim. The prior 22 SQL files and snapshots
remain byte exact. Reserved0024–25 are unchanged.

The normal Drizzle CLI generated the actual new snapshot after runtime recovery;
its ID is `d2fe0ddd-18af-454b-843b-0546f2dd2bb8`, following the existing 0021
snapshot. Its SHA-256 is
`31d40a3aa42d247f564c00b6e9f13fac57a6f4a54b438bebdeb1f2af1f397bff`.
Canonical SQL SHA-256 is
`288ab1f9c85379a0b6a6e575b6b93eeffa571ff1ede0e96d2427daef7ea363a5`.
The lost temporary proposal was not reconstructed by assigning its UUID.

Actual guarded CLI fresh application and rerun passed on a newly allocated
PostgreSQL 17.12/pgvector 0.8.7 database. A separate populated22→23 guarded CLI
upgrade and rerun preserved every original field across 210 old tables. Eight
illustrative Performance rows across seven tables retained their exact raw
PostgreSQL JSON, including bigint digits and microseconds. Exactly nine added
fields stayed NULL, except the source configuration version defaulted to zero;
no configuration or metadata evidence was fabricated. These are migration
preservation records, not producer acceptance. No database guard was disabled.

The current typed/native catalog matched: 213 tables, 2458 columns, 1307
constraints, 567 indexes, 4 enums and 1 sequence. All 23 historical prefixes passed
their stored-metadata native comparison with zero failed statements or semantic
differences. The derived generation baseline passed its guards, and the actual
`db:generate` command reported no schema changes. Historical audit output used
the tool's required scratch directory and was copied into persistent storage
after every completed prefix.

Independent Root owner/metadata source review passed, with 33 native cases and
two additional adversarial probes. Performance source review separately passed
with two adversarial probes; its 20 native cases then passed against the actual
registered 23 chain. An additional exact-source registered 23 run passed 62 owner, metadata, OAuth,
credential and enrollment native cases across eight files, without skips.
The test-only bootstrap verifies the canonical body and
existing tables before skipping staging reapplication; protected production
files were unchanged.

Raw current catalog, prefix reports and logs are in persistent local evidence.
Compact receipts under `verification/metrics23-*` and the independent review
receipts record their hashes and scope. The catalog inventories 58 deferred
constraints, 109 routines and 160 triggers; inventory does not establish
behavioral acceptance of every SQL-only object. Browser/live-provider checks,
later migrations and overall backend acceptance remain separate. No production
migration, merge or deployment occurred.
