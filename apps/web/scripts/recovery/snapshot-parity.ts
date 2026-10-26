export type DiagnosticRow = Record<string, unknown>;
export type SnapshotParityEvidence = {
  snapshot: Record<string, unknown>;
  catalog: Record<string, unknown>;
  prefix: number;
};

export type ParityDifference = {
  path: string;
  expected: unknown;
  observed: unknown;
  kind: "missing" | "extra" | "different";
};

export type SnapshotParityResult = {
  prefix: number;
  verdict: "PASS" | "FAIL" | "INCOMPLETE";
  matches: string[];
  differences: ParityDifference[];
  coverageGaps: string[];
  observedNotNullConstraints: DiagnosticRow[];
};

const SNAPSHOT_ROOT_KEYS = new Set([
  "id",
  "prevId",
  "version",
  "dialect",
  "tables",
  "enums",
  "schemas",
  "sequences",
  "roles",
  "policies",
  "views",
  "_meta",
  "internal",
]);
const TABLE_KEYS = new Set([
  "name",
  "schema",
  "columns",
  "indexes",
  "foreignKeys",
  "compositePrimaryKeys",
  "uniqueConstraints",
  "policies",
  "checkConstraints",
  "isRLSEnabled",
]);
const COLUMN_KEYS = new Set([
  "name",
  "type",
  "primaryKey",
  "notNull",
  "default",
  "isUnique",
  "uniqueName",
  "nullsNotDistinct",
  "generated",
  "identity",
  "typeSchema",
]);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function asRows(value: unknown): DiagnosticRow[] | null {
  if (Array.isArray(value)) return value.every(record) ? value : null;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) && parsed.every(record) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function compareValue(
  result: SnapshotParityResult,
  path: string,
  expected: unknown,
  observed: unknown,
): void {
  if (JSON.stringify(expected) === JSON.stringify(observed)) {
    result.matches.push(path);
    return;
  }
  result.differences.push({
    path,
    expected,
    observed,
    kind:
      expected === undefined
        ? "extra"
        : observed === undefined
          ? "missing"
          : "different",
  });
}

function compareMapKeys(
  result: SnapshotParityResult,
  path: string,
  expected: Record<string, unknown>,
  observed: Map<string, unknown>,
): void {
  for (const name of Object.keys(expected).sort()) {
    if (!observed.has(name)) {
      result.differences.push({
        path: `${path}.${name}`,
        expected: expected[name],
        observed: undefined,
        kind: "missing",
      });
    } else {
      result.matches.push(`${path}.${name}`);
    }
  }
  for (const [name, value] of observed) {
    if (!(name in expected))
      result.differences.push({
        path: `${path}.${name}`,
        expected: undefined,
        observed: value,
        kind: "extra",
      });
  }
}

function addUnknownKeys(
  result: SnapshotParityResult,
  value: Record<string, unknown>,
  accepted: Set<string>,
  path: string,
): void {
  for (const key of Object.keys(value))
    if (!accepted.has(key)) result.coverageGaps.push(`${path}.${key}`);
}

function canonicalSchema(schema: unknown): string {
  return schema === "" || schema === undefined ? "public" : String(schema);
}

function fullIdentity(schema: unknown, name: unknown): string {
  return `${canonicalSchema(schema)}.${String(name)}`;
}

function actionName(value: unknown): string {
  return (
    {
      a: "no action",
      r: "restrict",
      c: "cascade",
      n: "set null",
      d: "set default",
    }[String(value)] ?? `unknown:${String(value)}`
  );
}

function catalogRows(
  result: SnapshotParityResult,
  catalog: Record<string, unknown>,
  category: string,
): DiagnosticRow[] {
  const rows = asRows(catalog[category]);
  if (!rows) {
    result.coverageGaps.push(`catalog.${category}:missing-or-invalid`);
    return [];
  }
  return rows;
}

