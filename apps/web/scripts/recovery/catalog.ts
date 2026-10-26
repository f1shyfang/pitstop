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

const completeInventoryQueries = {
  routines: `
    /* recovery:complete-catalog-v2:routines */
    SELECT p.oid::text AS routine_oid,
           n.nspname AS schema, p.proname AS name, p.prokind AS kind,
           pg_get_function_identity_arguments(p.oid) AS identity_arguments,
           pg_get_function_arguments(p.oid) AS arguments_declaration,
           p.pronargs AS input_argument_count,
           p.pronargdefaults AS default_argument_count,
           CASE WHEN p.pronargdefaults = 0 THEN NULL
                ELSE pg_get_expr(p.proargdefaults, 0) END AS argument_defaults,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'position', args.ordinality,
               'schema', arg_ns.nspname,
               'name', arg_type.typname,
               'formatted', format_type(args.type_oid, NULL),
               'mode', CASE WHEN p.proargmodes IS NULL THEN 'i'
                            ELSE p.proargmodes[args.ordinality::int]::text END,
               'argument_name', CASE WHEN p.proargnames IS NULL THEN NULL
                                     ELSE p.proargnames[args.ordinality::int] END
             ) ORDER BY args.ordinality)
               FROM unnest(COALESCE(p.proallargtypes, p.proargtypes::oid[]))
                    WITH ORDINALITY AS args(type_oid, ordinality)
               JOIN pg_type arg_type ON arg_type.oid = args.type_oid
               JOIN pg_namespace arg_ns ON arg_ns.oid = arg_type.typnamespace
           ), '[]'::jsonb) AS argument_types,
           jsonb_build_object(
             'schema', return_ns.nspname,
             'name', return_type.typname,
             'formatted', format_type(p.prorettype, NULL)
           ) AS return_type,
           p.proretset AS returns_set,
           l.lanname AS language,
           CASE WHEN p.prokind = 'a' THEN NULL
                ELSE pg_get_functiondef(p.oid) END AS definition,
           p.prosrc AS source,
           p.provolatile AS volatility, p.proisstrict AS strict,
           p.prosecdef AS security_definer, p.proleakproof AS leakproof,
           p.proparallel AS parallel_safety, p.procost AS cost,
           p.prorows AS estimated_rows,
           pg_get_userbyid(p.proowner) AS owner,
           p.proacl AS acl, p.proconfig AS configuration,
           CASE WHEN p.prokind = 'a'
                THEN ARRAY['aggregate definition is not exposed by pg_get_functiondef']::text[]
                ELSE ARRAY[]::text[] END AS coverage_gaps
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
      JOIN pg_type return_type ON return_type.oid = p.prorettype
      JOIN pg_namespace return_ns ON return_ns.oid = return_type.typnamespace
     WHERE (
       (n.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%')
       OR EXISTS (
         SELECT 1
           FROM pg_trigger target_trigger
           JOIN pg_class target_relation ON target_relation.oid = target_trigger.tgrelid
           JOIN pg_namespace target_ns ON target_ns.oid = target_relation.relnamespace
          WHERE target_trigger.tgfoid = p.oid
            AND NOT target_trigger.tgisinternal
            AND target_ns.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle')
            AND target_ns.nspname NOT LIKE 'pg_toast%'
            AND target_ns.nspname NOT LIKE 'pg_temp_%'
       )
       OR EXISTS (
         SELECT 1
           FROM pg_depend extension_dependency
          WHERE extension_dependency.classid = 'pg_proc'::regclass
            AND extension_dependency.objid = p.oid
            AND extension_dependency.deptype = 'e'
            AND extension_dependency.refclassid = 'pg_extension'::regclass
       )
     )
     ORDER BY n.nspname, p.proname,
              pg_get_function_identity_arguments(p.oid), p.prokind
  `,
  extensionMembership: `
    /* recovery:complete-catalog-v2:extension-membership */
    SELECT e.extname AS extension_name, e.extversion AS extension_version,
           extension_ns.nspname AS extension_schema,
           dependency.classid::regclass::text AS object_class,
           dependency.objid::text AS object_oid,
           dependency.objsubid AS object_subid,
           identified.type AS object_type,
           CASE WHEN dependency.classid = 'pg_proc'::regclass
                THEN routine_ns.nspname ELSE identified.schema
            END AS object_schema,
           CASE WHEN dependency.classid = 'pg_proc'::regclass
                THEN routine.proname ELSE identified.name
            END AS object_name,
           identified.identity AS object_identity
      FROM pg_depend dependency
      JOIN pg_extension e ON e.oid = dependency.refobjid
      JOIN pg_namespace extension_ns ON extension_ns.oid = e.extnamespace
      LEFT JOIN pg_proc routine
        ON dependency.classid = 'pg_proc'::regclass
       AND routine.oid = dependency.objid
      LEFT JOIN pg_namespace routine_ns ON routine_ns.oid = routine.pronamespace
      CROSS JOIN LATERAL pg_identify_object(
        dependency.classid, dependency.objid, dependency.objsubid
      ) AS identified(type, schema, name, identity)
     WHERE dependency.refclassid = 'pg_extension'::regclass
       AND dependency.deptype = 'e'
     ORDER BY e.extname, dependency.classid::regclass::text,
              identified.schema NULLS FIRST, identified.identity,
              dependency.objsubid
  `,
  triggers: `
    /* recovery:complete-catalog-v2:triggers */
    SELECT n.nspname AS schema, c.relname AS table_name, t.tgname AS name,
           pg_get_triggerdef(t.oid, true) AS definition, t.tgenabled AS enabled,
           t.oid::text AS trigger_oid, t.tgfoid::text AS function_oid,
           t.tgtype::int AS event_bits, t.tgisinternal AS internal,
           CASE WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF'
                WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE'
                ELSE 'AFTER' END AS timing,
           (t.tgtype & 1) <> 0 AS row_level,
           (t.tgtype & 4) <> 0 AS on_insert,
           (t.tgtype & 8) <> 0 AS on_delete,
           (t.tgtype & 16) <> 0 AS on_update,
           (t.tgtype & 32) <> 0 AS on_truncate,
           ARRAY(
             SELECT a.attname
               FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS attr(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = attr.attnum
              ORDER BY attr.ordinality
           ) AS update_of_columns,
           t.tgqual::text AS when_expression_raw,
           encode(t.tgargs, 'hex') AS arguments_hex,
           t.tgoldtable AS old_transition_table,
           t.tgnewtable AS new_transition_table,
           t.tgconstraint <> 0 AS is_constraint,
           COALESCE(con.condeferrable, false) AS deferrable,
           COALESCE(con.condeferred, false) AS initially_deferred,
           NULLIF(t.tgparentid, 0)::text AS parent_trigger_oid,
           p.oid::text AS routine_oid,
           fn_ns.nspname AS routine_schema, p.proname AS routine_name,
           p.prokind AS routine_kind,
           pg_get_function_identity_arguments(p.oid) AS routine_identity_arguments
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace fn_ns ON fn_ns.oid = p.pronamespace
      LEFT JOIN pg_constraint con ON con.oid = t.tgconstraint
     WHERE NOT t.tgisinternal
       AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'drizzle')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY n.nspname, c.relname, t.tgname
  `,
} as const;

