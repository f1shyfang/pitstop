# Canonical SQL and typed-schema parity

Migration metadata remains unaccepted until representable model/catalog differences are reconciled and unsupported SQL semantics are checked independently. A successful no-op generation proves model self-consistency, not catalog equivalence.

| Object | Canonical SQL | Typed representation and required check |
| --- | --- | --- |
| Publishing account credential reference | 0007 uses tenant-composite `(workspace_id,credential_id)` → vault `(workspace_id,id)`, `DEFERRABLE INITIALLY DEFERRED`, default NO ACTION | Publishing3323684/dad9398 aligns the composite columns and removes the incorrect single-column SET NULL. Drizzle does not represent deferrability. Preserve canonical SQL; verify pg_constraint.condeferrable and condeferred on every fresh schema replay. Snapshot must not claim to capture this unsupported property. |
| Brand unique/check objects | 0003 declares named unique constraints/checks | Current typed model uses differently named unique indexes/checks. Inventory and reconcile names/object kinds before catalog-parity acceptance. |
| Provisioning enum declarations | Four canonical PostgreSQL enums | Existing enum objects exported by bf34c43; include exports in generator schema union, not just tables. |

Creative job events now has a typed declaration matching0006. Brand media links already had a separate typed declaration; include that file rather than add a duplicate. Duplicate Intelligence receipt check and nonserializable Billing bigint defaults are corrected on the reviewed local branch. Root owns journal/snapshots; Publishing owns reserved0012 and must report its final SQL hash before metadata generation.
