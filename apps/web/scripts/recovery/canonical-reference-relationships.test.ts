import { describe, expect, it } from "vitest";
import type { SupplementalCatalogInventory } from "./canonical-catalog-binding";
import {
  assertCanonicalReferenceRelationshipClosure,
  assertIndependentCanonicalReferenceRelationships,
  CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL,
  CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES,
  CANONICAL_REFERENCE_RELATIONSHIP_SQL,
  type CanonicalReferenceRelationshipInventory,
  captureCanonicalReferenceRelationships,
} from "./canonical-reference-relationships";
import type { CompleteCatalogInventoryV2 } from "./catalog";

type Row = Record<string, unknown>;
function at<T>(values: T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`missing synthetic row ${index}`);
  return value;
}
type FixtureFk = {
  oid: string;
  name: string;
  child: string[];
  parent: string[];
  update: "a" | "r";
  delete: "a" | "c";
  deferred: boolean;
};
const foreignKeyFixtures: FixtureFk[] = [
  {
    oid: "5001",
    name: "children_user_id_fkey",
    child: ["user_id"],
    parent: ["id"],
    update: "a",
    delete: "a",
    deferred: true,
  },
  {
    oid: "5002",
    name: "children_tenant_manager_fkey",
    child: ["tenant_id", "manager_id"],
    parent: ["tenant_id", "id"],
    update: "r",
    delete: "c",
    deferred: false,
  },
];

function keys(names: string[], start = 1): Row[] {
  return names.map((name, index) => ({
    position: index + 1,
    attnum: start + index,
    name,
  }));
}

function actionName(action: string): string {
  const value = (
    { a: "noaction", r: "restrict", c: "cascade" } as Record<string, string>
  )[action];
  if (!value) throw new Error(`unknown synthetic action ${action}`);
  return value;
}

