import { createHash } from "node:crypto";

export type ReadQuery = (
  text: string,
  values?: readonly unknown[],
) => PromiseLike<unknown[]> & { cancel?: () => void | Promise<void> };
export type Deadline = {
  expiresAt: number;
  now?: () => number;
  assertWindow?: () => void;
};

const readOnly = (sql: string) => {
  if (!/^\s*SELECT\b/i.test(sql) || /;\s*\S/.test(sql)) {
    throw new Error(
      "catalog collector contains a non-read-only or multi-command query",
    );
  }
  return sql;
};

/** Fixed, read-only inventory. Empty categories are returned explicitly. */
export const CATALOG_QUERIES = Object.freeze({
  schemas: readOnly(`
    SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner
      FROM pg_namespace n
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY n.nspname`),
  relations_and_columns: readOnly(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           pg_get_userbyid(c.relowner) AS owner,
           c.relpersistence AS persistence, c.relrowsecurity AS row_security,
           c.relforcerowsecurity AS force_row_security, a.attnum AS ordinal,
           a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_expr,
           a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
           coll.collname AS collation
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      LEFT JOIN pg_collation coll ON coll.oid = a.attcollation AND a.attcollation <> 0
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND c.relkind IN ('r','p','v','m','S','f')
     ORDER BY n.nspname, c.relname, a.attnum`),
  constraints: readOnly(`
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
      FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_class target ON target.oid = con.confrelid
      LEFT JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY n.nspname, c.relname, con.conname`),
  indexes: readOnly(`
    SELECT n.nspname AS schema, t.relname AS table_name, i.relname AS name,
           pg_get_indexdef(i.oid) AS definition, am.amname AS method,
           x.indisunique AS is_unique, x.indisprimary AS is_primary,
           x.indisvalid AS is_valid, x.indisready AS is_ready,
           x.indnkeyatts AS key_attribute_count, x.indnatts AS attribute_count,
           pg_get_expr(x.indpred, x.indrelid) AS predicate,
           pg_get_expr(x.indexprs, x.indrelid) AS expressions
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_am am ON am.oid = i.relam
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, t.relname, i.relname`),
  types_and_enums: readOnly(`
    SELECT n.nspname AS schema, t.typname AS name, t.typtype AS kind,
           pg_get_userbyid(t.typowner) AS owner,
           format_type(t.typbasetype, t.typtypmod) AS base_type, t.typnotnull AS not_null,
           t.typdefault AS default_expr,
           (SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder)
              FROM pg_enum e WHERE e.enumtypid = t.oid) AS enum_values
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND t.typtype IN ('d','e','r','m')
     ORDER BY n.nspname, t.typname`),
  custom_collations: readOnly(`
    SELECT n.nspname AS schema, c.collname AS name,
           pg_get_userbyid(c.collowner) AS owner, c.collprovider AS provider,
           c.collisdeterministic AS deterministic, c.collcollate AS collate,
           c.collctype AS ctype, c.collversion AS version
      FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, c.collname`),
  domain_constraints: readOnly(`
    SELECT n.nspname AS schema, t.typname AS domain_name, c.conname AS name,
           pg_get_constraintdef(c.oid, true) AS definition, c.convalidated AS validated
      FROM pg_constraint c JOIN pg_type t ON t.oid = c.contypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE c.contypid <> 0 ORDER BY n.nspname, t.typname, c.conname`),
  type_privileges: readOnly(`
    SELECT object_schema AS schema, object_name AS name,
           grantee, privilege_type, is_grantable
      FROM information_schema.usage_privileges
     WHERE object_type = 'TYPE'
       AND object_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY object_schema, object_name, grantee, privilege_type`),
  domain_privileges: readOnly(`
    SELECT object_schema AS schema, object_name AS name, grantee,
           privilege_type, is_grantable
      FROM information_schema.usage_privileges
     WHERE object_type = 'DOMAIN'
       AND object_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY object_schema, object_name, grantee, privilege_type`),
  sequences: readOnly(`
    SELECT sequence_ns.nspname AS schema, sequence.relname AS name,
           pg_get_userbyid(sequence.relowner) AS owner,
           owner_ns.nspname || '.' || owner.relname AS owned_table,
           owner_column.attname AS owned_column, dep.deptype AS dependency_kind
      FROM pg_class sequence JOIN pg_namespace sequence_ns ON sequence_ns.oid = sequence.relnamespace
      LEFT JOIN pg_depend dep ON dep.objid = sequence.oid AND dep.classid = 'pg_class'::regclass
        AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a','i')
      LEFT JOIN pg_class owner ON owner.oid = dep.refobjid
      LEFT JOIN pg_namespace owner_ns ON owner_ns.oid = owner.relnamespace
      LEFT JOIN pg_attribute owner_column ON owner_column.attrelid = owner.oid AND owner_column.attnum = dep.refobjsubid
     WHERE sequence.relkind = 'S' AND sequence_ns.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY sequence_ns.nspname, sequence.relname`),
  sequence_properties: readOnly(`
    SELECT n.nspname AS schema, c.relname AS name, s.seqstart AS start_value,
           s.seqincrement AS increment_by, s.seqmin AS minimum_value,
           s.seqmax AS maximum_value, s.seqcache AS cache_size, s.seqcycle AS cycles
      FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, c.relname`),
  views: readOnly(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           pg_get_viewdef(c.oid, true) AS definition, c.reloptions AS options
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v','m') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, c.relname`),
  routines: readOnly(`
    SELECT n.nspname AS schema, p.proname AS name, p.prokind AS kind,
           pg_get_function_identity_arguments(p.oid) AS arguments,
           pg_get_function_result(p.oid) AS result_type, l.lanname AS language,
           p.prosecdef AS security_definer, p.proconfig AS settings,
           pg_get_userbyid(p.proowner) AS owner, pg_get_functiondef(p.oid) AS definition
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, p.proname, arguments`),
  triggers: readOnly(`
    SELECT n.nspname AS schema, c.relname AS table_name, t.tgname AS name,
           t.tgenabled AS enabled, t.tgisinternal AS internal,
           pg_get_triggerdef(t.oid, true) AS definition,
           fn_ns.nspname || '.' || fn.proname AS function_name,
           pg_get_functiondef(fn.oid) AS function_definition
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc fn ON fn.oid = t.tgfoid JOIN pg_namespace fn_ns ON fn_ns.oid = fn.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY n.nspname, c.relname, t.tgname`),
  policies: readOnly(`
    SELECT schemaname AS schema, tablename AS table_name, policyname AS name,
           permissive, roles, cmd, qual AS using_expression, with_check
      FROM pg_policies ORDER BY schemaname, tablename, policyname`),
  privileges: readOnly(`
    SELECT table_schema AS schema, table_name, grantee, privilege_type, is_grantable
      FROM information_schema.table_privileges
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY table_schema, table_name, grantee, privilege_type`),
  object_acl: readOnly(`
    SELECT 'database'::text AS object_kind, d.datname::text AS schema, d.datname::text AS name, d.datacl::text AS acl
      FROM pg_database d WHERE d.datname = current_database()
    UNION ALL
    SELECT 'schema'::text, n.nspname::text, n.nspname::text, n.nspacl::text
      FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    UNION ALL
    SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'relation' END::text,
           n.nspname::text, c.relname::text, c.relacl::text
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    UNION ALL
    SELECT 'routine'::text, n.nspname::text, (p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')')::text, p.proacl::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY 1, 2, 3`),
  column_privileges: readOnly(`
    SELECT table_schema AS schema, table_name, column_name, grantee, privilege_type, is_grantable
      FROM information_schema.column_privileges
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY table_schema, table_name, column_name, grantee, privilege_type`),
  routine_privileges: readOnly(`
    SELECT routine_schema AS schema, routine_name, specific_name, grantee, privilege_type, is_grantable
      FROM information_schema.routine_privileges
     WHERE routine_schema NOT IN ('pg_catalog', 'information_schema')
     ORDER BY routine_schema, routine_name, specific_name, grantee, privilege_type`),
  object_dependencies: readOnly(`
    SELECT d.classid::regclass::text AS dependent_catalog,
           pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_object,
           d.refclassid::regclass::text AS referenced_catalog,
           pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) AS referenced_object,
           d.deptype AS dependency_kind
      FROM pg_depend d
     WHERE d.classid <> 0 AND d.refclassid <> 0
       AND (pg_describe_object(d.classid, d.objid, d.objsubid) NOT LIKE 'schema pg_%'
         OR pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) NOT LIKE 'schema pg_%')
     ORDER BY dependent_catalog, dependent_object, referenced_catalog, referenced_object, dependency_kind`),
  unsupported_objects: readOnly(`
    SELECT 'foreign_data_wrapper' AS kind, fdwname AS name FROM pg_foreign_data_wrapper
    UNION ALL SELECT 'foreign_server', srvname FROM pg_foreign_server
    UNION ALL SELECT 'foreign_table', n.nspname || '.' || c.relname
      FROM pg_foreign_table f JOIN pg_class c ON c.oid = f.ftrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
    UNION ALL SELECT 'event_trigger', evtname FROM pg_event_trigger
    UNION ALL SELECT 'publication', pubname FROM pg_publication
    UNION ALL SELECT 'subscription', subname FROM pg_subscription
    UNION ALL SELECT 'large_object', oid::text FROM pg_largeobject_metadata
    ORDER BY kind, name`),
  role_attributes: readOnly(`
    SELECT r.rolname AS role, r.oid::text AS oid,
           r.rolsuper AS superuser, r.rolinherit AS inherit,
           r.rolcreaterole AS create_role, r.rolcreatedb AS create_database,
           r.rolcanlogin AS can_login, r.rolreplication AS replication,
           r.rolbypassrls AS bypass_rls
      FROM pg_roles r WHERE r.rolname = current_user`),
  role_memberships: readOnly(`
    SELECT parent.rolname AS role, m.admin_option AS admin_option,
           m.inherit_option AS inherit_option, m.set_option AS set_option
      FROM pg_auth_members m JOIN pg_roles member ON member.oid = m.member
      JOIN pg_roles parent ON parent.oid = m.roleid
     WHERE member.rolname = current_user
     ORDER BY parent.rolname`),
  role_settings: readOnly(`
    SELECT setting FROM (
      WITH current_db AS (SELECT oid FROM pg_database WHERE datname = current_database()),
      settings AS (
        SELECT config.setting,
               CASE WHEN s.setrole = r.oid AND s.setdatabase = current_db.oid THEN 0
                    WHEN s.setrole = r.oid THEN 1
                    WHEN s.setdatabase = current_db.oid THEN 2 ELSE 3 END AS priority
          FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole
          CROSS JOIN LATERAL unnest(s.setconfig) AS config(setting)
          CROSS JOIN current_db
         WHERE (r.rolname = current_user OR s.setrole = 0)
           AND s.setdatabase IN (0, current_db.oid)
      ), effective AS (
        SELECT DISTINCT ON (split_part(setting, '=', 1)) setting
          FROM settings ORDER BY split_part(setting, '=', 1), priority
      )
      SELECT setting FROM effective
    ) role_settings ORDER BY setting`),
  role_privileges: readOnly(`
    SELECT 'database'::text AS object_kind, current_database() AS object_name,
           ARRAY_REMOVE(ARRAY[
             CASE WHEN has_database_privilege(current_user, current_database(), 'CONNECT') THEN 'CONNECT' END,
             CASE WHEN has_database_privilege(current_user, current_database(), 'CREATE') THEN 'CREATE' END,
             CASE WHEN has_database_privilege(current_user, current_database(), 'TEMPORARY') THEN 'TEMPORARY' END
           ], NULL)::text[] AS privileges
    UNION ALL
    SELECT 'schema', n.nspname,
           ARRAY_REMOVE(ARRAY[
             CASE WHEN has_schema_privilege(current_user, n.oid, 'CREATE') THEN 'CREATE' END,
             CASE WHEN has_schema_privilege(current_user, n.oid, 'USAGE') THEN 'USAGE' END
           ], NULL)::text[]
      FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     ORDER BY object_kind, object_name`),
  extensions: readOnly(`
    SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema,
           pg_get_userbyid(e.extowner) AS owner
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname`),
  extension_members: readOnly(`
    SELECT e.extname AS extension, d.classid::regclass::text AS catalog,
           d.objid::text AS object_oid, d.objsubid AS object_subid,
           pg_describe_object(d.classid, d.objid, d.objsubid) AS object_description
      FROM pg_depend d JOIN pg_extension e ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
     WHERE d.deptype = 'e'
     ORDER BY e.extname, catalog, object_description, object_subid, object_oid`),
  extension_member_routines: readOnly(`
    SELECT e.extname AS extension, n.nspname AS schema, p.proname AS name,
           p.prokind AS kind, pg_get_function_identity_arguments(p.oid) AS arguments,
           pg_get_function_result(p.oid) AS result_type, l.lanname AS language,
           p.prosecdef AS security_definer, p.proconfig AS settings,
           p.provolatile AS volatility, p.proisstrict AS strict,
           p.proretset AS returns_set, p.proparallel AS parallel,
           p.proleakproof AS leakproof, p.procost AS cost, p.prorows AS rows,
           pg_get_userbyid(p.proowner) AS owner, pg_get_functiondef(p.oid) AS definition
      FROM pg_depend d JOIN pg_extension e ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
      JOIN pg_proc p ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid
      JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
     WHERE d.deptype = 'e'
     ORDER BY e.extname, n.nspname, p.proname, arguments, p.prokind`),
  extension_member_languages: readOnly(`
    SELECT e.extname AS extension, l.lanname AS name, l.lanpltrusted AS trusted,
           l.lanplcallfoid::regprocedure::text AS handler,
           l.laninline::regprocedure::text AS inline_handler,
           l.lanvalidator::regprocedure::text AS validator
      FROM pg_depend d JOIN pg_extension e ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
      JOIN pg_language l ON d.classid = 'pg_language'::regclass AND d.objid = l.oid
     WHERE d.deptype = 'e'
     ORDER BY e.extname, l.lanname`),
  application_triggers_and_routines: readOnly(`
    SELECT count(*)::integer AS trigger_count FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog', 'information_schema')`),
  application_tables: readOnly(`
    SELECT count(*)::integer AS table_count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'`),
  estimated_nonempty_application_tables: readOnly(`
    SELECT n.nspname AS schema, c.relname AS table_name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND c.reltuples > 0
     ORDER BY n.nspname, c.relname`),
});

