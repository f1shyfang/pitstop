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
  observedTriggers: DiagnosticRow[];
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

function requireString(value: unknown, label: string): void {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
}

function requireBoolean(value: unknown, label: string): void {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
}

function requireStringArray(value: unknown, label: string): void {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    throw new Error(`${label} must be an array of strings`);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!record(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireCatalogRows(
  catalog: Record<string, unknown>,
  category: string,
): DiagnosticRow[] {
  const rows = catalog[category];
  if (!Array.isArray(rows) || !rows.every(record))
    throw new Error(`catalog.${category} must be an array of objects`);
  return rows;
}

function assertUniqueRows(
  rows: DiagnosticRow[],
  identity: (row: DiagnosticRow) => string,
  label: string,
): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = identity(row);
    if (seen.has(key))
      throw new Error(`${label} has duplicate identity ${key}`);
    seen.add(key);
  }
}

const CATALOG_ROW_KEYS: Record<string, Set<string>> = {
  schemas: new Set(["name", "owner"]),
  drizzleInfrastructure: new Set(),
  tablesAndColumns: new Set([
    "schema",
    "name",
    "kind",
    "persistence",
    "row_security",
    "force_row_security",
    "ordinal",
    "column_name",
    "type",
    "not_null",
    "default_expr",
    "identity_kind",
    "generated_kind",
    "collation",
  ]),
  enums: new Set(["schema", "name", "values"]),
  userTypes: new Set(),
  constraints: new Set([
    "schema",
    "table_name",
    "name",
    "kind",
    "definition",
    "deferrable",
    "initially_deferred",
    "validated",
    "columns",
    "target_columns",
    "target",
    "update_action",
    "delete_action",
    "match_type",
  ]),
  indexes: new Set([
    "schema",
    "table_name",
    "name",
    "definition",
    "method",
    "unique",
    "primary",
    "valid",
    "ready",
    "key_attribute_count",
    "attribute_count",
    "predicate",
    "expressions",
    "operator_classes",
    "options",
    "key_elements",
    "included_columns",
    "owned_by_constraint",
  ]),
  sequences: new Set(),
  views: new Set(),
  policies: new Set(),
  triggers: new Set(["schema", "table_name", "name", "definition", "enabled"]),
  extensions: new Set(["name", "version", "schema"]),
};

