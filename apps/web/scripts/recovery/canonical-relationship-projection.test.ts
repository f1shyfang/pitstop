import { describe, expect, it } from "vitest";
import type { SupplementalCatalogInventory } from "./canonical-catalog-binding";
import type {
  CanonicalReferenceRelationshipInventory,
} from "./canonical-reference-relationships";
import { CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES } from "./canonical-reference-relationships";
import type {
  CompleteCatalogInventoryV2,
  CompleteRoutineRow,
  CompleteTriggerRow,
} from "./catalog";
import { stableJson } from "./canonical-protocol";
import {
  compareCanonicalRelationshipProjections,
  deriveCanonicalRelationshipProjection,
} from "./canonical-relationship-projection";

type Row = Record<string, unknown>;
type ColumnHandle = { position: number; attnum: number; name: string };
type SyntheticFk = {
  oid: string;
  name: string;
  childSchema: string;
  childTable: string;
  childOid: string;
  childNames: string[];
  childAttnums: number[];
  parentSchema: string;
  parentTable: string;
  parentOid: string;
  parentNames: string[];
  parentAttnums: number[];
  indexOid: string;
  indexName: string;
  deleteAction: "a" | "c";
  deferrable: boolean;
};

const BUILTIN_OIDS: Record<string, string> = {
  RI_FKey_check_ins: "1644",
  RI_FKey_check_upd: "1645",
  RI_FKey_cascade_del: "1646",
  RI_FKey_restrict_del: "1648",
  RI_FKey_setnull_del: "1650",
  RI_FKey_noaction_del: "1654",
  RI_FKey_noaction_upd: "1655",
};
const SUPPLEMENTAL_TARGET = {
  databaseName: "fixture_database",
  databaseOid: "7000",
  sessionUser: "fixture_session",
  role: "fixture_role",
  databaseOwner: "fixture_owner",
  serverAddress: "127.0.0.1",
  serverPort: 5432,
  serverVersionNum: "180006",
};
const FK_FIXTURES: SyntheticFk[] = [
  {
    oid: "5001",
    name: "children_user_id_fkey",
    childSchema: "public",
    childTable: "children",
    childOid: "4100",
    childNames: ["user_id"],
    childAttnums: [4],
    parentSchema: "public",
    parentTable: "users",
    parentOid: "4200",
    parentNames: ["id"],
    parentAttnums: [1],
    indexOid: "4300",
    indexName: "users_pkey",
    deleteAction: "a",
    deferrable: true,
  },
  {
    oid: "5002",
    name: "children_tenant_manager_fkey",
    childSchema: "public",
    childTable: "children",
    childOid: "4100",
    childNames: ["tenant_id", "manager_id"],
    childAttnums: [5, 6],
    parentSchema: "public",
    parentTable: "users",
    parentOid: "4200",
    parentNames: ["tenant_id", "id"],
    parentAttnums: [2, 1],
    indexOid: "4301",
    indexName: "users_tenant_id_id_key",
    deleteAction: "c",
    deferrable: false,
  },
  {
    oid: "5003",
    name: "nodes_parent_id_fkey",
    childSchema: "public",
    childTable: "nodes",
    childOid: "4400",
    childNames: ["parent_id"],
    childAttnums: [2],
    parentSchema: "public",
    parentTable: "nodes",
    parentOid: "4400",
    parentNames: ["id"],
    parentAttnums: [1],
    indexOid: "4401",
    indexName: "nodes_pkey",
    deleteAction: "a",
    deferrable: false,
  },
];

function keyHandles(names: string[], attnums: number[]): Row[] {
  return names.map((name, index) => ({
    position: index + 1,
    attnum: attnums[index],
    name,
  }));
}

function typedColumnHandles(value: unknown): ColumnHandle[] {
  if (!Array.isArray(value) || !value.every((entry): entry is ColumnHandle => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
    const row = entry as Row;
    return Object.keys(row).sort().join(",") === "attnum,name,position" &&
      typeof row.position === "number" && Number.isSafeInteger(row.position) && row.position > 0 &&
      typeof row.attnum === "number" && Number.isSafeInteger(row.attnum) && row.attnum > 0 &&
      typeof row.name === "string" && row.name.length > 0;
  }))
    throw new Error("Synthetic relationship fixture contains malformed column handles");
  return value;
}

function emptySections(): CompleteCatalogInventoryV2["sections"] {
  return {
    schemas: [],
    drizzleInfrastructure: [],
    tablesAndColumns: [],
    enums: [],
    userTypes: [],
    constraints: [],
    indexes: [],
    sequences: [],
    views: [],
    policies: [],
    triggers: [],
    extensions: [],
    routines: [],
    extensionMembership: [],
  };
}

function applicationRoutine(oid = "7100"): CompleteRoutineRow {
  return {
    routine_oid: oid,
    schema: "public",
    name: "application_event",
    kind: "f",
    identity_arguments: "event_id uuid",
    arguments_declaration: "event_id uuid",
    input_argument_count: 1,
    default_argument_count: 0,
    argument_defaults: null,
    argument_types: [{
      position: 1,
      schema: "pg_catalog",
      name: "uuid",
      formatted: "uuid",
      mode: "i",
      argument_name: "event_id",
    }],
    return_type: { schema: "pg_catalog", name: "trigger", formatted: "trigger" },
    returns_set: false,
    language: "plpgsql",
    definition: "CREATE FUNCTION public.application_event(event_id uuid) RETURNS trigger",
    source: "BEGIN RETURN NEW; END",
    volatility: "v",
    strict: false,
    security_definer: false,
    leakproof: false,
    parallel_safety: "u",
    cost: 100,
    estimated_rows: 0,
    owner: "fixture_owner",
    acl: null,
    configuration: null,
    coverage_gaps: [],
  };
}

