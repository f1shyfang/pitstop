import type { SupplementalCatalogInventory } from "./canonical-catalog-binding";
import {
  assertCanonicalReferenceRelationshipClosure,
  validateCanonicalReferenceRelationshipInventory,
  type CanonicalReferenceRelationshipInventory,
} from "./canonical-reference-relationships";
import {
  assertCompleteCatalogV2,
  type CompleteCatalogInventoryV2,
  type CompleteRoutineRow,
  type CompleteTriggerRow,
} from "./catalog";
import { stableJson } from "./canonical-protocol";

export type CanonicalRelationshipProjectionInput = {
  inventory: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
  relationships: CanonicalReferenceRelationshipInventory;
};

export type RelationshipProjectionDifference = {
  path: string;
  left: unknown;
  right: unknown;
};

export type CanonicalRelationshipProjection = {
  diagnosticKind: "relationship-only-diagnostic";
  protocol: 1;
  semantic: {
    foreignKeys: Array<Record<string, unknown>>;
    internalTriggers: Array<Record<string, unknown>>;
    applicationTriggers: Array<Record<string, unknown>>;
    applicationRoutines: Array<Record<string, unknown>>;
    dependencies: Array<Record<string, unknown>>;
  };
  localPhysicalEvidence: {
    inventory: CompleteCatalogInventoryV2;
    supplemental: SupplementalCatalogInventory;
    relationships: CanonicalReferenceRelationshipInventory;
  };
};

export type CanonicalRelationshipProjectionComparison = {
  diagnosticKind: "relationship-projection-comparison-diagnostic";
  semanticDifferences: RelationshipProjectionDifference[];
  localEvidenceDifferences: RelationshipProjectionDifference[];
  limitation: "relationship-only; complete catalog equivalence and approval are not assessed";
};

const APPLICATION_SCHEMAS = new Set(["public", "drizzle", "slowlane_install"]);
const SUPPLEMENTAL_ROOT_KEYS = [
  "protocol", "target", "namespaces", "relations", "types", "routines",
  "triggers", "policies", "constraints", "collations", "operators",
  "operatorClasses", "operatorFamilies", "dependencies",
];
const SUPPLEMENTAL_TARGET_KEYS = [
  "databaseName", "databaseOid", "sessionUser", "role", "databaseOwner",
  "serverAddress", "serverPort", "serverVersionNum",
];
const SUPPORTED_SERVER_VERSION_NUM = "180006";
const SUPPLEMENTAL_ROUTINE_KEYS = [
  "schema", "object_oid", "name", "kind", "identity_arguments", "owner",
  "acl", "configuration", "security_definer", "volatility", "definition",
];
const SUPPLEMENTAL_TRIGGER_KEYS = [
  "schema", "table_name", "trigger_oid", "name", "function_oid",
  "function_schema", "function_name", "function_identity_arguments",
  "enabled", "event_bits", "internal", "update_of_columns",
  "when_expression_raw", "definition", "old_transition_table",
  "new_transition_table",
];
const SUPPLEMENTAL_CONSTRAINT_KEYS = [
  "schema", "table_name", "constraint_oid", "name", "kind", "definition",
  "deferrable", "initially_deferred", "validated", "is_local",
  "inheritance_count", "no_inherit", "nulls_not_distinct",
];
const SUPPLEMENTAL_RELATION_KEYS = [
  "schema", "object_oid", "name", "kind", "persistence", "owner", "acl",
  "row_security", "force_row_security", "owner_reference",
];
const P2_TABLE_COLUMN_KEYS = [
  "schema", "name", "kind", "persistence", "row_security",
  "force_row_security", "ordinal", "column_name", "type", "not_null",
  "default_expr", "identity_kind", "generated_kind", "collation",
];
const P2_FOREIGN_KEY_KEYS = [
  "schema", "table_name", "name", "kind", "definition", "deferrable",
  "initially_deferred", "validated", "columns", "target_columns", "target",
  "update_action", "delete_action", "match_type",
];
const PG18_BUILTIN_RI_FUNCTION_OIDS: Record<string, string> = {
  RI_FKey_check_ins: "1644",
  RI_FKey_check_upd: "1645",
  RI_FKey_cascade_del: "1646",
  RI_FKey_restrict_del: "1648",
  RI_FKey_setnull_del: "1650",
  RI_FKey_noaction_del: "1654",
  RI_FKey_noaction_upd: "1655",
};

type Row = Record<string, unknown>;
type QualifiedRelation = { schema: string; name: string };
type QualifiedRoutine = {
  schema: string;
  name: string;
  kind: string;
  identityArguments: string;
};

function hold(message: string): never {
  throw new Error("Canonical relationship projection HOLD: " + message);
}

function isRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: unknown, expected: readonly string[], label: string): asserts value is Row {
  if (!isRecord(value) || stableJson(Object.keys(value).sort()) !== stableJson([...expected].sort()))
    hold(label + " has an unsupported shape");
}

