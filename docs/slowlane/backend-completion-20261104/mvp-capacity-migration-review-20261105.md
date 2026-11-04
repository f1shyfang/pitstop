# Independent competitor-capacity migration review, 5 November 2026

**Verdict: PASS — migration SQL, metadata and fresh canonical-chain rehearsal only.** Reviewed commit `0191a2a5305c51da85c1d60c76cfdeaacecb95aa` in `/Users/mf/dev/fastlane-cancel-native-20261104`. This does not supersede the product acceptance findings in `/tmp/mvp-competitor-capacity-fresh-review-20261105.md`; workers are addressing those separately.

## Metadata and exact SQL

- Journal contains15entries with contiguous idx0..14, strictly increasing timestamps, existing files for every tag. New idx14 is `0020_pilot_competitor_archive_lineage`, version7, timestamp1793808739357, breakpoints true. The metadata commit changes no preceding journal entry.
- All15snapshot IDs are unique and their `prevId` values form the correct file-order chain. `0014_snapshot.json` links to `0013_snapshot.json` ID `ff307741-496d-473d-af43-a83f3c648972` and has new ID `d1a05bff-7178-459a-b9ad-1d4cd2533176`.
- Parsed `0014_snapshot.json` and `0013_snapshot.json` differ **only** in `id` and `prevId`. Table, enum, index, key and other logical shape data are identical, correctly representing a function-only migration without phantom schema changes.
- Actual `drizzle-orm/migrator.readMigrationFiles({migrationsFolder:'drizzle'})` resolves15migrations, last timestamp1793808739357, last statement count1, last file SHA256 `026ed852620a7a8796c3ff8087a0fa3cc5698a7571b3e36fb333ce66f1484991`.
- Candidate0020 consists solely of the reviewed `CREATE OR REPLACE FUNCTION public.billing_pilot_validate_capacity_effect()` statement. Its body is byte-identical to the corresponding function body in `src/modules/billing/infrastructure/pilot-schema.sql`. Applied0014 remains unchanged.
- The compound immutable-create predecessor/permanent request/original creator audit checks remain present alongside current-owner validation and actual current archive CAS/resource/receipt proof. The SQL proof-hash object remains complete, including nullable backing/version fields. Prior review's creator/current-owner distinction is preserved.

## Native fresh-chain rehearsal

Used Node24.22.2 and actual `postgres` client, with the same `public.` and `"public".` schema rewrite as the existing native pilot-storage fixture. Target was explicitly pinned before DDL:

```text
database: test_identitycanonical_20261105
OID: 126576
role: backend_test
endpoint: 127.0.0.1:55484
engine: PostgreSQL17.11 (Homebrew), aarch64
own schema: capacity_migration_fresh_3c76f17e776a4d369d7389159e828e92
```

Confirmed vector and pgcrypto were already installed. The two canonical `CREATE EXTENSION IF NOT EXISTS` no-op statements (0002 and0014) were replaced with comments in this rehearsal to issue no public DDL. No migration fallback or source-schema SQL was used. Each journal migration ran in its own actual PostgreSQL transaction and committed successfully:

```text
0 0000_create_users                         committed
1 0001_sudden_salo                          committed
2 0002_wakeful_mongu                        committed
3 0003_identity_foundation                  committed
4 0004_identity_dataset_bridge              committed
5 0005_chat_history                         committed
6 0006_recovery_domains                     committed
7 0013_brand_demo_refresh_admission         committed
8 0014_billing_pilot_storage_enrollment     committed
9 0015_publishing_scheduling                committed
10 0016_publishing_review_authors           committed
11 0017_relay_spending                      committed
12 0018_relay_pricing_validation            committed
13 0019_generated_output_capacity           committed
14 0020_pilot_competitor_archive_lineage     committed
```

Captured catalog state immediately before0020 and after commit. Compared full relation names/kinds, information-schema column definitions, constraint definitions, trigger definitions and target-function references, and every other function's OID/name/body hash. All remained equal. Final schema had702relations (including indexes),2150columns,1109constraints,1240triggers (including internal triggers),36functions total. Target function retained OID139797; its body changed as intended. Installed `prosrc` exactly equaled the candidate's dollar-quoted body, SHA256 `c91742af975881b25c82fcc41f5538a24a7f68403e8dc2d852552244e2f7692f`. Candidate file hash remained026ed852...f1484991. Public function catalog before/after was unchanged.

Cleanup succeeded: dropped only `capacity_migration_fresh_3c76f17e776a4d369d7389159e828e92` CASCADE and closed the connection. No public schema DDL, database creation/deletion, provider action, product/metadata/test edit or other worker schema operation was performed.

## Populated upgrade evidence and bounds

Read Root's `/tmp/mvp-capacity-candidate-install-20261105.log` and fingerprint artifact. They record actual BEGIN/CREATE FUNCTION/COMMIT for the same candidateSHA026ed852...f1484991 on the distinct populated fixture `test_mvp_capacity_20261105`, OID44704, rolebackend_test; before/after function-definition hashes are `f4b34a466890c968b07f878e70f25feb52a9148170285af89bd1096f2b001171` and `5e9aa8ad46c32e2ae390e6168b105accd2fc2a44c2c580cf5913cf2902f47879`. This report independently rehearses fresh installation and0020catalog stability; it does not claim to have rerun Root's populated public upgrade.

No migration-specific finding remains. Root retains final product negative/failure verification, affected regressions, CI and merge gates. Function creation on a fresh schema alone does not establish all runtime branches, tombstone behavior or rollback acceptance.
