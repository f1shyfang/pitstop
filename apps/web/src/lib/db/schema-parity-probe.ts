import assert from "node:assert/strict";
import type postgres from "postgres";

type Rows = Record<string, unknown>[];
export type ParityCatalog = Record<string, Rows>;
export interface ParityDifference {
  category: string;
  key: string;
  canonical: unknown;
  model: unknown;
}

/** Upgrades append columns; the model uses named columns and need not reproduce physical order. */
export function isPhysicalColumnOrderDifference(difference: ParityDifference) {
  if (
    difference.category !== "columns" ||
    !difference.canonical ||
    typeof difference.canonical !== "object" ||
    !difference.model ||
    typeof difference.model !== "object"
  )
    return false;
  const withoutOrdinal = (row: object) =>
    Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== "ordinal"),
    );
  return (
    JSON.stringify(withoutOrdinal(difference.canonical)) ===
    JSON.stringify(withoutOrdinal(difference.model))
  );
}

/** Keep PostgreSQL's own deparser output. Only the allocated schema name changes. */
export function normalizeParityNamespace(
  value: unknown,
  namespace: string,
): unknown {
  if (typeof value === "string")
    return value
      .replaceAll(`"${namespace}".`, '"public".')
      .replaceAll(`${namespace}.`, "public.");
  if (Array.isArray(value))
    return value.map((item) => normalizeParityNamespace(item, namespace));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        normalizeParityNamespace(item, namespace),
      ]),
    );
  return value;
}

export async function readParityCatalog(
  client: ReturnType<typeof postgres>,
  namespace: string,
) {
  // Each caller pins search_path so deparsed local references have identical visibility.
  const catalog: ParityCatalog = {
    relations: await client`
      SELECT c.relname AS name,c.relkind AS kind,c.relpersistence AS persistence,
             c.relrowsecurity AS row_security,c.relforcerowsecurity AS force_row_security,
             c.relreplident AS replica_identity,c.reloptions AS options
        FROM pg_class c WHERE c.relnamespace=${namespace}::regnamespace
          AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname`,
    columns: await client`
      SELECT c.relname AS table_name,a.attname AS name,a.attnum AS ordinal,
             format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,
             pg_get_expr(d.adbin,d.adrelid) AS default_expression,
             a.attidentity AS identity,a.attgenerated AS generated,
             CASE WHEN a.attcollation=0 THEN NULL ELSE
               cn.nspname||'.'||co.collname END AS collation
        FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
        LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
        LEFT JOIN pg_collation co ON co.oid=a.attcollation
        LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace
       WHERE c.relnamespace=${namespace}::regnamespace
         AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
       ORDER BY c.relname,a.attnum`,
    constraints: await client`
      SELECT c.relname AS table_name,k.conname AS name,k.contype AS kind,
             pg_get_constraintdef(k.oid,true) AS definition,k.convalidated AS validated,
             k.connoinherit AS no_inherit
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
       WHERE k.connamespace=${namespace}::regnamespace AND k.contype<>'t'
       ORDER BY c.relname,k.conname`,
    indexes: await client`
      SELECT t.relname AS table_name,c.relname AS name,
             pg_get_indexdef(i.indexrelid) AS definition,
             i.indisvalid AS valid,i.indisready AS ready,
             k.conname AS constraint_name
        FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid
        JOIN pg_class c ON c.oid=i.indexrelid
        LEFT JOIN pg_constraint k ON k.conindid=i.indexrelid AND k.contype IN ('p','u','x')
       WHERE t.relnamespace=${namespace}::regnamespace ORDER BY t.relname,c.relname`,
    enums: await client`
      SELECT t.typname AS name,array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
        FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid
       WHERE t.typnamespace=${namespace}::regnamespace GROUP BY t.typname ORDER BY t.typname`,
    sequences: await client`
      SELECT s.sequencename AS name,s.data_type,s.start_value,s.min_value,s.max_value,
             s.increment_by,s.cycle,s.cache_size,c.relname AS owned_table,a.attname AS owned_column
        FROM pg_sequences s JOIN pg_namespace n ON n.nspname=s.schemaname
        JOIN pg_class q ON q.relnamespace=n.oid AND q.relname=s.sequencename
        LEFT JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=q.oid AND d.deptype IN ('a','i')
        LEFT JOIN pg_class c ON c.oid=d.refobjid
        LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=d.refobjsubid
       WHERE s.schemaname=${namespace} ORDER BY s.sequencename`,
    policies: await client`
      SELECT tablename AS table_name,policyname AS name,permissive,roles,cmd,qual,with_check
        FROM pg_policies WHERE schemaname=${namespace} ORDER BY tablename,policyname`,
  };
  const unsupported = {
    deferredConstraints: await client`
      SELECT c.relname AS table_name,k.conname AS name,k.contype AS kind,k.condeferrable,k.condeferred,
             pg_get_constraintdef(k.oid,true) AS definition
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
       WHERE k.connamespace=${namespace}::regnamespace AND k.condeferrable
       ORDER BY c.relname,k.conname`,
    routines: await client`
      SELECT p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,
             pg_get_functiondef(p.oid) AS definition,p.prosecdef AS security_definer,
             p.proconfig AS configuration,p.provolatile AS volatility,p.proparallel AS parallel
        FROM pg_proc p WHERE p.pronamespace=${namespace}::regnamespace
         AND p.prokind IN ('f','p') AND NOT EXISTS
           (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
       ORDER BY p.proname,pg_get_function_identity_arguments(p.oid)`,
    triggers: await client`
      SELECT c.relname AS table_name,t.tgname AS name,t.tgenabled AS enabled,
             pg_get_triggerdef(t.oid,true) AS definition,t.tgdeferrable,t.tginitdeferred
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
       WHERE c.relnamespace=${namespace}::regnamespace AND NOT t.tgisinternal
       ORDER BY c.relname,t.tgname`,
  };
  // The complete FK/check structure remains compared; only the separately reported
  // deferred flags are outside the current Drizzle model's expressive power.
  for (const row of catalog.constraints)
    row.definition = String(row.definition).replace(
      / DEFERRABLE(?: INITIALLY DEFERRED)?$/u,
      "",
    );
  return {
    catalog: normalizeParityNamespace(catalog, namespace) as ParityCatalog,
    unsupported: normalizeParityNamespace(unsupported, namespace),
  };
}