function nonempty(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) hold(label + " is unresolved");
}

function positiveOid(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value))
    hold(label + " is not a positive local OID");
}

function rows(value: unknown, label: string): Row[] {
  if (!Array.isArray(value) || !value.every(isRecord)) hold(label + " is not a row array");
  return value as Row[];
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    hold(label + " is not an ordered string array");
  return value as string[];
}

function compareIdentity(left: unknown, right: unknown): number {
  return stableJson(left).localeCompare(stableJson(right));
}

function makeQualified(schema: unknown, name: unknown, label: string): QualifiedRelation {
  nonempty(schema, label + " schema");
  nonempty(name, label + " name");
  return { schema, name };
}

function relationIdentity(relation: QualifiedRelation): string {
  return relation.schema + "." + relation.name;
}

function routineIdentity(routine: QualifiedRoutine): string {
  return stableJson([
    routine.schema,
    routine.name,
    routine.identityArguments,
    routine.kind,
  ]);
}

function validateSupplemental(supplemental: SupplementalCatalogInventory): {
  routines: Row[];
  triggers: Row[];
  constraints: Row[];
  relationsByOid: Map<string, Row>;
} {
  exactKeys(supplemental, SUPPLEMENTAL_ROOT_KEYS, "supplemental inventory");
  if (supplemental.protocol !== 1) hold("supplemental protocol is unsupported");
  const target = supplemental.target as Row;
  exactKeys(target, SUPPLEMENTAL_TARGET_KEYS, "supplemental target identity");
  if (typeof target.databaseName !== "string" || target.databaseName.length === 0 ||
      typeof target.databaseOid !== "string" || !/^[1-9][0-9]*$/.test(target.databaseOid) ||
      typeof target.sessionUser !== "string" || target.sessionUser.length === 0 ||
      typeof target.role !== "string" || target.role.length === 0 ||
      typeof target.databaseOwner !== "string" || target.databaseOwner.length === 0 ||
      (target.serverAddress !== null && typeof target.serverAddress !== "string") ||
      (target.serverPort !== null && (!Number.isSafeInteger(target.serverPort) || Number(target.serverPort) < 0 || Number(target.serverPort) > 65535)) ||
      target.serverVersionNum !== SUPPORTED_SERVER_VERSION_NUM)
    hold("supplemental target identity is malformed or outside the supported PG18.6 profile");
  const routines = rows(supplemental.routines, "supplemental routines");
  const triggers = rows(supplemental.triggers, "supplemental triggers");
  const constraints = rows(supplemental.constraints, "supplemental constraints");
  const relations = rows(supplemental.relations, "supplemental relations");
  for (const [index, row] of routines.entries()) {
    exactKeys(row, SUPPLEMENTAL_ROUTINE_KEYS, "supplemental routine " + index);
    nonempty(row.schema, "supplemental routine schema");
    positiveOid(row.object_oid, "supplemental routine OID");
    nonempty(row.name, "supplemental routine name");
    nonempty(row.kind, "supplemental routine kind");
    if (typeof row.identity_arguments !== "string") hold("supplemental routine signature is malformed");
  }
  for (const [index, row] of triggers.entries()) {
    exactKeys(row, SUPPLEMENTAL_TRIGGER_KEYS, "supplemental trigger " + index);
    nonempty(row.schema, "supplemental trigger schema");
    nonempty(row.table_name, "supplemental trigger table");
    positiveOid(row.trigger_oid, "supplemental trigger OID");
    nonempty(row.name, "supplemental trigger name");
    positiveOid(String(row.function_oid), "supplemental trigger function OID");
    nonempty(row.function_schema, "supplemental trigger function schema");
    nonempty(row.function_name, "supplemental trigger function name");
    if (typeof row.function_identity_arguments !== "string") hold("supplemental trigger signature is malformed");
    if (!Array.isArray(row.update_of_columns) || !row.update_of_columns.every((item) => typeof item === "string"))
      hold("supplemental trigger update columns are malformed");
    if (typeof row.internal !== "boolean" || typeof row.event_bits !== "number" || typeof row.enabled !== "string" || typeof row.definition !== "string")
      hold("supplemental trigger properties are malformed");
  }
  for (const [index, row] of constraints.entries()) {
    exactKeys(row, SUPPLEMENTAL_CONSTRAINT_KEYS, "supplemental constraint " + index);
    nonempty(row.schema, "supplemental constraint schema");
    nonempty(row.table_name, "supplemental constraint table");
    positiveOid(row.constraint_oid, "supplemental constraint OID");
    nonempty(row.name, "supplemental constraint name");
    nonempty(row.kind, "supplemental constraint kind");
  }
  const relationsByOid = new Map<string, Row>();
  for (const [index, row] of relations.entries()) {
    exactKeys(row, SUPPLEMENTAL_RELATION_KEYS, "supplemental relation " + index);
    positiveOid(row.object_oid, "supplemental relation OID");
    nonempty(row.schema, "supplemental relation schema");
    nonempty(row.name, "supplemental relation name");
    nonempty(row.kind, "supplemental relation kind");
    if (relationsByOid.has(row.object_oid)) hold("supplemental relation OIDs are duplicated");
    relationsByOid.set(row.object_oid, row);
  }
  return { routines, triggers, constraints, relationsByOid };
}