function validateCatalogShape(
  result: SnapshotParityResult,
  catalog: Record<string, unknown>,
): void {
  for (const category of Object.keys(CATALOG_ROW_KEYS)) {
    const rows = requireCatalogRows(catalog, category);
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const path = `catalog.${category}[${index}]`;
      addUnknownKeys(result, row, CATALOG_ROW_KEYS[category], path);
      if (category === "tablesAndColumns") {
        requireString(row.schema, `${path}.schema`);
        requireString(row.name, `${path}.name`);
        requireString(row.kind, `${path}.kind`);
        requireString(row.persistence, `${path}.persistence`);
        requireBoolean(row.row_security, `${path}.row_security`);
        requireBoolean(row.force_row_security, `${path}.force_row_security`);
        if (!Number.isInteger(row.ordinal))
          throw new Error(`${path}.ordinal must be an integer`);
        requireString(row.column_name, `${path}.column_name`);
        requireString(row.type, `${path}.type`);
        if (!["r", "p", "f"].includes(String(row.kind)))
          throw new Error(`${path}.kind is not a captured table relation kind`);
        requireBoolean(row.not_null, `${path}.not_null`);
        if (row.default_expr !== null && typeof row.default_expr !== "string")
          throw new Error(`${path}.default_expr must be string or null`);
        requireString(row.identity_kind, `${path}.identity_kind`);
        requireString(row.generated_kind, `${path}.generated_kind`);
        if (row.collation !== null && typeof row.collation !== "string")
          throw new Error(`${path}.collation must be string or null`);
      } else if (category === "constraints") {
        for (const field of [
          "schema",
          "table_name",
          "name",
          "kind",
          "definition",
          "update_action",
          "delete_action",
          "match_type",
        ])
          requireString(row[field], `${path}.${field}`);
        for (const field of ["deferrable", "initially_deferred", "validated"])
          requireBoolean(row[field], `${path}.${field}`);
        requireStringArray(row.columns, `${path}.columns`);
        if (row.target_columns !== null)
          requireStringArray(row.target_columns, `${path}.target_columns`);
        if (row.target !== null) requireString(row.target, `${path}.target`);
        if (!["n", "f", "c", "p", "u", "x"].includes(String(row.kind)))
          throw new Error(`${path}.kind is not a captured constraint kind`);
        if (
          row.kind === "f" &&
          (typeof row.target !== "string" || !Array.isArray(row.target_columns))
        )
          throw new Error(
            `${path} foreign-key target identity and columns are required`,
          );
      } else if (category === "indexes") {
        for (const field of [
          "schema",
          "table_name",
          "name",
          "definition",
          "method",
        ])
          requireString(row[field], `${path}.${field}`);
        for (const field of ["unique", "primary", "valid", "ready"])
          requireBoolean(row[field], `${path}.${field}`);
        for (const field of ["key_attribute_count", "attribute_count"])
          if (!Number.isInteger(row[field]))
            throw new Error(`${path}.${field} must be an integer`);
        const keys = row.key_elements;
        if (!Array.isArray(keys) || !keys.every(record))
          throw new Error(`${path}.key_elements must be an array of objects`);
        for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
          const key = keys[keyIndex];
          const keyPath = `${path}.key_elements[${keyIndex}]`;
          addUnknownKeys(
            result,
            key,
            new Set([
              "column",
              "position",
              "descending",
              "expression",
              "nulls_first",
            ]),
            keyPath,
          );
          if (key.column !== null)
            requireString(key.column, `${keyPath}.column`);
          if (!Number.isInteger(key.position))
            throw new Error(`${keyPath}.position must be an integer`);
          requireBoolean(key.descending, `${keyPath}.descending`);
          requireString(key.expression, `${keyPath}.expression`);
          requireBoolean(key.nulls_first, `${keyPath}.nulls_first`);
          if (key.position !== keyIndex + 1)
            throw new Error(`${keyPath}.position is not in captured key order`);
        }
        for (const field of [
          "predicate",
          "expressions",
          "included_columns",
          "owned_by_constraint",
        ])
          if (
            row[field] !== null &&
            typeof row[field] !== "string" &&
            !Array.isArray(row[field])
          )
            throw new Error(`${path}.${field} has an invalid type`);
        if (
          row.owned_by_constraint !== null &&
          typeof row.owned_by_constraint !== "string"
        )
          throw new Error(`${path}.owned_by_constraint must be string or null`);
        if (
          row.included_columns !== null &&
          (!Array.isArray(row.included_columns) ||
            !row.included_columns.every(record))
        )
          throw new Error(
            `${path}.included_columns must be object array or null`,
          );
        if (Array.isArray(row.included_columns))
          for (
            let includeIndex = 0;
            includeIndex < row.included_columns.length;
            includeIndex += 1
          ) {
            const included = row.included_columns[includeIndex];
            const includePath = `${path}.included_columns[${includeIndex}]`;
            addUnknownKeys(
              result,
              included,
              new Set(["position", "column", "expression"]),
              includePath,
            );
            if (!Number.isInteger(included.position))
              throw new Error(`${includePath}.position must be an integer`);
            if (typeof included.column !== "string")
              throw new Error(`${includePath}.column must be a string`);
            if (typeof included.expression !== "string")
              throw new Error(`${includePath}.expression must be a string`);
          }
        if (row.expressions !== null && typeof row.expressions !== "string")
          throw new Error(`${path}.expressions must be string or null`);
        if (
          !Array.isArray(row.operator_classes) ||
          !row.operator_classes.every((item) => typeof item === "string")
        )
          throw new Error(
            `${path}.operator_classes must be an array of strings`,
          );
        if (!Array.isArray(row.options) || !row.options.every(Number.isInteger))
          throw new Error(`${path}.options must be an array of integers`);
        if (
          row.operator_classes.length !== keys.length ||
          row.options.length !== Number(row.key_attribute_count)
        )
          throw new Error(
            `${path} index vectors do not match their captured cardinalities`,
          );
      } else if (category === "triggers") {
        for (const field of [
          "schema",
          "table_name",
          "name",
          "definition",
          "enabled",
        ])
          requireString(row[field], `${path}.${field}`);
      } else if (category === "extensions") {
        for (const field of ["name", "version", "schema"])
          requireString(row[field], `${path}.${field}`);
      } else if (category === "schemas") {
        requireString(row.name, `${path}.name`);
        requireString(row.owner, `${path}.owner`);
      } else if (category === "enums") {
        requireString(row.schema, `${path}.schema`);
        requireString(row.name, `${path}.name`);
        requireStringArray(row.values, `${path}.values`);
      }
    }
  }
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
  const constraintNames = new Set<string>();
  for (const row of tableConstraints) {
    const name = String(row.name);
    if (constraintNames.has(name))
      throw new Error(
        `${tableId}: duplicate catalog constraint identity ${name}`,
      );
    constraintNames.add(name);
  }

  const foreignKeys = tableConstraints.filter((row) => row.kind === "f");
  const expectedFks = requireRecord(
    table.foreignKeys,
    `${tableId}.foreignKeys`,
  );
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
    if (!record(expectedValue))
      throw new Error(`${tableId}.foreignKeys.${name} must be an object`);
    addUnknownKeys(
      result,
      expectedValue,
      new Set([
        "name",
        "tableFrom",
        "columnsFrom",
        "tableTo",
        "schemaTo",
        "columnsTo",
        "onUpdate",
        "onDelete",
        "validated",
        "deferrable",
        "initiallyDeferred",
      ]),
      `${tableId}.foreignKeys.${name}`,
    );
    for (const field of [
      "name",
      "tableFrom",
      "tableTo",
      "onUpdate",
      "onDelete",
    ])
      requireString(
        expectedValue[field] ?? (field === "name" ? name : undefined),
        `${tableId}.foreignKeys.${name}.${field}`,
      );
    requireStringArray(
      expectedValue.columnsFrom,
      `${tableId}.foreignKeys.${name}.columnsFrom`,
    );
    requireStringArray(
      expectedValue.columnsTo,
      `${tableId}.foreignKeys.${name}.columnsTo`,
    );
    if (expectedValue.schemaTo !== undefined)
      requireString(
        expectedValue.schemaTo,
        `${tableId}.foreignKeys.${name}.schemaTo`,
      );
    if (expectedValue.validated !== undefined)
      requireBoolean(
        expectedValue.validated,
        `${tableId}.foreignKeys.${name}.validated`,
      );
    if (expectedValue.deferrable !== undefined)
      requireBoolean(
        expectedValue.deferrable,
        `${tableId}.foreignKeys.${name}.deferrable`,
      );
    if (expectedValue.initiallyDeferred !== undefined)
      requireBoolean(
        expectedValue.initiallyDeferred,
        `${tableId}.foreignKeys.${name}.initiallyDeferred`,
      );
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
      expectedValue.initiallyDeferred !== undefined ||
      foreignKeys.find((row) => row.name === name)?.deferrable === true ||
      foreignKeys.find((row) => row.name === name)?.initially_deferred === true
    )
      result.coverageGaps.push(
        `${tableId}.foreignKeys.${name}:snapshot-v7-does-not-represent-deferrability`,
      );
    if (foreignKeys.find((row) => row.name === name)?.match_type !== "s")
      result.coverageGaps.push(
        `${tableId}.foreignKeys.${name}:non-simple-match-type-is-not-represented-in-v7`,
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
  const expectedChecks = requireRecord(
    table.checkConstraints,
    `${tableId}.checkConstraints`,
  );
  compareMapKeys(
    result,
    `${tableId}.checkConstraints`,
    expectedChecks,
    actualChecks,
  );
  for (const [name, expectedValue] of Object.entries(expectedChecks)) {
    if (!record(expectedValue))
      throw new Error(`${tableId}.checkConstraints.${name} must be an object`);
    addUnknownKeys(
      result,
      expectedValue,
      new Set(["name", "value"]),
      `${tableId}.checkConstraints.${name}`,
    );
    if (expectedValue.name !== undefined)
      requireString(
        expectedValue.name,
        `${tableId}.checkConstraints.${name}.name`,
      );
    requireString(
      expectedValue.value,
      `${tableId}.checkConstraints.${name}.value`,
    );
    if (expectedValue.name !== undefined)
      compareValue(
        result,
        `${tableId}.checkConstraints.${name}.name`,
        expectedValue.name,
        name,
      );
    compareValue(
      result,
      `${tableId}.checkConstraints.${name}.value`,
      expectedValue.value,
      actualChecks.get(name),
    );
  }

  const primary = tableConstraints.filter((row) => row.kind === "p");
  const expectedPrimaryColumns = Object.entries(
    record(table.columns) ? table.columns : {},
  )
    .filter(([, column]) => record(column) && column.primaryKey === true)
    .map(([name]) => name);
  const primaryNames = requireRecord(
    table.compositePrimaryKeys,
    `${tableId}.compositePrimaryKeys`,
  );
  const expectedComposite = Object.entries(primaryNames).map(
    ([name, item]) => ({
      name,
      columns: (() => {
        if (!record(item))
          throw new Error(
            `${tableId}.compositePrimaryKeys.${name} must be an object`,
          );
        addUnknownKeys(
          result,
          item,
          new Set(["name", "columns"]),
          `${tableId}.compositePrimaryKeys.${name}`,
        );
        requireStringArray(
          item.columns,
          `${tableId}.compositePrimaryKeys.${name}.columns`,
        );
        if (item.name !== undefined)
          requireString(
            item.name,
            `${tableId}.compositePrimaryKeys.${name}.name`,
          );
        if (item.name !== undefined)
          compareValue(
            result,
            `${tableId}.compositePrimaryKeys.${name}.name`,
            item.name,
            name,
          );
        return item.columns as string[];
      })(),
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
  const uniqueDefinitions = requireRecord(
    table.uniqueConstraints,
    `${tableId}.uniqueConstraints`,
  );
  const expectedUnique = Object.fromEntries(
    Object.entries(uniqueDefinitions).map(([name, item]) => {
      if (!record(item))
        throw new Error(
          `${tableId}.uniqueConstraints.${name} must be an object`,
        );
      addUnknownKeys(
        result,
        item,
        new Set(["name", "columns", "nullsNotDistinct"]),
        `${tableId}.uniqueConstraints.${name}`,
      );
      requireStringArray(
        item.columns,
        `${tableId}.uniqueConstraints.${name}.columns`,
      );
      if (item.name !== undefined)
        requireString(item.name, `${tableId}.uniqueConstraints.${name}.name`);
      if (item.nullsNotDistinct !== undefined)
        requireBoolean(
          item.nullsNotDistinct,
          `${tableId}.uniqueConstraints.${name}.nullsNotDistinct`,
        );
      return [name, item.columns];
    }),
  );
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
  constraints: DiagnosticRow[],
): void {
  const tableIndexes = indexes.filter(
    (row) => fullIdentity(row.schema, row.table_name) === tableId,
  );
  const seenNames = new Set<string>();
  for (const row of tableIndexes) {
    const name = String(row.name);
    if (seenNames.has(name))
      throw new Error(`${tableId}: duplicate catalog index identity ${name}`);
    seenNames.add(name);
  }
  const actual = tableIndexes.filter((row) => row.owned_by_constraint == null);
  const byName = new Map(actual.map((row) => [String(row.name), row]));
  const expected = requireRecord(table.indexes, `${tableId}.indexes`);
  compareMapKeys(result, `${tableId}.indexes`, expected, byName);
  for (const [name, value] of Object.entries(expected)) {
    if (!record(value))
      throw new Error(`${tableId}.indexes.${name} must be an object`);
    addUnknownKeys(
      result,
      value,
      new Set([
        "name",
        "columns",
        "isUnique",
        "method",
        "where",
        "concurrently",
        "with",
      ]),
      `${tableId}.indexes.${name}`,
    );
    if (value.name !== undefined)
      requireString(value.name, `${tableId}.indexes.${name}.name`);
    requireBoolean(value.isUnique, `${tableId}.indexes.${name}.isUnique`);
    requireString(value.method, `${tableId}.indexes.${name}.method`);
    if (value.where !== undefined && value.where !== null)
      requireString(value.where, `${tableId}.indexes.${name}.where`);
    requireString(value.name ?? name, `${tableId}.indexes.${name}.name`);
    if (!Array.isArray(value.columns))
      throw new Error(`${tableId}.indexes.${name}.columns must be an array`);
    if (value.name !== undefined)
      compareValue(result, `${tableId}.indexes.${name}.name`, value.name, name);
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
    const expectedKeys = value.columns;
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
      if (!record(key))
        throw new Error(
          `${tableId}.indexes.${name}.columns[${i}] must be an object`,
        );
      addUnknownKeys(
        result,
        key,
        new Set(["expression", "isExpression", "asc", "nulls", "opclass"]),
        `${tableId}.indexes.${name}.columns[${i}]`,
      );
      requireString(
        key.expression,
        `${tableId}.indexes.${name}.columns[${i}].expression`,
      );
      requireBoolean(
        key.isExpression,
        `${tableId}.indexes.${name}.columns[${i}].isExpression`,
      );
      requireBoolean(key.asc, `${tableId}.indexes.${name}.columns[${i}].asc`);
      if (
        key.nulls !== undefined &&
        key.nulls !== "first" &&
        key.nulls !== "last"
      )
        throw new Error(
          `${tableId}.indexes.${name}.columns[${i}].nulls must be first or last`,
        );
      if (key.opclass !== undefined)
        requireString(
          key.opclass,
          `${tableId}.indexes.${name}.columns[${i}].opclass`,
        );
      const keyPath = `${tableId}.indexes.${name}.columns[${i}]`;
      const expression = key.expression;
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
    compareValue(
      result,
      `${tableId}.indexes.${name}.valid`,
      true,
      observed.valid,
    );
    compareValue(
      result,
      `${tableId}.indexes.${name}.ready`,
      true,
      observed.ready,
    );
    compareValue(
      result,
      `${tableId}.indexes.${name}.keyAttributeCount`,
      expectedKeys.length,
      observed.key_attribute_count,
    );
    const includedColumns = Array.isArray(observed.included_columns)
      ? observed.included_columns
      : [];
    compareValue(
      result,
      `${tableId}.indexes.${name}.attributeCount`,
      expectedKeys.length + includedColumns.length,
      observed.attribute_count,
    );
    const expectedOptions = expectedKeys.map((key) => {
      if (!record(key)) return -1;
      const descending = key.asc === false ? 1 : 0;
      const nullsFirst =
        (key.nulls ?? (key.asc === false ? "first" : "last")) === "first"
          ? 2
          : 0;
      return descending | nullsFirst;
    });
    compareValue(
      result,
      `${tableId}.indexes.${name}.options`,
      expectedOptions,
      observed.options,
    );
    if (
      observed.expressions !== null &&
      !expectedKeys.some((key) => record(key) && key.isExpression)
    )
      result.coverageGaps.push(
        `${tableId}.indexes.${name}.expressions:catalog-expression-summary-has-no-snapshot-expression-key`,
      );
    const included = Array.isArray(observed.included_columns)
      ? observed.included_columns
      : [];
    if (included.length)
      result.coverageGaps.push(
        `${tableId}.indexes.${name}:snapshot-format-does-not-encode-included-columns`,
      );
  }
  const actualConstraints = tableIndexes.filter(
    (row) => row.owned_by_constraint != null,
  );
  for (const row of actualConstraints) {
    const owner = String(row.owned_by_constraint);
    const owners = constraints.filter(
      (constraint) =>
        fullIdentity(constraint.schema, constraint.table_name) === tableId &&
        constraint.name === owner,
    );
    if (
      owners.length !== 1 ||
      !["p", "u", "x"].includes(String(owners[0]?.kind))
    )
      result.differences.push({
        path: `${tableId}.indexes.${String(row.name)}.owned_by_constraint`,
        expected:
          "exactly one primary/unique/exclusion constraint on this table",
        observed: owners,
        kind: "different",
      });
    else {
      compareValue(
        result,
        `${tableId}.indexes.${String(row.name)}.primary`,
        owners[0].kind === "p",
        row.primary,
      );
      compareValue(
        result,
        `${tableId}.indexes.${String(row.name)}.unique`,
        owners[0].kind === "p" || owners[0].kind === "u",
        row.unique,
      );
      compareValue(
        result,
        `${tableId}.indexes.${String(row.name)}.constraintColumns`,
        owners[0].columns,
        (Array.isArray(row.key_elements) ? row.key_elements : []).map((key) =>
          record(key) ? key.column : undefined,
        ),
      );
    }
    if (owner !== String(row.name))
      result.differences.push({
        path: `${tableId}.indexes.${String(row.name)}.owned_by_constraint`,
        expected: row.name,
        observed: owner,
        kind: "different",
      });
    const expectedOwner =
      owner in
        (record(table.compositePrimaryKeys)
          ? table.compositePrimaryKeys
          : {}) ||
      owner in
        (record(table.uniqueConstraints) ? table.uniqueConstraints : {}) ||
      Object.entries(record(table.columns) ? table.columns : {}).some(
        ([column, value]) =>
          record(value) &&
          value.primaryKey === true &&
          `${tableId.slice(tableId.indexOf(".") + 1)}_pkey` === owner &&
          column ===
            (Array.isArray(row.key_elements) && record(row.key_elements[0])
              ? row.key_elements[0].column
              : undefined),
      ) ||
      (owners[0]?.kind === "p" &&
        Object.values(record(table.columns) ? table.columns : {}).some(
          (value) => record(value) && value.primaryKey === true,
        )) ||
      (owners[0]?.kind === "u" &&
        Object.values(record(table.columns) ? table.columns : {}).some(
          (value) => record(value) && value.isUnique === true,
        ));
    if (!expectedOwner)
      result.differences.push({
        path: `${tableId}.indexes.${String(row.name)}.owned_by_constraint`,
        expected: "a snapshot primary/unique constraint",
        observed: owner,
        kind: "extra",
      });
    else if (
      owners[0]?.kind === "p" &&
      Object.keys(
        record(table.compositePrimaryKeys) ? table.compositePrimaryKeys : {},
      ).length === 0
    )
      result.coverageGaps.push(
        `${tableId}.indexes.${String(row.name)}.owned_by_constraint:single-column-primary-constraint-name-not-recorded-in-snapshot-v7`,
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
    observedTriggers: [],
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
  validateCatalogShape(result, catalog);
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
  for (const [identity, rows] of tableIdentityRows) {
    const ordinals = rows.map((row) => Number(row.ordinal));
    const columnsSeen = new Set<string>();
    for (const row of rows) {
      const column = String(row.column_name);
      if (columnsSeen.has(column))
        throw new Error(
          `catalog table ${identity} has duplicate column ${column}`,
        );
      columnsSeen.add(column);
    }
    if (new Set(ordinals).size !== ordinals.length)
      throw new Error(
        `catalog table ${identity} has duplicate column ordinals`,
      );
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
  result.observedTriggers = catalogRows(result, catalog, "triggers");
  for (const trigger of result.observedTriggers)
    result.coverageGaps.push(
      `catalog.triggers.${String(trigger.schema)}.${String(trigger.table_name)}.${String(trigger.name)}:snapshot-v7-has-no-trigger-model; observed definition retained; qualified function/body evidence missing`,
    );
  for (const [identity, unknownTable] of Object.entries(tables)) {
    if (!record(unknownTable))
      throw new Error(`snapshot.tables.${identity} must be an object`);
    const table = unknownTable;
    addUnknownKeys(result, table, TABLE_KEYS, `tables.${identity}`);
    const nameSeparator = identity.indexOf(".");
    if (nameSeparator <= 0 || nameSeparator === identity.length - 1)
      throw new Error(`snapshot table identity ${identity} is not qualified`);
    requireString(table.name, `snapshot.tables.${identity}.name`);
    requireString(table.schema, `snapshot.tables.${identity}.schema`);
    requireBoolean(
      table.isRLSEnabled,
      `snapshot.tables.${identity}.isRLSEnabled`,
    );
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
      requireRecord(table[category], `snapshot.tables.${identity}.${category}`);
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
    result.coverageGaps.push(
      `tables.${identity}.forceRowSecurity:${String(firstTableRow?.force_row_security)}-is-captured-but-not-represented-in-v7`,
    );
    if (firstTableRow?.persistence !== "p")
      result.differences.push({
        path: `tables.${identity}.persistence`,
        expected: "permanent",
        observed: firstTableRow?.persistence,
        kind: "different",
      });
    const snapshotColumns = requireRecord(
      table.columns,
      `snapshot.tables.${identity}.columns`,
    );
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
      if (!record(unknownColumn))
        throw new Error(
          `snapshot column ${identity}.${columnName} must be an object`,
        );
      const column = unknownColumn;
      addUnknownKeys(
        result,
        column,
        COLUMN_KEYS,
        `tables.${identity}.columns.${columnName}`,
      );
      const path = `tables.${identity}.columns.${columnName}`;
      requireString(column.name, `${path}.name`);
      compareValue(result, `${path}.name`, column.name, columnName);
      requireString(column.type, `${path}.type`);
      requireBoolean(column.primaryKey, `${path}.primaryKey`);
      requireBoolean(column.notNull, `${path}.notNull`);
      if (
        column.default !== undefined &&
        column.default !== null &&
        typeof column.default !== "string" &&
        typeof column.default !== "boolean" &&
        !(typeof column.default === "number" && Number.isFinite(column.default))
      )
        throw new Error(
          `${path}.default must be a string, boolean, or finite number`,
        );
      if (column.identity !== undefined) {
        const identityValue = requireRecord(
          column.identity,
          `${path}.identity`,
        );
        addUnknownKeys(
          result,
          identityValue,
          new Set([
            "type",
            "name",
            "schema",
            "increment",
            "minValue",
            "maxValue",
            "startWith",
            "cache",
            "cycle",
          ]),
          `${path}.identity`,
        );
      }
      if (column.generated !== undefined) {
        const generatedValue = requireRecord(
          column.generated,
          `${path}.generated`,
        );
        addUnknownKeys(
          result,
          generatedValue,
          new Set(["type", "as"]),
          `${path}.generated`,
        );
      }
      const observed = colByName.get(columnName);
      if (!observed) continue;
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
      if (
        typeof column.default !== "undefined" &&
        column.default !== null &&
        typeof column.default !== "string"
      )
        result.coverageGaps.push(
          `${path}.default:JSON-scalar-vs-catalog-expression-preserved-without-normalization`,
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
    compareIndexes(result, identity, table, indexes, colByName, constraints);
  }

  const enumRows = catalogRows(result, catalog, "enums");
  const expectedEnums = snapshot.enums as Record<string, unknown>;
  assertUniqueRows(
    enumRows,
    (row) => fullIdentity(row.schema, row.name),
    "catalog enums",
  );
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
    (() => {
      const allRows = catalogRows(result, catalog, "schemas");
      assertUniqueRows(allRows, (row) => String(row.name), "catalog schemas");
      const rows = allRows.filter((row) => row.name !== "public");
      return rows;
    })()
      .filter((row) => row.name !== "public")
      .map((row) => [String(row.name), row]),
  );
  compareMapKeys(result, "schemas", expectedSchemas, actualSchemas);
  const expectedSequences = snapshot.sequences as Record<string, unknown>;
  const actualSequences = new Map(
    (() => {
      const rows = catalogRows(result, catalog, "sequences");
      assertUniqueRows(
        rows,
        (row) => fullIdentity(row.schema, row.name),
        "catalog sequences",
      );
      return rows;
    })().map((row) => [fullIdentity(row.schema, row.name), row]),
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
    (() => {
      const rows = catalogRows(result, catalog, "views");
      assertUniqueRows(
        rows,
        (row) => fullIdentity(row.schema, row.name),
        "catalog views",
      );
      return rows;
    })().map((row) => [fullIdentity(row.schema, row.name), row]),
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
    (() => {
      assertUniqueRows(
        catalogPolicies,
        (row) =>
          `${fullIdentity(row.schema, row.table_name)}.${String(row.name)}`,
        "catalog policies",
      );
      return catalogPolicies;
    })().map((row) => [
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
