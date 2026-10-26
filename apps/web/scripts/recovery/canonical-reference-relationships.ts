import type { SupplementalCatalogInventory } from "./canonical-catalog-binding";
import type { LedgerQuery } from "./canonical-ledger-reader";
import { stableJson } from "./canonical-protocol";
import type { CompleteCatalogInventoryV2 } from "./catalog";
import { sha256 } from "./manifest";

export const CANONICAL_REFERENCE_RELATIONSHIP_VERSION = 1 as const;

export const CANONICAL_REFERENCE_RELATIONSHIP_SQL = Object.freeze({
  triggers: `
    /* recovery:canonical-reference-relationships:triggers */
    SELECT t.oid::text AS trigger_oid,
           n.nspname AS schema, c.oid::text AS relation_oid,
           c.relname AS table_name, c.relkind AS relation_kind,
           t.tgname AS name, t.tgisinternal AS internal,
           t.tgenabled AS enabled, t.tgtype::int AS event_bits,
           ARRAY(SELECT a.attname::text
                   FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS x(attnum, ordinality)
                   JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = x.attnum
                  ORDER BY x.ordinality) AS update_of_columns,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'position', x.ordinality::int,
               'attnum', x.attnum::int,
               'name', a.attname::text
             ) ORDER BY x.ordinality)
               FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS x(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = x.attnum
           ), '[]'::jsonb) AS update_of_column_handles,
           t.tgqual::text AS when_expression_raw,
           pg_get_triggerdef(t.oid, true) AS definition,
           encode(t.tgargs, 'hex') AS arguments_hex,
           t.tgnargs::int AS argument_count,
           t.tgoldtable AS old_transition_table,
           t.tgnewtable AS new_transition_table,
           t.tgdeferrable AS deferrable,
           t.tginitdeferred AS initially_deferred,
           NULLIF(t.tgparentid, 0)::text AS parent_trigger_oid,
           NULLIF(t.tgconstraint, 0)::text AS constraint_oid,
           con.conname AS constraint_name,
           con.contype AS constraint_type,
           NULLIF(t.tgconstrrelid, 0)::text AS related_relation_oid,
           related_ns.nspname AS related_schema,
           related.relname AS related_table,
           p.oid::text AS function_oid,
           fn_ns.nspname AS function_schema,
           p.proname AS function_name,
           p.prokind AS function_kind,
           pg_get_function_identity_arguments(p.oid) AS function_identity_arguments,
           lang.lanname AS function_language
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace fn_ns ON fn_ns.oid = p.pronamespace
      JOIN pg_language lang ON lang.oid = p.prolang
      LEFT JOIN pg_constraint con ON con.oid = NULLIF(t.tgconstraint, 0)
      LEFT JOIN pg_class related ON related.oid = NULLIF(t.tgconstrrelid, 0)
      LEFT JOIN pg_namespace related_ns ON related_ns.oid = related.relnamespace
     WHERE t.tgisinternal
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY t.oid
  `,
  foreignKeys: `
    /* recovery:canonical-reference-relationships:foreign-keys */
    SELECT con.oid::text AS constraint_oid, con.conname AS constraint_name,
           con.contype AS constraint_type,
           pg_get_constraintdef(con.oid, true) AS definition,
           child.oid::text AS child_relation_oid,
           child_ns.nspname AS child_schema, child.relname AS child_table,
           child.relkind AS child_relation_kind,
           parent.oid::text AS parent_relation_oid,
           parent_ns.nspname AS parent_schema, parent.relname AS parent_table,
           parent.relkind AS parent_relation_kind,
           NULLIF(con.conparentid, 0)::text AS parent_constraint_oid,
           con.conislocal AS is_local,
           con.coninhcount AS inheritance_count,
           con.condeferrable AS deferrable,
           con.condeferred AS initially_deferred,
           con.convalidated AS validated,
           con.connoinherit AS no_inherit,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'position', key.ordinality::int,
               'attnum', key.attnum::int,
               'name', attribute.attname::text
             ) ORDER BY key.ordinality)
               FROM unnest(con.conkey) WITH ORDINALITY AS key(attnum, ordinality)
               JOIN pg_attribute attribute
                 ON attribute.attrelid = con.conrelid AND attribute.attnum = key.attnum
           ), '[]'::jsonb) AS key_columns,
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'position', key.ordinality::int,
               'attnum', key.attnum::int,
               'name', attribute.attname::text
             ) ORDER BY key.ordinality)
               FROM unnest(con.confkey) WITH ORDINALITY AS key(attnum, ordinality)
               JOIN pg_attribute attribute
                 ON attribute.attrelid = con.confrelid AND attribute.attnum = key.attnum
           ), '[]'::jsonb) AS referenced_key_columns,
           con.confmatchtype AS match_type,
           con.confupdtype AS update_action,
           con.confdeltype AS delete_action,
           NULLIF(con.conindid, 0)::text AS supporting_index_oid,
           index_ns.nspname AS supporting_index_schema,
           supporting_index.relname AS supporting_index_name
      FROM pg_constraint con
      JOIN pg_class child ON child.oid = con.conrelid
      JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
      JOIN pg_class parent ON parent.oid = con.confrelid
      JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
      LEFT JOIN pg_class supporting_index ON supporting_index.oid = NULLIF(con.conindid, 0)
      LEFT JOIN pg_namespace index_ns ON index_ns.oid = supporting_index.relnamespace
     WHERE con.contype = 'f'
       AND (child_ns.nspname NOT IN ('pg_catalog', 'information_schema')
            OR parent_ns.nspname NOT IN ('pg_catalog', 'information_schema'))
       AND child_ns.nspname NOT LIKE 'pg_toast%'
       AND child_ns.nspname NOT LIKE 'pg_temp_%'
       AND parent_ns.nspname NOT LIKE 'pg_toast%'
       AND parent_ns.nspname NOT LIKE 'pg_temp_%'
     ORDER BY con.oid
  `,
  dependencies: `
    /* recovery:canonical-reference-relationships:dependencies */
    WITH relevant_triggers AS (
      SELECT t.oid FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE t.tgisinternal
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%'
    ), relevant_foreign_keys AS (
      SELECT con.oid FROM pg_constraint con
      JOIN pg_class child ON child.oid = con.conrelid
      JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
      JOIN pg_class parent ON parent.oid = con.confrelid
      JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
      WHERE con.contype = 'f'
        AND (child_ns.nspname NOT IN ('pg_catalog', 'information_schema')
             OR parent_ns.nspname NOT IN ('pg_catalog', 'information_schema'))
        AND child_ns.nspname NOT LIKE 'pg_toast%'
        AND child_ns.nspname NOT LIKE 'pg_temp_%'
        AND parent_ns.nspname NOT LIKE 'pg_toast%'
        AND parent_ns.nspname NOT LIKE 'pg_temp_%'
    )
    SELECT d.classid::regclass::text AS object_catalog,
           d.objid::text AS object_oid, d.objsubid AS object_subid,
           d.deptype AS dependency_kind,
           d.refclassid::regclass::text AS referenced_catalog,
           d.refobjid::text AS referenced_oid,
           d.refobjsubid AS referenced_subid
      FROM pg_depend d
     WHERE (d.classid = 'pg_trigger'::regclass AND d.objid IN (SELECT oid FROM relevant_triggers))
        OR (d.classid = 'pg_constraint'::regclass AND d.objid IN (SELECT oid FROM relevant_foreign_keys))
     ORDER BY d.classid, d.objid, d.objsubid, d.refclassid, d.refobjid, d.refobjsubid, d.deptype
  `,
} as const);