function assertSupplementalRoutineCoverage(
  inventory: CompleteCatalogInventoryV2,
  supplementalRoutines: Row[],
): Map<string, CompleteRoutineRow> {
  const p2Routines = inventory.sections.routines.filter((row) => APPLICATION_SCHEMAS.has(row.schema));
  const p2ByOid = new Map<string, CompleteRoutineRow>();
  for (const routine of p2Routines) {
    const oid = String(routine.routine_oid);
    if (p2ByOid.has(oid)) hold("P2 application routines have duplicate OIDs");
    p2ByOid.set(oid, routine);
  }
  const supplementByOid = new Map<string, Row>();
  for (const row of supplementalRoutines) {
    if (!APPLICATION_SCHEMAS.has(String(row.schema))) hold("supplemental routine is outside the supported namespace profile");
    const oid = String(row.object_oid);
    if (supplementByOid.has(oid)) hold("supplemental application routines have duplicate OIDs");
    supplementByOid.set(oid, row);
  }
  if (p2ByOid.size !== supplementByOid.size) hold("P2 and supplemental application routine coverage differs");
  for (const [oid, routine] of p2ByOid) {
    const row = supplementByOid.get(oid);
    if (!row || row.schema !== routine.schema || row.name !== routine.name || row.kind !== routine.kind || row.identity_arguments !== routine.identity_arguments)
      hold("supplemental routine OID does not resolve to the exact P2 qualified identity");
    if (row.owner !== routine.owner || stableJson(row.acl) !== stableJson(routine.acl) ||
        stableJson(row.configuration) !== stableJson(routine.configuration) ||
        row.security_definer !== routine.security_definer || row.volatility !== routine.volatility ||
        row.definition !== routine.definition)
      hold("supplemental routine properties differ from the exact P2 routine row");
  }
  return p2ByOid;
}

function assertForeignKeyCounterparts(
  relationships: CanonicalReferenceRelationshipInventory,
  inventory: CompleteCatalogInventoryV2,
  supplementalConstraints: Row[],
): void {
  const p2ForeignKeys = (inventory.sections.constraints as Row[]).filter(
    (row) => row.kind === "f" && APPLICATION_SCHEMAS.has(String(row.schema)),
  );
  const p2ByIdentity = new Map<string, Row>();
  for (const [index, row] of p2ForeignKeys.entries()) {
    exactKeys(row, P2_FOREIGN_KEY_KEYS, "P2 FK constraint " + index);
    const identity = stableJson([row.schema, row.table_name, row.name]);
    if (p2ByIdentity.has(identity)) hold("P2 FK qualified identities are duplicated");
    p2ByIdentity.set(identity, row);
  }
  const supplementalForeignKeys = supplementalConstraints.filter(
    (row) => row.kind === "f" && APPLICATION_SCHEMAS.has(String(row.schema)),
  );
  const supplementalByOid = new Map<string, Row>();
  for (const row of supplementalForeignKeys) {
    const oid = String(row.constraint_oid);
    if (supplementalByOid.has(oid)) hold("supplemental FK OIDs are duplicated");
    supplementalByOid.set(oid, row);
  }
  if (p2ByIdentity.size !== relationships.foreignKeys.length ||
      supplementalByOid.size !== relationships.foreignKeys.length)
    hold("P2, supplemental, and relationship FK coverage differs");
  for (const fk of relationships.foreignKeys) {
    const oid = String(fk.constraint_oid);
    const identity = stableJson([fk.child_schema, fk.child_table, fk.constraint_name]);
    const p2 = p2ByIdentity.get(identity);
    const supplemental = supplementalByOid.get(oid);
    const childColumns = fk.key_columns as Array<{ name: string }>;
    const parentColumns = fk.referenced_key_columns as Array<{ name: string }>;
    if (!p2 || !supplemental || p2.kind !== fk.constraint_type ||
        p2.definition !== fk.definition || p2.deferrable !== fk.deferrable ||
        p2.initially_deferred !== fk.initially_deferred || p2.validated !== fk.validated ||
        p2.update_action !== fk.update_action || p2.delete_action !== fk.delete_action ||
        p2.match_type !== fk.match_type || p2.target !== fk.parent_schema + "." + fk.parent_table ||
        stableJson(p2.columns) !== stableJson(childColumns.map((column) => column.name)) ||
        stableJson(p2.target_columns) !== stableJson(parentColumns.map((column) => column.name)))
      hold("P2 FK counterpart differs from its exact relationship identity or attributes");
    const supplementalIdentity = [supplemental.schema, supplemental.table_name, supplemental.name];
    if (String(supplemental.constraint_oid) !== oid ||
        stableJson(supplementalIdentity) !== stableJson([fk.child_schema, fk.child_table, fk.constraint_name]) ||
        supplemental.definition !== fk.definition || supplemental.deferrable !== fk.deferrable ||
        supplemental.initially_deferred !== fk.initially_deferred || supplemental.validated !== fk.validated ||
        supplemental.is_local !== fk.is_local || supplemental.inheritance_count !== fk.inheritance_count ||
        supplemental.no_inherit !== fk.no_inherit || supplemental.nulls_not_distinct !== null)
      hold("supplemental FK counterpart differs from its exact relationship identity or attributes");
  }
}