export const CATALOG_CATEGORIES = Object.freeze(Object.keys(CATALOG_QUERIES));

// These are the only classes with fixed semantic projections below. Other
// extension member classes stop the run until their collector is reviewed.
const EXTENSION_MEMBER_CATALOGS = new Set(["pg_proc", "pg_language"]);

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function extensionMembersReceiptSha256(
  capture: Record<string, unknown[]>,
  extensionName: string,
): string {
  const rows = (capture.extension_members ?? [])
    .filter((row) => (row as { extension?: unknown }).extension === extensionName)
    .map((row) => row as Record<string, unknown>)
    .sort((a, b) =>
      compareText(String(a.catalog), String(b.catalog)) ||
      compareText(String(a.object_description), String(b.object_description)) ||
      Number(a.object_subid) - Number(b.object_subid) ||
      compareText(String(a.object_oid), String(b.object_oid)),
    );
  if (rows.some((row) => typeof row.catalog !== "string" || !EXTENSION_MEMBER_CATALOGS.has(row.catalog)))
    throw new Error(`extension ${extensionName} has an unhandled member catalog`);
  return createHash("sha256").update(stableJson(rows), "utf8").digest("hex");
}

export function extensionDefinitionManifestSha256(
  capture: Record<string, unknown[]>,
  extension: Record<string, unknown>,
  extensionFiles: Record<string, unknown>,
): string {
  const name = String(extension.name);
  const members = (capture.extension_members ?? [])
    .filter((row) => (row as { extension?: unknown }).extension === name)
    .map((row) => row as Record<string, unknown>)
    .map(({ catalog, object_subid, object_description }) => ({ catalog, object_subid, object_description }))
    .sort((a, b) => compareText(String(a.catalog), String(b.catalog)) ||
      compareText(String(a.object_description), String(b.object_description)) || Number(a.object_subid) - Number(b.object_subid));
  if (members.some((row) => typeof row.catalog !== "string" || !EXTENSION_MEMBER_CATALOGS.has(row.catalog)))
    throw new Error(`extension ${name} has an unhandled member catalog`);
  const routines = (capture.extension_member_routines ?? [])
    .filter((row) => (row as { extension?: unknown }).extension === name)
    .map((row) => row as Record<string, unknown>)
    .map(({ extension: _extension, ...row }) => row)
    .sort((a, b) => compareText(String(a.schema), String(b.schema)) || compareText(String(a.name), String(b.name)) || compareText(String(a.arguments), String(b.arguments)) || compareText(String(a.kind), String(b.kind)));
  const languages = (capture.extension_member_languages ?? [])
    .filter((row) => (row as { extension?: unknown }).extension === name)
    .map((row) => row as Record<string, unknown>)
    .map(({ extension: _extension, ...row }) => row)
    .sort((a, b) => compareText(String(a.name), String(b.name)));
  const files = {
    control: extensionFiles.control,
    scripts: extensionFiles.scripts,
    libraries: extensionFiles.libraries,
  };
  const manifest = {
    extension: { name: extension.name, version: extension.version, schema: extension.schema, owner: extension.owner },
    members, routines, languages, extensionFiles: files,
  };
  return createHash("sha256").update(stableJson(manifest), "utf8").digest("hex");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, jsonSafe(child)]),
    );
  }
  return value;
}

