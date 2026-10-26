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
  childRelationOid: string;
  childTable: string;
  childAttnums: number[];
  parentRelationOid: string;
  parentTable: string;
  parentAttnums: number[];
  supportingIndexOid: string;
  update: "a" | "r";
  delete: "a" | "c";
  deferred: boolean;
};
const syntheticPg18RiOids: Record<string, string> = {
  RI_FKey_check_ins: "1644",
  RI_FKey_check_upd: "1645",
  RI_FKey_cascade_del: "1646",
  RI_FKey_restrict_del: "1648",
  RI_FKey_setnull_del: "1650",
  RI_FKey_noaction_del: "1654",
  RI_FKey_noaction_upd: "1655",
};
// Synthetic labels and OIDs use the preserved Stage A PG18 prefix 2/12
// observations for FK flags, empty UPDATE OF arrays, and dependency edges.
const foreignKeyFixtures: FixtureFk[] = [
  {
    oid: "5001",
    name: "children_user_id_fkey",
    child: ["user_id"],
    parent: ["id"],
    childRelationOid: "4100",
    childTable: "children",
    childAttnums: [4],
    parentRelationOid: "4200",
    parentTable: "users",
    parentAttnums: [1],
    supportingIndexOid: "4300",
    update: "a",
    delete: "a",
    deferred: true,
  },
  {
    oid: "5002",
    name: "children_tenant_manager_fkey",
    child: ["tenant_id", "manager_id"],
    parent: ["tenant_id", "id"],
    childRelationOid: "4100",
    childTable: "children",
    childAttnums: [5, 6],
    parentRelationOid: "4200",
    parentTable: "users",
    parentAttnums: [2, 1],
    supportingIndexOid: "4301",
    update: "a",
    delete: "c",
    deferred: false,
  },
  {
    oid: "5003",
    name: "nodes_parent_id_fkey",
    child: ["parent_id"],
    parent: ["id"],
    childRelationOid: "4400",
    childTable: "nodes",
    childAttnums: [2],
    parentRelationOid: "4400",
    parentTable: "nodes",
    parentAttnums: [1],
    supportingIndexOid: "4401",
    update: "a",
    delete: "a",
    deferred: false,
  },
];