function compareConstraintGroups(
  result: SnapshotParityResult,
  tableId: string,
  table: Record<string, unknown>,
  constraints: DiagnosticRow[],
): void {
  const tableName = tableId.slice(tableId.indexOf(".") + 1);
  const tableConstraints = constraints.filter(
    (row) =>
      fullIdentity(row.schema, row.table_name) === tableId && row.kind !== "n",
  );

  const foreignKeys = tableConstraints.filter((row) => row.kind === "f");
  const expectedFks = record(table.foreignKeys) ? table.foreignKeys : {};
  const actualFks = new Map<string, unknown>();
  for (const row of foreignKeys) {
    const columns = Array.isArray(row.columns) ? row.columns : [];
    const targetColumns = Array.isArray(row.target_columns)
      ? row.target_columns
      : [];
    actualFks.set(String(row.name), {
      tableFrom: tableName,
      columnsFrom: columns,
      tableTo: String(row.target).split(".").at(-1),
      schemaTo: String(row.target).split(".").slice(0, -1).join("."),
      columnsTo: targetColumns,
      onUpdate: actionName(row.update_action),
      onDelete: actionName(row.delete_action),
      validated: row.validated,
    });
  }
  compareMapKeys(result, `${tableId}.foreignKeys`, expectedFks, actualFks);
  for (const [name, expectedValue] of Object.entries(expectedFks)) {
    if (!record(expectedValue)) {
      result.coverageGaps.push(`${tableId}.foreignKeys.${name}:invalid-shape`);
      continue;
    }
    const actual = actualFks.get(name);
    if (!record(actual)) continue;
    compareValue(
      result,
      `${tableId}.foreignKeys.${name}.name`,
      expectedValue.name ?? name,
      name,
    );
    for (const field of [
      "tableFrom",
      "columnsFrom",
      "tableTo",
      "columnsTo",
      "onUpdate",
      "onDelete",
    ]) {
      compareValue(
        result,
        `${tableId}.foreignKeys.${name}.${field}`,
        expectedValue[field],
        actual[field],
      );
    }
    const schemaTo = expectedValue.schemaTo;
    if (schemaTo === undefined && actual.schemaTo === "public")
      result.matches.push(
        `${tableId}.foreignKeys.${name}.schemaTo:derived-public`,
      );
    else
      compareValue(
        result,
        `${tableId}.foreignKeys.${name}.schemaTo`,
        schemaTo,
        actual.schemaTo,
      );
    compareValue(
      result,
      `${tableId}.foreignKeys.${name}.validated`,
      true,
      actual.validated,
    );
    if (
      expectedValue.deferrable !== undefined ||
      expectedValue.initiallyDeferred !== undefined
    )
      result.coverageGaps.push(
        `${tableId}.foreignKeys.${name}:snapshot-v7-does-not-represent-deferrability`,
      );
  }

  const actualChecks = new Map<string, unknown>();
  for (const row of tableConstraints.filter((item) => item.kind === "c")) {
    const definition = String(row.definition ?? "");
    const body =
      definition.startsWith("CHECK (") && definition.endsWith(")")
        ? definition.slice(7, -1)
        : definition;
    actualChecks.set(String(row.name), body);
  }
  const expectedChecks = record(table.checkConstraints)
    ? table.checkConstraints
    : {};
  compareMapKeys(
    result,
    `${tableId}.checkConstraints`,
    expectedChecks,
    actualChecks,
  );
  for (const [name, expectedValue] of Object.entries(expectedChecks)) {
    if (record(expectedValue) && expectedValue.name !== undefined)
      compareValue(
        result,
        `${tableId}.checkConstraints.${name}.name`,
        expectedValue.name,
        name,
      );
    const value = record(expectedValue) ? expectedValue.value : undefined;
    compareValue(
      result,
      `${tableId}.checkConstraints.${name}.value`,
      value,
      actualChecks.get(name),
    );
  }

  const primary = tableConstraints.filter((row) => row.kind === "p");
  const expectedPrimaryColumns = Object.entries(
    record(table.columns) ? table.columns : {},
  )
    .filter(([, column]) => record(column) && column.primaryKey === true)
    .map(([name]) => name);
  const primaryNames = record(table.compositePrimaryKeys)
    ? table.compositePrimaryKeys
    : {};
  const expectedComposite = Object.entries(primaryNames).map(
    ([name, item]) => ({
      name,
      columns: record(item) && Array.isArray(item.columns) ? item.columns : [],
    }),
  );
  const actualPrimaryColumns = primary
    .map((row) => ({
      name: String(row.name),
      columns: Array.isArray(row.columns) ? row.columns : [],
    }))
    .sort((a, b) => a.columns.join("\0").localeCompare(b.columns.join("\0")));
  if (expectedComposite.length) {
    compareValue(
      result,
      `${tableId}.primaryKeys.composite`,
      expectedComposite.sort((a, b) => a.name.localeCompare(b.name)),
      actualPrimaryColumns,
    );
  } else {
    compareValue(
      result,
      `${tableId}.primaryKeys.columns`,
      expectedPrimaryColumns,
      actualPrimaryColumns.flatMap(({ columns }) => columns),
    );
    if (primary.length)
      result.coverageGaps.push(
        `${tableId}.primaryKeys.singleColumnConstraintName:not-recorded-in-snapshot-v7`,
      );
  }

  const actualUnique = new Map<string, unknown>();
  const actualNullsNotDistinct = new Map<string, boolean>();
  for (const row of tableConstraints.filter((item) => item.kind === "u"))
    actualUnique.set(
      String(row.name),
      Array.isArray(row.columns) ? row.columns : [],
    );
  for (const row of tableConstraints.filter((item) => item.kind === "u"))
    actualNullsNotDistinct.set(
      String(row.name),
      String(row.definition ?? "").includes("NULLS NOT DISTINCT"),
    );
  const expectedUnique = record(table.uniqueConstraints)
    ? Object.fromEntries(
        Object.entries(table.uniqueConstraints).map(([name, item]) => [
          name,
          record(item) ? item.columns : undefined,
        ]),
      )
    : {};
  compareMapKeys(
    result,
    `${tableId}.uniqueConstraints`,
    expectedUnique,
    actualUnique,
  );
  for (const [name, columns] of Object.entries(expectedUnique)) {
    compareValue(
      result,
      `${tableId}.uniqueConstraints.${name}.columns`,
      columns,
      actualUnique.get(name),
    );
    const constraint = record(table.uniqueConstraints)
      ? table.uniqueConstraints[name]
      : undefined;
    if (record(constraint)) {
      compareValue(
        result,
        `${tableId}.uniqueConstraints.${name}.name`,
        constraint.name ?? name,
        name,
      );
      if (constraint.nullsNotDistinct !== undefined)
        compareValue(
          result,
          `${tableId}.uniqueConstraints.${name}.nullsNotDistinct`,
          constraint.nullsNotDistinct,
          actualNullsNotDistinct.get(name),
        );
    }
  }
  if (tableConstraints.some((row) => row.kind === "x"))
    result.coverageGaps.push(
      `${tableId}.exclusionConstraints:present-in-catalog-but-not-encoded-by-this-snapshot-projection`,
    );
}

