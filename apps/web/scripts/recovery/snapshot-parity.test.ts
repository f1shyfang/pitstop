import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
  default?: string;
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
              },
              {
                expression: "id",
                isExpression: false,
                asc: true,
                nulls: "last",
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
    tablesAndColumns: [
      {
        schema: "public",
        name: "items",
        kind: "r",
        persistence: "p",
        row_security: false,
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
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_value_check",
        kind: "c",
        columns: ["value"],
        definition: "CHECK (value <> '')",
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
        owned_by_constraint: "items_pkey",
        key_elements: [
          {
            column: "id",
            expression: "id",
            descending: false,
            nulls_first: false,
          },
        ],
        included_columns: null,
        operator_classes: ["uuid_ops"],
        predicate: null,
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_value_idx",
        method: "btree",
        unique: false,
        primary: false,
        owned_by_constraint: null,
        key_elements: [
          {
            column: "value",
            expression: "value",
            descending: false,
            nulls_first: false,
          },
          {
            column: "id",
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
  };
  return { snapshot, catalog };
}

function compare() {
  const { snapshot, catalog } = fixture();
  return compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
}

describe("offline snapshot/catalog comparison", () => {
  it("accepts an explicitly modeled matching table, key, check, column, and index", () => {
    const result = compare();
    expect(result.verdict).toBe("PASS");
    expect(result.differences).toEqual([]);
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
        target: "public.items",
        target_columns: ["id", "value"],
        update_action: "a",
        delete_action: "a",
        validated: true,
      },
      {
        schema: "public",
        table_name: "items",
        name: "items_pair_unique",
        kind: "u",
        columns: ["id", "value"],
      },
    );
    expect(
      compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 }).verdict,
    ).toBe("PASS");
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
    });
    const result = compareSnapshotToCatalog({ snapshot, catalog, prefix: 0 });
    expect(result.observedNotNullConstraints).toHaveLength(1);
    expect(result.differences).toEqual([]);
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