function keys(names: string[], attnums: number[]): Row[] {
  return names.map((name, index) => ({
    position: index + 1,
    attnum: attnums[index],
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
      ") REFERENCES public." +
      fk.parentTable +
      " (" +
      fk.parent.join(", ") +
      ")",
    child_relation_oid: fk.childRelationOid,
    child_schema: "public",
    child_table: fk.childTable,
    child_relation_kind: "r",
    parent_relation_oid: fk.parentRelationOid,
    parent_schema: "public",
    parent_table: fk.parentTable,
    parent_relation_kind: "r",
    parent_constraint_oid: null,
    is_local: true,
    inheritance_count: 0,
    deferrable: fk.deferred,
    initially_deferred: fk.deferred,
    validated: true,
    no_inherit: true,
    key_columns: keys(fk.child, fk.childAttnums),
    referenced_key_columns: keys(fk.parent, fk.parentAttnums),
    match_type: "s",
    update_action: fk.update,
    delete_action: fk.delete,
    supporting_index_oid: fk.supportingIndexOid,
    supporting_index_schema: "public",
    supporting_index_name: ["synthetic_index_", fk.supportingIndexOid].join(""),
  }));
  const triggers: Row[] = [];
  const dependencies: Row[] = [];
  for (const [fkIndex, fk] of foreignKeyFixtures.entries()) {
    const flags = { deferrable: fk.deferred, initially_deferred: fk.deferred };
    const roles = [
      [
        "RI_FKey_check_ins",
        fk.childRelationOid,
        fk.parentRelationOid,
        5,
        [],
        flags,
      ],
      [
        "RI_FKey_check_upd",
        fk.childRelationOid,
        fk.parentRelationOid,
        17,
        [],
        flags,
      ],
      [
        `RI_FKey_${actionName(fk.delete)}_del`,
        fk.parentRelationOid,
        fk.childRelationOid,
        9,
        [],
        fk.delete === "a"
          ? flags
          : { deferrable: false, initially_deferred: false },
      ],
      [
        `RI_FKey_${actionName(fk.update)}_upd`,
        fk.parentRelationOid,
        fk.childRelationOid,
        17,
        [],
        fk.update === "a"
          ? flags
          : { deferrable: false, initially_deferred: false },
      ],
    ] as const;
    for (const attnum of fk.childAttnums)
      dependencies.push({
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "a",
        referenced_catalog: "pg_class",
        referenced_oid: fk.childRelationOid,
        referenced_subid: attnum,
      });
    for (const attnum of fk.parentAttnums)
      dependencies.push({
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "n",
        referenced_catalog: "pg_class",
        referenced_oid: fk.parentRelationOid,
        referenced_subid: attnum,
      });
    dependencies.push({
      object_catalog: "pg_constraint",
      object_oid: fk.oid,
      object_subid: 0,
      dependency_kind: "n",
      referenced_catalog: "pg_class",
      referenced_oid: fk.supportingIndexOid,
      referenced_subid: 0,
    });
    for (const [roleIndex, role] of roles.entries()) {
      const oid = String(6000 + fkIndex * 10 + roleIndex);
      const updateColumns: string[] = [];
      const updateHandles: Row[] = [];
      const trigger = {
        trigger_oid: oid,
        schema: "public",
        relation_oid: role[1],
        table_name:
          role[1] === fk.childRelationOid ? fk.childTable : fk.parentTable,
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
        related_table:
          role[2] === fk.childRelationOid ? fk.childTable : fk.parentTable,
        function_oid: syntheticPg18RiOids[String(role[0])] ?? "99999",
        function_schema: "pg_catalog",
        function_name: role[0],
        function_kind: "f",
        function_identity_arguments: "",
        function_language: "internal",
      };
      triggers.push(trigger);
      dependencies.push({
        object_catalog: "pg_trigger",
        object_oid: oid,
        object_subid: 0,
        dependency_kind: "i",
        referenced_catalog: "pg_constraint",
        referenced_oid: fk.oid,
        referenced_subid: 0,
      });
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
        target: "public." + fk.parent_table,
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
    expect(captured.foreignKeys).toHaveLength(3);
    expect(captured.foreignKeys[0]?.constraint_oid).toBe("5001");
    expect(captured.foreignKeys[1]?.constraint_oid).toBe("5002");
    expect(captured.foreignKeys[1]?.key_columns).toEqual([
      { position: 1, attnum: 5, name: "tenant_id" },
      { position: 2, attnum: 6, name: "manager_id" },
    ]);
    expect(captured.foreignKeys[2]?.child_relation_oid).toBe(
      captured.foreignKeys[2]?.parent_relation_oid,
    );
    expect(
      captured.dependencies.some(
        (dependency) =>
          dependency.object_catalog === "pg_trigger" &&
          dependency.referenced_catalog === "pg_proc",
      ),
    ).toBe(false);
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
    const validateWithSupplemental = (
      candidate: CanonicalReferenceRelationshipInventory,
      supplemental: SupplementalCatalogInventory,
    ) =>
      assertCanonicalReferenceRelationshipClosure(
        candidate,
        fixture.p2,
        supplemental,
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
          at(value.dependencies, 0).referenced_subid = 0;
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
          const trigger = at(value.triggers, 0);
          value.dependencies.push({
            object_catalog: "pg_trigger",
            object_oid: String(trigger.trigger_oid),
            object_subid: 0,
            dependency_kind: "n",
            referenced_catalog: "pg_proc",
            referenced_oid: String(trigger.function_oid),
            referenced_subid: 0,
          });
        }),
      ),
    ).toThrow(/fabricated dependency edge set/);
    const wrongQualifiedFunction = structuredClone(base);
    const wrongQualifiedSupplemental = structuredClone(fixture.supplemental);
    at(wrongQualifiedFunction.triggers, 0).function_schema = "public";
    const wrongQualifiedRow = wrongQualifiedSupplemental.triggers.find(
      (row) =>
        String(row.trigger_oid) ===
        String(at(wrongQualifiedFunction.triggers, 0).trigger_oid),
    );
    if (!wrongQualifiedRow) throw new Error("missing synthetic trigger");
    wrongQualifiedRow.function_schema = "public";
    expect(() =>
      validateWithSupplemental(
        wrongQualifiedFunction,
        wrongQualifiedSupplemental,
      ),
    ).toThrow(/exact PG18 FK role matrix/);
    const wrongFunctionOid = structuredClone(base);
    const wrongFunctionOidSupplemental = structuredClone(fixture.supplemental);
    at(wrongFunctionOid.triggers, 0).function_oid = "99999";
    const wrongFunctionOidRow = wrongFunctionOidSupplemental.triggers.find(
      (row) =>
        String(row.trigger_oid) ===
        String(at(wrongFunctionOid.triggers, 0).trigger_oid),
    );
    if (!wrongFunctionOidRow) throw new Error("missing synthetic trigger");
    wrongFunctionOidRow.function_oid = "99999";
    expect(() =>
      validateWithSupplemental(wrongFunctionOid, wrongFunctionOidSupplemental),
    ).toThrow(/pinned PG18 builtin RI profile/);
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
          at(value.foreignKeys, 1).no_inherit = false;
        }),
      ),
    ).toThrow(/unsupported partition, inheritance, or locality/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.triggers, 1).update_of_columns = ["user_id"];
        }),
      ),
    ).toThrow(/update-column order/);
    expect(() =>
      validate(
        changed((value) => {
          at(value.foreignKeys, 0).supporting_index_oid = "99999";
        }),
      ),
    ).toThrow(/supporting index/);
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