function rowsFor(): {
  relationships: CanonicalReferenceRelationshipInventory;
  p2: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
} {
  const foreignKeys = foreignKeyFixtures.map((fk) => ({
    constraint_oid: fk.oid,
    constraint_name: fk.name,
    constraint_type: "f",
    definition:
      "FOREIGN KEY (" +
      fk.child.join(", ") +
      ") REFERENCES public.users (" +
      fk.parent.join(", ") +
      ")",
    child_relation_oid: "4100",
    child_schema: "public",
    child_table: "children",
    child_relation_kind: "r",
    parent_relation_oid: "4200",
    parent_schema: "public",
    parent_table: "users",
    parent_relation_kind: "r",
    parent_constraint_oid: null,
    is_local: true,
    inheritance_count: 0,
    deferrable: fk.deferred,
    initially_deferred: fk.deferred,
    validated: true,
    no_inherit: false,
    key_columns: keys(fk.child),
    referenced_key_columns: keys(fk.parent),
    match_type: "s",
    update_action: fk.update,
    delete_action: fk.delete,
    supporting_index_oid: "4300",
    supporting_index_schema: "public",
    supporting_index_name: "users_pkey",
  }));
  const triggers: Row[] = [];
  const dependencies: Row[] = [];
  for (const [fkIndex, fk] of foreignKeyFixtures.entries()) {
    const flags = { deferrable: fk.deferred, initially_deferred: fk.deferred };
    const roles = [
      ["RI_FKey_check_ins", "4100", "4200", 5, [], flags],
      ["RI_FKey_check_upd", "4100", "4200", 17, fk.child, flags],
      [
        `RI_FKey_${actionName(fk.delete)}_del`,
        "4200",
        "4100",
        9,
        [],
        fk.delete === "a"
          ? flags
          : { deferrable: false, initially_deferred: false },
      ],
      [
        `RI_FKey_${actionName(fk.update)}_upd`,
        "4200",
        "4100",
        17,
        fk.parent,
        fk.update === "a"
          ? flags
          : { deferrable: false, initially_deferred: false },
      ],
    ] as const;
    dependencies.push(
      {
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "i",
        referenced_catalog: "pg_class",
        referenced_oid: "4100",
        referenced_subid: 0,
      },
      {
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "n",
        referenced_catalog: "pg_class",
        referenced_oid: "4200",
        referenced_subid: 0,
      },
    );
    for (const [roleIndex, role] of roles.entries()) {
      const oid = String(6000 + fkIndex * 10 + roleIndex);
      const updateColumns = [...role[4]];
      const updateHandles = keys(updateColumns);
      const trigger = {
        trigger_oid: oid,
        schema: "public",
        relation_oid: role[1],
        table_name: role[1] === "4100" ? "children" : "users",
        relation_kind: "r",
        name: `RI_ConstraintTrigger_c_${oid}`,
        internal: true,
        enabled: "O",
        event_bits: role[3],
        update_of_columns: updateColumns,
        update_of_column_handles: updateHandles,
        when_expression_raw: null,
        definition: `CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_c_${oid}`,
        arguments_hex: "",
        argument_count: 0,
        old_transition_table: null,
        new_transition_table: null,
        deferrable: role[5].deferrable,
        initially_deferred: role[5].initially_deferred,
        parent_trigger_oid: null,
        constraint_oid: fk.oid,
        constraint_name: fk.name,
        constraint_type: "f",
        related_relation_oid: role[2],
        related_schema: "public",
        related_table: role[2] === "4100" ? "children" : "users",
        function_oid: String(7000 + fkIndex * 10 + roleIndex),
        function_schema: "pg_catalog",
        function_name: role[0],
        function_kind: "f",
        function_identity_arguments: "",
        function_language: "internal",
      };
      triggers.push(trigger);
      dependencies.push(
        {
          object_catalog: "pg_trigger",
          object_oid: oid,
          object_subid: 0,
          dependency_kind: "n",
          referenced_catalog: "pg_proc",
          referenced_oid: trigger.function_oid,
          referenced_subid: 0,
        },
        {
          object_catalog: "pg_trigger",
          object_oid: oid,
          object_subid: 0,
          dependency_kind: "i",
          referenced_catalog: "pg_constraint",
          referenced_oid: fk.oid,
          referenced_subid: 0,
        },
      );
    }
  }
  const supplemental = {
    protocol: 1,
    target: {},
    namespaces: [],
    relations: [],
    types: [],
    routines: [],
    triggers: triggers.map((t) => ({
      schema: t.schema,
      table_name: t.table_name,
      trigger_oid: t.trigger_oid,
      name: t.name,
      function_oid: t.function_oid,
      function_schema: t.function_schema,
      function_name: t.function_name,
      function_identity_arguments: t.function_identity_arguments,
      enabled: t.enabled,
      event_bits: t.event_bits,
      internal: t.internal,
      update_of_columns: t.update_of_columns,
      when_expression_raw: t.when_expression_raw,
      definition: t.definition,
      old_transition_table: t.old_transition_table,
      new_transition_table: t.new_transition_table,
    })),
    policies: [],
    constraints: foreignKeys.map((fk) => ({
      schema: fk.child_schema,
      table_name: fk.child_table,
      constraint_oid: fk.constraint_oid,
      name: fk.constraint_name,
      kind: fk.constraint_type,
      definition: fk.definition,
      deferrable: fk.deferrable,
      initially_deferred: fk.initially_deferred,
    })),
    collations: [],
    operators: [],
    operatorClasses: [],
    operatorFamilies: [],
    dependencies: [],
  } as unknown as SupplementalCatalogInventory;
  const p2 = {
    formatVersion: 2,
    sections: {
      schemas: [],
      drizzleInfrastructure: [],
      tablesAndColumns: [],
      enums: [],
      userTypes: [],
      constraints: foreignKeys.map((fk) => ({
        schema: fk.child_schema,
        table_name: fk.child_table,
        name: fk.constraint_name,
        kind: fk.constraint_type,
        definition: fk.definition,
        deferrable: fk.deferrable,
        initially_deferred: fk.initially_deferred,
        validated: fk.validated,
        columns: fk.key_columns.map((column) => column.name),
        target_columns: fk.referenced_key_columns.map((column) => column.name),
        target: "public.users",
        update_action: fk.update_action,
        delete_action: fk.delete_action,
      })),
      indexes: [],
      sequences: [],
      views: [],
      policies: [],
      triggers: [],
      extensions: [],
      routines: [],
      extensionMembership: [],
    },
  } as unknown as CompleteCatalogInventoryV2;
  return {
    relationships: {
      protocol: 1,
      formatVersion: 1,
      queryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES.map((row) => ({
        ...row,
      })),
      triggers,
      foreignKeys,
      dependencies,
    },
    p2,
    supplemental,
  };
}

