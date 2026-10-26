import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RECOVERY_SOURCE, sha256 } from "./manifest";
import {
  A2_HARNESS_COMMIT,
  assertDatabaseBinding,
  assertEvidenceValue,
  assertFileHash,
  parseJson,
  parseSnapshotAndJournal,
  renderParityMarkdown,
  runParityReport,
  validateRelativeArtifactPath,
  validateRootSummaryBindings,
  validateSummaryPrefixRow,
} from "./parity-report";
import { compareSnapshotToCatalog } from "./snapshot-parity";

type TestColumn = {
  name: string;
  type: string;
  primaryKey: boolean;
  notNull: boolean;
  default?: string | number | boolean | null;
  [key: string]: unknown;
};
type TestIndexKey = {
  expression: string;
  isExpression: boolean;
  asc: boolean;
  nulls?: string;
  opclass?: string;
};
type TestIndex = {
  name: string;
  columns: TestIndexKey[];
  isUnique: boolean;
  method: string;
  where?: string;
};
type TestTable = {
  name: string;
  schema: string;
  columns: Record<string, TestColumn>;
  indexes: Record<string, TestIndex>;
  foreignKeys: Record<string, unknown>;
  compositePrimaryKeys: Record<string, unknown>;
  uniqueConstraints: Record<string, unknown>;
  policies: Record<string, unknown>;
  checkConstraints: Record<string, unknown>;
  isRLSEnabled: boolean;
  [key: string]: unknown;
};
type TestSnapshot = {
  version: string;
  dialect: string;
  tables: Record<string, TestTable>;
  [key: string]: unknown;
};
type TestCatalog = {
  constraints: Array<Record<string, unknown>>;
  indexes: Array<Record<string, unknown>>;
  tablesAndColumns: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

function fixture() {
  const snapshot: TestSnapshot = {
    id: "snapshot-a",
    prevId: "",
    version: "7",
    dialect: "postgresql",
    tables: {
      "public.items": {
        name: "items",
        schema: "public",
        columns: {
          id: { name: "id", type: "uuid", primaryKey: false, notNull: true },
          value: {
            name: "value",
            type: "text",
            primaryKey: false,
            notNull: true,
            default: "'ok'::text",
          },
        },
        indexes: {
          items_value_idx: {
            name: "items_value_idx",
            columns: [
              {
                expression: "value",
                isExpression: false,
                asc: true,
                nulls: "last",
                opclass: "text_ops",
              },
              {
                expression: "id",
                isExpression: false,
                asc: true,
                nulls: "last",
                opclass: "uuid_ops",
              },
            ],
            isUnique: false,
            method: "btree",
            where: undefined,
          },
        },
        foreignKeys: {},
        compositePrimaryKeys: {
          items_pkey: { name: "items_pkey", columns: ["id", "value"] },
        },
        uniqueConstraints: {},
        policies: {},
        checkConstraints: {
          items_value_check: {
            name: "items_value_check",
            value: "value <> ''",
          },
        },
        isRLSEnabled: false,
      },
    },
    enums: {},
    schemas: {},
    sequences: {},
    roles: {},
    policies: {},
    views: {},
    _meta: { columns: {}, schemas: {}, tables: {} },
  };
  const catalog: TestCatalog = {
    schemas: [{ name: "public", owner: "pg_database_owner" }],
    drizzleInfrastructure: [],
    tablesAndColumns: [
      {
        schema: "public",
        name: "items",
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: 1,
        column_name: "id",
        type: "uuid",
        not_null: true,
        default_expr: null,
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
      {
        schema: "public",
        name: "items",
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: 2,
        column_name: "value",
        type: "text",
        not_null: true,
        default_expr: "'ok'::text",
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
    ],
    constraints: [
      {
        schema: "public",
        table_name: "items",
        name: "items_pkey",
        kind: "p",
        columns: ["id", "value"],
        definition: "PRIMARY KEY (id)",
        deferrable: false,
        initially_deferred: false,
        validated: true,
        target: null,
        target_columns: null,
        update_action: " ",
        delete_action: " ",
        match_type: " ",
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_value_check",
        kind: "c",
        columns: ["value"],
        definition: "CHECK (value <> '')",
        deferrable: false,
        initially_deferred: false,
        validated: true,
        target: null,
        target_columns: null,
        update_action: " ",
        delete_action: " ",
        match_type: " ",
      },
    ],
    indexes: [
      {
        schema: "public",
        table_name: "items",
        name: "items_pkey",
        method: "btree",
        unique: true,
        primary: true,
        valid: true,
        ready: true,
        key_attribute_count: 2,
        attribute_count: 2,
        definition:
          "CREATE UNIQUE INDEX items_pkey ON public.items (id, value)",
        expressions: null,
        options: [0, 0],
        owned_by_constraint: "items_pkey",
        key_elements: [
          {
            column: "id",
            position: 1,
            expression: "id",
            descending: false,
            nulls_first: false,
          },
          {
            column: "value",
            position: 2,
            expression: "value",
            descending: false,
            nulls_first: false,
          },
        ],
        included_columns: null,
        operator_classes: ["uuid_ops", "text_ops"],
        predicate: null,
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_value_idx",
        method: "btree",
        unique: false,
        primary: false,
        valid: true,
        ready: true,
        key_attribute_count: 2,
        attribute_count: 2,
        definition:
          "CREATE INDEX items_value_idx ON public.items USING btree (value, id)",
        expressions: null,
        options: [0, 0],
        owned_by_constraint: null,
        key_elements: [
          {
            column: "value",
            position: 1,
            expression: "value",
            descending: false,
            nulls_first: false,
          },
          {
            column: "id",
            position: 2,
            expression: "id",
            descending: false,
            nulls_first: false,
          },
        ],
        included_columns: null,
        operator_classes: ["text_ops", "uuid_ops"],
        predicate: null,
      },
    ],
    enums: [],
    sequences: [],
    views: [],
    policies: [],
    userTypes: [],
    triggers: [],
    extensions: [],
  };
  return { snapshot, catalog };
}

function compare() {
  const { snapshot, catalog } = fixture();
  return compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
}

function usersOrderFixture(snapshotOrder: string[], catalogOrder: string[]) {
  const { snapshot, catalog } = fixture();
  const column = (name: string): TestColumn => ({
    name,
    type: "text",
    primaryKey: false,
    notNull: false,
  });
  snapshot.tables = {
    "public.users": {
      name: "users",
      schema: "public",
      columns: Object.fromEntries(
        snapshotOrder.map((name) => [name, column(name)]),
      ),
      indexes: {},
      foreignKeys: {},
      compositePrimaryKeys: {},
      uniqueConstraints: {},
      policies: {},
      checkConstraints: {},
      isRLSEnabled: false,
    },
  };
  catalog.tablesAndColumns = catalogOrder.map((column_name, index) => ({
    schema: "public",
    name: "users",
    kind: "r",
    persistence: "p",
    row_security: false,
    force_row_security: false,
    ordinal: index + 1,
    column_name,
    type: "text",
    not_null: false,
    default_expr: null,
    identity_kind: "",
    generated_kind: "",
    collation: null,
  }));
  catalog.constraints = [];
  catalog.indexes = [];
  return { snapshot, catalog };
}

describe("offline snapshot/catalog comparison", () => {
  it("accepts an explicitly modeled matching table, key, check, column, and index", () => {
    const result = compare();
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.differences).toEqual([]);
    expect(result.coverageGaps).toContain(
      "tables.public.items.forceRowSecurity:false-is-captured-but-not-represented-in-v7",
    );
  });

  it("preserves the inherited users column-order mismatch as raw structural failure", () => {
    const inheritedOrder = [
      "id",
      "email",
      "clerk_user_id",
      "display_name",
      "image_url",
      "profile_synced_at",
      "created_at",
      "updated_at",
    ];
    const catalogOrder = [
      "id",
      "email",
      "created_at",
      "updated_at",
      "clerk_user_id",
      "display_name",
      "image_url",
      "profile_synced_at",
    ];
    const inherited = usersOrderFixture(inheritedOrder, catalogOrder);
    const result = compareSnapshotToCatalog({
      ...inherited,
      prefix: 2,
    });
    expect(result.verdict).toBe("FAIL");
    expect(result.differences).toContainEqual({
      path: "tables.public.users.columnOrder",
      expected: inheritedOrder,
      observed: catalogOrder,
      kind: "different",
    });

    const equal = usersOrderFixture(catalogOrder, catalogOrder);
    expect(
      compareSnapshotToCatalog({ ...equal, prefix: 2 }).differences,
    ).toEqual([]);

    const swapped = [...catalogOrder];
    const third = swapped[2];
    const fourth = swapped[3];
    if (third === undefined || fourth === undefined)
      throw new Error("Expected catalog order fixture to contain four columns");
    [swapped[2], swapped[3]] = [fourth, third];
    const unrelatedSwap = usersOrderFixture(swapped, catalogOrder);
    expect(
      compareSnapshotToCatalog({ ...unrelatedSwap, prefix: 2 }).differences,
    ).toContainEqual({
      path: "tables.public.users.columnOrder",
      expected: swapped,
      observed: catalogOrder,
      kind: "different",
    });
  });

  it("keeps omitted public FK schema and opclass as raw unproved differences", () => {
    const foreignKey = fixture();
    foreignKey.snapshot.tables["public.items"].foreignKeys.items_self_fk = {
      name: "items_self_fk",
      tableFrom: "items",
      columnsFrom: ["id"],
      tableTo: "items",
      columnsTo: ["id"],
      onUpdate: "no action",
      onDelete: "no action",
    };
    foreignKey.catalog.constraints.push({
      schema: "public",
      table_name: "items",
      name: "items_self_fk",
      kind: "f",
      columns: ["id"],
      target: "public.items",
      target_columns: ["id"],
      update_action: "a",
      delete_action: "a",
      match_type: "s",
      definition: "FOREIGN KEY (id) REFERENCES items(id)",
      deferrable: false,
      initially_deferred: false,
      validated: true,
    });
    const fkResult = compareSnapshotToCatalog({
      ...foreignKey,
      prefix: 2,
    });
    expect(fkResult.verdict).toBe("FAIL");
    expect(fkResult.differences).toContainEqual({
      path: "public.items.foreignKeys.items_self_fk.schemaTo",
      expected: undefined,
      observed: "public",
      kind: "extra",
    });
    expect(fkResult.coverageGaps).toContain(
      "public.items.foreignKeys.items_self_fk.schemaTo:omitted-target-schema-remains-unproved",
    );

    const opclass = fixture();
    delete opclass.snapshot.tables["public.items"].indexes.items_value_idx
      .columns[0]?.opclass;
    const opclassResult = compareSnapshotToCatalog({
      ...opclass,
      prefix: 2,
    });
    expect(opclassResult.verdict).toBe("FAIL");
    expect(opclassResult.differences).toContainEqual({
      path: "public.items.indexes.items_value_idx.columns[0].opclass",
      expected: undefined,
      observed: "text_ops",
      kind: "extra",
    });
    expect(opclassResult.coverageGaps).toContain(
      "public.items.indexes.items_value_idx.columns[0].opclass:omitted-operator-class-remains-unproved",
    );
  });

  it("reports missing CHECKs and FKs instead of treating them as SQL-only", () => {
    const { snapshot, catalog } = fixture();
    const table = snapshot.tables["public.items"];
    table.checkConstraints.missing_check = {
      name: "missing_check",
      value: "value <> 'bad'",
    };
    table.foreignKeys.missing_fk = {
      name: "missing_fk",
      tableFrom: "items",
      columnsFrom: ["id"],
      tableTo: "owners",
      schemaTo: "public",
      columnsTo: ["id"],
      onUpdate: "no action",
      onDelete: "no action",
    };
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 2 });
    expect(result.verdict).toBe("FAIL");
    expect(result.differences.map(({ path }) => path)).toContain(
      "public.items.checkConstraints.missing_check",
    );
    expect(result.differences.map(({ path }) => path)).toContain(
      "public.items.foreignKeys.missing_fk",
    );
  });

  it("preserves constraint names, FK pairs, unique order, opclasses, key flags, predicates, and column fields", () => {
    const { snapshot, catalog } = fixture();
    const table = snapshot.tables["public.items"];
    table.columns.value.type = "varchar(8)";
    table.columns.value.notNull = false;
    table.columns.value.default = "'wrong'::text";
    table.indexes.items_value_idx.columns[0].asc = false;
    table.indexes.items_value_idx.columns[0].nulls = "first";
    table.indexes.items_value_idx.columns[0].opclass = "uuid_ops";
    table.indexes.items_value_idx.where = "value <> 'x'";
    catalog.constraints[1].name = "renamed_check";
    catalog.constraints[1].columns = ["id"];
    const index = catalog.indexes[1];
    if (!index || !Array.isArray(index.key_elements))
      throw new Error("Fixture index keys missing");
    index.key_elements.reverse();
    index.key_elements.forEach((key, position) => {
      if (key && typeof key === "object") key.position = position + 1;
    });
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 2 });
    expect(result.verdict).toBe("FAIL");
    for (const expectedPath of [
      "tables.public.items.columns.value.type",
      "tables.public.items.columns.value.notNull",
      "tables.public.items.columns.value.default",
      "public.items.indexes.items_value_idx.columns[0].descending",
      "public.items.indexes.items_value_idx.columns[0].nullsFirst",
      "public.items.indexes.items_value_idx.columns[0].opclass",
      "public.items.indexes.items_value_idx.columns[0].expression",
      "public.items.indexes.items_value_idx.predicate",
      "public.items.checkConstraints.items_value_check",
    ])
      expect(
        result.differences.map(({ path }) => path),
        expectedPath,
      ).toContain(expectedPath);
  });

  it("compares FK target-pair order and named unique-column order exactly", () => {
    const { snapshot, catalog } = fixture();
    const table = snapshot.tables["public.items"];
    table.foreignKeys.items_self_fk = {
      name: "items_self_fk",
      tableFrom: "items",
      columnsFrom: ["id", "value"],
      tableTo: "items",
      schemaTo: "public",
      columnsTo: ["id", "value"],
      onUpdate: "no action",
      onDelete: "no action",
    };
    table.uniqueConstraints.items_pair_unique = {
      name: "items_pair_unique",
      columns: ["id", "value"],
      nullsNotDistinct: false,
    };
    catalog.constraints.push(
      {
        schema: "public",
        table_name: "items",
        name: "items_self_fk",
        kind: "f",
        columns: ["id", "value"],
        definition: "FOREIGN KEY (id, value) REFERENCES items(id, value)",
        target: "public.items",
        target_columns: ["id", "value"],
        update_action: "a",
        delete_action: "a",
        validated: true,
        deferrable: false,
        initially_deferred: false,
        match_type: "s",
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_pair_unique",
        kind: "u",
        columns: ["id", "value"],
        definition: "UNIQUE (id, value)",
        target: null,
        target_columns: null,
        update_action: " ",
        delete_action: " ",
        match_type: " ",
        deferrable: false,
        initially_deferred: false,
        validated: true,
      },
    );
    expect(
      compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 }).verdict,
    ).toBe("INCOMPLETE");
    const observedFk = catalog.constraints[catalog.constraints.length - 2];
    const observedUnique = catalog.constraints[catalog.constraints.length - 1];
    if (!observedFk || !observedUnique)
      throw new Error("Fixture constraints missing");
    observedFk.target_columns = ["value", "id"];
    observedUnique.columns = ["value", "id"];
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(result.differences.map(({ path }) => path)).toContain(
      "public.items.foreignKeys.items_self_fk.columnsTo",
    );
    expect(result.differences.map(({ path }) => path)).toContain(
      "public.items.uniqueConstraints.items_pair_unique.columns",
    );
  });

  it("makes unknown categories and unmodeled table fields incomplete", () => {
    const { snapshot, catalog } = fixture();
    snapshot.futureCategory = {};
    snapshot.tables["public.items"].futureTableFlag = true;
    catalog.futureCatalogCategory = [];
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 2 });
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.coverageGaps).toContain(
      "snapshot.futureCategory:unknown-category",
    );
    expect(result.coverageGaps).toContain(
      "tables.public.items.futureTableFlag",
    );
    expect(result.coverageGaps).toContain(
      "catalog.futureCatalogCategory:unknown-category",
    );
  });

  it("rejects an extra catalog table instead of comparing a filtered projection", () => {
    const { snapshot, catalog } = fixture();
    catalog.tablesAndColumns.push({
      schema: "public",
      name: "unexpected",
      kind: "r",
      persistence: "p",
      row_security: false,
      force_row_security: false,
      ordinal: 1,
      column_name: "id",
      type: "uuid",
      not_null: true,
      default_expr: null,
      identity_kind: "",
      generated_kind: "",
      collation: null,
    });
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(result.differences).toContainEqual({
      path: "tables.public.unexpected",
      expected: undefined,
      observed: "public.unexpected",
      kind: "extra",
    });
    expect(result.verdict).toBe("FAIL");
  });

  it("retains PG18 NOT NULL constraints separately from snapshot objects", () => {
    const { snapshot, catalog } = fixture();
    catalog.constraints.push({
      schema: "public",
      table_name: "items",
      name: "items_value_not_null",
      kind: "n",
      columns: ["value"],
      definition: "NOT NULL value",
      target: null,
      target_columns: null,
      update_action: " ",
      delete_action: " ",
      match_type: " ",
      deferrable: false,
      initially_deferred: false,
      validated: true,
    });
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(result.observedNotNullConstraints).toHaveLength(1);
    expect(result.differences).toEqual([]);
  });

  it("accepts finite numeric and boolean v7 defaults without expression normalization", () => {
    for (const [value, expression] of [
      [0, "0"],
      [1, "1"],
      [true, "true"],
      [false, "false"],
    ] as const) {
      const { snapshot, catalog } = fixture();
      snapshot.tables["public.items"].columns.value.default = value;
      catalog.tablesAndColumns[1].default_expr = expression;
      const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 2 });
      expect(result.differences).toContainEqual({
        path: "tables.public.items.columns.value.default",
        expected: value,
        observed: expression,
        kind: "different",
      });
      expect(result.coverageGaps).toContain(
        "tables.public.items.columns.value.default:JSON-scalar-vs-catalog-expression-preserved-without-normalization",
      );
    }
    const malformed = fixture();
    malformed.snapshot.tables["public.items"].columns.value.default =
      Number.POSITIVE_INFINITY;
    expect(() => compareSnapshotToCatalog({ ...malformed, prefix: 2 })).toThrow(
      /finite number/,
    );
  });

  it("compares embedded column and composite-primary-key names", () => {
    const columnName = fixture();
    columnName.snapshot.tables["public.items"].columns.value.name = "renamed";
    const columnResult = compareSnapshotToCatalog({ ...columnName, prefix: 0 });
    expect(columnResult.differences).toContainEqual({
      path: "tables.public.items.columns.value.name",
      expected: "renamed",
      observed: "value",
      kind: "different",
    });

    const primaryName = fixture();
    const primaryKeys = primaryName.snapshot.tables["public.items"]
      .compositePrimaryKeys as Record<string, Record<string, unknown>>;
    primaryKeys.items_pkey.name = "renamed_pkey";
    const primaryResult = compareSnapshotToCatalog({
      ...primaryName,
      prefix: 0,
    });
    expect(primaryResult.differences).toContainEqual({
      path: "public.items.compositePrimaryKeys.items_pkey.name",
      expected: "renamed_pkey",
      observed: "items_pkey",
      kind: "different",
    });
  });

  it("accepts the catalog's included-column object shape and reports its unmodeled semantics", () => {
    const { snapshot, catalog } = fixture();
    catalog.indexes[1].included_columns = [
      { position: 3, column: "included_value", expression: "included_value" },
    ];
    catalog.indexes[1].attribute_count = 3;
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 2 });
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.differences).toEqual([]);
    expect(result.coverageGaps).toContain(
      "public.items.indexes.items_value_idx:snapshot-format-does-not-encode-included-columns",
    );

    const malformed = fixture();
    malformed.catalog.indexes[1].included_columns = ["included_value"];
    expect(() => compareSnapshotToCatalog({ ...malformed, prefix: 2 })).toThrow(
      /included_columns must be object array/,
    );
  });

  it("turns nested unknown fields into coverage gaps and compares captured index state", () => {
    const { snapshot, catalog } = fixture();
    const testTable = snapshot.tables["public.items"] as unknown as Record<
      string,
      unknown
    >;
    const checks = testTable.checkConstraints as Record<
      string,
      Record<string, unknown>
    >;
    checks.items_value_check.futureFlag = true;
    const foreignKeys = testTable.foreignKeys as Record<
      string,
      Record<string, unknown>
    >;
    foreignKeys.items_self_fk = {
      name: "items_self_fk",
      tableFrom: "items",
      columnsFrom: ["id"],
      tableTo: "items",
      schemaTo: "public",
      columnsTo: ["id"],
      onUpdate: "no action",
      onDelete: "no action",
      futureFlag: true,
    };
    catalog.constraints.push({
      schema: "public",
      table_name: "items",
      name: "items_self_fk",
      kind: "f",
      columns: ["id"],
      target: "public.items",
      target_columns: ["id"],
      update_action: "a",
      delete_action: "a",
      match_type: "s",
      definition: "FOREIGN KEY (id) REFERENCES items(id)",
      deferrable: false,
      initially_deferred: false,
      validated: true,
    });
    const uniqueConstraints = testTable.uniqueConstraints as Record<
      string,
      Record<string, unknown>
    >;
    uniqueConstraints.items_value_unique = {
      name: "items_value_unique",
      columns: ["value"],
      futureFlag: true,
    };
    catalog.constraints.push({
      schema: "public",
      table_name: "items",
      name: "items_value_unique",
      kind: "u",
      columns: ["value"],
      definition: "UNIQUE (value)",
      target: null,
      target_columns: null,
      update_action: " ",
      delete_action: " ",
      match_type: " ",
      deferrable: false,
      initially_deferred: false,
      validated: true,
    });
    const primaryKeys = testTable.compositePrimaryKeys as Record<
      string,
      Record<string, unknown>
    >;
    primaryKeys.items_pkey.futureFlag = true;
    const indexes = testTable.indexes as Record<
      string,
      { columns: Array<Record<string, unknown>> } & Record<string, unknown>
    >;
    indexes.items_value_idx.futureFlag = true;
    (indexes.items_value_idx.columns[0] as Record<string, unknown>).futureFlag =
      "x";
    catalog.tablesAndColumns[0].futureCatalogFlag = "x";
    const unknown = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(unknown.verdict).toBe("INCOMPLETE");
    expect(unknown.coverageGaps).toContain(
      "public.items.checkConstraints.items_value_check.futureFlag",
    );
    expect(unknown.coverageGaps).toContain(
      "public.items.indexes.items_value_idx.columns[0].futureFlag",
    );
    for (const path of [
      "public.items.foreignKeys.items_self_fk.futureFlag",
      "public.items.uniqueConstraints.items_value_unique.futureFlag",
      "public.items.compositePrimaryKeys.items_pkey.futureFlag",
      "public.items.indexes.items_value_idx.futureFlag",
    ])
      expect(unknown.coverageGaps).toContain(path);
    expect(unknown.coverageGaps).toContain(
      "catalog.tablesAndColumns[0].futureCatalogFlag",
    );

    const changed = fixture();
    changed.catalog.indexes[1].ready = false;
    const mismatch = compareSnapshotToCatalog({ ...changed, prefix: 0 });
    expect(mismatch.verdict).toBe("FAIL");
    expect(mismatch.differences.map(({ path }) => path)).toContain(
      "public.items.indexes.items_value_idx.ready",
    );
    const renamed = fixture();
    renamed.catalog.indexes[1].name = "renamed_index";
    expect(
      compareSnapshotToCatalog({ ...renamed, prefix: 0 }).differences.map(
        ({ path }) => path,
      ),
    ).toContain("public.items.indexes.items_value_idx");
  });

  it("rejects malformed nested shapes and duplicate catalog identities", () => {
    const malformedSnapshot = fixture();
    malformedSnapshot.snapshot.tables["public.items"].uniqueConstraints.bad = {
      name: "bad",
      columns: "id",
    };
    expect(() =>
      compareSnapshotToCatalog({ ...malformedSnapshot, prefix: 0 }),
    ).toThrow(/columns must be an array/);

    const malformedCatalog = fixture();
    malformedCatalog.catalog.constraints[0].columns = "id";
    expect(() =>
      compareSnapshotToCatalog({ ...malformedCatalog, prefix: 0 }),
    ).toThrow(/columns must be an array/);

    const duplicate = fixture();
    duplicate.catalog.constraints.push({ ...duplicate.catalog.constraints[0] });
    expect(() => compareSnapshotToCatalog({ ...duplicate, prefix: 0 })).toThrow(
      /duplicate catalog constraint identity/,
    );
  });

  it("retains captured trigger definitions as unsupported evidence, not false mismatches", () => {
    const { snapshot, catalog } = fixture();
    const trigger = {
      schema: "public",
      table_name: "items",
      name: "items_guard",
      definition:
        "CREATE TRIGGER items_guard BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION items_guard_fn()",
      enabled: "O",
    };
    (catalog.triggers as Array<Record<string, unknown>>).push(trigger);
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.observedTriggers).toEqual([trigger]);
    expect(result.differences).toEqual([]);
    expect(result.coverageGaps[0]).toContain(
      "qualified function/body evidence missing",
    );
  });
});

