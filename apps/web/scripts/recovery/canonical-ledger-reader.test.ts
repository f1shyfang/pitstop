import { describe, expect, it } from "vitest";
import {
  createCanonicalLedgerReaders,
  type LedgerQuery,
} from "./canonical-ledger-reader";

describe("canonical ledger readers", () => {
  it("distinguishes an absent Drizzle namespace without inventing rows", async () => {
    const queries: string[] = [];
    const query: LedgerQuery = async (sql) => {
      queries.push(sql);
      return [];
    };
    const readers = createCanonicalLedgerReaders({ expectedOwner: "owner" });
    const snapshot = await readers.readOriginalLedger(query);
    expect(snapshot.rows).toEqual([]);
    expect(snapshot.schemaSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(queries.length).toBe(4);
  });

  it("preserves exact BIGINT epoch strings and distinguishes present-empty schema from absence", async () => {
    const relations = [
      {
        object_oid: "1",
        name: "__drizzle_migrations",
        kind: "r",
        owner: "owner",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        owner_reference: null,
      },
      {
        object_oid: "2",
        name: "__drizzle_migrations_id_seq",
        kind: "S",
        owner: "owner",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        owner_reference: "drizzle.__drizzle_migrations.id",
      },
      {
        object_oid: "3",
        name: "__drizzle_migrations_pkey",
        kind: "i",
        owner: "owner",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        owner_reference: "drizzle.__drizzle_migrations",
      },
    ];
    const columns = [
      {
        table_name: "__drizzle_migrations",
        ordinal: 1,
        name: "id",
        type: "integer",
        not_null: true,
        default_expr:
          "nextval('drizzle.__drizzle_migrations_id_seq'::regclass)",
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
      {
        table_name: "__drizzle_migrations",
        ordinal: 2,
        name: "hash",
        type: "text",
        not_null: true,
        default_expr: null,
        identity_kind: "",
        generated_kind: "",
        collation: "default",
      },
      {
        table_name: "__drizzle_migrations",
        ordinal: 3,
        name: "created_at",
        type: "bigint",
        not_null: false,
        default_expr: null,
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
    ];
    const constraints = [
      {
        table_name: "__drizzle_migrations",
        name: "__drizzle_migrations_pkey",
        kind: "p",
        definition: "PRIMARY KEY (id)",
        columns: ["id"],
        deferrable: false,
        initially_deferred: false,
        validated: true,
        is_local: true,
        inheritance_count: 0,
      },
      ...["hash", "id"].map((column) => ({
        table_name: "__drizzle_migrations",
        name: `__drizzle_migrations_${column}_not_null`,
        kind: "n",
        definition: `NOT NULL ${column}`,
        columns: [column],
        deferrable: false,
        initially_deferred: false,
        validated: true,
        is_local: true,
        inheritance_count: 0,
      })),
    ];
    const shapeQuery: LedgerQuery = async (sql) => {
      if (sql.includes("namespace_oid"))
        return [
          {
            namespace_oid: "7",
            name: "drizzle",
            owner_oid: "9",
            owner: "owner",
          },
        ];
      if (sql.includes("con.conname")) return constraints;
      if (sql.includes("a.attnum")) return columns;
      if (sql.includes("c.oid::text AS object_oid")) return relations;
      return [
        { id: "1", hash: "a".repeat(64), created_at: "9007199254740993" },
      ];
    };
    const readers = createCanonicalLedgerReaders({ expectedOwner: "owner" });
    const present = await readers.readOriginalLedger(shapeQuery);
    const absent = await readers.readOriginalLedger(async () => []);
    expect(present.rows[0]?.createdAt).toBe("9007199254740993");
    expect(present.schemaSha256).not.toBe(absent.schemaSha256);
    const presentEmpty = await readers.readOriginalLedger(
      async (sql, parameters) =>
        sql.includes("SELECT id::text AS id")
          ? []
          : shapeQuery(sql, parameters),
    );
    expect(presentEmpty.rows).toEqual([]);
    expect(presentEmpty.schemaSha256).not.toBe(absent.schemaSha256);
    await expect(
      readers.readOriginalLedger(async (sql, parameters) => {
        const rows = await shapeQuery(sql, parameters);
        if (!sql.includes("SELECT id::text AS id")) return rows;
        const first = rows[0];
        if (!first) throw new Error("raw BIGINT test row is missing");
        return [first, first];
      }),
    ).rejects.toThrow(/duplicate IDs/);
    await expect(
      readers.readOriginalLedger(async (sql, parameters) => {
        if (sql.includes("con.conname"))
          return [
            ...constraints,
            {
              table_name: "__drizzle_migrations",
              name: "unexpected_check",
              kind: "c",
              definition: "CHECK (id > 0)",
              columns: ["id"],
              deferrable: false,
              initially_deferred: false,
              validated: true,
              is_local: true,
              inheritance_count: 0,
            },
          ];
        return shapeQuery(sql, parameters);
      }),
    ).rejects.toThrow(/primary key definition differs/);
    await expect(
      readers.readOriginalLedger(async (sql, parameters) => {
        if (!sql.includes("con.conname")) return shapeQuery(sql, parameters);
        return constraints.filter(
          (row) =>
            row.kind !== "n" ||
            row.name !== "__drizzle_migrations_hash_not_null",
        );
      }),
    ).rejects.toThrow(/automatic NOT NULL constraint set differs/);
    await expect(
      readers.readOriginalLedger(async (sql, parameters) => {
        const rows = await shapeQuery(sql, parameters);
        if (!sql.includes("SELECT id::text AS id")) return rows;
        return [{ id: "2", hash: "b".repeat(64), created_at: null }];
      }),
    ).rejects.toThrow(/created_at 0 is NULL/);
  });

  it("holds when an installation namespace has no truthful origin", async () => {
    const query: LedgerQuery = async (sql, parameters) =>
      sql.includes("pg_namespace") && parameters?.[0] === "slowlane_install"
        ? [
            {
              namespace_oid: "42",
              name: "slowlane_install",
              owner_oid: "7",
              owner: "owner",
            },
          ]
        : [];
    const readers = createCanonicalLedgerReaders({ expectedOwner: "owner" });
    await expect(readers.readInstallationLedger(query)).rejects.toThrow(
      /orphaned or only partially bootstrapped/,
    );
  });
});
