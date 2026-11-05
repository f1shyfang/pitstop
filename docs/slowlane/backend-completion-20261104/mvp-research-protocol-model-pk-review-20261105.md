# Research protocol explicit PK naming review — 5 November 2026

**PASS — names-only model delta.** Reviewed the sole dirty file `/Users/mf/dev/fastlane-backend-next-20261104/apps/web/src/modules/intelligence/infrastructure/pilot-research-schema.ts` over HEAD `277bde1d043f4c3da91d58216155facdc6caa094`; actual SHA256 `f2a1fbe0be689124f38d6fe6958f326110d7227244baba686e4c1597deaffb6f`.

The actual diff adds explicit names to all seven primaryKey definitions. Primary columns and their order are unchanged, including the full nine-column delivery identity and four-column permanent request binding. No columns, nullability, defaults, FKs, unique indexes, checks or behavior changed. Constraint/catalog names intentionally differ from the generated implicit names; future canonical SQL/parity must use these explicit names.

Independent database-free Drizzle metadata evaluation resolved all seven keys and checked uniqueness and byte length: operations41, children33, authorizations39, finalities35, deliveries35, aggregates35 and request-bindings41 bytes. All names are unique ASCII and below63 bytes. git diff --check passed; status showed only the intended model dirty.

No prototype SQL was applied, no migration ordinal allocated, and no database/native/browser/provider/process or source/index/ref action was performed. Only metadata/source/hash checks were run and this report was written. This PASS does not supersede pending canonical SQL guards, schema export/integration, catalog/native parity or feature acceptance.
