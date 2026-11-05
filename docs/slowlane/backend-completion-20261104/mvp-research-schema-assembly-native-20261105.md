# Canonical fixture assembly installation

PASS. Loaded actual 17-entry canonical journal through 0022_pilot_competitor_recovery, then installed actual unallocated assembly draft successfully on PostgreSQL17.11. Only CREATE EXTENSION IF NOT EXISTS vector/pgcrypto statements were removed from canonical SQL; both preinstalled extensions verified. public. and quoted-public qualification rewritten into owned schema; search_path owned,public.

Catalog assertions passed: all seven protocol tables; nullable evidence revision source_class with no default; nonnullable job accounting_protocol default legacy; source_class/accounting_protocol/pilot_intent CHECKs; intelligence_pilot_research_reservation_fk and intelligence_pilot_research_final_revision_fk both deferrable AND initially deferred. No root SQL changes required.

Assembly SHA256: a8f8c45f1beb9c713333c39aefbd9ce4ad458c458e41740154f8bb2bd2f629ae
Journal SHA256: c6fda521ac8b4d5c14c29d5d05551f0757a0458ab5658ecd181b9da0eb6f4b2d
Script SHA256: 55b82120014ea7c21d562eff2bf8043e5d6efeb0f4f95e6534ef9d181685c4b0

Journal bytes unchanged before/after. No ordinal allocated or repository file modified. Installation is a private fixture, not a canonical migration addition.

Logs preserved:
- attempt1: fixture path ENOENT before DB connection; corrected apps/web/src/drizzle to apps/web/drizzle.
- attempt2: complete SQL installation succeeded; fixture expected two relevant CHECKs but actual draft correctly has three including pilot_intent. Corrected exact-name assertion. Schema research_assembly_41690720c5b34137a22bba775f86a738 dropped, absence=true.
- attempt3: `/tmp/mvp-research-schema-assembly-native-20261105-attempt3.log` exit0 PASS. Schema research_assembly_a82aa294db2c48ddacd943dcba8eefb3 dropped, absence=true, connection ended.

Both DB attempts attested exact data directory /tmp/fastlane-backend-native-20261104/data, PostgreSQL170011, 127.0.0.1:55484, database test_identitycanonical_20261105 OID126576, rolebackend_test. Only unique owned schemas modified; no public DDL or writes, browser, provider, or active effects remain. Statement timeout15s, lock timeout3s, connection end in nested finally.

Limits: installation and catalog proof only. Plan assertion is not trigger-scheduled; bidirectional settlement, usage conservation and producer execution remain missing. This does not demonstrate full protocol behavior, populated-data upgrade/backfill, deferred transaction acceptance/rejection, or migration deployment readiness.