export const CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL = Object.freeze({
  triggers: `
    /* recovery:canonical-reference-relationships:audit-triggers */
    SELECT t.oid::text AS trigger_oid, t.tgrelid::text AS relation_oid,
           NULLIF(t.tgconstrrelid, 0)::text AS related_relation_oid,
           NULLIF(t.tgconstraint, 0)::text AS constraint_oid,
           t.tgfoid::text AS function_oid, t.tgtype::int AS event_bits,
           t.tgenabled AS enabled, t.tgisinternal AS internal,
           t.tgdeferrable AS deferrable, t.tginitdeferred AS initially_deferred,
           t.tgnargs::int AS argument_count, encode(t.tgargs, 'hex') AS arguments_hex,
           ARRAY(SELECT x.attnum::int
                   FROM unnest(t.tgattr::smallint[]) WITH ORDINALITY AS x(attnum, ordinality)
                  ORDER BY x.ordinality) AS update_of_attnums
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE t.tgisinternal
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY t.oid
  `,
  foreignKeys: `
    /* recovery:canonical-reference-relationships:audit-foreign-keys */
    SELECT con.oid::text AS constraint_oid, con.conrelid::text AS child_relation_oid,
           con.confrelid::text AS parent_relation_oid,
           NULLIF(con.conparentid, 0)::text AS parent_constraint_oid,
           con.conislocal AS is_local, con.coninhcount AS inheritance_count,
           con.condeferrable AS deferrable, con.condeferred AS initially_deferred,
           con.convalidated AS validated, con.connoinherit AS no_inherit,
           con.confmatchtype AS match_type, con.confupdtype AS update_action,
           con.confdeltype AS delete_action,
           NULLIF(con.conindid, 0)::text AS supporting_index_oid,
           ARRAY(SELECT k.attnum::int FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ordinality) ORDER BY k.ordinality) AS key_attnums,
           ARRAY(SELECT k.attnum::int FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ordinality) ORDER BY k.ordinality) AS referenced_key_attnums
      FROM pg_constraint con
     WHERE con.contype = 'f'
       AND (EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
                     WHERE c.oid=con.conrelid AND n.nspname NOT IN ('pg_catalog','information_schema'))
            OR EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
                        WHERE c.oid=con.confrelid AND n.nspname NOT IN ('pg_catalog','information_schema')))
       AND EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
                    WHERE c.oid=con.conrelid AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%')
       AND EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
                    WHERE c.oid=con.confrelid AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%')
     ORDER BY con.oid
  `,
  dependencies: `
    /* recovery:canonical-reference-relationships:audit-dependencies */
    SELECT d.classid::regclass::text AS object_catalog, d.objid::text AS object_oid,
           d.objsubid AS object_subid, d.deptype AS dependency_kind,
           d.refclassid::regclass::text AS referenced_catalog,
           d.refobjid::text AS referenced_oid, d.refobjsubid AS referenced_subid
      FROM pg_depend d
     WHERE (d.classid = 'pg_trigger'::regclass AND EXISTS (
              SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
              JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE t.oid=d.objid AND t.tgisinternal
                AND n.nspname NOT IN ('pg_catalog','information_schema')
                AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'))
        OR (d.classid = 'pg_constraint'::regclass AND EXISTS (
              SELECT 1 FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
              JOIN pg_namespace n ON n.oid=c.relnamespace
              JOIN pg_class parent ON parent.oid=con.confrelid
              JOIN pg_namespace parent_ns ON parent_ns.oid=parent.relnamespace
              WHERE con.oid=d.objid AND con.contype='f'
                AND (n.nspname NOT IN ('pg_catalog','information_schema')
                     OR parent_ns.nspname NOT IN ('pg_catalog','information_schema'))
                AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
                AND parent_ns.nspname NOT LIKE 'pg_toast%' AND parent_ns.nspname NOT LIKE 'pg_temp_%'))
     ORDER BY d.classid,d.objid,d.objsubid,d.refclassid,d.refobjid,d.refobjsubid,d.deptype
  `,
} as const);

