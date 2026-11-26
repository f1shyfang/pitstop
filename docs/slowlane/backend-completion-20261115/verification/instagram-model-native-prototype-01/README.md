# Native232model prototype

Actual immutable25migration SQL was applied through the real Drizzle migrator in an owned namespace/ledger, then the exact frozen11candidate SQL files were applied. The separately generated full232table model was materialized in an owned namespace on the separate verified empty model database. This is an unregistered namespace prototype, not guardedCLI26, canonical adoption or application acceptance. Existing public catalogs, including routines/triggers, were asserted unchanged in process. Their full before/after payloads were not persisted separately.

Native comparison finds zero representable differences:232tables,2869columns,1546constraints,654indexes,4enums,1sequence,0policies.476physical column ordinal differences are retained separately; all other column properties match.144SQL expression parser receipts are retained. Raw Kit DDL is preserved; the diagnostic materialization creates indexes before ALTER/FK statements to support Kit unique-index targets.

Six explicit immutable custom routines, including the two closed PL/pgSQL transitive helpers, were copied and their complete definitions/body/configuration compared natively. One extension-owned C prerequisite is explicitly verified rather than copied: public.digest(bytea,text) from pgcrypto1.3, same actual mapped pgcrypto.so inode/file hash and successful SHA256 self-test in both backends. No arbitrary C routine or extension is allowed.

SQL-only inventory retains65deferred constraints,186routines and209triggers. Catalog matching does not certify every behavior. Both prototype namespaces and the owned migration ledger were removed only after exact schema-OID checks and verified absent. Existing database identity/OID records and all input checks are retained. Main/canonical source is unchanged.

The post-run predecessor/typed check is separately labeled with its actual scope. No native elapsed duration was measured. Stdout returned through the tool; the structured result and complete runner are persisted here. Final current-source application, legacy, whole-history and registered normal-CLI acceptance remain separate gates.