const DEFAULT_OPERATOR_CLASSES: Record<string, string> = {
  "btree\u0000uuid": "uuid_ops",
  "btree\u0000text": "text_ops",
  "btree\u0000varchar": "text_ops",
  "btree\u0000timestamp with time zone": "timestamptz_ops",
  "btree\u0000timestamp without time zone": "timestamp_ops",
  "btree\u0000integer": "int4_ops",
  "btree\u0000bigint": "int8_ops",
};

function compareIndexes(
  result: SnapshotParityResult,
  tableId: string,
  table: Record<string, unknown>,
  indexes: DiagnosticRow[],
  columns: Map<string, DiagnosticRow>,
): void {
  const actual = indexes.filter(
    (row) =>
      fullIdentity(row.schema, row.table_name) === tableId &&
      row.owned_by_constraint == null,
  );
  const byName = new Map(actual.map((row) => [String(row.name), row]));
  const expected = record(table.indexes) ? table.indexes : {};
  compareMapKeys(result, `${tableId}.indexes`, expected, byName);
  for (const [name, value] of Object.entries(expected)) {
    if (!record(value)) {
      result.coverageGaps.push(`${tableId}.indexes.${name}:invalid-shape`);
      continue;
    }
    const observed = byName.get(name);
    if (!observed) continue;
    compareValue(
      result,
      `${tableId}.indexes.${name}.isUnique`,
      value.isUnique,
      observed.unique,
    );
    compareValue(
      result,
      `${tableId}.indexes.${name}.method`,
      value.method,
      observed.method,
    );
    const expectedKeys = Array.isArray(value.columns) ? value.columns : [];
    if (value.concurrently === true)
      result.coverageGaps.push(
        `${tableId}.indexes.${name}.concurrently:execution-option-not-a-catalog-property`,
      );
    if (record(value.with) && Object.keys(value.with).length)
      result.coverageGaps.push(
        `${tableId}.indexes.${name}.with:storage-options-not-captured-by-A2-catalog`,
      );
    const actualKeys = asRows(observed.key_elements) ?? [];
    compareValue(
      result,
      `${tableId}.indexes.${name}.keyCount`,
      expectedKeys.length,
      actualKeys.length,
    );
    for (
      let i = 0;
      i < Math.min(expectedKeys.length, actualKeys.length);
      i += 1
    ) {
      const key = expectedKeys[i];
      const got = actualKeys[i];
      if (!record(key)) {
        result.coverageGaps.push(
          `${tableId}.indexes.${name}.columns[${i}]:invalid-shape`,
        );
        continue;
      }
      const keyPath = `${tableId}.indexes.${name}.columns[${i}]`;
      const expression =
        key.isExpression === true ? key.expression : key.expression;
      compareValue(
        result,
        `${keyPath}.expression`,
        expression,
        key.isExpression === true ? got.expression : got.column,
      );
      compareValue(
        result,
        `${keyPath}.descending`,
        key.asc === false,
        got.descending,
      );
      const expectedNulls = key.nulls ?? (key.asc === false ? "first" : "last");
      compareValue(
        result,
        `${keyPath}.nullsFirst`,
        expectedNulls === "first",
        got.nulls_first,
      );
      const keyColumn = columns.get(String(got.column));
      const opclassArray = Array.isArray(observed.operator_classes)
        ? observed.operator_classes
        : typeof observed.operator_classes === "string"
          ? (() => {
              try {
                return JSON.parse(
                  observed.operator_classes as string,
                ) as unknown;
              } catch {
                return [];
              }
            })()
          : [];
      const opclass = Array.isArray(opclassArray) ? opclassArray[i] : undefined;
      if (key.opclass !== undefined)
        compareValue(result, `${keyPath}.opclass`, key.opclass, opclass);
      else {
        const actualType = String(keyColumn?.type ?? "");
        const defaultClass =
          DEFAULT_OPERATOR_CLASSES[
            `${String(observed.method)}\u0000${actualType}`
          ];
        if (defaultClass !== undefined && defaultClass === opclass)
          result.matches.push(
            `${keyPath}.opclass:derived-default-${defaultClass}`,
          );
        else
          result.differences.push({
            path: `${keyPath}.opclass`,
            expected: `default ${defaultClass ?? "unproved"}`,
            observed: opclass,
            kind: "different",
          });
      }
    }
    compareValue(
      result,
      `${tableId}.indexes.${name}.predicate`,
      value.where ?? null,
      observed.predicate ?? null,
    );
    const included = asRows(observed.included_columns) ?? [];
    if (included.length)
      result.coverageGaps.push(
        `${tableId}.indexes.${name}:snapshot-format-does-not-encode-included-columns`,
      );
  }
  for (const row of actual)
    if (!(String(row.name) in expected))
      result.differences.push({
        path: `${tableId}.indexes.${String(row.name)}`,
        expected: undefined,
        observed: row.name,
        kind: "extra",
      });
}