export function compareParityCatalogs(
  canonical: ParityCatalog,
  model: ParityCatalog,
) {
  const differences: ParityDifference[] = [];
  for (const category of new Set([
    ...Object.keys(canonical),
    ...Object.keys(model),
  ])) {
    const key = (row: Record<string, unknown>) => {
      assert.equal(typeof row.name, "string", `unhandled ${category} identity`);
      return JSON.stringify([row.table_name ?? null, row.name]);
    };
    const left = new Map(
      (canonical[category] ?? []).map((row) => [key(row), row]),
    );
    const right = new Map(
      (model[category] ?? []).map((row) => [key(row), row]),
    );
    assert.equal(
      left.size,
      (canonical[category] ?? []).length,
      `duplicate canonical ${category} identity`,
    );
    assert.equal(
      right.size,
      (model[category] ?? []).length,
      `duplicate model ${category} identity`,
    );
    for (const name of new Set([...left.keys(), ...right.keys()])) {
      const before = left.get(name) ?? null;
      const after = right.get(name) ?? null;
      if (JSON.stringify(before) !== JSON.stringify(after))
        differences.push({
          category,
          key: name,
          canonical: before,
          model: after,
        });
    }
  }
  return differences;
}

const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

/**
 * PostgreSQL's deparser can change coercion-tree spelling when its output is
 * parsed again (notably varchar[] -> text[]). Compare both native definitions
 * after the same native-parser round trip, never by stripping SQL syntax.
 * Call only after column/type/default/collation, enum and prerequisite-function
 * equality has been established. All scratch objects live in the owned schema.
 */
export async function reparseParityExpressions(
  client: ReturnType<typeof postgres>,
  namespace: string,
  canonical: ParityCatalog,
  model: ParityCatalog,
) {
  assert(
    /^parity_model_[a-f0-9]{32}$/u.test(namespace),
    "unowned expression namespace",
  );
  const left = structuredClone(canonical);
  const right = structuredClone(model);
  const receipts: Array<{
    category: string;
    table: string;
    name: string;
    canonical: unknown;
    model: unknown;
    reparsedCanonical: string;
    reparsedModel: string;
    equivalent: boolean;
  }> = [];
  for (const category of ["constraints", "indexes"]) {
    const matches = new Map(
      right[category].map((row) => [
        JSON.stringify([row.table_name, row.name]),
        row,
      ]),
    );
    for (const row of left[category]) {
      const other = matches.get(JSON.stringify([row.table_name, row.name]));
      if (!other || row.definition === other.definition) continue;
      if (
        category === "constraints" &&
        (row.kind !== "c" || other.kind !== "c")
      )
        continue;
      const table = String(row.table_name);
      const reparse = async (definition: string) =>
        client.begin(async (tx) => {
          const name = `parity_expression_${crypto.randomUUID().replaceAll("-", "")}`;
          if (category === "constraints") {
            assert(
              definition.startsWith("CHECK ("),
              "unhandled CHECK definition",
            );
            await tx.unsafe(
              `ALTER TABLE ${identifier(namespace)}.${identifier(table)} ADD CONSTRAINT ${identifier(name)} ${definition}`,
            );
            const [result] = await tx`
            SELECT pg_get_constraintdef(k.oid,true) AS definition FROM pg_constraint k
             WHERE k.connamespace=${namespace}::regnamespace AND k.conname=${name}`;
            await tx.unsafe(
              `ALTER TABLE ${identifier(namespace)}.${identifier(table)} DROP CONSTRAINT ${identifier(name)}`,
            );
            return String(result.definition);
          }
          const match =
            /^CREATE (UNIQUE )?INDEX (.+?) ON (ONLY )?(.+?) USING ([\s\S]+)$/u.exec(
              definition,
            );
          assert(match, "unhandled native index definition");
          await tx.unsafe(
            `CREATE ${match[1] ?? ""}INDEX ${identifier(name)} ON ${match[3] ?? ""}${identifier(namespace)}.${identifier(table)} USING ${match[5]}`,
          );
          const [result] = await tx`
          SELECT pg_get_indexdef(c.oid) AS definition FROM pg_class c
           WHERE c.relnamespace=${namespace}::regnamespace AND c.relname=${name}`;
          await tx.unsafe(
            `DROP INDEX ${identifier(namespace)}.${identifier(name)}`,
          );
          const parsed = String(result.definition);
          const restored =
            definition.slice(0, definition.indexOf(" ON ")) +
            parsed.slice(parsed.indexOf(" ON "));
          return String(normalizeParityNamespace(restored, namespace));
        });
      const reparsedCanonical = await reparse(String(row.definition));
      const reparsedModel = await reparse(String(other.definition));
      receipts.push({
        category,
        table,
        name: String(row.name),
        canonical: row.definition,
        model: other.definition,
        reparsedCanonical,
        reparsedModel,
        equivalent: reparsedCanonical === reparsedModel,
      });
      row.definition = reparsedCanonical;
      other.definition = reparsedModel;
    }
  }
  return { canonical: left, model: right, receipts };
}