function applicationTrigger(
  routine: CompleteRoutineRow,
  oid = "7200",
): CompleteTriggerRow {
  return {
    schema: "public",
    table_name: "children",
    name: "children_application_event",
    definition: "CREATE TRIGGER children_application_event AFTER INSERT ON children",
    enabled: "O",
    trigger_oid: oid,
    function_oid: String(routine.routine_oid),
    event_bits: 5,
    internal: false,
    timing: "AFTER",
    row_level: true,
    on_insert: true,
    on_delete: false,
    on_update: false,
    on_truncate: false,
    update_of_columns: [],
    when_expression_raw: null,
    arguments_hex: "",
    old_transition_table: null,
    new_transition_table: null,
    is_constraint: false,
    deferrable: false,
    initially_deferred: false,
    parent_trigger_oid: null,
    routine_oid: String(routine.routine_oid),
    routine_schema: routine.schema,
    routine_name: routine.name,
    routine_kind: routine.kind,
    routine_identity_arguments: routine.identity_arguments,
    routine: structuredClone(routine),
  };
}

function p2Constraint(fk: SyntheticFk): Row {
  const columns = fk.childNames.slice();
  const targetColumns = fk.parentNames.slice();
  const deleteAction = fk.deleteAction;
  return {
    schema: fk.childSchema,
    table_name: fk.childTable,
    name: fk.name,
    kind: "f",
    definition:
      "FOREIGN KEY (" + columns.join(", ") + ") REFERENCES " +
      fk.parentSchema + "." + fk.parentTable + " (" + targetColumns.join(", ") + ")" +
      (deleteAction === "c" ? " ON DELETE CASCADE" : ""),
    deferrable: fk.deferrable,
    initially_deferred: fk.deferrable,
    validated: true,
    columns,
    target_columns: targetColumns,
    target: fk.parentSchema + "." + fk.parentTable,
    update_action: "a",
    delete_action: deleteAction,
    match_type: "s",
  };
}

function p2Column(
  schema: string,
  table: string,
  ordinal: number,
  column: string,
): Row {
  return {
    schema,
    name: table,
    kind: "r",
    persistence: "p",
    row_security: false,
    force_row_security: false,
    ordinal,
    column_name: column,
    type: "uuid",
    not_null: false,
    default_expr: null,
    identity_kind: "",
    generated_kind: "",
    collation: null,
  };
}

function relation(
  schema: string,
  oid: string,
  name: string,
  kind: string,
  ownerReference: string | null,
): Row {
  return {
    schema,
    object_oid: oid,
    name,
    kind,
    persistence: "p",
    owner: "fixture_owner",
    acl: null,
    row_security: false,
    force_row_security: false,
    owner_reference: ownerReference,
  };
}

function roleRows(fk: SyntheticFk, firstOid: number): Row[] {
  const immediate = { deferrable: false, initially_deferred: false };
  const deferred = {
    deferrable: fk.deferrable,
    initially_deferred: fk.deferrable,
  };
  const parentDeleteFunction =
    fk.deleteAction === "c" ? "RI_FKey_cascade_del" : "RI_FKey_noaction_del";
  const definitions = [
    {
      name: "RI_FKey_check_ins",
      relationOid: fk.childOid,
      table: fk.childTable,
      relatedOid: fk.parentOid,
      relatedTable: fk.parentTable,
      event: 5,
      flags: deferred,
    },
    {
      name: "RI_FKey_check_upd",
      relationOid: fk.childOid,
      table: fk.childTable,
      relatedOid: fk.parentOid,
      relatedTable: fk.parentTable,
      event: 17,
      flags: deferred,
    },
    {
      name: parentDeleteFunction,
      relationOid: fk.parentOid,
      table: fk.parentTable,
      relatedOid: fk.childOid,
      relatedTable: fk.childTable,
      event: 9,
      flags: parentDeleteFunction === "RI_FKey_noaction_del" ? deferred : immediate,
    },
    {
      name: "RI_FKey_noaction_upd",
      relationOid: fk.parentOid,
      table: fk.parentTable,
      relatedOid: fk.childOid,
      relatedTable: fk.childTable,
      event: 17,
      flags: deferred,
    },
  ];
  return definitions.map((role, index) => {
    const oid = String(firstOid + index);
    return {
      trigger_oid: oid,
      schema: "public",
      relation_oid: role.relationOid,
      table_name: role.table,
      relation_kind: "r",
      name: "RI_ConstraintTrigger_c_" + oid,
      internal: true,
      enabled: "O",
      event_bits: role.event,
      update_of_columns: [],
      update_of_column_handles: [],
      when_expression_raw: null,
      definition: "CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_c_" + oid,
      arguments_hex: "",
      argument_count: 0,
      old_transition_table: null,
      new_transition_table: null,
      deferrable: role.flags.deferrable,
      initially_deferred: role.flags.initially_deferred,
      parent_trigger_oid: null,
      constraint_oid: fk.oid,
      constraint_name: fk.name,
      constraint_type: "f",
      related_relation_oid: role.relatedOid,
      related_schema: "public",
      related_table: role.relatedTable,
      function_oid: BUILTIN_OIDS[role.name],
      function_schema: "pg_catalog",
      function_name: role.name,
      function_kind: "f",
      function_identity_arguments: "",
      function_language: "internal",
    };
  });
}