describe("canonical reference FK relationship collector", () => {
  it("routes fixed queries and keeps same-pair FKs distinct by ordered raw keys", async () => {
    const fixture = rowsFor();
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes(":triggers */")) return fixture.relationships.triggers;
      if (sql.includes(":foreign-keys */"))
        return fixture.relationships.foreignKeys;
      if (sql.includes(":dependencies */"))
        return fixture.relationships.dependencies;
      throw new Error("unrouted synthetic relationship query");
    };
    const captured = await captureCanonicalReferenceRelationships(query);
    expect(calls).toEqual([
      CANONICAL_REFERENCE_RELATIONSHIP_SQL.triggers,
      CANONICAL_REFERENCE_RELATIONSHIP_SQL.foreignKeys,
      CANONICAL_REFERENCE_RELATIONSHIP_SQL.dependencies,
    ]);
    expect(captured.foreignKeys).toHaveLength(2);
    expect(captured.foreignKeys[0]?.constraint_oid).toBe("5001");
    expect(captured.foreignKeys[1]?.constraint_oid).toBe("5002");
    expect(captured.foreignKeys[1]?.key_columns).toEqual([
      { position: 1, attnum: 1, name: "tenant_id" },
      { position: 2, attnum: 2, name: "manager_id" },
    ]);
    expect(() =>
      assertCanonicalReferenceRelationshipClosure(
        captured,
        fixture.p2,
        fixture.supplemental,
      ),
    ).not.toThrow();
  });

  it("compares independent catalog projections for exact trigger, FK, and dependency handles", async () => {
    const fixture = rowsFor();
    const calls: string[] = [];
    const triggerRows = fixture.relationships.triggers.map((row) => ({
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
      update_of_attnums: (row.update_of_column_handles as Row[]).map(
        (column) => column.attnum,
      ),
    }));
    const foreignKeyRows = fixture.relationships.foreignKeys.map((row) => ({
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
      key_attnums: (row.key_columns as Row[]).map((column) => column.attnum),
      referenced_key_attnums: (row.referenced_key_columns as Row[]).map(
        (column) => column.attnum,
      ),
    }));
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql === CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.triggers)
        return triggerRows;
      if (sql === CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.foreignKeys)
        return foreignKeyRows;
      if (sql === CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.dependencies)
        return fixture.relationships.dependencies;
      throw new Error("unrouted independent relationship audit query");
    };
    await expect(
      assertIndependentCanonicalReferenceRelationships(
        query,
        fixture.relationships,
      ),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(
      Object.values(CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL),
    );
    await expect(
      assertIndependentCanonicalReferenceRelationships(
        async (sql) =>
          sql === CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.triggers
            ? triggerRows.map((row, index) =>
                index === 0 ? { ...row, function_oid: "99999" } : row,
              )
            : sql === CANONICAL_REFERENCE_RELATIONSHIP_AUDIT_SQL.foreignKeys
              ? foreignKeyRows
              : fixture.relationships.dependencies,
        fixture.relationships,
      ),
    ).rejects.toThrow(/internal trigger raw handles differ/);
  });

  it("fails closed on incomplete and contradictory raw relationship evidence", () => {
    const fixture = rowsFor();
    const base = fixture.relationships;
    const changed = (
      edit: (candidate: CanonicalReferenceRelationshipInventory) => void,
    ) => {
      const candidate = structuredClone(base);
      edit(candidate);
      return candidate;
    };
    const validate = (candidate: CanonicalReferenceRelationshipInventory) =>
      assertCanonicalReferenceRelationshipClosure(
        candidate,
        fixture.p2,
        fixture.supplemental,
      );
    expect(() =>
      validate(
        changed((value) => {
          value.triggers.pop();
        }),
      ),
    ).toThrow(/complete bidirectional supplemental/);
    expect(() =>
      validate(
        changed((value) => {
          value.triggers.push(structuredClone(at(value.triggers, 0)));
        }),
      ),
    ).toThrow(/duplicate handles/);
    expect(() =>
      validate(
        changed((value) => {
          value.foreignKeys.pop();
        }),
      ),
    ).toThrow(/complete bidirectional P2/);
    expect(() =>
      validate(
        changed((value) => {
          value.foreignKeys.push(structuredClone(at(value.foreignKeys, 0)));
        }),
      ),
    ).toThrow(/duplicate handles/);
    expect(() =>
      validate(
        changed((value) => {
          value.dependencies.pop();
        }),
      ),
    ).toThrow(/dependency edge is missing/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.dependencies, 0).object_catalog = "pg_attribute";
        }),
      ),
    ).toThrow(/unsupported owner catalog/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.dependencies, 0).referenced_subid = 1;
        }),
      ),
    ).toThrow(/dependency edge is missing/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 0).constraint_oid = "99999";
        }),
      ),
    ).toThrow(/lacks an exact FK parent handle/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 0).related_relation_oid = "99999";
        }),
      ),
    ).toThrow(/exact PG18 FK role matrix/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 0).function_name = "RI_FKey_unknown";
        }),
      ),
    ).toThrow(/function_name/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 1).event_bits = 5;
        }),
      ),
    ).toThrow(/event_bits/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 1).enabled = "D";
        }),
      ),
    ).toThrow(/enabled/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 1).function_identity_arguments = "trigger";
        }),
      ),
    ).toThrow(/function_identity_arguments/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.foreignKeys, 1).parent_relation_kind = "p";
        }),
      ),
    ).toThrow(/unsupported partition/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.foreignKeys, 1).match_type = "p";
        }),
      ),
    ).toThrow(/match type is unsupported/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.foreignKeys, 1).no_inherit = true;
        }),
      ),
    ).toThrow(/unsupported partition, inheritance, or locality/);
    expect(() =>
      validate(
        changed((value) => {
          value.queryHashes.pop();
        }),
      ),
    ).toThrow(/query hash inventory/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 0).unexpected = true;
        }),
      ),
    ).toThrow(/unknown or missing fields/);
  });
});
