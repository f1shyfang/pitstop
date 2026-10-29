# Credential reference metadata amendment

Status: typed Publishing metadata correction; canonical migration 0007 remains unchanged.

`publishing_accounts.credential_id` remains nullable and is tenant-bound by the composite `(workspace_id, credential_id) -> (workspace_id, id)` foreign key. The Drizzle metadata now uses the canonical `publishing_accounts_credential_fk` name, explicitly records `NO ACTION` for update and delete, and models the vault's supporting `publishing_credential_vault_workspace_id_id_key` unique constraint.

Drizzle ORM 0.44.7 does not represent `DEFERRABLE INITIALLY DEFERRED`. That deferrability remains in canonical migration 0007 and is the only typed metadata difference for this reference; retain it as the unsupported deferrability entry in the root-owned schema drift ledger. No migration was generated, changed, or renumbered.