export async function captureCatalog(
  query: ReadQuery,
  deadline: Deadline,
  bounded: (
    operation: PromiseLike<unknown[]> & { cancel?: () => void | Promise<void> },
    maxMs: number,
    label: string,
  ) => Promise<unknown[]>,
): Promise<Record<string, unknown[]>> {
  const capture: Record<string, unknown[]> = {};
  for (const [category, sql] of Object.entries(CATALOG_QUERIES)) {
    deadline.assertWindow?.();
    const remaining = deadline.expiresAt - (deadline.now?.() ?? Date.now());
    if (remaining <= 0)
      throw new Error(`catalog deadline exhausted before ${category}`);
    const rows = await bounded(
      query(sql),
      Math.min(30_000, remaining),
      `catalog:${category}`,
    );
    capture[category] = jsonSafe(rows) as unknown[];
    deadline.assertWindow?.();
  }
  return capture;
}

export function validateFreshBaseline(
  capture: Record<string, unknown[]>,
  expectedPlpgsql?: { version: string; owner: string; schema: string },
) {
  const schemas = capture.schemas ?? [];
  const unexpectedSchemas = schemas.filter((entry) => {
    const name = (entry as { name?: unknown }).name;
    return name !== "public";
  });
  const tables = capture.application_tables?.[0] as
    | { table_count?: number }
    | undefined;
  const applicationTableCount = tables?.table_count;
  if (typeof applicationTableCount !== "number" || !Number.isSafeInteger(applicationTableCount) || applicationTableCount < 0)
    throw new Error("application table count is missing or invalid in the catalog capture");
  const extensions = capture.extensions ?? [];
  const unexpectedExtensions = extensions.filter((entry) => {
    const name = (entry as { name?: unknown }).name;
    const version = (entry as { version?: unknown }).version;
    const owner = (entry as { owner?: unknown }).owner;
    const schema = (entry as { schema?: unknown }).schema;
    return (
      name !== "plpgsql" ||
      version !== (expectedPlpgsql?.version ?? "1.0") ||
      (expectedPlpgsql !== undefined && owner !== expectedPlpgsql.owner) ||
      (expectedPlpgsql !== undefined && schema !== expectedPlpgsql.schema)
    );
  });
  const emptyBaselineCategories = [
    "relations_and_columns",
    "constraints",
    "indexes",
    "types_and_enums",
    "custom_collations",
    "domain_constraints",
    "type_privileges",
    "domain_privileges",
    "sequences",
    "sequence_properties",
    "views",
    "routines",
    "triggers",
    "policies",
    "privileges",
    "column_privileges",
    "routine_privileges",
  ];
  const nonEmptyCategories = emptyBaselineCategories.filter(
    (category) => (capture[category]?.length ?? 0) !== 0,
  );
  if (
    unexpectedSchemas.length ||
    (tables?.table_count ?? -1) !== 0 ||
    extensions.length !== 1 ||
    unexpectedExtensions.length !== 0 ||
    nonEmptyCategories.length !== 0 ||
    (capture.unsupported_objects?.length ?? 0) !== 0
  ) {
    throw new Error(
      "fresh target baseline differs from the reviewed public-only/plpgsql-only profile",
    );
  }
  const nonEmptyInfrastructure = capture.relations_and_columns ?? [];
  if (nonEmptyInfrastructure.length)
    throw new Error(
      "unexpected application relation exists in the fresh baseline",
    );
  if (
    (capture.routines?.length ?? 0) ||
    (capture.triggers?.length ?? 0) ||
    (capture.views?.length ?? 0) ||
    (capture.sequences?.length ?? 0)
  ) {
    throw new Error(
      "unexpected application routine, trigger, view, or sequence exists in the fresh baseline",
    );
  }
  return { schemas, extensions, applicationTableCount };
}