function assertApplicationTriggerCoverage(
  inventory: CompleteCatalogInventoryV2,
  supplementalTriggers: Row[],
  routinesByOid: Map<string, CompleteRoutineRow>,
): { p2Triggers: CompleteTriggerRow[]; supplementalByOid: Map<string, Row> } {
  const p2Triggers = inventory.sections.triggers;
  const p2ByOid = new Map<string, CompleteTriggerRow>();
  for (const trigger of p2Triggers) {
    if (trigger.internal !== false) hold("P2 trigger inventory contains an unsupported internal trigger");
    if (!APPLICATION_SCHEMAS.has(trigger.schema)) hold("P2 application trigger is outside the supported namespace profile");
    if (trigger.parent_trigger_oid !== null) hold("partition-parent application triggers are unsupported");
    const oid = String(trigger.trigger_oid);
    if (p2ByOid.has(oid)) hold("P2 application triggers have duplicate OIDs");
    p2ByOid.set(oid, trigger);
  }
  const supplementalByOid = new Map<string, Row>();
  for (const row of supplementalTriggers) {
    if (!APPLICATION_SCHEMAS.has(String(row.schema))) hold("supplemental trigger is outside the supported namespace profile");
    const oid = String(row.trigger_oid);
    if (supplementalByOid.has(oid)) hold("supplemental triggers have duplicate OIDs");
    supplementalByOid.set(oid, row);
  }
  const applicationSupplemental = [...supplementalByOid.values()].filter((row) => row.internal === false);
  if (applicationSupplemental.length !== p2Triggers.length) hold("application trigger coverage differs between P2 and supplemental inventories");
  for (const trigger of p2Triggers) {
    const oid = String(trigger.trigger_oid);
    const row = supplementalByOid.get(oid);
    if (!row || row.internal !== false) hold("application trigger OID has no exact supplemental counterpart");
    const routine = routinesByOid.get(String(trigger.function_oid));
    if (!routine || trigger.routine_oid !== trigger.function_oid || trigger.routine.schema !== routine.schema || trigger.routine.name !== routine.name || trigger.routine.kind !== routine.kind || trigger.routine.identity_arguments !== routine.identity_arguments)
      hold("application trigger function OID does not resolve to its P2 routine");
    const common: Array<[string, unknown, unknown]> = [
      ["schema", trigger.schema, row.schema],
      ["table_name", trigger.table_name, row.table_name],
      ["name", trigger.name, row.name],
      ["definition", trigger.definition, row.definition],
      ["enabled", trigger.enabled, row.enabled],
      ["trigger_oid", String(trigger.trigger_oid), String(row.trigger_oid)],
      ["function_oid", String(trigger.function_oid), String(row.function_oid)],
      ["event_bits", trigger.event_bits, row.event_bits],
      ["internal", trigger.internal, row.internal],
      ["update_of_columns", trigger.update_of_columns, row.update_of_columns],
      ["when_expression_raw", trigger.when_expression_raw, row.when_expression_raw],
      ["old_transition_table", trigger.old_transition_table, row.old_transition_table],
      ["new_transition_table", trigger.new_transition_table, row.new_transition_table],
      ["routine_schema", trigger.routine_schema, row.function_schema],
      ["routine_name", trigger.routine_name, row.function_name],
      ["routine_identity_arguments", trigger.routine_identity_arguments, row.function_identity_arguments],
    ];
    for (const [key, left, right] of common)
      if (stableJson(left) !== stableJson(right)) hold("application trigger P2/supplemental property differs: " + key);
  }
  if (supplementalByOid.size !== p2ByOid.size + supplementalTriggers.filter((row) => row.internal === true).length)
    hold("supplemental trigger inventory has unmatched rows");
  return { p2Triggers, supplementalByOid };
}

