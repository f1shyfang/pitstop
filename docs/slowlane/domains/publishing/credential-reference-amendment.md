# Credential reference metadata amendment

Status: Publishing schema metadata correction; no migration or database semantics change.

`publishing_accounts.credential_id` is optional but always tenant-bound. The typed Drizzle schema now models the same `(workspace_id, credential_id) -> (workspace_id, id)` foreign key as canonical `drizzle/0007_publishing.sql`. The previous single-column `credential_id -> id ON DELETE SET NULL` metadata did not represent the SQL constraint and could suggest a tenant-crossing credential reference.

The credential vault table is declared before its account consumer so Drizzle can form the composite reference. The typed FK intentionally leaves delete action at PostgreSQL's default `NO ACTION`, matching the migration; it does not null the required workspace key. The canonical SQL additionally declares `DEFERRABLE INITIALLY DEFERRED`. Drizzle's typed foreign-key API does not represent that deferrability, so the canonical SQL remains authoritative and this difference must remain recorded in the root-owned schema drift ledger. No migration was generated or renumbered.

The focused schema assertion reads the actual Drizzle foreign-key metadata and checks both source/target column pairs and the delete action. Independent review is pending.