function relationshipInventory(fks: SyntheticFk[] = FK_FIXTURES): CanonicalReferenceRelationshipInventory {
  const triggers = fks.flatMap((fk, index) => roleRows(fk, 6000 + index * 10));
  const foreignKeys = fks.map((fk) => ({
    constraint_oid: fk.oid,
    constraint_name: fk.name,
    constraint_type: "f",
    definition: String(p2Constraint(fk).definition),
    child_relation_oid: fk.childOid,
    child_schema: fk.childSchema,
    child_table: fk.childTable,
    child_relation_kind: "r",
    parent_relation_oid: fk.parentOid,
    parent_schema: fk.parentSchema,
    parent_table: fk.parentTable,
    parent_relation_kind: "r",
    parent_constraint_oid: null,
    is_local: true,
    inheritance_count: 0,
    deferrable: fk.deferrable,
    initially_deferred: fk.deferrable,
    validated: true,
    no_inherit: true,
    key_columns: keyHandles(fk.childNames, fk.childAttnums),
    referenced_key_columns: keyHandles(fk.parentNames, fk.parentAttnums),
    match_type: "s",
    update_action: "a",
    delete_action: fk.deleteAction,
    supporting_index_oid: fk.indexOid,
    supporting_index_schema: fk.parentSchema,
    supporting_index_name: fk.indexName,
  }));
  const dependencies: Row[] = [];
  for (const fk of fks) {
    for (const attnum of fk.childAttnums)
      dependencies.push({
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "a",
        referenced_catalog: "pg_class",
        referenced_oid: fk.childOid,
        referenced_subid: attnum,
      });
    for (const attnum of fk.parentAttnums)
      dependencies.push({
        object_catalog: "pg_constraint",
        object_oid: fk.oid,
        object_subid: 0,
        dependency_kind: "n",
        referenced_catalog: "pg_class",
        referenced_oid: fk.parentOid,
        referenced_subid: attnum,
      });
    dependencies.push({
      object_catalog: "pg_constraint",
      object_oid: fk.oid,
      object_subid: 0,
      dependency_kind: "n",
      referenced_catalog: "pg_class",
      referenced_oid: fk.indexOid,
      referenced_subid: 0,
    });
    for (const trigger of triggers.filter((row) => row.constraint_oid === fk.oid))
      dependencies.push({
        object_catalog: "pg_trigger",
        object_oid: trigger.trigger_oid,
        object_subid: 0,
        dependency_kind: "i",
        referenced_catalog: "pg_constraint",
        referenced_oid: fk.oid,
        referenced_subid: 0,
      });
  }
  return {
    protocol: 1,
    formatVersion: 1,
    queryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES.map((row) => ({ ...row })),
    triggers,
    foreignKeys,
    dependencies,
  };
}

function makeInputs(): {
  inventory: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
  relationships: CanonicalReferenceRelationshipInventory;
} {
  const relationships = relationshipInventory();
  const routine = applicationRoutine();
  const appTrigger = applicationTrigger(routine);
  const p2 = emptySections();
  p2.constraints = FK_FIXTURES.map(p2Constraint);
  p2.tablesAndColumns = [
    p2Column("public", "children", 1, "id"),
    p2Column("public", "children", 4, "user_id"),
    p2Column("public", "children", 5, "tenant_id"),
    p2Column("public", "children", 6, "manager_id"),
    p2Column("public", "users", 1, "id"),
    p2Column("public", "users", 2, "tenant_id"),
    p2Column("public", "nodes", 1, "id"),
    p2Column("public", "nodes", 2, "parent_id"),
  ];
  p2.routines = [routine];
  p2.triggers = [appTrigger];
  const inventory: CompleteCatalogInventoryV2 = { formatVersion: 2, sections: p2 };
  const supplementalTriggers = relationships.triggers.map((row) => ({
    schema: row.schema,
    table_name: row.table_name,
    trigger_oid: row.trigger_oid,
    name: row.name,
    function_oid: row.function_oid,
    function_schema: row.function_schema,
    function_name: row.function_name,
    function_identity_arguments: row.function_identity_arguments,
    enabled: row.enabled,
    event_bits: row.event_bits,
    internal: true,
    update_of_columns: row.update_of_columns,
    when_expression_raw: row.when_expression_raw,
    definition: row.definition,
    old_transition_table: row.old_transition_table,
    new_transition_table: row.new_transition_table,
  }));
  supplementalTriggers.push({
    schema: appTrigger.schema,
    table_name: appTrigger.table_name,
    trigger_oid: appTrigger.trigger_oid,
    name: appTrigger.name,
    function_oid: appTrigger.function_oid,
    function_schema: appTrigger.routine_schema,
    function_name: appTrigger.routine_name,
    function_identity_arguments: appTrigger.routine_identity_arguments,
    enabled: appTrigger.enabled,
    event_bits: appTrigger.event_bits,
    internal: false,
    update_of_columns: appTrigger.update_of_columns,
    when_expression_raw: appTrigger.when_expression_raw,
    definition: appTrigger.definition,
    old_transition_table: appTrigger.old_transition_table,
    new_transition_table: appTrigger.new_transition_table,
  });
  const supplemental: SupplementalCatalogInventory = {
    protocol: 1,
    target: structuredClone(SUPPLEMENTAL_TARGET),
    namespaces: [],
    relations: [
      relation("public", "4100", "children", "r", null),
      relation("public", "4200", "users", "r", null),
      relation("public", "4400", "nodes", "r", null),
      ...FK_FIXTURES.map((fk) =>
        relation(
          fk.parentSchema,
          fk.indexOid,
          fk.indexName,
          "i",
          fk.parentSchema + "." + fk.parentTable,
        ),
      ),
    ],
    types: [],
    routines: [{
      schema: routine.schema,
      object_oid: routine.routine_oid,
      name: routine.name,
      kind: routine.kind,
      identity_arguments: routine.identity_arguments,
      owner: routine.owner,
      acl: routine.acl,
      configuration: routine.configuration,
      security_definer: routine.security_definer,
      volatility: routine.volatility,
      definition: routine.definition,
    }],
    triggers: supplementalTriggers,
    policies: [],
    constraints: relationships.foreignKeys.map((fk) => ({
      schema: fk.child_schema,
      table_name: fk.child_table,
      constraint_oid: fk.constraint_oid,
      name: fk.constraint_name,
      kind: "f",
      definition: fk.definition,
      deferrable: fk.deferrable,
      initially_deferred: fk.initially_deferred,
      validated: fk.validated,
      is_local: true,
      inheritance_count: 0,
      no_inherit: true,
      nulls_not_distinct: null,
    })),
    collations: [],
    operators: [],
    operatorClasses: [],
    operatorFamilies: [],
    dependencies: [],
  };
  return { inventory, supplemental, relationships };
}

