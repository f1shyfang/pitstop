import type { Query } from "./local-guard";

// Each query is deliberately explicit and sorted. The output is an independent
// PostgreSQL catalog record, not a Drizzle-generated schema projection.
const inventoryQueries: Record<string, string> = {
  schemas: `
    SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner
      FROM pg_namespace n
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle')
       AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY n.nspname
  `,
  drizzleInfrastructure: `
    SELECT c.relname AS name, c.relkind AS kind,
           CASE WHEN c.relkind = 'i' THEN (
             SELECT table_ns.nspname || '.' || table_class.relname
               FROM pg_index idx
               JOIN pg_class table_class ON table_class.oid = idx.indrelid
               JOIN pg_namespace table_ns ON table_ns.oid = table_class.relnamespace
              WHERE idx.indexrelid = c.oid
           ) WHEN c.relkind = 'S' THEN (
             SELECT owner_ns.nspname || '.' || owner_table.relname || '.' || owner_column.attname
               FROM pg_depend dep
               JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
               JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
               JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
              WHERE dep.objid = c.oid AND dep.classid = 'pg_class'::regclass
                AND dep.refclassid = 'pg_class'::regclass AND dep.deptype = 'a'
              LIMIT 1
           ) ELSE NULL END AS owner_reference
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'drizzle'
     ORDER BY c.relname
  `,
  tablesAndColumns: `
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           c.relpersistence AS persistence, c.relrowsecurity AS row_security,
           c.relforcerowsecurity AS force_row_security,
           a.attnum AS ordinal, a.attname AS column_name,
           format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_expr,
           a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
           coll.collname AS collation
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      LEFT JOIN pg_collation coll ON coll.oid = a.attcollation AND a.attcollation <> 0
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
       AND NOT (
         n.nspname = 'drizzle' AND
         c.relname IN ('__drizzle_migrations', '__drizzle_migrations_id_seq', '__drizzle_migrations_pkey')
       )
     ORDER BY n.nspname, c.relname, a.attnum
  `,
  enums: `
    SELECT n.nspname AS schema, t.typname AS name,
           array_agg(e.enumlabel ORDER BY e.enumsortorder) AS values
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_enum e ON e.enumtypid = t.oid
     GROUP BY n.nspname, t.typname ORDER BY n.nspname, t.typname
  `,
  userTypes: `
    SELECT n.nspname AS schema, t.typname AS name, t.typtype AS kind,
           CASE WHEN t.typbasetype = 0 THEN NULL ELSE format_type(t.typbasetype, t.typtypmod) END AS base_type,
           t.typnotnull AS not_null, t.typdefault AS default_expr,
           CASE WHEN r.rngtypid IS NULL THEN NULL ELSE format_type(r.rngsubtype, NULL) END AS range_subtype
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      LEFT JOIN pg_range r ON r.rngtypid = t.oid
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND t.typtype IN ('d', 'r', 'm')
     ORDER BY n.nspname, t.typname
  `,
  constraints: `
    SELECT n.nspname AS schema, c.relname AS table_name, con.conname AS name,
           con.contype AS kind, pg_get_constraintdef(con.oid, true) AS definition,
           con.condeferrable AS deferrable, con.condeferred AS initially_deferred,
           con.convalidated AS validated,
           CASE WHEN con.conkey IS NULL THEN NULL ELSE (
             SELECT array_agg(a.attname ORDER BY k.ordinality)
               FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
           ) END AS columns,
           CASE WHEN con.confkey IS NULL THEN NULL ELSE (
             SELECT array_agg(a.attname ORDER BY k.ordinality)
               FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
           ) END AS target_columns,
           CASE WHEN con.confrelid = 0 THEN NULL ELSE target_ns.nspname || '.' || target.relname END AS target,
           con.confupdtype AS update_action, con.confdeltype AS delete_action,
           con.confmatchtype AS match_type
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_class target ON target.oid = con.confrelid
      LEFT JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND NOT (n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations')
     ORDER BY n.nspname, c.relname, con.conname
  `,
  indexes: `
    SELECT n.nspname AS schema, t.relname AS table_name, i.relname AS name,
           pg_get_indexdef(i.oid) AS definition, am.amname AS method,
           x.indisunique AS unique, x.indisprimary AS primary,
           x.indisvalid AS valid, x.indisready AS ready,
           x.indnkeyatts AS key_attribute_count, x.indnatts AS attribute_count,
           pg_get_expr(x.indpred, x.indrelid) AS predicate,
           pg_get_expr(x.indexprs, x.indrelid) AS expressions,
           (SELECT array_agg(opc.opcname ORDER BY k.ordinality)
              FROM unnest(x.indclass) WITH ORDINALITY k(opcoid, ordinality)
              JOIN pg_opclass opc ON opc.oid = k.opcoid) AS operator_classes,
           (SELECT array_agg(k.indoption ORDER BY k.ordinality)
              FROM unnest(x.indoption) WITH ORDINALITY k(indoption, ordinality)) AS options,
           (SELECT jsonb_agg(jsonb_build_object(
               'position', k.ordinality,
               'column', a.attname,
               'expression', pg_get_indexdef(i.oid, k.ordinality::int, true),
               'descending', (x.indoption[(k.ordinality - 1)::int] & 1) = 1,
               'nulls_first', (x.indoption[(k.ordinality - 1)::int] & 2) = 2
             ) ORDER BY k.ordinality)
              FROM unnest(x.indkey) WITH ORDINALITY k(attnum, ordinality)
              LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
             WHERE k.ordinality <= x.indnkeyatts
           ) AS key_elements,
           (SELECT jsonb_agg(jsonb_build_object(
               'position', k.ordinality,
               'column', a.attname,
               'expression', pg_get_indexdef(i.oid, k.ordinality::int, true)
             ) ORDER BY k.ordinality)
              FROM unnest(x.indkey) WITH ORDINALITY k(attnum, ordinality)
              LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
             WHERE k.ordinality > x.indnkeyatts
           ) AS included_columns,
           owning.conname AS owned_by_constraint
      FROM pg_index x
      JOIN pg_class t ON t.oid = x.indrelid
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_am am ON am.oid = i.relam
      LEFT JOIN pg_constraint owning ON owning.conindid = i.oid
                                   AND owning.contype IN ('p', 'u', 'x')
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND NOT (n.nspname = 'drizzle' AND t.relname = '__drizzle_migrations')
     ORDER BY n.nspname, t.relname, i.relname
  `,
  sequences: `
    SELECT n.nspname AS schema, s.relname AS name,
           pg_get_userbyid(s.relowner) AS owner,
           owner_ns.nspname AS owned_table_schema, owner_table.relname AS owned_table,
           owner_column.attname AS owned_column, dep.deptype AS dependency_type,
           format_type(seq.seqtypid, NULL) AS data_type,
           seq.seqstart AS start_value, seq.seqincrement AS increment_by,
           seq.seqmax AS max_value, seq.seqmin AS min_value,
           seq.seqcache AS cache_size, seq.seqcycle AS cycle
      FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace
      JOIN pg_sequence seq ON seq.seqrelid = s.oid
      LEFT JOIN pg_depend dep ON dep.objid = s.oid AND dep.classid = 'pg_class'::regclass
                           AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a', 'i')
      LEFT JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
      LEFT JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
      LEFT JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
     WHERE s.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND NOT (n.nspname = 'drizzle' AND s.relname = '__drizzle_migrations')
       AND NOT (n.nspname = 'drizzle' AND s.relname = '__drizzle_migrations_id_seq')
     ORDER BY n.nspname, s.relname
  `,
  views: `
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           pg_get_viewdef(c.oid, true) AS definition
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND NOT (n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations')
     ORDER BY n.nspname, c.relname
  `,
  policies: `
    SELECT n.nspname AS schema, c.relname AS table_name, p.polname AS name,
           p.polcmd AS command, p.polpermissive AS permissive,
           ARRAY(SELECT r2.rolname FROM unnest(p.polroles) r(oid) JOIN pg_roles r2 ON r2.oid = r.oid ORDER BY r2.rolname) AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS using_expr,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND NOT (n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations')
     ORDER BY n.nspname, c.relname, p.polname
  `,
  triggers: `
    SELECT n.nspname AS schema, c.relname AS table_name, t.tgname AS name,
           pg_get_triggerdef(t.oid, true) AS definition, t.tgenabled AS enabled
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND NOT (n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations')
     ORDER BY n.nspname, c.relname, t.tgname
  `,
  extensions: `
    SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname
  `,
};