function resolveRelation(
  relationsByOid: Map<string, Row>,
  oid: unknown,
  schema: unknown,
  name: unknown,
  kind: unknown,
  label: string,
): QualifiedRelation {
  positiveOid(oid, label + " OID");
  const row = relationsByOid.get(oid);
  if (!row || row.schema !== schema || row.name !== name || row.kind !== kind)
    hold(label + " OID does not resolve to its exact qualified relation identity");
  return makeQualified(row.schema, row.name, label);
}

function tableColumnName(
  inventory: CompleteCatalogInventoryV2,
  table: QualifiedRelation,
  attnum: number,
  expectedName: string,
): string {
  const rows = inventory.sections.tablesAndColumns as Row[];
  for (const [index, row] of rows.entries())
    exactKeys(row, P2_TABLE_COLUMN_KEYS, "P2 table/column row " + index);
  const matches = rows.filter(
    (row) => row.schema === table.schema && row.name === table.name && row.ordinal === attnum,
  );
  if (matches.length !== 1 || matches[0]?.column_name !== expectedName)
    hold("FK attribute number does not resolve to the exact ordered P2 column identity");
  return expectedName;
}

function buildForeignKeys(
  relationships: CanonicalReferenceRelationshipInventory,
  inventory: CompleteCatalogInventoryV2,
  relationsByOid: Map<string, Row>,
): { semantic: Array<Record<string, unknown>>; byOid: Map<string, Row> } {
  const semantic: Array<Record<string, unknown>> = [];
  const byOid = new Map<string, Row>();
  for (const fk of relationships.foreignKeys) {
    const oid = String(fk.constraint_oid);
    if (byOid.has(oid)) hold("FK local OIDs are duplicated");
    const child = resolveRelation(relationsByOid, fk.child_relation_oid, fk.child_schema, fk.child_table, fk.child_relation_kind, "FK child relation");
    const parent = resolveRelation(relationsByOid, fk.parent_relation_oid, fk.parent_schema, fk.parent_table, fk.parent_relation_kind, "FK parent relation");
    const support = relationsByOid.get(String(fk.supporting_index_oid));
    if (!support || support.kind !== "i" || support.schema !== fk.supporting_index_schema || support.name !== fk.supporting_index_name || support.owner_reference !== relationIdentity(parent))
      hold("FK supporting-index OID does not resolve to the qualified referenced-table index");
    const childHandles = fk.key_columns as Array<{ position: number; attnum: number; name: string }>;
    const parentHandles = fk.referenced_key_columns as Array<{ position: number; attnum: number; name: string }>;
    const columns = childHandles.map((column, index) => {
      const parentColumn = parentHandles[index];
      if (!parentColumn || parentColumn.position !== column.position)
        hold("FK ordered child and referenced column handles do not correspond");
      return {
        position: column.position,
        childAttnum: column.attnum,
        name: tableColumnName(inventory, child, column.attnum, column.name),
        referencedAttnum: parentColumn.attnum,
        referencedName: tableColumnName(inventory, parent, parentColumn.attnum, parentColumn.name),
      };
    });
    const identity = { child, name: fk.constraint_name };
    const value = {
      identity,
      kind: fk.constraint_type,
      definition: fk.definition,
      parent,
      columns,
      matchType: fk.match_type,
      updateAction: fk.update_action,
      deleteAction: fk.delete_action,
      validated: fk.validated,
      deferrable: fk.deferrable,
      initiallyDeferred: fk.initially_deferred,
      isLocal: fk.is_local,
      inheritanceCount: fk.inheritance_count,
      noInherit: fk.no_inherit,
      nullsNotDistinct: null,
      childRelationKind: fk.child_relation_kind,
      parentRelationKind: fk.parent_relation_kind,
      supportingIndex: { schema: support.schema, name: support.name },
    };
    byOid.set(oid, { ...fk, semanticIdentity: identity, semanticValue: value });
    semantic.push(value);
  }
  semantic.sort((left, right) => compareIdentity(left.identity, right.identity));
  return { semantic, byOid };
}

function internalRole(trigger: Row): { side: "child" | "parent"; role: string } {
  const name = String(trigger.function_name);
  if (name === "RI_FKey_check_ins") return { side: "child", role: "check-insert" };
  if (name === "RI_FKey_check_upd") return { side: "child", role: "check-update" };
  const match = /^RI_FKey_(noaction|restrict|cascade|setnull|setdefault)_(del|upd)$/.exec(name);
  if (!match) hold("internal trigger has an untyped PG18 RI role");
  return {
    side: "parent",
    role: (match[1] === "noaction" ? "no-action" : match[1]) + (match[2] === "del" ? "-delete" : "-update"),
  };
}