function syncFkCounterparts(
  input: ReturnType<typeof makeInputs>,
  index: number,
): void {
  const fk = input.relationships.foreignKeys[index]!;
  const childColumns = typedColumnHandles(fk.key_columns);
  const parentColumns = typedColumnHandles(fk.referenced_key_columns);
  const p2 = input.inventory.sections.constraints.find(
    (row) => row.kind === "f" && row.schema === fk.child_schema &&
      row.table_name === fk.child_table && row.name === fk.constraint_name,
  )!;
  Object.assign(p2, {
    kind: fk.constraint_type,
    definition: fk.definition,
    deferrable: fk.deferrable,
    initially_deferred: fk.initially_deferred,
    validated: fk.validated,
    columns: childColumns.map((column) => column.name),
    target_columns: parentColumns.map((column) => column.name),
    target: fk.parent_schema + "." + fk.parent_table,
    update_action: fk.update_action,
    delete_action: fk.delete_action,
    match_type: fk.match_type,
  });
  const supplemental = input.supplemental.constraints.find(
    (row) => String(row.constraint_oid) === String(fk.constraint_oid),
  )!;
  Object.assign(supplemental, {
    schema: fk.child_schema,
    table_name: fk.child_table,
    name: fk.constraint_name,
    kind: fk.constraint_type,
    definition: fk.definition,
    deferrable: fk.deferrable,
    initially_deferred: fk.initially_deferred,
    validated: fk.validated,
    is_local: fk.is_local,
    inheritance_count: fk.inheritance_count,
    no_inherit: fk.no_inherit,
    nulls_not_distinct: null,
  });
}

function setInternalTriggerDeferral(
  input: ReturnType<typeof makeInputs>,
  fkOid: string,
  deferrable: boolean,
): void {
  for (const trigger of input.relationships.triggers.filter(
    (row) => String(row.constraint_oid) === fkOid,
  )) {
    const deferredRole = trigger.function_name === "RI_FKey_check_ins" ||
      trigger.function_name === "RI_FKey_check_upd" ||
      trigger.function_name === "RI_FKey_noaction_del" ||
      trigger.function_name === "RI_FKey_noaction_upd";
    trigger.deferrable = deferredRole && deferrable;
    trigger.initially_deferred = deferredRole && deferrable;
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Row)) deepFreeze(child);
  }
  return value;
}

function remapLocalOids(
  input: ReturnType<typeof makeInputs>,
): ReturnType<typeof makeInputs> {
  const value = structuredClone(input);
  const map = new Map<string, string>();
  const ids = new Set<string>([
    ...FK_FIXTURES.map((fk) => fk.oid),
    ...FK_FIXTURES.map((fk) => fk.childOid),
    ...FK_FIXTURES.map((fk) => fk.parentOid),
    ...FK_FIXTURES.map((fk) => fk.indexOid),
    ...value.relationships.triggers.map((row) => String(row.trigger_oid)),
    String(value.inventory.sections.triggers[0]?.trigger_oid),
    String(value.inventory.sections.routines[0]?.routine_oid),
  ]);
  for (const oid of ids) if (oid !== "undefined") map.set(oid, String(90000 + Number(oid)));
  const replace = (oid: unknown): unknown => map.get(String(oid)) ?? oid;
  for (const fk of value.relationships.foreignKeys) {
    fk.constraint_oid = replace(fk.constraint_oid);
    fk.child_relation_oid = replace(fk.child_relation_oid);
    fk.parent_relation_oid = replace(fk.parent_relation_oid);
    fk.supporting_index_oid = replace(fk.supporting_index_oid);
  }
  for (const trigger of value.relationships.triggers) {
    const oldOid = String(trigger.trigger_oid);
    const newOid = String(replace(oldOid));
    trigger.trigger_oid = newOid;
    trigger.relation_oid = replace(trigger.relation_oid);
    trigger.related_relation_oid = replace(trigger.related_relation_oid);
    trigger.constraint_oid = replace(trigger.constraint_oid);
    trigger.name = "RI_ConstraintTrigger_c_" + newOid;
    trigger.definition = "CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_c_" + newOid;
  }
  for (const dependency of value.relationships.dependencies) {
    dependency.object_oid = replace(dependency.object_oid);
    dependency.referenced_oid = replace(dependency.referenced_oid);
  }
  for (const row of value.supplemental.constraints) row.constraint_oid = replace(row.constraint_oid);
  for (const row of value.supplemental.relations) row.object_oid = replace(row.object_oid);
  for (const row of value.supplemental.triggers) {
    const oldOid = String(row.trigger_oid);
    row.trigger_oid = replace(row.trigger_oid);
    if (row.internal) {
      row.name = "RI_ConstraintTrigger_c_" + String(replace(oldOid));
      row.definition = "CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_c_" + String(replace(oldOid));
    } else {
      row.function_oid = replace(row.function_oid);
    }
  }
  for (const row of value.supplemental.routines) row.object_oid = replace(row.object_oid);
  const routine = value.inventory.sections.routines[0];
  if (routine) routine.routine_oid = String(replace(routine.routine_oid));
  const appTrigger = value.inventory.sections.triggers[0];
  if (appTrigger) {
    appTrigger.trigger_oid = String(replace(appTrigger.trigger_oid));
    appTrigger.function_oid = String(replace(appTrigger.function_oid));
    appTrigger.routine_oid = String(replace(appTrigger.routine_oid));
    appTrigger.routine.routine_oid = String(replace(appTrigger.routine.routine_oid));
  }
  return value;
}