export type CatalogInventory = Record<
  keyof typeof inventoryQueries,
  Record<string, unknown>[]
>;

export async function captureCatalog(query: Query): Promise<CatalogInventory> {
  const inventory: Partial<CatalogInventory> = {};
  for (const [section, sql] of Object.entries(inventoryQueries)) {
    inventory[section as keyof typeof inventoryQueries] = await query(sql);
  }
  const result = inventory as CatalogInventory;
  assertDrizzleInfrastructure(result);
  return result;
}

export function assertDrizzleInfrastructure(inventory: CatalogInventory): void {
  const actual = inventory.drizzleInfrastructure
    .map(
      (row) =>
        `${String(row.kind)}:${String(row.name)}:${row.owner_reference == null ? "" : String(row.owner_reference)}`,
    )
    .sort();
  const allowed = [
    "i:__drizzle_migrations_pkey:drizzle.__drizzle_migrations",
    "r:__drizzle_migrations:",
    "S:__drizzle_migrations_id_seq:drizzle.__drizzle_migrations.id",
  ].sort();
  if (actual.length && JSON.stringify(actual) !== JSON.stringify(allowed)) {
    throw new Error(
      `Unexpected objects in reserved Drizzle migration schema: ${JSON.stringify(actual)}`,
    );
  }
}