export type CatalogInventory = Record<
  keyof typeof inventoryQueries,
  Record<string, unknown>[]
>;

export type CompleteRoutineRow = Record<string, unknown> & {
  routine_oid: string;
  schema: string;
  name: string;
  kind: string;
  identity_arguments: string;
  definition: string | null;
  coverage_gaps: string[];
};

export type CompleteTriggerRow = Record<string, unknown> & {
  schema: string;
  table_name: string;
  name: string;
  function_oid: string;
  routine: CompleteRoutineRow;
};

export type ExtensionMembershipRow = Record<string, unknown> & {
  extension_name: string;
  extension_version: string;
  extension_schema: string;
  object_class: string;
  object_oid: string;
  object_subid: number;
  object_type: string;
  object_schema: string | null;
  object_name: string | null;
  object_identity: string | null;
};

export type CompleteCatalogSectionsV2 = Omit<CatalogInventory, "triggers"> & {
  triggers: CompleteTriggerRow[];
  routines: CompleteRoutineRow[];
  extensionMembership: ExtensionMembershipRow[];
};

export type CompleteCatalogInventoryV2 = {
  formatVersion: 2;
  sections: CompleteCatalogSectionsV2;
};

export async function captureCatalog(query: Query): Promise<CatalogInventory> {
  const inventory: Partial<CatalogInventory> = {};
  for (const [section, sql] of Object.entries(inventoryQueries)) {
    inventory[section as keyof typeof inventoryQueries] = await query(sql);
  }
  const result = inventory as CatalogInventory;
  assertDrizzleInfrastructure(result);
  return result;
}

