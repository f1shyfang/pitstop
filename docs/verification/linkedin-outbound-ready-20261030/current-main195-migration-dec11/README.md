# Current main migration integration — 11 December 2026

Main `195a850c90d67e41c58228a627a6cf7b992dbf2b` adds Planning/research lineage. Its 31-entry migration prefix and all 62 historical SQL/snapshot files are preserved exactly. Outbound appends as `0045_linkedin_outbound`, index 31, snapshot 0031, with unchanged SQL bytes. The actual Drizzle snapshot preserves all 240 main tables and adds 20 outbound tables.

Native PostgreSQL evidence covers a fresh 32-entry install, a populated 31-to-32 upgrade, preserved seed data, unchanged reruns, catalog equivalence and all 32 stored prefix profiles with zero semantic differences. Guarded generation is a no-op. Outbound tests: 332 pass, one explicit live opt-in skip; research native: 40 pass; TypeScript passes. Successful proofs ran in a separate owned PostgreSQL 17.12 cluster on loopback port 55427. Earlier lock-pressure and SQL-ASCII setup failures are retained in the archive; they are not passing evidence. No production state or live model-evaluation schema was changed.

The checksum manifest binds the native archive. Full model release acceptance remains a separate unmet gate.