function buildInternalTriggers(
  relationships: CanonicalReferenceRelationshipInventory,
  foreignKeysByOid: Map<string, Row>,
  supplementalTriggersByOid: Map<string, Row>,
): { semantic: Array<Record<string, unknown>>; byOid: Map<string, Row> } {
  const semantic: Array<Record<string, unknown>> = [];
  const byOid = new Map<string, Row>();
  for (const trigger of relationships.triggers) {
    const triggerOid = String(trigger.trigger_oid);
    const fk = foreignKeysByOid.get(String(trigger.constraint_oid));
    if (!fk) hold("internal trigger references an absent FK OID");
    const role = internalRole(trigger);
    const relation = role.side === "child"
      ? { schema: fk.child_schema, name: fk.child_table }
      : { schema: fk.parent_schema, name: fk.parent_table };
    const related = role.side === "child"
      ? { schema: fk.parent_schema, name: fk.parent_table }
      : { schema: fk.child_schema, name: fk.child_table };
    const relationOid = role.side === "child" ? fk.child_relation_oid : fk.parent_relation_oid;
    const relatedRelationOid = role.side === "child" ? fk.parent_relation_oid : fk.child_relation_oid;
    const relationKind = role.side === "child" ? fk.child_relation_kind : fk.parent_relation_kind;
    const supplemental = supplementalTriggersByOid.get(triggerOid);
    if (!supplemental || trigger.constraint_name !== fk.constraint_name || trigger.constraint_type !== "f" ||
        trigger.schema !== relation.schema || trigger.table_name !== relation.name ||
        trigger.relation_oid !== relationOid || trigger.relation_kind !== relationKind ||
        trigger.related_schema !== related.schema || trigger.related_table !== related.name ||
        trigger.related_relation_oid !== relatedRelationOid ||
        supplemental.schema !== relation.schema || supplemental.table_name !== relation.name ||
        supplemental.name !== trigger.name || supplemental.function_name !== trigger.function_name)
      hold("internal trigger qualified relation or FK tuple contradicts its resolved parent FK");
    const functionName = String(trigger.function_name);
    if (PG18_BUILTIN_RI_FUNCTION_OIDS[functionName] !== String(trigger.function_oid))
      hold("internal trigger function does not match the pinned PG18 builtin OID profile");
    if (trigger.function_schema !== "pg_catalog" || trigger.function_kind !== "f" ||
        trigger.function_identity_arguments !== "" || trigger.function_language !== "internal")
      hold("internal trigger function does not match the qualified PG18 builtin routine profile");
    const identity = { foreignKey: fk.semanticIdentity, role: role.role };
    const value = {
      identity,
      relation,
      relatedRelation: related,
      function: {
        schema: trigger.function_schema,
        name: trigger.function_name,
        kind: trigger.function_kind,
        identityArguments: trigger.function_identity_arguments,
        language: trigger.function_language,
      },
      eventBits: trigger.event_bits,
      enabled: trigger.enabled,
      internal: trigger.internal,
      updateOfColumns: trigger.update_of_columns,
      whenExpressionRaw: trigger.when_expression_raw,
      argumentsHex: trigger.arguments_hex,
      argumentCount: trigger.argument_count,
      oldTransitionTable: trigger.old_transition_table,
      newTransitionTable: trigger.new_transition_table,
      deferrable: trigger.deferrable,
      initiallyDeferred: trigger.initially_deferred,
      constraintType: trigger.constraint_type,
    };
    byOid.set(triggerOid, { ...trigger, semanticIdentity: identity, semanticValue: value });
    semantic.push(value);
  }
  semantic.sort((left, right) => compareIdentity(left.identity, right.identity));
  return { semantic, byOid };
}

function buildApplicationRoutines(
  routinesByOid: Map<string, CompleteRoutineRow>,
): Array<Record<string, unknown>> {
  const result = [...routinesByOid.values()].map((routine) => {
    const { routine_oid: _localOid, ...properties } = routine;
    const identity = {
      schema: routine.schema,
      name: routine.name,
      kind: routine.kind,
      identityArguments: routine.identity_arguments,
    };
    return { identity, properties };
  });
  result.sort((left, right) => compareIdentity(left.identity, right.identity));
  return result;
}