export async function captureCompleteCatalog(
  query: Query,
): Promise<CompleteCatalogInventoryV2> {
  const legacy = await captureCatalog(query);
  const routines = await query(completeInventoryQueries.routines);
  const extensionMembership = await query(
    completeInventoryQueries.extensionMembership,
  );
  const triggerRows = await query(completeInventoryQueries.triggers);
  const routinesByOid = new Map(
    routines.map((row) => [String(row.routine_oid), row]),
  );
  const triggers = triggerRows.map((row) => {
    const routine = routinesByOid.get(String(row.function_oid));
    if (!routine)
      throw new Error(
        `Complete catalog trigger target is absent from routine inventory: ${String(row.routine_schema)}.${String(row.routine_name)}`,
      );
    if (
      routine.schema !== row.routine_schema ||
      routine.name !== row.routine_name ||
      routine.kind !== row.routine_kind ||
      routine.identity_arguments !== row.routine_identity_arguments
    )
      throw new Error(
        `Complete catalog trigger target identity disagrees with routine inventory: ${String(row.routine_schema)}.${String(row.routine_name)}`,
      );
    return { ...row, routine } as CompleteTriggerRow;
  });
  const result: CompleteCatalogInventoryV2 = {
    formatVersion: 2,
    sections: {
      ...legacy,
      triggers,
      routines: routines as CompleteRoutineRow[],
      extensionMembership: extensionMembership as ExtensionMembershipRow[],
    },
  };
  assertCompleteCatalogV2(result);
  return result;
}