describe("canonical relationship projection diagnostics", () => {
  it("is deterministic, input-immutable, and distinguishes repeated-pair and self-FK roles", () => {
    const input = makeInputs();
    const before = stableJson(input);
    deepFreeze(input);
    const first = deriveCanonicalRelationshipProjection(input);
    const second = deriveCanonicalRelationshipProjection(input);
    expect(stableJson(first)).toBe(stableJson(second));
    expect(stableJson(input)).toBe(before);
    expect(first.semantic.foreignKeys).toHaveLength(3);
    expect(first.semantic.internalTriggers).toHaveLength(12);
    expect(first.semantic.applicationTriggers).toHaveLength(1);
    expect(first.semantic.applicationRoutines).toHaveLength(1);
    const repeated = first.semantic.foreignKeys.filter(
      (fk) => stableJson(fk.identity) === stableJson({ child: { schema: "public", name: "children" }, name: "children_user_id_fkey" }) ||
        stableJson(fk.identity) === stableJson({ child: { schema: "public", name: "children" }, name: "children_tenant_manager_fkey" }),
    );
    expect(repeated).toHaveLength(2);
    expect(first.semantic.internalTriggers.filter(
      (trigger) => stableJson(trigger.identity).includes("nodes_parent_id_fkey"),
    )).toHaveLength(4);
  });

  it("keeps remapped raw allocation evidence separate from matching semantic relationships", () => {
    const left = deriveCanonicalRelationshipProjection(makeInputs());
    const right = deriveCanonicalRelationshipProjection(remapLocalOids(makeInputs()));
    const comparison = compareCanonicalRelationshipProjections(left, right);
    expect(comparison.semanticDifferences).toEqual([]);
    expect(comparison.localEvidenceDifferences.length).toBeGreaterThan(0);
    expect(comparison.limitation).toContain("complete catalog equivalence and approval are not assessed");
    expect(comparison).not.toHaveProperty("equivalent");
    expect(comparison).not.toHaveProperty("approved");
  });

  it("holds on FK, dependency, function-identity, application-trigger, and unknown-field contradictions", () => {
    const base = makeInputs();
    const derive = (input: ReturnType<typeof makeInputs>) =>
      deriveCanonicalRelationshipProjection(input);
    const badAction = structuredClone(base);
    badAction.relationships.foreignKeys[0]!.delete_action = "c";
    expect(() => derive(badAction)).toThrow(/P2 identity evidence|FK dependency rows/);

    const badAttnum = structuredClone(base);
    typedColumnHandles(badAttnum.relationships.foreignKeys[0]!.key_columns)[0]!.attnum = 99;
    const badAttnumDependency = badAttnum.relationships.dependencies.find(
      (dependency) => dependency.object_catalog === "pg_constraint" &&
        String(dependency.object_oid) === String(badAttnum.relationships.foreignKeys[0]!.constraint_oid) &&
        dependency.referenced_oid === badAttnum.relationships.foreignKeys[0]!.child_relation_oid,
    );
    badAttnumDependency!.referenced_subid = 99;
    expect(() => derive(badAttnum)).toThrow(/P2 column identity|attribute number/);

    const badSupport = structuredClone(base);
    badSupport.relationships.foreignKeys[0]!.supporting_index_name = "wrong_index";
    expect(() => derive(badSupport)).toThrow(/supporting-index OID/);

    const fakeBuiltinEdge = structuredClone(base);
    fakeBuiltinEdge.relationships.dependencies.push({
      object_catalog: "pg_trigger",
      object_oid: String(fakeBuiltinEdge.relationships.triggers[0]!.trigger_oid),
      object_subid: 0,
      dependency_kind: "n",
      referenced_catalog: "pg_proc",
      referenced_oid: "1644",
      referenced_subid: 0,
    });
    expect(() => derive(fakeBuiltinEdge)).toThrow(/dependency edge set/);

    const wrongFunction = structuredClone(base);
    wrongFunction.relationships.triggers[0]!.function_oid = "99999";
    wrongFunction.supplemental.triggers.find((row) => row.internal)!.function_oid = "99999";
    expect(() => derive(wrongFunction)).toThrow(/builtin OID profile|pinned PG18 builtin/);

    const missingApplicationTrigger = structuredClone(base);
    missingApplicationTrigger.supplemental.triggers.pop();
    expect(() => derive(missingApplicationTrigger)).toThrow(/application trigger coverage/);

    const unknownSupplementalField = structuredClone(base);
    (unknownSupplementalField.supplemental.triggers[0] as Row).unexpected = true;
    expect(() => derive(unknownSupplementalField)).toThrow(/unsupported shape/);

    const changedDefinition = structuredClone(base);
    changedDefinition.inventory.sections.triggers[0]!.definition += " WHEN (NEW.id IS NOT NULL)";
    changedDefinition.supplemental.triggers.find((row) => row.internal === false)!.definition =
      changedDefinition.inventory.sections.triggers[0]!.definition;
    const baseProjection = derive(base);
    const changedProjection = derive(changedDefinition);
    const comparison = compareCanonicalRelationshipProjections(baseProjection, changedProjection);
    expect(comparison.semanticDifferences.some((difference) => difference.path.includes("/definition"))).toBe(true);
  });

  it("retains every raw evidence field and holds on internally inconsistent qualified RI tuples", () => {
    const input = makeInputs();
    const projection = deriveCanonicalRelationshipProjection(input);
    expect(projection.localPhysicalEvidence).toEqual(input);

    const badTuple = structuredClone(input);
    const trigger = badTuple.relationships.triggers[0]!;
    const row = badTuple.supplemental.triggers.find(
      (candidate) => String(candidate.trigger_oid) === String(trigger.trigger_oid),
    )!;
    trigger.table_name = "other_table";
    row.table_name = "other_table";
    expect(() => deriveCanonicalRelationshipProjection(badTuple)).toThrow(/qualified relation or FK tuple/);

    for (const [field, value] of [
      ["schema", "drizzle"],
      ["related_schema", "drizzle"],
      ["related_table", "other_table"],
      ["relation_kind", "p"],
      ["constraint_name", "other_fk"],
    ] as const) {
      const inconsistent = structuredClone(input);
      const candidate = inconsistent.relationships.triggers[0]!;
      candidate[field] = value;
      if (field === "schema") {
        inconsistent.supplemental.triggers.find(
          (item) => String(item.trigger_oid) === String(candidate.trigger_oid),
        )!.schema = value;
      }
      expect(() => deriveCanonicalRelationshipProjection(inconsistent)).toThrow(/tuple|role matrix/);
    }

    const badRelatedTuple = structuredClone(input);
    const relatedTrigger = badRelatedTuple.relationships.triggers[0]!;
    relatedTrigger.related_schema = "drizzle";
    expect(() => deriveCanonicalRelationshipProjection(badRelatedTuple)).toThrow(/qualified relation or FK tuple/);
  });

  it("requires the exact supplemental PG18.6 target identity shape before projection", () => {
    const positive = deriveCanonicalRelationshipProjection(makeInputs());
    expect(positive.localPhysicalEvidence.supplemental.target).toEqual(SUPPLEMENTAL_TARGET);

    const missingTargetField = makeInputs();
    delete (missingTargetField.supplemental.target as Row).serverVersionNum;
    expect(() => deriveCanonicalRelationshipProjection(missingTargetField)).toThrow(/target identity.*unsupported shape/);

    const unknownTargetField = makeInputs();
    (unknownTargetField.supplemental.target as Row).serverVersion = "18.6";
    expect(() => deriveCanonicalRelationshipProjection(unknownTargetField)).toThrow(/target identity.*unsupported shape/);

    for (const version of ["180005", "190000", "18.6", 180006]) {
      const unsupportedVersion = makeInputs();
      (unsupportedVersion.supplemental.target as Row).serverVersionNum = version;
      expect(() => deriveCanonicalRelationshipProjection(unsupportedVersion)).toThrow(/PG18.6 profile/);
    }

    const malformedIdentity = makeInputs();
    (malformedIdentity.supplemental.target as Row).databaseOid = "0";
    expect(() => deriveCanonicalRelationshipProjection(malformedIdentity)).toThrow(/target identity.*malformed/);
  });

  it("requires the pinned qualified builtin function profile and reflects consistent action changes", () => {
    const base = makeInputs();
    for (const [field, value] of [
      ["function_kind", "a"],
      ["function_identity_arguments", "text"],
      ["function_language", "plpgsql"],
    ] as const) {
      const wrongProfile = structuredClone(base);
      const candidate = wrongProfile.relationships.triggers[0]!;
      candidate[field] = value;
      if (field === "function_identity_arguments") {
        wrongProfile.supplemental.triggers.find(
          (row) => String(row.trigger_oid) === String(candidate.trigger_oid),
        )!.function_identity_arguments = value;
      }
      expect(() => deriveCanonicalRelationshipProjection(wrongProfile)).toThrow(/profile|role matrix/);
    }

    const wrongFunctionName = structuredClone(base);
    const trigger = wrongFunctionName.relationships.triggers.find(
      (row) => row.function_name === "RI_FKey_noaction_del" && row.constraint_oid === "5001",
    )!;
    trigger.function_name = "RI_FKey_cascade_del";
    trigger.function_oid = BUILTIN_OIDS.RI_FKey_cascade_del!;
    const functionSupplement = wrongFunctionName.supplemental.triggers.find(
      (row) => String(row.trigger_oid) === String(trigger.trigger_oid),
    )!;
    functionSupplement.function_name = trigger.function_name;
    functionSupplement.function_oid = trigger.function_oid;
    expect(() => deriveCanonicalRelationshipProjection(wrongFunctionName)).toThrow(/role matrix|action/);

    const changedAction = makeInputs();
    const fk = changedAction.relationships.foreignKeys[0]!;
    fk.delete_action = "c";
    fk.definition = "FOREIGN KEY (user_id) REFERENCES public.users (id) ON DELETE CASCADE";
    const parentDelete = changedAction.relationships.triggers.find(
      (row) => row.constraint_oid === fk.constraint_oid && row.function_name === "RI_FKey_noaction_del",
    )!;
    parentDelete.function_name = "RI_FKey_cascade_del";
    parentDelete.function_oid = BUILTIN_OIDS.RI_FKey_cascade_del!;
    parentDelete.deferrable = false;
    parentDelete.initially_deferred = false;
    const parentDeleteSupplement = changedAction.supplemental.triggers.find(
      (row) => String(row.trigger_oid) === String(parentDelete.trigger_oid),
    )!;
    parentDeleteSupplement.function_name = parentDelete.function_name;
    parentDeleteSupplement.function_oid = parentDelete.function_oid;
    syncFkCounterparts(changedAction, 0);
    const comparison = compareCanonicalRelationshipProjections(
      deriveCanonicalRelationshipProjection(base),
      deriveCanonicalRelationshipProjection(changedAction),
    );
    expect(comparison.semanticDifferences.some((difference) =>
      difference.path.includes("deleteAction") || difference.path.includes("cascade-delete"),
    )).toBe(true);
  });

  it("holds on missing, duplicate, cross-FK, lookalike, and unsupported dependency roles", () => {
    const base = makeInputs();
    const missingColumn = structuredClone(base);
    missingColumn.relationships.dependencies.splice(
      missingColumn.relationships.dependencies.findIndex(
        (row) => row.object_catalog === "pg_constraint" && row.dependency_kind === "a",
      ), 1,
    );
    expect(() => deriveCanonicalRelationshipProjection(missingColumn)).toThrow(/dependency|column/);

    const wrongSupportKind = structuredClone(base);
    const supportEdge = wrongSupportKind.relationships.dependencies.find(
      (row) => row.object_catalog === "pg_constraint" && row.referenced_subid === 0,
    )!;
    supportEdge.dependency_kind = "a";
    expect(() => deriveCanonicalRelationshipProjection(wrongSupportKind)).toThrow(/dependency|supporting index/);

    const missingIndex = structuredClone(base);
    missingIndex.relationships.dependencies.splice(
      missingIndex.relationships.dependencies.findIndex(
        (row) => row.object_catalog === "pg_constraint" && row.referenced_subid === 0,
      ), 1,
    );
    expect(() => deriveCanonicalRelationshipProjection(missingIndex)).toThrow(/dependency|supporting index/);

    const wrongColumnKind = structuredClone(base);
    const childColumnEdge = wrongColumnKind.relationships.dependencies.find(
      (row) => row.object_catalog === "pg_constraint" && row.dependency_kind === "a",
    )!;
    childColumnEdge.dependency_kind = "n";
    expect(() => deriveCanonicalRelationshipProjection(wrongColumnKind)).toThrow(/dependency|column/);

    const missingRole = structuredClone(base);
    const removedRole = missingRole.relationships.triggers.shift()!;
    missingRole.supplemental.triggers = missingRole.supplemental.triggers.filter(
      (row) => String(row.trigger_oid) !== String(removedRole.trigger_oid),
    );
    missingRole.relationships.dependencies = missingRole.relationships.dependencies.filter(
      (row) => !(row.object_catalog === "pg_trigger" && row.object_oid === removedRole.trigger_oid),
    );
    expect(() => deriveCanonicalRelationshipProjection(missingRole)).toThrow(/role|trigger/);

    const duplicateRole = structuredClone(base);
    const role = structuredClone(duplicateRole.relationships.triggers[0]!);
    role.trigger_oid = "69999";
    role.name = "RI_ConstraintTrigger_c_69999";
    role.definition = "CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_c_69999";
    duplicateRole.relationships.triggers.push(role);
    duplicateRole.supplemental.triggers.push({
      ...duplicateRole.supplemental.triggers.find(
        (row) => String(row.trigger_oid) === String(duplicateRole.relationships.triggers[0]!.trigger_oid),
      )!,
      trigger_oid: role.trigger_oid,
      name: role.name,
      definition: role.definition,
    });
    duplicateRole.relationships.dependencies.push({
      object_catalog: "pg_trigger",
      object_oid: role.trigger_oid,
      object_subid: 0,
      dependency_kind: "i",
      referenced_catalog: "pg_constraint",
      referenced_oid: role.constraint_oid,
      referenced_subid: 0,
    });
    expect(() => deriveCanonicalRelationshipProjection(duplicateRole)).toThrow(/role|trigger/);

    const crossFkRole = structuredClone(base);
    const crossTrigger = crossFkRole.relationships.triggers[0]!;
    crossTrigger.constraint_oid = crossFkRole.relationships.foreignKeys[1]!.constraint_oid;
    crossTrigger.constraint_name = crossFkRole.relationships.foreignKeys[1]!.constraint_name;
    for (const edge of crossFkRole.relationships.dependencies.filter(
      (row) => row.object_catalog === "pg_trigger" && row.object_oid === crossTrigger.trigger_oid,
    )) edge.referenced_oid = crossTrigger.constraint_oid;
    expect(() => deriveCanonicalRelationshipProjection(crossFkRole)).toThrow(/role|tuple|trigger/);

    const publicLookalike = structuredClone(base);
    publicLookalike.relationships.triggers[0]!.function_schema = "public";
    const lookalikeSupplement = publicLookalike.supplemental.triggers.find(
      (row) => row.internal && String(row.trigger_oid) === String(publicLookalike.relationships.triggers[0]!.trigger_oid),
    )!;
    lookalikeSupplement.function_schema = "public";
    expect(() => deriveCanonicalRelationshipProjection(publicLookalike)).toThrow(/PG18 FK role matrix/);
  });

  it("holds on inherited/unknown FK profiles and unmatched application counterparts", () => {
    const base = makeInputs();
    const inherited = structuredClone(base);
    inherited.relationships.foreignKeys[0]!.inheritance_count = 1;
    inherited.supplemental.constraints.find((row) => row.constraint_oid === "5001")!.inheritance_count = 1;
    expect(() => deriveCanonicalRelationshipProjection(inherited)).toThrow(/inheritance/);

    for (const [field, value] of [
      ["validated", false],
      ["is_local", false],
      ["inheritance_count", 1],
      ["no_inherit", false],
      ["nulls_not_distinct", false],
    ] as const) {
      const badSupplementalFlags = structuredClone(base);
      const supplementalFk = badSupplementalFlags.supplemental.constraints.find(
        (row) => row.constraint_oid === "5001",
      )!;
      supplementalFk[field] = value;
      expect(() => deriveCanonicalRelationshipProjection(badSupplementalFlags)).toThrow(/supplemental FK counterpart/);
    }

    const badP2MatchType = structuredClone(base);
    badP2MatchType.inventory.sections.constraints.find((row) => row.kind === "f")!.match_type = "f";
    expect(() => deriveCanonicalRelationshipProjection(badP2MatchType)).toThrow(/P2 FK counterpart/);

    const unsupportedProfile = structuredClone(base);
    unsupportedProfile.relationships.foreignKeys[0]!.child_schema = "other_schema";
    expect(() => deriveCanonicalRelationshipProjection(unsupportedProfile)).toThrow(/namespace profile/);

    const unknownP2Field = structuredClone(base);
    (unknownP2Field.inventory.sections.constraints.find((row) => row.kind === "f") as Row).future_attr = true;
    expect(() => deriveCanonicalRelationshipProjection(unknownP2Field)).toThrow(/unsupported shape/);

    const extraApplicationTrigger = structuredClone(base);
    extraApplicationTrigger.supplemental.triggers.push({
      ...extraApplicationTrigger.supplemental.triggers.find((row) => row.internal === false)!,
      trigger_oid: "7299",
      name: "extra_application_event",
    });
    expect(() => deriveCanonicalRelationshipProjection(extraApplicationTrigger)).toThrow(/trigger coverage|unmatched/);

    const extraApplicationRoutine = structuredClone(base);
    extraApplicationRoutine.supplemental.routines.push({
      ...extraApplicationRoutine.supplemental.routines[0]!,
      object_oid: "7199",
      name: "extra_application_function",
    });
    expect(() => deriveCanonicalRelationshipProjection(extraApplicationRoutine)).toThrow(/routine coverage/);

    const unmatchedP2Routine = structuredClone(base);
    const routine = structuredClone(unmatchedP2Routine.inventory.sections.routines[0]!);
    routine.routine_oid = "7199";
    routine.name = "extra_application_function";
    unmatchedP2Routine.inventory.sections.routines.push(routine);
    expect(() => deriveCanonicalRelationshipProjection(unmatchedP2Routine)).toThrow(/routine coverage/);

    const unmatchedP2Trigger = structuredClone(base);
    const appTrigger = structuredClone(unmatchedP2Trigger.inventory.sections.triggers[0]!);
    appTrigger.trigger_oid = "7299";
    appTrigger.name = "extra_application_event";
    unmatchedP2Trigger.inventory.sections.triggers.push(appTrigger);
    expect(() => deriveCanonicalRelationshipProjection(unmatchedP2Trigger)).toThrow(/trigger coverage/);
  });

  it("reports physical attnum remapping, ordered key changes, validation, and deferral as semantic changes", () => {
    const original = deriveCanonicalRelationshipProjection(makeInputs());

    const remappedAttnum = makeInputs();
    const fk = remappedAttnum.relationships.foreignKeys[0]!;
    typedColumnHandles(fk.key_columns)[0]!.attnum = 8;
    remappedAttnum.relationships.dependencies.find(
      (row) => row.object_catalog === "pg_constraint" && row.object_oid === fk.constraint_oid &&
        row.referenced_oid === fk.child_relation_oid && row.dependency_kind === "a",
    )!.referenced_subid = 8;
    remappedAttnum.inventory.sections.tablesAndColumns.find(
      (row) => row.schema === fk.child_schema && row.name === fk.child_table && row.ordinal === 4,
    )!.ordinal = 8;
    const remappedComparison = compareCanonicalRelationshipProjections(
      original,
      deriveCanonicalRelationshipProjection(remappedAttnum),
    );
    expect(remappedComparison.semanticDifferences.some((difference) =>
      difference.path.includes("childAttnum") || difference.path.includes("attnum"),
    )).toBe(true);

    const reordered = makeInputs();
    const composite = reordered.relationships.foreignKeys[1]!;
    for (const columns of [
      typedColumnHandles(composite.key_columns),
      typedColumnHandles(composite.referenced_key_columns),
    ]) {
      [columns[0]!.name, columns[1]!.name] = [columns[1]!.name, columns[0]!.name];
      [columns[0]!.attnum, columns[1]!.attnum] = [columns[1]!.attnum, columns[0]!.attnum];
    }
    composite.definition = "FOREIGN KEY (manager_id, tenant_id) REFERENCES public.users (id, tenant_id) ON DELETE CASCADE";
    syncFkCounterparts(reordered, 1);
    const reorderedComparison = compareCanonicalRelationshipProjections(
      original,
      deriveCanonicalRelationshipProjection(reordered),
    );
    expect(reorderedComparison.semanticDifferences.some((difference) => difference.path.includes("/columns"))).toBe(true);

    const unvalidated = makeInputs();
    unvalidated.relationships.foreignKeys[0]!.validated = false;
    syncFkCounterparts(unvalidated, 0);
    const validationComparison = compareCanonicalRelationshipProjections(
      original,
      deriveCanonicalRelationshipProjection(unvalidated),
    );
    expect(validationComparison.semanticDifferences.some((difference) => difference.path.includes("validated"))).toBe(true);

    const nondeferrable = makeInputs();
    nondeferrable.relationships.foreignKeys[0]!.deferrable = false;
    nondeferrable.relationships.foreignKeys[0]!.initially_deferred = false;
    setInternalTriggerDeferral(nondeferrable, "5001", false);
    syncFkCounterparts(nondeferrable, 0);
    const deferralComparison = compareCanonicalRelationshipProjections(
      original,
      deriveCanonicalRelationshipProjection(nondeferrable),
    );
    expect(deferralComparison.semanticDifferences.some((difference) => difference.path.includes("deferrable"))).toBe(true);
  });
});