export const CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES = Object.freeze(
  [
    ...Object.entries(CANONICAL_REFERENCE_RELATIONSHIP_SQL),
    ...Object.entries(CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL).map(
      ([name, sql]) => [`audit_${name}`, sql] as const,
    ),
  ].map(([name, sql]) => ({ name, sha256: sha256(sql) })),
);

export type RelationshipColumn = {
  position: number;
  attnum: number;
  name: string;
};

export type CanonicalReferenceRelationshipInventory = {
  protocol: 1;
  formatVersion: typeof CANONICAL_REFERENCE_RELATIONSHIP_VERSION;
  queryHashes: Array<{ name: string; sha256: string }>;
  triggers: Array<Record<string, unknown>>;
  foreignKeys: Array<Record<string, unknown>>;
  dependencies: Array<Record<string, unknown>>;
};

function fail(message: string): never {
  throw new Error(`Canonical reference relationship HOLD: ${message}`);
}

function exactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} is not an object`);
  if (
    stableJson(Object.keys(value).sort()) !== stableJson([...expected].sort())
  )
    fail(`${label} has unknown or missing fields`);
}

function rows(value: unknown, label: string): Array<Record<string, unknown>> {
  if (
    !Array.isArray(value) ||
    !value.every(
      (row) => row !== null && typeof row === "object" && !Array.isArray(row),
    )
  )
    fail(`${label} query did not return row objects`);
  return value as Array<Record<string, unknown>>;
}

function nonempty(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0)
    fail(`${label} must be a nonempty string`);
}

function oid(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value))
    fail(`${label} must be a positive raw OID string`);
}

function nullableOid(value: unknown, label: string): void {
  if (value !== null) oid(value, label);
}

function nullableString(value: unknown, label: string): void {
  if (value !== null && typeof value !== "string")
    fail(`${label} must be a string or null`);
}

function integer(value: unknown, label: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || (value as number) < minimum)
    fail(`${label} must be an integer >= ${minimum}`);
}

function bool(value: unknown, label: string): void {
  if (typeof value !== "boolean") fail(`${label} must be boolean`);
}

function columnHandles(value: unknown, label: string): RelationshipColumn[] {
  if (!Array.isArray(value)) fail(`${label} must be an ordered array`);
  const result: RelationshipColumn[] = [];
  for (const [index, column] of value.entries()) {
    exactKeys(column, ["position", "attnum", "name"], `${label}[${index}]`);
    integer(column.position, `${label}[${index}].position`, 1);
    integer(column.attnum, `${label}[${index}].attnum`, 1);
    nonempty(column.name, `${label}[${index}].name`);
    if (column.position !== index + 1)
      fail(`${label} positions are not contiguous and ordered`);
    result.push(column as RelationshipColumn);
  }
  if (new Set(result.map((column) => column.attnum)).size !== result.length)
    fail(`${label} repeats a raw attribute number`);
  return result;
}

const TRIGGER_KEYS = [
  "trigger_oid",
  "schema",
  "relation_oid",
  "table_name",
  "relation_kind",
  "name",
  "internal",
  "enabled",
  "event_bits",
  "update_of_columns",
  "update_of_column_handles",
  "when_expression_raw",
  "definition",
  "arguments_hex",
  "argument_count",
  "old_transition_table",
  "new_transition_table",
  "deferrable",
  "initially_deferred",
  "parent_trigger_oid",
  "constraint_oid",
  "constraint_name",
  "constraint_type",
  "related_relation_oid",
  "related_schema",
  "related_table",
  "function_oid",
  "function_schema",
  "function_name",
  "function_kind",
  "function_identity_arguments",
  "function_language",
] as const;
const FOREIGN_KEY_KEYS = [
  "constraint_oid",
  "constraint_name",
  "constraint_type",
  "definition",
  "child_relation_oid",
  "child_schema",
  "child_table",
  "child_relation_kind",
  "parent_relation_oid",
  "parent_schema",
  "parent_table",
  "parent_relation_kind",
  "parent_constraint_oid",
  "is_local",
  "inheritance_count",
  "deferrable",
  "initially_deferred",
  "validated",
  "no_inherit",
  "key_columns",
  "referenced_key_columns",
  "match_type",
  "update_action",
  "delete_action",
  "supporting_index_oid",
  "supporting_index_schema",
  "supporting_index_name",
] as const;
const DEPENDENCY_KEYS = [
  "object_catalog",
  "object_oid",
  "object_subid",
  "dependency_kind",
  "referenced_catalog",
  "referenced_oid",
  "referenced_subid",
] as const;

function validateTrigger(row: Record<string, unknown>, index: number): void {
  exactKeys(row, TRIGGER_KEYS, `trigger ${index}`);
  oid(row.trigger_oid, `trigger ${index} OID`);
  nonempty(row.schema, `trigger ${index} schema`);
  oid(row.relation_oid, `trigger ${index} relation OID`);
  nonempty(row.table_name, `trigger ${index} table`);
  nonempty(row.relation_kind, `trigger ${index} relation kind`);
  nonempty(row.name, `trigger ${index} name`);
  bool(row.internal, `trigger ${index} internal flag`);
  nonempty(row.enabled, `trigger ${index} enabled mode`);
  integer(row.event_bits, `trigger ${index} event bits`);
  if (!Array.isArray(row.update_of_columns))
    fail(`trigger ${index} update columns are not an array`);
  for (const [columnIndex, name] of row.update_of_columns.entries())
    nonempty(name, `trigger ${index} update column ${columnIndex}`);
  const handles = columnHandles(
    row.update_of_column_handles,
    `trigger ${index} update column handles`,
  );
  if (
    stableJson(row.update_of_columns) !==
    stableJson(handles.map((column) => column.name))
  )
    fail(`trigger ${index} raw and qualified update-column order disagree`);
  nullableString(row.when_expression_raw, `trigger ${index} WHEN`);
  nonempty(row.definition, `trigger ${index} definition`);
  if (
    typeof row.arguments_hex !== "string" ||
    !/^(?:[a-f0-9]{2})*$/.test(row.arguments_hex)
  )
    fail(`trigger ${index} raw argument bytes are malformed`);
  integer(row.argument_count, `trigger ${index} argument count`);
  const rawArguments = row.arguments_hex
    ? Buffer.from(row.arguments_hex, "hex").toString("utf8").split("\0")
    : [];
  if (rawArguments.at(-1) === "") rawArguments.pop();
  if (rawArguments.length !== row.argument_count)
    fail(`trigger ${index} raw arguments disagree with their count`);
  nullableString(row.old_transition_table, `trigger ${index} old transition`);
  nullableString(row.new_transition_table, `trigger ${index} new transition`);
  bool(row.deferrable, `trigger ${index} deferrable flag`);
  bool(row.initially_deferred, `trigger ${index} initially-deferred flag`);
  nullableOid(row.parent_trigger_oid, `trigger ${index} parent trigger OID`);
  nullableOid(row.constraint_oid, `trigger ${index} constraint OID`);
  nullableString(row.constraint_name, `trigger ${index} constraint name`);
  nullableString(row.constraint_type, `trigger ${index} constraint type`);
  nullableOid(
    row.related_relation_oid,
    `trigger ${index} related relation OID`,
  );
  nullableString(row.related_schema, `trigger ${index} related schema`);
  nullableString(row.related_table, `trigger ${index} related table`);
  oid(row.function_oid, `trigger ${index} function OID`);
  nonempty(row.function_schema, `trigger ${index} function schema`);
  nonempty(row.function_name, `trigger ${index} function name`);
  nonempty(row.function_kind, `trigger ${index} function kind`);
  if (typeof row.function_identity_arguments !== "string")
    fail(`trigger ${index} function signature is malformed`);
  nonempty(row.function_language, `trigger ${index} function language`);
}

function validateForeignKey(row: Record<string, unknown>, index: number): void {
  exactKeys(row, FOREIGN_KEY_KEYS, `foreign key ${index}`);
  oid(row.constraint_oid, `foreign key ${index} OID`);
  nonempty(row.constraint_name, `foreign key ${index} name`);
  if (row.constraint_type !== "f")
    fail(`foreign key ${index} has an unsupported constraint type`);
  nonempty(row.definition, `foreign key ${index} definition`);
  oid(row.child_relation_oid, `foreign key ${index} child relation OID`);
  nonempty(row.child_schema, `foreign key ${index} child schema`);
  nonempty(row.child_table, `foreign key ${index} child table`);
  nonempty(row.child_relation_kind, `foreign key ${index} child relation kind`);
  oid(row.parent_relation_oid, `foreign key ${index} parent relation OID`);
  nonempty(row.parent_schema, `foreign key ${index} parent schema`);
  nonempty(row.parent_table, `foreign key ${index} parent table`);
  nonempty(
    row.parent_relation_kind,
    `foreign key ${index} parent relation kind`,
  );
  nullableOid(
    row.parent_constraint_oid,
    `foreign key ${index} parent constraint OID`,
  );
  bool(row.is_local, `foreign key ${index} local flag`);
  integer(row.inheritance_count, `foreign key ${index} inheritance count`);
  bool(row.deferrable, `foreign key ${index} deferrable flag`);
  bool(row.initially_deferred, `foreign key ${index} initially-deferred flag`);
  bool(row.validated, `foreign key ${index} validated flag`);
  bool(row.no_inherit, `foreign key ${index} no-inherit flag`);
  const columns = columnHandles(
    row.key_columns,
    `foreign key ${index} key columns`,
  );
  const referenced = columnHandles(
    row.referenced_key_columns,
    `foreign key ${index} referenced key columns`,
  );
  if (columns.length === 0 || columns.length !== referenced.length)
    fail(`foreign key ${index} has unresolved or unpaired ordered columns`);
  if (!["f", "s"].includes(String(row.match_type)))
    fail(`foreign key ${index} match type is unsupported`);
  if (
    !["a", "r", "c", "n", "d"].includes(String(row.update_action)) ||
    !["a", "r", "c", "n", "d"].includes(String(row.delete_action))
  )
    fail(`foreign key ${index} action code is unsupported`);
  oid(row.supporting_index_oid, `foreign key ${index} supporting index OID`);
  nonempty(
    row.supporting_index_schema,
    `foreign key ${index} supporting index schema`,
  );
  nonempty(
    row.supporting_index_name,
    `foreign key ${index} supporting index name`,
  );
}

function validateDependency(row: Record<string, unknown>, index: number): void {
  exactKeys(row, DEPENDENCY_KEYS, `dependency ${index}`);
  if (!["pg_trigger", "pg_constraint"].includes(String(row.object_catalog)))
    fail(`dependency ${index} has an unsupported owner catalog`);
  oid(row.object_oid, `dependency ${index} owner OID`);
  integer(row.object_subid, `dependency ${index} owner subobject`);
  if (!["a", "e", "i", "n", "P", "S"].includes(String(row.dependency_kind)))
    fail(`dependency ${index} kind is unsupported`);
  nonempty(row.referenced_catalog, `dependency ${index} referenced catalog`);
  oid(row.referenced_oid, `dependency ${index} referenced OID`);
  integer(row.referenced_subid, `dependency ${index} referenced subobject`);
}

export function validateCanonicalReferenceRelationshipInventory(
  value: unknown,
): asserts value is CanonicalReferenceRelationshipInventory {
  exactKeys(
    value,
    [
      "protocol",
      "formatVersion",
      "queryHashes",
      "triggers",
      "foreignKeys",
      "dependencies",
    ],
    "relationship inventory",
  );
  if (
    value.protocol !== 1 ||
    value.formatVersion !== CANONICAL_REFERENCE_RELATIONSHIP_VERSION
  )
    fail("relationship protocol or version is unsupported");
  if (
    stableJson(value.queryHashes) !==
    stableJson(CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES)
  )
    fail("relationship query hash inventory differs from the fixed source");
  const triggerRows = rows(value.triggers, "internal trigger");
  const foreignKeyRows = rows(value.foreignKeys, "foreign key");
  const dependencyRows = rows(value.dependencies, "relationship dependency");
  triggerRows.forEach(validateTrigger);
  foreignKeyRows.forEach(validateForeignKey);
  dependencyRows.forEach(validateDependency);
  const unique = (values: string[], label: string) => {
    if (new Set(values).size !== values.length)
      fail(`${label} contains duplicate handles`);
  };
  unique(
    triggerRows.map((row) => String(row.trigger_oid)),
    "internal trigger inventory",
  );
  unique(
    foreignKeyRows.map((row) => String(row.constraint_oid)),
    "foreign-key inventory",
  );
  unique(
    dependencyRows.map((row) =>
      stableJson([
        row.object_catalog,
        row.object_oid,
        row.object_subid,
        row.dependency_kind,
        row.referenced_catalog,
        row.referenced_oid,
        row.referenced_subid,
      ]),
    ),
    "dependency inventory",
  );
}

export async function captureCanonicalReferenceRelationships(
  query: LedgerQuery,
): Promise<CanonicalReferenceRelationshipInventory> {
  const inventory: CanonicalReferenceRelationshipInventory = {
    protocol: 1,
    formatVersion: CANONICAL_REFERENCE_RELATIONSHIP_VERSION,
    queryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES.map((row) => ({
      ...row,
    })),
    triggers: rows(
      await query(CANONICAL_REFERENCE_RELATIONSHIP_SQL.triggers),
      "internal trigger",
    ),
    foreignKeys: rows(
      await query(CANONICAL_REFERENCE_RELATIONSHIP_SQL.foreignKeys),
      "foreign key",
    ),
    dependencies: rows(
      await query(CANONICAL_REFERENCE_RELATIONSHIP_SQL.dependencies),
      "relationship dependency",
    ),
  };
  validateCanonicalReferenceRelationshipInventory(inventory);
  return inventory;
}

function sortedStable(value: unknown[]): string {
  return stableJson(
    value
      .slice()
      .sort((left, right) => stableJson(left).localeCompare(stableJson(right))),
  );
}

export async function assertIndependentCanonicalReferenceRelationships(
  query: LedgerQuery,
  inventory: CanonicalReferenceRelationshipInventory,
): Promise<void> {
  validateCanonicalReferenceRelationshipInventory(inventory);
  const auditTriggers = rows(
    await query(CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.triggers),
    "independent internal trigger",
  );
  const auditForeignKeys = rows(
    await query(CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.foreignKeys),
    "independent foreign key",
  );
  const auditDependencies = rows(
    await query(CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.dependencies),
    "independent relationship dependency",
  );
  const observedTriggers = inventory.triggers.map((row) => ({
    trigger_oid: row.trigger_oid,
    relation_oid: row.relation_oid,
    related_relation_oid: row.related_relation_oid,
    constraint_oid: row.constraint_oid,
    function_oid: row.function_oid,
    event_bits: row.event_bits,
    enabled: row.enabled,
    internal: row.internal,
    deferrable: row.deferrable,
    initially_deferred: row.initially_deferred,
    argument_count: row.argument_count,
    arguments_hex: row.arguments_hex,
    update_of_attnums: columnHandles(
      row.update_of_column_handles,
      `trigger ${row.trigger_oid} update columns`,
    ).map((column) => column.attnum),
  }));
  const observedForeignKeys = inventory.foreignKeys.map((row) => ({
    constraint_oid: row.constraint_oid,
    child_relation_oid: row.child_relation_oid,
    parent_relation_oid: row.parent_relation_oid,
    parent_constraint_oid: row.parent_constraint_oid,
    is_local: row.is_local,
    inheritance_count: row.inheritance_count,
    deferrable: row.deferrable,
    initially_deferred: row.initially_deferred,
    validated: row.validated,
    no_inherit: row.no_inherit,
    match_type: row.match_type,
    update_action: row.update_action,
    delete_action: row.delete_action,
    supporting_index_oid: row.supporting_index_oid,
    key_attnums: columnHandles(
      row.key_columns,
      `FK ${row.constraint_oid} keys`,
    ).map((column) => column.attnum),
    referenced_key_attnums: columnHandles(
      row.referenced_key_columns,
      `FK ${row.constraint_oid} referenced keys`,
    ).map((column) => column.attnum),
  }));
  for (const [index, row] of auditTriggers.entries())
    exactKeys(
      row,
      [
        "trigger_oid",
        "relation_oid",
        "related_relation_oid",
        "constraint_oid",
        "function_oid",
        "event_bits",
        "enabled",
        "internal",
        "deferrable",
        "initially_deferred",
        "argument_count",
        "arguments_hex",
        "update_of_attnums",
      ],
      `independent trigger ${index}`,
    );
  for (const [index, row] of auditForeignKeys.entries())
    exactKeys(
      row,
      [
        "constraint_oid",
        "child_relation_oid",
        "parent_relation_oid",
        "parent_constraint_oid",
        "is_local",
        "inheritance_count",
        "deferrable",
        "initially_deferred",
        "validated",
        "no_inherit",
        "match_type",
        "update_action",
        "delete_action",
        "supporting_index_oid",
        "key_attnums",
        "referenced_key_attnums",
      ],
      `independent FK ${index}`,
    );
  for (const [index, row] of auditDependencies.entries())
    exactKeys(row, DEPENDENCY_KEYS, `independent dependency ${index}`);
  if (sortedStable(observedTriggers) !== sortedStable(auditTriggers))
    fail(
      "internal trigger raw handles differ from independent PostgreSQL query",
    );
  if (sortedStable(observedForeignKeys) !== sortedStable(auditForeignKeys))
    fail("foreign-key raw handles differ from independent PostgreSQL query");
  if (sortedStable(inventory.dependencies) !== sortedStable(auditDependencies))
    fail(
      "relationship dependency closure differs from independent PostgreSQL query",
    );
}

const ACTION_FUNCTION: Record<string, string> = {
  a: "noaction",
  r: "restrict",
  c: "cascade",
  n: "setnull",
  d: "setdefault",
};
const PG18_BUILTIN_RI_FUNCTION_OIDS: Record<string, string> = {
  RI_FKey_check_ins: "1644",
  RI_FKey_check_upd: "1645",
  RI_FKey_cascade_del: "1646",
  RI_FKey_restrict_del: "1648",
  RI_FKey_setnull_del: "1650",
  RI_FKey_noaction_del: "1654",
  RI_FKey_noaction_upd: "1655",
};

function requireDependency(
  dependencies: Array<Record<string, unknown>>,
  objectCatalog: string,
  objectOid: string,
  referencedCatalog: string,
  referencedOid: string,
  kind: string,
  label: string,
  referencedSubid = 0,
): void {
  const matches = dependencies.filter(
    (row) =>
      row.object_catalog === objectCatalog &&
      row.object_oid === objectOid &&
      row.object_subid === 0 &&
      row.referenced_catalog === referencedCatalog &&
      row.referenced_oid === referencedOid &&
      row.referenced_subid === referencedSubid &&
      row.dependency_kind === kind,
  );
  if (matches.length !== 1)
    fail(
      `${label} dependency edge is missing, duplicated, or has the wrong kind`,
    );
}

export function assertCanonicalReferenceRelationshipClosure(
  relationships: unknown,
  p2: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): asserts relationships is CanonicalReferenceRelationshipInventory {
  validateCanonicalReferenceRelationshipInventory(relationships);
  const triggers = relationships.triggers;
  const foreignKeys = relationships.foreignKeys;
  const dependencies = relationships.dependencies;
  const p2ForeignKeys = p2.sections.constraints.filter(
    (row) => row.kind === "f",
  );
  const supplementalForeignKeys = supplemental.constraints.filter(
    (row) => row.kind === "f",
  );
  if (
    foreignKeys.length !== p2ForeignKeys.length ||
    foreignKeys.length !== supplementalForeignKeys.length
  )
    fail(
      "FK rows do not have complete bidirectional P2 and supplemental coverage",
    );

  const fkByOid = new Map<string, Record<string, unknown>>();
  const expectedForeignKeyDependencies: Array<Record<string, unknown>> = [];
  const supportedSchemas = new Set(["public", "drizzle", "slowlane_install"]);
  for (const fk of foreignKeys) {
    const id = String(fk.constraint_oid);
    fkByOid.set(id, fk);
    if (
      !supportedSchemas.has(String(fk.child_schema)) ||
      !supportedSchemas.has(String(fk.parent_schema))
    )
      fail(`FK ${id} crosses an unsupported namespace profile`);
    if (
      fk.child_relation_kind !== "r" ||
      fk.parent_relation_kind !== "r" ||
      fk.parent_constraint_oid !== null ||
      fk.is_local !== true ||
      fk.inheritance_count !== 0 ||
      fk.no_inherit !== true
    )
      fail(
        `FK ${id} uses unsupported partition, inheritance, or locality profile`,
      );
    const supp = supplementalForeignKeys.filter(
      (row) => String(row.constraint_oid) === id,
    );
    if (supp.length !== 1) fail(`FK ${id} lacks one supplemental OID row`);
    const p2Rows = p2ForeignKeys.filter(
      (row) =>
        row.schema === fk.child_schema &&
        row.table_name === fk.child_table &&
        row.name === fk.constraint_name,
    );
    if (p2Rows.length !== 1) fail(`FK ${id} lacks one qualified P2 row`);
    const p2Row = p2Rows[0];
    const supplementalRow = supp[0];
    const keyColumns = columnHandles(
      fk.key_columns,
      `FK ${id} key columns`,
    ).map((column) => column.name);
    const referencedColumns = columnHandles(
      fk.referenced_key_columns,
      `FK ${id} referenced columns`,
    ).map((column) => column.name);
    if (
      supplementalRow?.schema !== fk.child_schema ||
      supplementalRow.table_name !== fk.child_table ||
      supplementalRow.name !== fk.constraint_name ||
      supplementalRow.kind !== "f" ||
      supplementalRow.definition !== fk.definition ||
      supplementalRow.deferrable !== fk.deferrable ||
      supplementalRow.initially_deferred !== fk.initially_deferred ||
      p2Row?.definition !== fk.definition ||
      p2Row.deferrable !== fk.deferrable ||
      p2Row.initially_deferred !== fk.initially_deferred ||
      p2Row.validated !== fk.validated ||
      p2Row.target !== `${fk.parent_schema}.${fk.parent_table}` ||
      p2Row.update_action !== fk.update_action ||
      p2Row.delete_action !== fk.delete_action ||
      stableJson(p2Row.columns) !== stableJson(keyColumns) ||
      stableJson(p2Row.target_columns) !== stableJson(referencedColumns)
    )
      fail(`FK ${id} disagrees with supplemental or P2 identity evidence`);
    for (const column of columnHandles(
      fk.key_columns,
      `FK ${id} child dependency columns`,
    )) {
      expectedForeignKeyDependencies.push({
        object_catalog: "pg_constraint",
        object_oid: id,
        object_subid: 0,
        dependency_kind: "a",
        referenced_catalog: "pg_class",
        referenced_oid: String(fk.child_relation_oid),
        referenced_subid: column.attnum,
      });
      requireDependency(
        dependencies,
        "pg_constraint",
        id,
        "pg_class",
        String(fk.child_relation_oid),
        "a",
        `FK ${id} child column ${column.position}`,
        column.attnum,
      );
    }
    for (const column of columnHandles(
      fk.referenced_key_columns,
      `FK ${id} referenced dependency columns`,
    )) {
      expectedForeignKeyDependencies.push({
        object_catalog: "pg_constraint",
        object_oid: id,
        object_subid: 0,
        dependency_kind: "n",
        referenced_catalog: "pg_class",
        referenced_oid: String(fk.parent_relation_oid),
        referenced_subid: column.attnum,
      });
      requireDependency(
        dependencies,
        "pg_constraint",
        id,
        "pg_class",
        String(fk.parent_relation_oid),
        "n",
        `FK ${id} referenced column ${column.position}`,
        column.attnum,
      );
    }
    expectedForeignKeyDependencies.push({
      object_catalog: "pg_constraint",
      object_oid: id,
      object_subid: 0,
      dependency_kind: "n",
      referenced_catalog: "pg_class",
      referenced_oid: String(fk.supporting_index_oid),
      referenced_subid: 0,
    });
    requireDependency(
      dependencies,
      "pg_constraint",
      id,
      "pg_class",
      String(fk.supporting_index_oid),
      "n",
      `FK ${id} supporting index`,
    );
  }
  const capturedForeignKeyDependencies = dependencies.filter(
    (row) => row.object_catalog === "pg_constraint",
  );
  if (
    sortedStable(capturedForeignKeyDependencies) !==
    sortedStable(expectedForeignKeyDependencies)
  )
    fail(
      "FK dependency rows differ from exact child, referenced, and support-index handles",
    );

  const supplementalInternal = supplemental.triggers.filter(
    (row) => row.internal === true,
  );
  if (supplementalInternal.length !== triggers.length)
    fail(
      "internal trigger rows do not have complete bidirectional supplemental coverage",
    );
  const triggerById = new Map<string, Record<string, unknown>>();
  for (const trigger of triggers) {
    const id = String(trigger.trigger_oid);
    triggerById.set(id, trigger);
    if (
      trigger.internal !== true ||
      !supportedSchemas.has(String(trigger.schema))
    )
      fail(`internal trigger ${id} is outside the supported profile`);
    const related = fkByOid.get(String(trigger.constraint_oid));
    if (!related || trigger.constraint_type !== "f")
      fail(`internal trigger ${id} lacks an exact FK parent handle`);
    const supp = supplementalInternal.filter(
      (row) => String(row.trigger_oid) === id,
    );
    if (supp.length !== 1)
      fail(`internal trigger ${id} lacks one supplemental OID row`);
    const other = supp[0];
    for (const key of [
      "schema",
      "table_name",
      "name",
      "function_oid",
      "function_schema",
      "function_name",
      "function_identity_arguments",
      "enabled",
      "event_bits",
      "internal",
      "update_of_columns",
      "when_expression_raw",
      "definition",
      "old_transition_table",
      "new_transition_table",
    ])
      if (stableJson(trigger[key]) !== stableJson(other?.[key]))
        fail(`internal trigger ${id} disagrees with supplemental ${key}`);
    const fk = related;
    const immediate = { deferrable: false, initiallyDeferred: false };
    const deferred = {
      deferrable: fk.deferrable,
      initiallyDeferred: fk.initially_deferred,
    };
    const role = (() => {
      if (trigger.function_name === "RI_FKey_check_ins")
        return {
          relation: fk.child_relation_oid,
          related: fk.parent_relation_oid,
          event: 5,
          columns: [],
          flags: deferred,
        };
      if (trigger.function_name === "RI_FKey_check_upd")
        return {
          relation: fk.child_relation_oid,
          related: fk.parent_relation_oid,
          event: 17,
          columns: [],
          flags: deferred,
        };
      const action = String(trigger.function_name).match(
        /^RI_FKey_(noaction|restrict|cascade|setnull|setdefault)_(del|upd)$/,
      );
      if (!action) return undefined;
      const actionCode = Object.entries(ACTION_FUNCTION).find(
        ([, name]) => name === action[1],
      )?.[0];
      const expectedCode =
        action[2] === "del" ? fk.delete_action : fk.update_action;
      if (!actionCode || actionCode !== expectedCode) return undefined;
      const isDeferred = action[1] === "noaction";
      return {
        relation: fk.parent_relation_oid,
        related: fk.child_relation_oid,
        event: action[2] === "del" ? 9 : 17,
        columns: [],
        flags: isDeferred ? deferred : immediate,
      };
    })();
    if (
      !role ||
      trigger.enabled !== "O" ||
      trigger.relation_oid !== role.relation ||
      trigger.related_relation_oid !== role.related ||
      trigger.event_bits !== role.event ||
      stableJson(trigger.update_of_columns) !== stableJson(role.columns) ||
      trigger.deferrable !== role.flags.deferrable ||
      trigger.initially_deferred !== role.flags.initiallyDeferred ||
      trigger.function_schema !== "pg_catalog" ||
      trigger.function_kind !== "f" ||
      trigger.function_language !== "internal" ||
      trigger.function_identity_arguments !== "" ||
      trigger.parent_trigger_oid !== null ||
      trigger.old_transition_table !== null ||
      trigger.new_transition_table !== null
    )
      fail(
        `internal trigger ${id} does not match the exact PG18 FK role matrix`,
      );
    requireDependency(
      dependencies,
      "pg_trigger",
      id,
      "pg_constraint",
      String(trigger.constraint_oid),
      "i",
      `trigger ${id} FK`,
    );
  }

  for (const fk of foreignKeys) {
    const id = String(fk.constraint_oid);
    const roles = triggers.filter((trigger) => trigger.constraint_oid === id);
    if (roles.length !== 4)
      fail(
        `FK ${id} does not have exactly four typed PG18 internal trigger roles`,
      );
    const names = roles.map((row) => row.function_name);
    const expectedActions = [
      `RI_FKey_${ACTION_FUNCTION[String(fk.delete_action)]}_del`,
      `RI_FKey_${ACTION_FUNCTION[String(fk.update_action)]}_upd`,
    ];
    for (const trigger of roles) {
      const functionName = String(trigger.function_name);
      if (
        PG18_BUILTIN_RI_FUNCTION_OIDS[functionName] !==
        String(trigger.function_oid)
      )
        fail(
          `FK ${id} trigger function is outside the exact pinned PG18 builtin RI profile`,
        );
      const triggerDependencies = dependencies.filter(
        (row) =>
          row.object_catalog === "pg_trigger" &&
          row.object_oid === trigger.trigger_oid,
      );
      const expectedDependency = [
        {
          object_catalog: "pg_trigger",
          object_oid: trigger.trigger_oid,
          object_subid: 0,
          dependency_kind: "i",
          referenced_catalog: "pg_constraint",
          referenced_oid: id,
          referenced_subid: 0,
        },
      ];
      if (
        sortedStable(triggerDependencies) !== sortedStable(expectedDependency)
      )
        fail(
          `FK ${id} trigger has an unsupported or fabricated dependency edge set`,
        );
    }
    if (
      names.length !==
        new Set(
          names.map(
            (name) =>
              `${name}:${roles.find((row) => row.function_name === name)?.relation_oid}`,
          ),
        ).size ||
      expectedActions.some((name) => !names.includes(name)) ||
      !names.includes("RI_FKey_check_ins") ||
      !names.includes("RI_FKey_check_upd")
    )
      fail(`FK ${id} has missing, duplicate, or unexpected PG18 trigger roles`);
  }
  for (const dependency of dependencies) {
    const objectOid = String(dependency.object_oid);
    if (
      dependency.object_catalog === "pg_trigger" &&
      !triggerById.has(objectOid)
    )
      fail(`dependency names an uncaptured internal trigger ${objectOid}`);
    if (
      dependency.object_catalog === "pg_constraint" &&
      !fkByOid.has(objectOid)
    )
      fail(`dependency names an uncaptured FK constraint ${objectOid}`);
    if (
      ![
        "pg_class",
        "pg_proc",
        "pg_constraint",
        "pg_type",
        "pg_operator",
        "pg_collation",
        "pg_opclass",
        "pg_am",
      ].includes(String(dependency.referenced_catalog))
    )
      fail(`dependency from ${objectOid} references an unsupported catalog`);
  }
}

export function canonicalReferenceRelationshipSha256(
  inventory: CanonicalReferenceRelationshipInventory,
): string {
  return sha256(stableJson(inventory));
}