export function assertCompleteCatalogV2(
  value: unknown,
): asserts value is CompleteCatalogInventoryV2 {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as Record<string, unknown>).formatVersion !== 2
  )
    throw new Error("Complete catalog must use formatVersion 2");
  if (
    JSON.stringify(Object.keys(value as Record<string, unknown>).sort()) !==
    JSON.stringify(["formatVersion", "sections"])
  )
    throw new Error("Complete catalog V2 has unknown or missing root fields");
  const sections = (value as Record<string, unknown>).sections;
  if (!sections || typeof sections !== "object" || Array.isArray(sections))
    throw new Error("Complete catalog V2 sections are missing");
  const record = sections as Record<string, unknown>;
  const expected = [
    ...Object.keys(inventoryQueries).filter(
      (section) => section !== "triggers",
    ),
    "triggers",
    "routines",
    "extensionMembership",
  ].sort();
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify(expected))
    throw new Error("Complete catalog V2 has missing or unknown sections");
  for (const section of expected) {
    if (!Array.isArray(record[section]))
      throw new Error(`Complete catalog V2 section ${section} is not an array`);
    if (!(record[section] as unknown[]).every(isCatalogRecord))
      throw new Error(
        `Complete catalog V2 section ${section} has malformed rows`,
      );
  }
  const routines = record.routines as CompleteRoutineRow[];
  const routineByOid = new Map<string, CompleteRoutineRow>();
  const routineIdentities = new Set<string>();
  for (const routine of routines) {
    assertExactCatalogRowKeys(
      routine,
      [
        "routine_oid",
        "schema",
        "name",
        "kind",
        "identity_arguments",
        "arguments_declaration",
        "input_argument_count",
        "default_argument_count",
        "argument_defaults",
        "argument_types",
        "return_type",
        "returns_set",
        "language",
        "definition",
        "source",
        "volatility",
        "strict",
        "security_definer",
        "leakproof",
        "parallel_safety",
        "cost",
        "estimated_rows",
        "owner",
        "acl",
        "configuration",
        "coverage_gaps",
      ],
      "routine",
    );
    const argumentTypes = parseJsonArray(routine.argument_types);
    const returnType = parseJsonRecord(routine.return_type);
    if (
      !isNonemptyString(routine.routine_oid) ||
      !isNonemptyString(routine.schema) ||
      !isNonemptyString(routine.name) ||
      !isNonemptyString(routine.kind) ||
      typeof routine.identity_arguments !== "string" ||
      typeof routine.arguments_declaration !== "string" ||
      !Number.isInteger(routine.input_argument_count) ||
      !Number.isInteger(routine.default_argument_count) ||
      (routine.argument_defaults !== null &&
        typeof routine.argument_defaults !== "string") ||
      !argumentTypes ||
      !argumentTypes.every(isCompleteRoutineArgument) ||
      !returnType ||
      !hasExactObjectKeys(returnType, ["schema", "name", "formatted"]) ||
      !isNonemptyString(returnType.schema) ||
      !isNonemptyString(returnType.name) ||
      !isNonemptyString(returnType.formatted) ||
      typeof routine.returns_set !== "boolean" ||
      !isNonemptyString(routine.language) ||
      (routine.definition !== null && typeof routine.definition !== "string") ||
      (routine.source !== null && typeof routine.source !== "string") ||
      !isNonemptyString(routine.volatility) ||
      typeof routine.strict !== "boolean" ||
      typeof routine.security_definer !== "boolean" ||
      typeof routine.leakproof !== "boolean" ||
      !isNonemptyString(routine.parallel_safety) ||
      typeof routine.cost !== "number" ||
      typeof routine.estimated_rows !== "number" ||
      !isNonemptyString(routine.owner) ||
      (routine.acl !== null && !Array.isArray(routine.acl)) ||
      (routine.configuration !== null &&
        !Array.isArray(routine.configuration)) ||
      !Array.isArray(routine.coverage_gaps) ||
      !routine.coverage_gaps.every((gap) => typeof gap === "string")
    )
      throw new Error("Complete catalog V2 routine row is malformed");
    const identity = JSON.stringify([
      routine.schema,
      routine.name,
      argumentTypes?.map((argument) => [
        argument.schema,
        argument.name,
        argument.mode,
      ]),
      routine.kind,
    ]);
    if (routineIdentities.has(identity))
      throw new Error(
        `Complete catalog V2 has duplicate routine identity ${identity}`,
      );
    routineIdentities.add(identity);
    if (routineByOid.has(routine.routine_oid))
      throw new Error(
        `Complete catalog V2 has duplicate routine OID ${routine.routine_oid}`,
      );
    routineByOid.set(routine.routine_oid, routine);
    if (routine.kind !== "a" && routine.definition === null)
      throw new Error(
        `Complete catalog V2 routine definition is missing for ${identity}`,
      );
    if (routine.kind === "a" && !routine.coverage_gaps.length)
      throw new Error(
        `Complete catalog V2 aggregate routine lacks an explicit coverage gap: ${identity}`,
      );
  }
  for (const trigger of record.triggers as CompleteTriggerRow[]) {
    assertExactCatalogRowKeys(
      trigger,
      [
        "schema",
        "table_name",
        "name",
        "definition",
        "enabled",
        "trigger_oid",
        "function_oid",
        "event_bits",
        "internal",
        "timing",
        "row_level",
        "on_insert",
        "on_delete",
        "on_update",
        "on_truncate",
        "update_of_columns",
        "when_expression_raw",
        "arguments_hex",
        "old_transition_table",
        "new_transition_table",
        "is_constraint",
        "deferrable",
        "initially_deferred",
        "parent_trigger_oid",
        "routine_oid",
        "routine_schema",
        "routine_name",
        "routine_kind",
        "routine_identity_arguments",
        "routine",
      ],
      "trigger",
    );
    if (
      !isNonemptyString(trigger.schema) ||
      !isNonemptyString(trigger.table_name) ||
      !isNonemptyString(trigger.name) ||
      !isNonemptyString(trigger.function_oid) ||
      typeof trigger.definition !== "string" ||
      !["O", "D", "R", "A"].includes(String(trigger.enabled)) ||
      !isNonemptyString(trigger.trigger_oid) ||
      !Number.isInteger(trigger.event_bits) ||
      typeof trigger.internal !== "boolean" ||
      !isNonemptyString(trigger.timing) ||
      typeof trigger.row_level !== "boolean" ||
      typeof trigger.on_insert !== "boolean" ||
      typeof trigger.on_delete !== "boolean" ||
      typeof trigger.on_update !== "boolean" ||
      typeof trigger.on_truncate !== "boolean" ||
      !Array.isArray(trigger.update_of_columns) ||
      !trigger.update_of_columns.every(
        (column) => typeof column === "string",
      ) ||
      (trigger.when_expression_raw !== null &&
        typeof trigger.when_expression_raw !== "string") ||
      typeof trigger.arguments_hex !== "string" ||
      (trigger.old_transition_table !== null &&
        typeof trigger.old_transition_table !== "string") ||
      (trigger.new_transition_table !== null &&
        typeof trigger.new_transition_table !== "string") ||
      typeof trigger.is_constraint !== "boolean" ||
      typeof trigger.deferrable !== "boolean" ||
      typeof trigger.initially_deferred !== "boolean" ||
      (trigger.parent_trigger_oid !== null &&
        typeof trigger.parent_trigger_oid !== "string") ||
      trigger.routine_oid !== trigger.function_oid ||
      trigger.routine_schema !== trigger.routine?.schema ||
      trigger.routine_name !== trigger.routine?.name ||
      trigger.routine_kind !== trigger.routine?.kind ||
      trigger.routine_identity_arguments !== trigger.routine?.identity_arguments
    )
      throw new Error("Complete catalog V2 trigger identity is malformed");
    const eventBits = trigger.event_bits as number;
    const expectedTiming =
      (eventBits & 64) !== 0
        ? "INSTEAD OF"
        : (eventBits & 2) !== 0
          ? "BEFORE"
          : "AFTER";
    if (
      trigger.timing !== expectedTiming ||
      trigger.row_level !== ((eventBits & 1) !== 0) ||
      trigger.on_insert !== ((eventBits & 4) !== 0) ||
      trigger.on_delete !== ((eventBits & 8) !== 0) ||
      trigger.on_update !== ((eventBits & 16) !== 0) ||
      trigger.on_truncate !== ((eventBits & 32) !== 0)
    )
      throw new Error(
        `Complete catalog V2 trigger event fields disagree with tgtype: ${trigger.schema}.${trigger.table_name}.${trigger.name}`,
      );
    const routine = routineByOid.get(trigger.function_oid);
    if (
      !routine ||
      stableCatalogValue(trigger.routine) !== stableCatalogValue(routine)
    )
      throw new Error(
        `Complete catalog V2 trigger target is not joined to its routine row: ${trigger.schema}.${trigger.table_name}.${trigger.name}`,
      );
  }
  const triggerIdentities = new Set<string>();
  const triggerOids = new Set<string>();
  for (const trigger of record.triggers as CompleteTriggerRow[]) {
    const triggerOid = trigger.trigger_oid as string;
    const identity = JSON.stringify([
      trigger.schema,
      trigger.table_name,
      trigger.name,
    ]);
    if (triggerIdentities.has(identity))
      throw new Error(
        `Complete catalog V2 has duplicate trigger identity ${identity}`,
      );
    if (triggerOids.has(triggerOid))
      throw new Error(
        `Complete catalog V2 has duplicate trigger OID ${triggerOid}`,
      );
    triggerIdentities.add(identity);
    triggerOids.add(triggerOid);
  }
  const memberships = record.extensionMembership as ExtensionMembershipRow[];
  const membershipIdentities = new Set<string>();
  const membershipHandles = new Set<string>();
  const extensionRows = record.extensions as Record<string, unknown>[];
  const extensionIdentityByName = new Map<
    string,
    { version: string; schema: string }
  >();
  for (const extension of extensionRows) {
    assertExactCatalogRowKeys(
      extension,
      ["name", "version", "schema"],
      "extension",
    );
    if (
      !isNonemptyString(extension.name) ||
      !isNonemptyString(extension.version) ||
      !isNonemptyString(extension.schema)
    )
      throw new Error("Complete catalog V2 extension identity is malformed");
    if (extensionIdentityByName.has(extension.name))
      throw new Error(
        `Complete catalog V2 has duplicate extension identity: ${extension.name}`,
      );
    extensionIdentityByName.set(extension.name, {
      version: extension.version,
      schema: extension.schema,
    });
  }
  for (const member of memberships) {
    assertExactCatalogRowKeys(
      member,
      [
        "extension_name",
        "extension_version",
        "extension_schema",
        "object_class",
        "object_oid",
        "object_subid",
        "object_type",
        "object_schema",
        "object_name",
        "object_identity",
      ],
      "extension membership",
    );
    if (
      !isNonemptyString(member.extension_name) ||
      !isNonemptyString(member.extension_version) ||
      !isNonemptyString(member.extension_schema) ||
      !isNonemptyString(member.object_class) ||
      !isNonemptyString(member.object_oid) ||
      !Number.isInteger(member.object_subid) ||
      !isNonemptyString(member.object_type) ||
      (member.object_schema !== null &&
        typeof member.object_schema !== "string") ||
      (member.object_name !== null && typeof member.object_name !== "string") ||
      typeof member.object_identity !== "string" ||
      member.object_identity.length === 0
    )
      throw new Error(
        "Complete catalog V2 extension member identity is unresolved",
      );
    if (
      member.object_class === "pg_proc" &&
      (!isNonemptyString(member.object_schema) ||
        !isNonemptyString(member.object_name))
    )
      throw new Error(
        "Complete catalog V2 routine member is not schema-qualified",
      );
    const extensionIdentity = extensionIdentityByName.get(
      member.extension_name,
    );
    if (
      !extensionIdentity ||
      extensionIdentity.version !== member.extension_version ||
      extensionIdentity.schema !== member.extension_schema
    )
      throw new Error(
        `Complete catalog V2 extension identity is missing or ambiguous: ${member.extension_name}`,
      );
    if (member.object_class === "pg_proc") {
      const routine = routineByOid.get(member.object_oid);
      if (
        member.object_subid !== 0 ||
        !routine ||
        routine.schema !== member.object_schema ||
        routine.name !== member.object_name
      )
        throw new Error(
          `Complete catalog V2 extension routine member does not resolve to its captured pg_proc row: ${member.object_identity}`,
        );
    }
    const handle = JSON.stringify([
      member.object_class,
      member.object_oid,
      member.object_subid,
    ]);
    if (membershipHandles.has(handle))
      throw new Error(
        `Complete catalog V2 has duplicate or contradictory extension member handle ${handle}`,
      );
    membershipHandles.add(handle);
    const identity = JSON.stringify([
      member.extension_name,
      member.object_class,
      member.object_identity,
      member.object_subid,
    ]);
    if (membershipIdentities.has(identity))
      throw new Error(
        `Complete catalog V2 has duplicate extension member ${identity}`,
      );
    membershipIdentities.add(identity);
  }
}