export function compareSnapshotToCatalog(
  evidence: SnapshotParityEvidence,
): SnapshotParityResult {
  const { snapshot, catalog, prefix } = evidence;
  const result: SnapshotParityResult = {
    prefix,
    verdict: "INCOMPLETE",
    matches: [],
    differences: [],
    coverageGaps: [],
    observedNotNullConstraints: [],
  };
  if (snapshot.version !== "7" || snapshot.dialect !== "postgresql")
    throw new Error("Snapshot must be PostgreSQL v7 evidence");
  const knownCatalogCategories = new Set([
    "schemas",
    "drizzleInfrastructure",
    "tablesAndColumns",
    "enums",
    "constraints",
    "indexes",
    "sequences",
    "userTypes",
    "views",
    "policies",
    "triggers",
    "extensions",
  ]);
  for (const key of Object.keys(catalog))
    if (!knownCatalogCategories.has(key))
      result.coverageGaps.push(`catalog.${key}:unknown-category`);
  for (const key of Object.keys(snapshot))
    if (!SNAPSHOT_ROOT_KEYS.has(key))
      result.coverageGaps.push(`snapshot.${key}:unknown-category`);
  for (const category of [
    "tables",
    "enums",
    "schemas",
    "sequences",
    "roles",
    "policies",
    "views",
    "_meta",
  ])
    if (!record(snapshot[category]))
      throw new Error(`Snapshot category ${category} is malformed`);
  const tables = snapshot.tables as Record<string, unknown>;
  const tableRows = catalogRows(result, catalog, "tablesAndColumns");
  const tableIdentityRows = new Map<string, DiagnosticRow[]>();
  for (const row of tableRows) {
    if (!["r", "p", "f"].includes(String(row.kind)) || row.ordinal == null)
      continue;
    const identity = fullIdentity(row.schema, row.name);
    const rows = tableIdentityRows.get(identity) ?? [];
    rows.push(row);
    tableIdentityRows.set(identity, rows);
  }
  const expectedTables = new Set(Object.keys(tables));
  const actualTables = new Set(tableIdentityRows.keys());
  for (const identity of expectedTables)
    if (!actualTables.has(identity))
      result.differences.push({
        path: `tables.${identity}`,
        expected: identity,
        observed: undefined,
        kind: "missing",
      });
  for (const identity of actualTables)
    if (!expectedTables.has(identity))
      result.differences.push({
        path: `tables.${identity}`,
        expected: undefined,
        observed: identity,
        kind: "extra",
      });

  const constraints = catalogRows(result, catalog, "constraints");
  result.observedNotNullConstraints = constraints.filter(
    (row) => row.kind === "n",
  );
  const indexes = catalogRows(result, catalog, "indexes");
  for (const [identity, unknownTable] of Object.entries(tables)) {
    if (!record(unknownTable)) {
      result.coverageGaps.push(`tables.${identity}:invalid-shape`);
      continue;
    }
    const table = unknownTable;
    addUnknownKeys(result, table, TABLE_KEYS, `tables.${identity}`);
    const nameSeparator = identity.indexOf(".");
    if (nameSeparator <= 0 || nameSeparator === identity.length - 1)
      result.coverageGaps.push(`tables.${identity}:identity-is-not-qualified`);
    compareValue(
      result,
      `tables.${identity}.name`,
      table.name,
      identity.slice(nameSeparator + 1),
    );
    for (const category of [
      "columns",
      "indexes",
      "foreignKeys",
      "compositePrimaryKeys",
      "uniqueConstraints",
      "policies",
      "checkConstraints",
    ])
      if (!record(table[category]))
        result.coverageGaps.push(
          `tables.${identity}.${category}:invalid-or-missing-object`,
        );
    const expectedSchema = canonicalSchema(table.schema);
    compareValue(
      result,
      `tables.${identity}.schema`,
      expectedSchema,
      identity.split(".")[0],
    );
    const rows = (tableIdentityRows.get(identity) ?? []).sort(
      (a, b) => Number(a.ordinal) - Number(b.ordinal),
    );
    const firstTableRow = rows[0];
    compareValue(
      result,
      `tables.${identity}.rowSecurity`,
      table.isRLSEnabled,
      firstTableRow?.row_security,
    );
    if (firstTableRow?.persistence !== "p")
      result.differences.push({
        path: `tables.${identity}.persistence`,
        expected: "permanent",
        observed: firstTableRow?.persistence,
        kind: "different",
      });
    const snapshotColumns = record(table.columns) ? table.columns : {};
    const actualColumnNames = rows.map((row) => String(row.column_name));
    compareValue(
      result,
      `tables.${identity}.columnOrder`,
      Object.keys(snapshotColumns),
      actualColumnNames,
    );
    const colByName = new Map(
      rows.map((row) => [String(row.column_name), row]),
    );
    for (const [columnName, unknownColumn] of Object.entries(snapshotColumns)) {
      if (!record(unknownColumn)) {
        result.coverageGaps.push(
          `tables.${identity}.columns.${columnName}:invalid-shape`,
        );
        continue;
      }
      const column = unknownColumn;
      addUnknownKeys(
        result,
        column,
        COLUMN_KEYS,
        `tables.${identity}.columns.${columnName}`,
      );
      const observed = colByName.get(columnName);
      if (!observed) continue;
      const path = `tables.${identity}.columns.${columnName}`;
      compareValue(result, `${path}.type`, column.type, observed.type);
      compareValue(
        result,
        `${path}.notNull`,
        column.notNull,
        observed.not_null,
      );
      compareValue(
        result,
        `${path}.default`,
        column.default ?? null,
        observed.default_expr ?? null,
      );
      const identityKind = record(column.identity)
        ? column.identity.type === "always"
          ? "a"
          : column.identity.type === "byDefault"
            ? "d"
            : "?"
        : "";
      const generatedKind = record(column.generated)
        ? column.generated.type === "stored"
          ? "s"
          : "?"
        : "";
      compareValue(
        result,
        `${path}.identity`,
        identityKind,
        observed.identity_kind || "",
      );
      compareValue(
        result,
        `${path}.generated`,
        generatedKind,
        observed.generated_kind || "",
      );
      if (record(column.generated))
        compareValue(
          result,
          `${path}.generatedExpression`,
          column.generated.as,
          observed.default_expr,
        );
      if (column.typeSchema !== undefined)
        result.coverageGaps.push(
          `${path}.typeSchema:catalog-type-schema-not-captured-separately`,
        );
      if (column.isUnique === true)
        result.coverageGaps.push(
          `${path}.isUnique:column-level-unique-origin-not-distinguished-by-current-catalog-projection`,
        );
      if (record(column.identity)) {
        const identitySequence = catalogRows(result, catalog, "sequences").find(
          (row) =>
            row.schema === expectedSchema &&
            row.owned_table === table.name &&
            row.owned_column === columnName,
        );
        if (!identitySequence) {
          result.differences.push({
            path: `${path}.identity.sequence`,
            expected: column.identity,
            observed: undefined,
            kind: "missing",
          });
        } else {
          const identityFields: Array<[string, string]> = [
            ["name", "name"],
            ["schema", "schema"],
            ["increment", "increment_by"],
            ["minValue", "min_value"],
            ["maxValue", "max_value"],
            ["startWith", "start_value"],
            ["cache", "cache_size"],
            ["cycle", "cycle"],
          ];
          for (const [snapshotKey, catalogKey] of identityFields)
            if (column.identity[snapshotKey] !== undefined)
              compareValue(
                result,
                `${path}.identity.${snapshotKey}`,
                String(column.identity[snapshotKey]),
                String(identitySequence[catalogKey]),
              );
        }
      }
      if (observed.collation != null)
        result.coverageGaps.push(
          `${path}.collation:catalog-has-collation-but-v7-column-projection-has-no-reviewed-normalization`,
        );
    }
    compareConstraintGroups(result, identity, table, constraints);
    compareIndexes(result, identity, table, indexes, colByName);
  }

  const enumRows = catalogRows(result, catalog, "enums");
  const expectedEnums = snapshot.enums as Record<string, unknown>;
  const actualEnums = new Map(
    enumRows.map((row) => [fullIdentity(row.schema, row.name), row.values]),
  );
  compareMapKeys(result, "enums", expectedEnums, actualEnums);
  for (const [key, value] of Object.entries(expectedEnums)) {
    if (!record(value)) {
      result.coverageGaps.push(`enums.${key}:invalid-shape`);
      continue;
    }
    compareValue(
      result,
      `enums.${key}.values`,
      value.values,
      actualEnums.get(key),
    );
  }

  const expectedSchemas = snapshot.schemas as Record<string, unknown>;
  const actualSchemas = new Map(
    catalogRows(result, catalog, "schemas")
      .filter((row) => row.name !== "public")
      .map((row) => [String(row.name), row]),
  );
  compareMapKeys(result, "schemas", expectedSchemas, actualSchemas);
  const expectedSequences = snapshot.sequences as Record<string, unknown>;
  const actualSequences = new Map(
    catalogRows(result, catalog, "sequences").map((row) => [
      fullIdentity(row.schema, row.name),
      row,
    ]),
  );
  compareMapKeys(result, "sequences", expectedSequences, actualSequences);
  for (const [identity, value] of Object.entries(expectedSequences)) {
    if (!record(value)) {
      result.coverageGaps.push(`sequences.${identity}:invalid-shape`);
      continue;
    }
    addUnknownKeys(
      result,
      value,
      new Set([
        "name",
        "schema",
        "startWith",
        "increment",
        "minValue",
        "maxValue",
        "cache",
        "cycle",
        "type",
        "owner",
      ]),
      `sequences.${identity}`,
    );
    const row = actualSequences.get(identity);
    if (!record(row)) continue;
    for (const [snapshotKey, catalogKey] of [
      ["name", "name"],
      ["schema", "schema"],
      ["startWith", "start_value"],
      ["increment", "increment_by"],
      ["minValue", "min_value"],
      ["maxValue", "max_value"],
      ["cache", "cache_size"],
      ["cycle", "cycle"],
    ])
      if (value[snapshotKey] !== undefined)
        compareValue(
          result,
          `sequences.${identity}.${snapshotKey}`,
          value[snapshotKey],
          row[catalogKey],
        );
  }
  const expectedViews = snapshot.views as Record<string, unknown>;
  const actualViews = new Map(
    catalogRows(result, catalog, "views").map((row) => [
      fullIdentity(row.schema, row.name),
      row,
    ]),
  );
  compareMapKeys(result, "views", expectedViews, actualViews);
  for (const [identity, value] of Object.entries(expectedViews)) {
    const row = actualViews.get(identity);
    if (!record(value) || !record(row)) {
      result.coverageGaps.push(`views.${identity}:invalid-shape`);
      continue;
    }
    addUnknownKeys(
      result,
      value,
      new Set([
        "name",
        "schema",
        "definition",
        "materialized",
        "isExisting",
        "with",
        "withNoData",
        "using",
        "tablespace",
        "columns",
      ]),
      `views.${identity}`,
    );
    compareValue(
      result,
      `views.${identity}.definition`,
      value.definition,
      row.definition,
    );
    compareValue(
      result,
      `views.${identity}.materialized`,
      value.materialized,
      row.kind === "m",
    );
  }
  const catalogPolicies = catalogRows(result, catalog, "policies");
  const expectedPolicies = new Map<string, unknown>();
  for (const [tableId, unknownTable] of Object.entries(tables)) {
    if (!record(unknownTable) || !record(unknownTable.policies)) continue;
    for (const [name, policy] of Object.entries(unknownTable.policies))
      expectedPolicies.set(`${tableId}.${name}`, policy);
  }
  const actualPolicies = new Map(
    catalogPolicies.map((row) => [
      `${fullIdentity(row.schema, row.table_name)}.${String(row.name)}`,
      row,
    ]),
  );
  for (const [identity, value] of expectedPolicies) {
    if (!actualPolicies.has(identity))
      result.differences.push({
        path: `policies.${identity}`,
        expected: value,
        observed: undefined,
        kind: "missing",
      });
  }
  for (const [identity, value] of actualPolicies) {
    if (!expectedPolicies.has(identity))
      result.differences.push({
        path: `policies.${identity}`,
        expected: undefined,
        observed: value,
        kind: "extra",
      });
  }
  for (const [identity, value] of expectedPolicies) {
    if (!record(value)) {
      result.coverageGaps.push(`policies.${identity}:invalid-shape`);
      continue;
    }
    addUnknownKeys(
      result,
      value,
      new Set([
        "name",
        "schema",
        "as",
        "for",
        "to",
        "using",
        "withCheck",
        "on",
      ]),
      `policies.${identity}`,
    );
    const actual = actualPolicies.get(identity);
    if (!record(actual)) continue;
    const commandName =
      {
        r: "SELECT",
        a: "INSERT",
        w: "UPDATE",
        d: "DELETE",
        all: "ALL",
      }[String(actual.command)] ?? "UNKNOWN";
    compareValue(
      result,
      `policies.${identity}.name`,
      value.name ?? identity.split(".").at(-1),
      actual.name,
    );
    compareValue(
      result,
      `policies.${identity}.as`,
      value.as ?? "PERMISSIVE",
      actual.permissive ? "PERMISSIVE" : "RESTRICTIVE",
    );
    compareValue(
      result,
      `policies.${identity}.for`,
      value.for ?? "ALL",
      commandName,
    );
    compareValue(
      result,
      `policies.${identity}.to`,
      value.to ?? ["public"],
      actual.roles,
    );
    compareValue(
      result,
      `policies.${identity}.using`,
      value.using ?? null,
      actual.using_expr ?? null,
    );
    compareValue(
      result,
      `policies.${identity}.withCheck`,
      value.withCheck ?? null,
      actual.check_expr ?? null,
    );
  }
  if (catalogRows(result, catalog, "userTypes").length)
    result.coverageGaps.push(
      "catalog.userTypes:nonempty-domain-range-type-category-not-represented-by-this-v7-comparator",
    );

  for (const category of ["schemas", "roles"])
    if (Object.keys(snapshot[category] as Record<string, unknown>).length)
      result.coverageGaps.push(
        `snapshot.${category}:nonempty-category-not-fully-modeled`,
      );
  if (Object.keys(snapshot.schemas as Record<string, unknown>).length)
    result.coverageGaps.push(
      "snapshot.schemas:nonempty-schema-properties-not-fully-modeled",
    );
  if (Object.keys(snapshot.policies as Record<string, unknown>).length)
    result.coverageGaps.push(
      "snapshot.policies:nonempty-root-policy-category-not-fully-modeled",
    );
  if (record(snapshot.internal)) {
    const internal = snapshot.internal;
    if (Object.keys(internal).some((key) => key !== "tables"))
      result.coverageGaps.push("snapshot.internal:unknown-fields");
    if (record(internal.tables) && Object.keys(internal.tables).length)
      result.coverageGaps.push(
        "snapshot.internal.tables:nonempty-tool-internals",
      );
    if (internal.tables !== undefined && !record(internal.tables))
      result.coverageGaps.push("snapshot.internal.tables:invalid-shape");
  }
  if (snapshot.internal !== undefined && !record(snapshot.internal))
    result.coverageGaps.push("snapshot.internal:invalid-shape");
  const meta = snapshot._meta as Record<string, unknown>;
  if (
    Object.keys(meta).some(
      (key) => !["columns", "schemas", "tables"].includes(key),
    )
  )
    result.coverageGaps.push("snapshot._meta:unknown-category");
  for (const key of ["columns", "schemas", "tables"])
    if (!record(meta[key]))
      result.coverageGaps.push(`snapshot._meta.${key}:invalid-shape`);
  if (result.differences.length) result.verdict = "FAIL";
  else if (result.coverageGaps.length) result.verdict = "INCOMPLETE";
  else result.verdict = "PASS";
  return result;
}