export function assertCatalogMatchesUnion(
  inventory: CatalogInventory,
  expectedTables: Array<{ schema: string; name: string }>,
  expectedEnums: Array<{ name: string; values: string[] }>,
): void {
  const actualTableMap = new Map<string, string>();
  for (const row of inventory.tablesAndColumns) {
    const identity = `${String(row.schema)}.${String(row.name)}`;
    const prior = actualTableMap.get(identity);
    const kind = String(row.kind);
    if (prior && prior !== kind)
      throw new Error(
        `Catalog relation kind changed inside inventory for ${identity}`,
      );
    actualTableMap.set(identity, kind);
  }
  const actualTables = [...actualTableMap]
    .filter(([, kind]) => ["r", "p", "f"].includes(kind))
    .map(([identity]) => identity)
    .sort();
  const expected = expectedTables
    .map(({ schema, name }) => `${schema}.${name}`)
    .sort();
  if (JSON.stringify(actualTables) !== JSON.stringify(expected)) {
    const missing = expected.filter((name) => !actualTables.includes(name));
    const extra = actualTables.filter((name) => !expected.includes(name));
    throw new Error(
      `Catalog/source table identity mismatch; missing=${JSON.stringify(missing)} extra=${JSON.stringify(extra)}`,
    );
  }
  const actualEnums = inventory.enums
    .map((row) => ({
      name: `${String(row.schema)}.${String(row.name)}`,
      values: Array.isArray(row.values) ? row.values.map(String) : [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const expectedEnumRows = expectedEnums
    .map(({ name, values }) => ({ name: `public.${name}`, values }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (JSON.stringify(actualEnums) !== JSON.stringify(expectedEnumRows)) {
    throw new Error(
      `Catalog/source enum identity or value-order mismatch; actual=${JSON.stringify(actualEnums)} expected=${JSON.stringify(expectedEnumRows)}`,
    );
  }
}

export function assertCredentialFkSemantics(inventory: CatalogInventory): void {
  assertDeferredForeignKey(inventory, {
    schema: "public",
    table: "publishing_accounts",
    name: "publishing_accounts_credential_fk",
    columns: ["workspace_id", "credential_id"],
    target: "public.publishing_credential_vault",
    targetColumns: ["workspace_id", "id"],
  });
}

export function assertIdentityOwnerMembershipFkSemantics(
  inventory: CatalogInventory,
): void {
  assertDeferredForeignKey(inventory, {
    schema: "public",
    table: "identity_workspaces",
    name: "identity_workspaces_owner_membership_fk",
    columns: ["id", "owner_user_id"],
    target: "public.identity_memberships",
    targetColumns: ["workspace_id", "user_id"],
  });
}

function assertDeferredForeignKey(
  inventory: CatalogInventory,
  expected: {
    schema: string;
    table: string;
    name: string;
    columns: string[];
    target: string;
    targetColumns: string[];
  },
): void {
  const matches = inventory.constraints.filter(
    (constraint) =>
      constraint.schema === expected.schema &&
      constraint.table_name === expected.table &&
      constraint.name === expected.name,
  );
  if (matches.length !== 1) {
    throw new Error(
      `Expected one unsupported deferred FK ${expected.table}.${expected.name} in catalog, found ${matches.length}`,
    );
  }
  const fk = matches[0];
  const columns = (fk.columns as string[] | null) ?? [];
  const targetColumns = (fk.target_columns as string[] | null) ?? [];
  if (
    fk.kind !== "f" ||
    JSON.stringify(columns) !== JSON.stringify(expected.columns) ||
    fk.target !== expected.target ||
    JSON.stringify(targetColumns) !== JSON.stringify(expected.targetColumns) ||
    fk.update_action !== "a" ||
    fk.delete_action !== "a" ||
    fk.match_type !== "s" ||
    fk.deferrable !== true ||
    fk.initially_deferred !== true ||
    fk.validated !== true
  ) {
    throw new Error(
      `Unsupported deferred FK catalog semantics differ for ${expected.table}.${expected.name}: ${JSON.stringify(fk)}`,
    );
  }
}

export function assertUnsupportedSemanticsThrough(
  inventory: CatalogInventory,
  throughIndex: number,
): void {
  if (throughIndex >= 2) assertIdentityOwnerMembershipFkSemantics(inventory);
  if (throughIndex >= 7) assertCredentialFkSemantics(inventory);
}

export function applicationCatalogProjection(
  inventory: CatalogInventory,
): Omit<CatalogInventory, "drizzleInfrastructure"> {
  const { drizzleInfrastructure: _infrastructure, ...applicationCatalog } =
    inventory;
  return applicationCatalog;
}

export function catalogsMatchApplicationObjects(
  left: CatalogInventory,
  right: CatalogInventory,
): boolean {
  assertDrizzleInfrastructure(left);
  assertDrizzleInfrastructure(right);
  return (
    JSON.stringify(applicationCatalogProjection(left)) ===
    JSON.stringify(applicationCatalogProjection(right))
  );
}

export const UNSUPPORTED_SEMANTICS = [
  {
    migration: "0002_identity_foundation.sql",
    migrationSha256:
      "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
    object:
      "public.identity_workspaces.identity_workspaces_owner_membership_fk",
    statement:
      'ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_membership_fk" FOREIGN KEY ("id", "owner_user_id") REFERENCES "identity_memberships"("workspace_id", "user_id") DEFERRABLE INITIALLY DEFERRED;',
    property:
      "DEFERRABLE INITIALLY DEFERRED is not represented by drizzle-kit 0.31.11 snapshot metadata",
    catalogAssertion:
      "assertIdentityOwnerMembershipFkSemantics: ordered columns, target, NO ACTION, validated and deferred flags",
    behavioralProbe:
      "In one transaction insert a workspace before its owner membership, then insert the membership and commit successfully; separately leave the owner membership unresolved and require commit failure.",
    preservation:
      "Any later generated DDL that drops or recreates this FK must add reviewed canonical SQL restoring deferrability.",
  },
  {
    migration: "0007_publishing.sql",
    migrationSha256:
      "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
    object: "public.publishing_accounts.publishing_accounts_credential_fk",
    statement:
      "ALTER TABLE publishing_accounts ADD CONSTRAINT publishing_accounts_credential_fk FOREIGN KEY (workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) DEFERRABLE INITIALLY DEFERRED;",
    property:
      "DEFERRABLE INITIALLY DEFERRED is not represented by drizzle-kit 0.31.11 snapshot metadata",
    catalogAssertion:
      "assertCredentialFkSemantics: ordered columns, target, NO ACTION, validated and deferred flags",
    behavioralProbe:
      "Prove the deferred composite reference accepts a temporarily missing same-transaction vault key, rejects an unresolved key at commit, and rejects a cross-workspace target.",
    preservation:
      "Any later generated DDL that drops or recreates this FK must add reviewed canonical SQL restoring deferrability.",
  },
] as const;