function assertExactCatalogRowKeys(
  row: Record<string, unknown>,
  expected: string[],
  label: string,
): void {
  if (
    JSON.stringify(Object.keys(row).sort()) !==
    JSON.stringify([...expected].sort())
  )
    throw new Error(
      `Complete catalog V2 ${label} row has missing or unknown fields`,
    );
}

function hasExactObjectKeys(
  record: Record<string, unknown>,
  expected: string[],
): boolean {
  return (
    JSON.stringify(Object.keys(record).sort()) ===
    JSON.stringify([...expected].sort())
  );
}

function isCompleteRoutineArgument(
  value: unknown,
): value is Record<string, unknown> {
  return (
    isCatalogRecord(value) &&
    hasExactObjectKeys(value, [
      "position",
      "schema",
      "name",
      "formatted",
      "mode",
      "argument_name",
    ]) &&
    Number.isInteger(value.position) &&
    isNonemptyString(value.schema) &&
    isNonemptyString(value.name) &&
    isNonemptyString(value.formatted) &&
    isNonemptyString(value.mode) &&
    (value.argument_name === null || typeof value.argument_name === "string")
  );
}

function parseJsonArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  if (isCatalogRecord(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isCatalogRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function stableCatalogValue(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value))
    return `[${value.map(stableCatalogValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableCatalogValue(record[key])}`)
    .join(",")}}`;
}

function isCatalogRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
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