export function validateLiveRoleReview(
  capture: Record<string, unknown[]>,
  expected: Record<string, unknown>,
): void {
  const attrs = expected.attributes as Record<string, unknown>;
  const actualRows = capture.role_attributes ?? [];
  if (actualRows.length !== 1)
    throw new Error("live role query did not return exactly the current login role");
  const actual = actualRows[0] as Record<string, unknown>;
  const role = String(expected.role);
  const pairs: Array<[string, string]> = [
    ["superuser", "superuser"], ["inherit", "inherit"], ["createRole", "create_role"],
    ["createDatabase", "create_database"], ["canLogin", "can_login"],
    ["replication", "replication"], ["bypassRls", "bypass_rls"],
  ];
  if (actual.role !== role || String(actual.oid) !== String(expected.oid) || pairs.some(([expectedKey, actualKey]) => attrs[expectedKey] !== actual[actualKey]))
    throw new Error("live role attributes differ from the Root-reviewed least-privilege profile");
  const memberships = (capture.role_memberships ?? []) as Array<Record<string, unknown>>;
  const expectedMemberships = (expected.memberships ?? []) as Array<Record<string, unknown>>;
  if (stableJson(memberships) !== stableJson(expectedMemberships))
    throw new Error("live role memberships differ from the Root-reviewed profile");
  const settings = (capture.role_settings ?? []).map((row) => String((row as { setting?: unknown }).setting));
  if (stableJson(settings) !== stableJson(expected.settings))
    throw new Error("live role/database settings differ from the Root-reviewed profile");
  const actualPrivileges = (capture.role_privileges ?? []) as Array<Record<string, unknown>>;
  const database = actualPrivileges.find((row) => row.object_kind === "database");
  const expectedDatabase = expected.databasePrivileges as string[];
  if (!database || stableJson(database.privileges) !== stableJson(expectedDatabase))
    throw new Error("live database privileges differ from the Root-reviewed profile");
  const actualSchemas = actualPrivileges
    .filter((row) => row.object_kind === "schema")
    .map((row) => ({ schema: row.object_name, privileges: row.privileges }))
    .sort((a, b) => compareText(String(a.schema), String(b.schema)));
  const expectedSchemas = expected.schemaPrivileges as Array<Record<string, unknown>>;
  if (stableJson(actualSchemas) !== stableJson(expectedSchemas))
    throw new Error("live schema privileges differ from the Root-reviewed profile");
}