function buildApplicationTriggers(
  inventory: CompleteCatalogInventoryV2,
  p2Triggers: CompleteTriggerRow[],
  supplementalByOid: Map<string, Row>,
  relationships: CanonicalReferenceRelationshipInventory,
): Array<Record<string, unknown>> {
  const allLocalTriggerIds = new Set<string>();
  for (const trigger of relationships.triggers) allLocalTriggerIds.add(String(trigger.trigger_oid));
  for (const trigger of p2Triggers) {
    const oid = String(trigger.trigger_oid);
    if (allLocalTriggerIds.has(oid)) hold("application and internal trigger OID sets overlap");
    allLocalTriggerIds.add(oid);
  }
  const identityByOid = new Map<string, Row>();
  for (const trigger of p2Triggers)
    identityByOid.set(String(trigger.trigger_oid), {
      schema: trigger.schema,
      table: trigger.table_name,
      name: trigger.name,
    });
  const result = p2Triggers.map((trigger) => {
    const row = supplementalByOid.get(String(trigger.trigger_oid));
    if (!row) hold("application trigger lost its supplemental counterpart");
    const parentOid = trigger.parent_trigger_oid;
    let parent: unknown = null;
    if (parentOid !== null) {
      parent = identityByOid.get(String(parentOid));
      if (!parent) hold("application trigger parent OID is unresolved");
    }
    const routine = trigger.routine;
    const { routine_oid: _localRoutineOid, ...routineProperties } = routine;
    const identity = {
      schema: trigger.schema,
      table: trigger.table_name,
      name: trigger.name,
      routine: {
        schema: trigger.routine_schema,
        name: trigger.routine_name,
        kind: trigger.routine_kind,
        identityArguments: trigger.routine_identity_arguments,
      },
    };
    const value = {
      identity,
      definition: trigger.definition,
      enabled: trigger.enabled,
      eventBits: trigger.event_bits,
      internal: trigger.internal,
      timing: trigger.timing,
      rowLevel: trigger.row_level,
      onInsert: trigger.on_insert,
      onDelete: trigger.on_delete,
      onUpdate: trigger.on_update,
      onTruncate: trigger.on_truncate,
      updateOfColumns: trigger.update_of_columns,
      whenExpressionRaw: trigger.when_expression_raw,
      argumentsHex: trigger.arguments_hex,
      oldTransitionTable: trigger.old_transition_table,
      newTransitionTable: trigger.new_transition_table,
      isConstraint: trigger.is_constraint,
      deferrable: trigger.deferrable,
      initiallyDeferred: trigger.initially_deferred,
      parent,
      routineProperties,
    };
    return value;
  });
  result.sort((left, right) => compareIdentity(left.identity, right.identity));
  return result;
}

function buildDependencies(
  relationships: CanonicalReferenceRelationshipInventory,
  foreignKeysByOid: Map<string, Row>,
  internalTriggersByOid: Map<string, Row>,
  relationsByOid: Map<string, Row>,
): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  for (const dependency of relationships.dependencies) {
    if (dependency.object_catalog === "pg_constraint") {
      const fk = foreignKeysByOid.get(String(dependency.object_oid));
      if (!fk) hold("dependency has an unresolved FK source handle");
      const fkSemantic = fk.semanticIdentity;
      const referenceOid = String(dependency.referenced_oid);
      let reference: Row;
      let relationOid: string | null = null;
      if (dependency.referenced_catalog !== "pg_class") hold("FK dependency references an unsupported catalog");
      if (referenceOid === String(fk.child_relation_oid) && dependency.dependency_kind === "a") {
        relationOid = String(fk.child_relation_oid);
        const column = (fk.key_columns as Array<Row>).find((item) => item.attnum === dependency.referenced_subid);
        if (!column) hold("child FK dependency attnum does not resolve to its ordered local key");
        reference = { kind: "table-column", relation: { schema: fk.child_schema, name: fk.child_table }, attnum: column.attnum, position: column.position, name: column.name };
      } else if (referenceOid === String(fk.parent_relation_oid) && dependency.dependency_kind === "n") {
        relationOid = String(fk.parent_relation_oid);
        const column = (fk.referenced_key_columns as Array<Row>).find((item) => item.attnum === dependency.referenced_subid);
        if (!column) hold("referenced FK dependency attnum does not resolve to its ordered target key");
        reference = { kind: "table-column", relation: { schema: fk.parent_schema, name: fk.parent_table }, attnum: column.attnum, position: column.position, name: column.name };
      } else if (referenceOid === String(fk.supporting_index_oid) && dependency.dependency_kind === "n" && dependency.referenced_subid === 0) {
        const index = relationsByOid.get(referenceOid);
        if (!index) hold("supporting-index dependency OID is unresolved");
        reference = { kind: "supporting-index", schema: index.schema, name: index.name };
      } else hold("FK dependency does not resolve to an exact column or supporting index");
      if (dependency.object_subid !== 0) hold("FK dependency source subobject is unsupported");
      result.push({
        object: { catalog: dependency.object_catalog, identity: fkSemantic },
        objectSubobject: dependency.object_subid,
        dependencyKind: dependency.dependency_kind,
        referencedCatalog: dependency.referenced_catalog,
        referencedSubobject: relationOid === null ? 0 : {
          kind: "qualified-column",
          attnum: reference.attnum,
          position: reference.position,
          name: reference.name,
        },
        reference,
      });
    } else if (dependency.object_catalog === "pg_trigger") {
      const trigger = internalTriggersByOid.get(String(dependency.object_oid));
      if (!trigger) hold("dependency has an unresolved internal trigger source handle");
      if (dependency.object_subid !== 0 || dependency.referenced_catalog !== "pg_constraint" || dependency.referenced_subid !== 0 || dependency.dependency_kind !== "i")
        hold("internal trigger dependency has an unsupported structural edge");
      const fk = foreignKeysByOid.get(String(dependency.referenced_oid));
      if (!fk || String(trigger.constraint_oid) !== String(dependency.referenced_oid))
        hold("internal trigger dependency does not resolve to its exact parent FK");
      result.push({
        object: { catalog: dependency.object_catalog, identity: trigger.semanticIdentity },
        objectSubobject: dependency.object_subid,
        dependencyKind: dependency.dependency_kind,
        referencedCatalog: dependency.referenced_catalog,
        referencedSubobject: 0,
        reference: { kind: "foreign-key", identity: fk.semanticIdentity },
      });
    } else hold("dependency source catalog is unsupported");
  }
  result.sort((left, right) => compareIdentity([left.object, left.dependencyKind, left.reference], [right.object, right.dependencyKind, right.reference]));
  return result;
}