function validSummary() {
  return {
    applicationInputCommit: RECOVERY_SOURCE,
    harnessCommit: A2_HARNESS_COMMIT,
    database: {
      name: "slowlane_metadata_prefix_20261026",
      oid: "50821",
      role: "slowlane_test",
      host: "127.0.0.1",
      port: 55432,
    },
    prefixCatalogs: Array.from({ length: 13 }, (_, prefix) => ({ prefix })),
    pullReceiptCount: 13,
    pullReceipts: Array.from({ length: 13 }, (_, prefix) => ({ prefix })),
  };
}

describe("offline parity report evidence gates", () => {
  it("rejects unsafe output placement before any report side effect", async () => {
    const root = await mkdtemp(join(tmpdir(), "slowlane-report-preflight-"));
    const webRoot = join(root, "apps/web");
    const work = join(webRoot, "scripts/recovery/.work");
    const a2Root = join(work, "prefix-run-fixture");
    const outside = join(root, "outside-output");
    try {
      await mkdir(a2Root, { recursive: true });
      await mkdir(outside);
      await writeFile(
        join(root, ".gitignore"),
        "/apps/web/scripts/recovery/.work/\n",
      );
      const beforeWork = await readdir(work);
      const beforeOutside = await readdir(outside);
      await expect(
        runParityReport({
          webRoot,
          a2Root,
          prefixSummaryPath: join(root, "prefix-summary.json"),
          controlsSummaryPath: join(root, "controls-summary.json"),
          controlsReceiptPath: join(root, "controls-receipt.json"),
          reporterCommit: "a".repeat(40),
          outputParent: outside,
        }),
      ).rejects.toThrow(/ignored recovery .work/);
      expect(await readdir(work)).toEqual(beforeWork);
      expect(await readdir(outside)).toEqual(beforeOutside);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("renders every prefix row from an array report", () => {
    const markdown = renderParityMarkdown(
      {
        evidenceValidity: "VALID",
        parityVerdict: "FAIL",
        parity: [
          {
            prefix: 0,
            snapshotKind: "inherited",
            verdict: "FAIL",
            matches: [],
            differences: [{}],
            coverageGaps: [],
          },
          {
            prefix: 1,
            snapshotKind: "fresh-pull",
            verdict: "INCOMPLETE",
            matches: [],
            differences: [],
            coverageGaps: [{}],
          },
        ],
      },
      "a".repeat(40),
      "b".repeat(64),
    );
    expect(markdown).toContain("## Prefix 0 inherited: FAIL");
    expect(markdown).toContain("## Prefix 1 fresh-pull: INCOMPLETE");
  });

  it("accepts only the pinned 13-prefix root summary identity", () => {
    expect(() => validateRootSummaryBindings(validSummary())).not.toThrow();
    expect(() =>
      validateRootSummaryBindings({
        ...validSummary(),
        harnessCommit: "b".repeat(40),
      }),
    ).toThrow(/harness/);
    expect(() =>
      validateRootSummaryBindings({ ...validSummary(), pullReceiptCount: 12 }),
    ).toThrow(/pull count/);
    expect(() =>
      assertDatabaseBinding({ name: "wrong-db" }, "negative"),
    ).toThrow(/database name/);
    expect(() =>
      validateSummaryPrefixRow(
        {
          prefixCatalogs: [
            {
              prefix: 0,
              canonicalFile: "wrong.sql",
              canonicalSha256: "a".repeat(64),
              catalogSha256: "b".repeat(64),
            },
          ],
        },
        0,
        "0000_create_users.sql",
        "a".repeat(64),
      ),
    ).toThrow(/file/);
    expect(() =>
      assertEvidenceValue("receipt-A", "receipt-B", "pull replay link"),
    ).toThrow(/binding mismatch/);
  });

  it("rejects absolute, traversal, dot-segment, empty-segment, and Windows paths", () => {
    for (const unsafe of [
      "/etc/passwd",
      "../outside.json",
      "pulls/../../outside.json",
      "pulls/./receipt.json",
      "pulls//receipt.json",
      "pulls\\receipt.json",
      "C:\\outside.json",
    ])
      expect(() => validateRelativeArtifactPath(unsafe)).toThrow(/path/);
    expect(
      validateRelativeArtifactPath("pulls/0002/meta/0000_snapshot.json"),
    ).toBe("pulls/0002/meta/0000_snapshot.json");
  });

  it("validates raw artifact bytes, JSON shape, journal shape, and symlink exclusion", async () => {
    const root = await mkdtemp(join(tmpdir(), "slowlane-parity-test-"));
    const outside = await mkdtemp(join(tmpdir(), "slowlane-parity-outside-"));
    try {
      const original = Buffer.from('{"value":1}');
      await writeFile(join(root, "evidence.json"), original);
      await expect(
        assertFileHash(root, "evidence.json", sha256(original), "fixture"),
      ).resolves.toEqual(original);
      await writeFile(join(root, "evidence.json"), '{"value":2}');
      await expect(
        assertFileHash(root, "evidence.json", sha256(original), "fixture"),
      ).rejects.toThrow(/raw file hash mismatch/);
      await writeFile(join(outside, "outside.json"), "{}");
      await symlink(join(outside, "outside.json"), join(root, "escape.json"));
      await expect(
        assertFileHash(root, "escape.json", sha256("{}"), "symlink"),
      ).rejects.toThrow(/symbolic links/);
      expect(() => parseJson(Buffer.from("{"), "malformed evidence")).toThrow(
        /invalid JSON/,
      );
      expect(() =>
        parseSnapshotAndJournal(
          Buffer.from(JSON.stringify({ version: "6", dialect: "postgresql" })),
          Buffer.from(
            JSON.stringify({
              version: "7",
              dialect: "postgresql",
              entries: [],
            }),
          ),
          "malformed pull",
        ),
      ).toThrow(/snapshot is not PostgreSQL v7/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