export function deriveCanonicalRelationshipProjection(
  input: CanonicalRelationshipProjectionInput,
): CanonicalRelationshipProjection {
  assertCompleteCatalogV2(input.inventory);
  validateCanonicalReferenceRelationshipInventory(input.relationships);
  const supplemental = validateSupplemental(input.supplemental);
  assertCanonicalReferenceRelationshipClosure(input.relationships, input.inventory, input.supplemental);
  assertForeignKeyCounterparts(input.relationships, input.inventory, supplemental.constraints);
  const routinesByOid = assertSupplementalRoutineCoverage(input.inventory, supplemental.routines);
  const { p2Triggers, supplementalByOid } = assertApplicationTriggerCoverage(input.inventory, supplemental.triggers, routinesByOid);
  const foreignKeys = buildForeignKeys(input.relationships, input.inventory, supplemental.relationsByOid);
  const internalTriggers = buildInternalTriggers(
    input.relationships,
    foreignKeys.byOid,
    new Map(supplemental.triggers.filter((row) => row.internal).map((row) => [String(row.trigger_oid), row])),
  );
  const applicationRoutines = buildApplicationRoutines(routinesByOid);
  const applicationTriggers = buildApplicationTriggers(input.inventory, p2Triggers, supplementalByOid, input.relationships);
  const dependencies = buildDependencies(input.relationships, foreignKeys.byOid, internalTriggers.byOid, supplemental.relationsByOid);
  return {
    diagnosticKind: "relationship-only-diagnostic",
    protocol: 1,
    semantic: {
      foreignKeys: foreignKeys.semantic,
      internalTriggers: internalTriggers.semantic,
      applicationTriggers,
      applicationRoutines,
      dependencies,
    },
    localPhysicalEvidence: {
      inventory: structuredClone(input.inventory),
      supplemental: structuredClone(input.supplemental),
      relationships: structuredClone(input.relationships),
    },
  };
}

function diffValues(left: unknown, right: unknown, path: string, out: RelationshipProjectionDifference[]): void {
  if (stableJson(left) === stableJson(right)) return;
  if (Array.isArray(left) && Array.isArray(right)) {
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index++)
      diffValues(left[index], right[index], path + "/" + index, out);
    return;
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    for (const key of keys) diffValues(left[key], right[key], path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1"), out);
    return;
  }
  out.push({ path, left, right });
}

function assertProjection(value: unknown, label: string): asserts value is CanonicalRelationshipProjection {
  exactKeys(value, ["diagnosticKind", "protocol", "semantic", "localPhysicalEvidence"], label);
  if (value.diagnosticKind !== "relationship-only-diagnostic" || value.protocol !== 1)
    hold(label + " kind or protocol is unsupported");
  exactKeys(value.semantic, ["foreignKeys", "internalTriggers", "applicationTriggers", "applicationRoutines", "dependencies"], label + " semantic projection");
  exactKeys(value.localPhysicalEvidence, ["inventory", "supplemental", "relationships"], label + " local evidence");
}

export function compareCanonicalRelationshipProjections(
  left: CanonicalRelationshipProjection,
  right: CanonicalRelationshipProjection,
): CanonicalRelationshipProjectionComparison {
  assertProjection(left, "left relationship projection");
  assertProjection(right, "right relationship projection");
  const semanticDifferences: RelationshipProjectionDifference[] = [];
  const localEvidenceDifferences: RelationshipProjectionDifference[] = [];
  diffValues(left.semantic, right.semantic, "/semantic", semanticDifferences);
  diffValues(left.localPhysicalEvidence, right.localPhysicalEvidence, "/localPhysicalEvidence", localEvidenceDifferences);
  return {
    diagnosticKind: "relationship-projection-comparison-diagnostic",
    semanticDifferences,
    localEvidenceDifferences,
    limitation: "relationship-only; complete catalog equivalence and approval are not assessed",
  };
}
