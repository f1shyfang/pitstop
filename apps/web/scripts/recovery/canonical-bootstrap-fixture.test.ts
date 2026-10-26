import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readlink,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  BOOTSTRAP_FAULT_TRIAL_KINDS,
  BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256,
  BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256,
  BOOTSTRAP_FAULT_TRIAL_PURPOSE,
  BOOTSTRAP_FIXTURE_BASE_COMMIT,
  BOOTSTRAP_FIXTURE_BUDGET_CAPS,
  BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256,
  BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS,
  BOOTSTRAP_FIXTURE_PURPOSE,
  BOOTSTRAP_FIXTURE_SOURCE_PATHS,
  BOOTSTRAP_FIXTURE_TARGET,
  type BootstrapFaultTrialKind,
  type BootstrapFixtureGrant,
  expectAppendOnlyError,
  fixtureOnlyRows,
  validateBootstrapFaultTrialGrant,
  validateBootstrapFixtureGrant,
} from "./canonical-bootstrap-fixture";
import {
  assertLocalTargetUrl,
  type PostgresJsFactory,
} from "./canonical-driver";
import { INSTALLER_BOOTSTRAP_DDL } from "./canonical-installer";
import { stableJson } from "./canonical-protocol";
import { writeReferenceArtifactOnce } from "./canonical-reference-fixture";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

const NOW = Date.parse("2026-10-26T20:00:00.000Z");
const DIGEST = "a".repeat(64);
const sourceCommit = "b".repeat(40);

function validGrant(): BootstrapFixtureGrant {
  const sourceFiles = BOOTSTRAP_FIXTURE_SOURCE_PATHS.map((path) => ({
    path,
    sha256: DIGEST,
  }));
  const dependencyFiles = BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS.map((path) => ({
    path,
    sha256: DIGEST,
  }));
  return {
    protocol: 1,
    purpose: BOOTSTRAP_FIXTURE_PURPOSE,
    issuedBy: "root",
    runId: "pure-control-20261026",
    issuedAt: "2026-10-26T19:00:00.000Z",
    expiresAt: "2026-10-26T21:00:00.000Z",
    cleanupExpiresAt: "2026-10-26T21:01:00.000Z",
    planSha256:
      "805b87cd5feee28cc88c28460862bde9112ff38e1a0626f4a464592e36413ab2",
    sourceCommit,
    sourceFiles,
    dependencyCommits: {
      runtimeCommit: "a8c049a56552fcd388fa590eef567178251853ed",
      runtimeTreeSha256:
        "c21444c880cb7e8f9c55cd7a33acb447fb94ecdc0f960f2da89aae34a2f25637",
      collectorCommit: "4a6c5f6d690f967f17295c635b9b20a250b76150",
      collectorTreeSha256:
        "d3a8683dcd05ca22bacd5d2538ed567530531bfa39fe4ea2bb69433cb50b4271",
      files: dependencyFiles,
    },
    toolchain: {
      node: "24.22.1",
      pnpm: "12.14.0",
      postgresJs: "3.4.9",
      drizzleOrm: "0.44.7",
      drizzleKit: "0.31.11",
      lockfileSha256:
        "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd",
    },
    canonicalInputs: CANONICAL_MIGRATIONS.map(([filename, sha256]) => ({
      filename,
      sha256,
    })),
    bootstrapDdlSha256: sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)),
    controlProfileSha256: BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256,
    budgets: { ...BOOTSTRAP_FIXTURE_BUDGET_CAPS },
    target: {
      clientHost: BOOTSTRAP_FIXTURE_TARGET.clientHost,
      clientPort: BOOTSTRAP_FIXTURE_TARGET.clientPort,
      databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
      databaseOid: "346480",
      role: BOOTSTRAP_FIXTURE_TARGET.role,
      databaseOwner: BOOTSTRAP_FIXTURE_TARGET.databaseOwner,
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      serverVersionNum: BOOTSTRAP_FIXTURE_TARGET.serverVersionNum,
      postmasterStart: "2026-10-26T18:00:00.000Z",
      serverIdentityAttestationSha256: DIGEST,
      emptyInventorySha256: DIGEST,
      emptySupplementalSha256: DIGEST,
      emptyOriginalLedgerSha256: DIGEST,
    },
  };
}

function validate(
  grant: unknown,
  currentSourceFiles = validGrant().sourceFiles,
  currentDependencyFiles = validGrant().dependencyCommits.files,
) {
  validateBootstrapFixtureGrant(grant, {
    now: NOW,
    currentSourceCommit: sourceCommit,
    currentSourceFiles,
    currentDependencyFiles,
    currentToolchain: validGrant().toolchain,
  });
}

const EMPTY_LEDGER_SHAPE_SHA256 = sha256(
  stableJson({
    protocol: 1,
    namespacePresent: false,
    shape: { namespace: [], relations: [], columns: [], constraints: [] },
  }),
);
const EMPTY_LEDGER = { schemaSha256: EMPTY_LEDGER_SHAPE_SHA256, rows: [] };
const SYNTHETIC_TARGET = {
  databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
  databaseOid: "346480",
  sessionUser: BOOTSTRAP_FIXTURE_TARGET.role,
  role: BOOTSTRAP_FIXTURE_TARGET.role,
  databaseOwner: BOOTSTRAP_FIXTURE_TARGET.databaseOwner,
  serverAddress: "172.17.0.2/32",
  serverPort: 5432,
  serverVersionNum: BOOTSTRAP_FIXTURE_TARGET.serverVersionNum,
};
const APP_TRIGGER_DEFINITIONS = {
  installations_immutable:
    "CREATE TRIGGER installations_immutable BEFORE DELETE OR UPDATE ON slowlane_install.installations FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
  installations_no_truncate:
    "CREATE TRIGGER installations_no_truncate BEFORE TRUNCATE ON slowlane_install.installations FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()",
  executions_immutable:
    "CREATE TRIGGER executions_immutable BEFORE DELETE OR UPDATE ON slowlane_install.executions FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
  executions_no_truncate:
    "CREATE TRIGGER executions_no_truncate BEFORE TRUNCATE ON slowlane_install.executions FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()",
} as const;

function syntheticCatalog(
  bootstrap: boolean,
  disabled = false,
  drift = false,
  sourceOrderImmutableTriggerDefinition = false,
) {
  const sections: Record<string, unknown[]> = {
    schemas: [{ name: "public", owner: "pg_database_owner" }],
    drizzleInfrastructure: [],
    tablesAndColumns: [],
    enums: [],
    userTypes: [],
    constraints: [],
    indexes: [],
    sequences: [],
    views: [],
    policies: [],
    extensions: [{ name: "plpgsql", version: "1.0", schema: "pg_catalog" }],
    routines: [],
    triggers: [],
    extensionMembership: [
      {
        extension_name: "plpgsql",
        extension_version: "1.0",
        extension_schema: "pg_catalog",
        object_class: "pg_namespace",
        object_oid: "11",
        object_subid: 0,
        object_type: "schema",
        object_schema: "pg_catalog",
        object_name: "pg_catalog",
        object_identity: "pg_catalog",
      },
    ],
  };
  const supplemental: Record<string, unknown> = {
    protocol: 1,
    target: SYNTHETIC_TARGET,
    namespaces: [
      {
        namespace_oid: "2200",
        name: "public",
        owner: "pg_database_owner",
        acl: null,
      },
    ],
    relations: [],
    types: [],
    routines: [],
    triggers: [],
    policies: [],
    constraints: [],
    collations: [],
    operators: [],
    operatorClasses: [],
    operatorFamilies: [],
    dependencies: [],
  };
  if (!bootstrap) {
    if (drift)
      sections.schemas.push({ name: "unexpected_app", owner: "slowlane_test" });
    return { inventory: { formatVersion: 2, sections }, supplemental };
  }

  sections.schemas.push({ name: "slowlane_install", owner: "slowlane_test" });
  const installerColumns: Record<
    string,
    Array<[string, string, boolean, string | null]>
  > = {
    installations: [
      ["installation_id", "text", true, null],
      ["manifest_sha256", "text", true, null],
      ["origin_kind", "text", true, null],
      ["origin_through_ordinal", "integer", true, null],
      ["attestation_sha256", "text", false, null],
      ["original_ledger_sha256", "text", false, null],
      ["created_at", "timestamp with time zone", true, "clock_timestamp()"],
    ],
    executions: [
      ["installation_id", "text", true, null],
      ["ordinal", "integer", true, null],
      ["filename", "text", true, null],
      ["file_sha256", "text", true, null],
      ["previous_execution_sha256", "text", false, null],
      ["execution_sha256", "text", true, null],
      ["backend_pid", "integer", true, null],
      ["committed_at", "timestamp with time zone", true, null],
    ],
  };
  for (const [table, columns] of Object.entries(installerColumns)) {
    columns.forEach(([column, type, notNull, defaultExpr], index) => {
      (sections.tablesAndColumns as Array<Record<string, unknown>>).push({
        schema: "slowlane_install",
        name: table,
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: index + 1,
        column_name: column,
        type,
        not_null: notNull,
        default_expr: defaultExpr,
        identity_kind: "",
        generated_kind: "",
        collation: type === "text" ? "default" : null,
      });
    });
  }

  const p2Constraints: Array<Record<string, unknown>> = [];
  const supplementalConstraints: Array<Record<string, unknown>> = [];
  const explicit = [
    [
      "installations",
      "installations_pkey",
      "p",
      ["installation_id"],
      "PRIMARY KEY (installation_id)",
    ],
    [
      "installations",
      "installations_manifest_sha256_check",
      "c",
      ["manifest_sha256"],
      "CHECK (manifest_sha256)",
    ],
    [
      "installations",
      "installations_origin_kind_check",
      "c",
      ["origin_kind"],
      "CHECK (origin_kind)",
    ],
    [
      "installations",
      "installations_origin_through_ordinal_check",
      "c",
      ["origin_through_ordinal"],
      "CHECK (origin_through_ordinal)",
    ],
    [
      "installations",
      "installations_attestation_sha256_check",
      "c",
      ["attestation_sha256"],
      "CHECK (attestation_sha256)",
    ],
    [
      "installations",
      "installations_original_ledger_sha256_check",
      "c",
      ["original_ledger_sha256"],
      "CHECK (original_ledger_sha256)",
    ],
    [
      "installations",
      "installations_origin_consistency_check",
      "c",
      [
        "origin_kind",
        "origin_through_ordinal",
        "attestation_sha256",
        "original_ledger_sha256",
      ],
      "CHECK (origin consistency)",
    ],
    [
      "executions",
      "executions_installation_id_fkey",
      "f",
      ["installation_id"],
      "FOREIGN KEY (installation_id) REFERENCES slowlane_install.installations(installation_id)",
    ],
    [
      "executions",
      "executions_ordinal_check",
      "c",
      ["ordinal"],
      "CHECK (ordinal)",
    ],
    [
      "executions",
      "executions_file_sha256_check",
      "c",
      ["file_sha256"],
      "CHECK (file_sha256)",
    ],
    [
      "executions",
      "executions_previous_execution_sha256_check",
      "c",
      ["previous_execution_sha256"],
      "CHECK (previous_execution_sha256)",
    ],
    [
      "executions",
      "executions_execution_sha256_check",
      "c",
      ["execution_sha256"],
      "CHECK (execution_sha256)",
    ],
    [
      "executions",
      "executions_backend_pid_check",
      "c",
      ["backend_pid"],
      "CHECK (backend_pid)",
    ],
    [
      "executions",
      "executions_pkey",
      "p",
      ["installation_id", "ordinal"],
      "PRIMARY KEY (installation_id, ordinal)",
    ],
    [
      "executions",
      "executions_installation_id_execution_sha256_key",
      "u",
      ["installation_id", "execution_sha256"],
      "UNIQUE (installation_id, execution_sha256)",
    ],
  ] as const;
  let constraintOid = 5000;
  for (const [table, name, kind, columns, definition] of explicit) {
    const fk = kind === "f";
    p2Constraints.push({
      schema: "slowlane_install",
      table_name: table,
      name,
      kind,
      definition,
      deferrable: false,
      initially_deferred: false,
      validated: true,
      columns,
      target_columns: fk ? ["installation_id"] : null,
      target: fk ? "slowlane_install.installations" : null,
      update_action: fk ? "a" : null,
      delete_action: fk ? "a" : null,
      match_type: fk ? "s" : null,
    });
    supplementalConstraints.push({
      schema: "slowlane_install",
      table_name: table,
      constraint_oid: String(constraintOid++),
      name,
      kind,
      definition,
      deferrable: false,
      initially_deferred: false,
      validated: true,
      is_local: true,
      inheritance_count: 0,
      no_inherit: kind === "p" || kind === "u" || kind === "f",
      nulls_not_distinct: kind === "p" || kind === "u" ? false : null,
    });
  }
  for (const [table, columns] of Object.entries({
    installations: [
      "installation_id",
      "manifest_sha256",
      "origin_kind",
      "origin_through_ordinal",
      "created_at",
    ],
    executions: [
      "installation_id",
      "ordinal",
      "filename",
      "file_sha256",
      "execution_sha256",
      "backend_pid",
      "committed_at",
    ],
  })) {
    for (const column of columns) {
      const name = `${table}_${column}_not_null`;
      const definition = `NOT NULL ${column}`;
      p2Constraints.push({
        schema: "slowlane_install",
        table_name: table,
        name,
        kind: "n",
        definition,
        deferrable: false,
        initially_deferred: false,
        validated: true,
        columns: [column],
        target_columns: null,
        target: null,
        update_action: null,
        delete_action: null,
        match_type: null,
      });
      supplementalConstraints.push({
        schema: "slowlane_install",
        table_name: table,
        constraint_oid: String(constraintOid++),
        name,
        kind: "n",
        definition,
        deferrable: false,
        initially_deferred: false,
        validated: true,
        is_local: true,
        inheritance_count: 0,
        no_inherit: false,
        nulls_not_distinct: null,
      });
    }
  }
  sections.constraints = p2Constraints;
  sections.indexes = [
    {
      schema: "slowlane_install",
      name: "installations_pkey",
      table_name: "installations",
    },
    {
      schema: "slowlane_install",
      name: "executions_pkey",
      table_name: "executions",
    },
    {
      schema: "slowlane_install",
      name: "executions_installation_id_execution_sha256_key",
      table_name: "executions",
    },
  ];

  const routine = {
    routine_oid: "8001",
    schema: "slowlane_install",
    name: "reject_mutation",
    kind: "f",
    identity_arguments: "",
    language: "plpgsql",
    security_definer: false,
    owner: "slowlane_test",
    definition:
      "CREATE FUNCTION slowlane_install.reject_mutation() RAISE EXCEPTION 'canonical installer ledger is append-only'",
  };
  sections.routines = [routine];
  const appSupplementalTriggers: Array<Record<string, unknown>> = [];
  let triggerOid = 7000;
  for (const [name, definition] of Object.entries(APP_TRIGGER_DEFINITIONS)) {
    const table = name.startsWith("installations_")
      ? "installations"
      : "executions";
    const truncate = name.endsWith("no_truncate");
    const enabled = disabled && name === "executions_no_truncate" ? "D" : "O";
    const row = {
      schema: "slowlane_install",
      table_name: table,
      name,
      definition,
      enabled,
      trigger_oid: String(++triggerOid),
      function_oid: "8001",
      routine_oid: "8001",
      routine_schema: "slowlane_install",
      routine_name: "reject_mutation",
      routine_kind: "f",
      routine_identity_arguments: "",
      internal: false,
      timing: "BEFORE",
      row_level: !truncate,
      on_insert: false,
      on_delete: !truncate,
      on_update: !truncate,
      on_truncate: truncate,
      update_of_columns: [],
      when_expression_raw: null,
      arguments_hex: "",
      old_transition_table: null,
      new_transition_table: null,
      is_constraint: false,
      deferrable: false,
      initially_deferred: false,
      parent_trigger_oid: null,
      event_bits: truncate ? 34 : 27,
      routine,
    };
    (sections.triggers as Array<Record<string, unknown>>).push(row);
    appSupplementalTriggers.push({
      schema: "slowlane_install",
      table_name: table,
      trigger_oid: row.trigger_oid,
      name,
      function_oid: "8001",
      function_schema: "slowlane_install",
      function_name: "reject_mutation",
      function_identity_arguments: "",
      enabled,
      event_bits: row.event_bits,
      internal: false,
      update_of_columns: [],
      when_expression_raw: null,
      definition,
      old_transition_table: null,
      new_transition_table: null,
    });
  }
  const internal = [
    ["installations", "RI_FKey_noaction_del", 9, "a", "DELETE"],
    ["installations", "RI_FKey_noaction_upd", 17, "a", "UPDATE"],
    ["executions", "RI_FKey_check_ins", 5, "c", "INSERT"],
    ["executions", "RI_FKey_check_upd", 17, "c", "UPDATE"],
  ] as const;
  internal.forEach(([table, functionName, eventBits, prefix, event], index) => {
    appSupplementalTriggers.push({
      schema: "slowlane_install",
      table_name: table,
      trigger_oid: String(8000 + index),
      name: `RI_ConstraintTrigger_${prefix}_${9000 + index}`,
      function_oid: String(9100 + index),
      function_schema: "pg_catalog",
      function_name: functionName,
      function_identity_arguments: "",
      enabled: "O",
      event_bits: eventBits,
      internal: true,
      update_of_columns: [],
      when_expression_raw: null,
      definition: `CREATE CONSTRAINT TRIGGER RI_ConstraintTrigger_${prefix}_${9000 + index} AFTER ${event} ON slowlane_install.${table}`,
      old_transition_table: null,
      new_transition_table: null,
    });
  });
  supplemental.namespaces = [
    ...(supplemental.namespaces as Array<Record<string, unknown>>),
    {
      namespace_oid: "9500",
      name: "slowlane_install",
      owner: "slowlane_test",
      acl: null,
    },
  ];
  supplemental.relations = [
    {
      schema: "slowlane_install",
      object_oid: "9601",
      name: "executions",
      kind: "r",
      persistence: "p",
      owner: "slowlane_test",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: null,
    },
    {
      schema: "slowlane_install",
      object_oid: "9602",
      name: "executions_installation_id_execution_sha256_key",
      kind: "i",
      persistence: "p",
      owner: "slowlane_test",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: "slowlane_install.executions",
    },
    {
      schema: "slowlane_install",
      object_oid: "9603",
      name: "executions_pkey",
      kind: "i",
      persistence: "p",
      owner: "slowlane_test",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: "slowlane_install.executions",
    },
    {
      schema: "slowlane_install",
      object_oid: "9604",
      name: "installations",
      kind: "r",
      persistence: "p",
      owner: "slowlane_test",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: null,
    },
    {
      schema: "slowlane_install",
      object_oid: "9605",
      name: "installations_pkey",
      kind: "i",
      persistence: "p",
      owner: "slowlane_test",
      acl: null,
      row_security: false,
      force_row_security: false,
      owner_reference: "slowlane_install.installations",
    },
  ];
  supplemental.types = [
    {
      schema: "slowlane_install",
      object_oid: "9701",
      name: "_executions",
      kind: "b",
      owner: "slowlane_test",
      acl: null,
      not_null: false,
      default_expr: null,
      relation_name: null,
    },
    {
      schema: "slowlane_install",
      object_oid: "9702",
      name: "_installations",
      kind: "b",
      owner: "slowlane_test",
      acl: null,
      not_null: false,
      default_expr: null,
      relation_name: null,
    },
    {
      schema: "slowlane_install",
      object_oid: "9703",
      name: "executions",
      kind: "c",
      owner: "slowlane_test",
      acl: null,
      not_null: false,
      default_expr: null,
      relation_name: "executions",
    },
    {
      schema: "slowlane_install",
      object_oid: "9704",
      name: "installations",
      kind: "c",
      owner: "slowlane_test",
      acl: null,
      not_null: false,
      default_expr: null,
      relation_name: "installations",
    },
  ];
  supplemental.routines = [
    {
      schema: "slowlane_install",
      object_oid: "8001",
      name: "reject_mutation",
      kind: "f",
      identity_arguments: "",
      owner: "slowlane_test",
      acl: null,
      configuration: null,
      security_definer: false,
      volatility: "v",
      definition: routine.definition,
    },
  ];
  supplemental.triggers = appSupplementalTriggers;
  supplemental.constraints = supplementalConstraints;
  if (sourceOrderImmutableTriggerDefinition) {
    const sourceOrderDefinitions = {
      installations_immutable:
        "CREATE TRIGGER installations_immutable BEFORE UPDATE OR DELETE ON slowlane_install.installations FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
      executions_immutable:
        "CREATE TRIGGER executions_immutable BEFORE UPDATE OR DELETE ON slowlane_install.executions FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
    };
    for (const row of sections.triggers as Array<Record<string, unknown>>) {
      if (typeof row.name === "string" && row.name in sourceOrderDefinitions)
        row.definition =
          sourceOrderDefinitions[
            row.name as keyof typeof sourceOrderDefinitions
          ];
    }
    for (const row of supplemental.triggers as Array<Record<string, unknown>>) {
      if (typeof row.name === "string" && row.name in sourceOrderDefinitions)
        row.definition =
          sourceOrderDefinitions[
            row.name as keyof typeof sourceOrderDefinitions
          ];
    }
  }
  return { inventory: { formatVersion: 2, sections }, supplemental };
}

function syntheticInternalTriggerConstraintEvidence(
  bootstrap: boolean,
  disabled = false,
): Array<Record<string, unknown>> {
  if (!bootstrap) return [];
  const captured = syntheticCatalog(true, disabled).supplemental as {
    relations: Array<Record<string, unknown>>;
    constraints: Array<Record<string, unknown>>;
    triggers: Array<Record<string, unknown>>;
  };
  const relations = new Map(
    captured.relations.map((row) => [
      `${row.schema}.${row.name}`,
      String(row.object_oid),
    ]),
  );
  const foreignKey = captured.constraints.find(
    (row) => row.name === "executions_installation_id_fkey",
  );
  if (!foreignKey) throw new Error("synthetic fixture FK evidence missing");
  return captured.triggers
    .filter((row) => row.internal)
    .map((row) => {
      return {
        trigger_oid: row.trigger_oid,
        trigger_constraint_oid: String(foreignKey.constraint_oid),
        function_oid: row.function_oid,
        function_schema: row.function_schema,
        function_name: row.function_name,
        event_bits: row.event_bits,
        trigger_relation_oid: relations.get(
          `slowlane_install.${row.table_name}`,
        ),
        trigger_schema: "slowlane_install",
        trigger_table: row.table_name,
        constraint_oid: String(foreignKey.constraint_oid),
        constraint_name: foreignKey.name,
        constraint_type: foreignKey.kind,
        child_relation_oid: relations.get("slowlane_install.executions"),
        child_schema: "slowlane_install",
        child_table: "executions",
        child_columns: ["installation_id"],
        parent_relation_oid: relations.get("slowlane_install.installations"),
        parent_schema: "slowlane_install",
        parent_table: "installations",
        parent_columns: ["installation_id"],
        supporting_index_schema: "slowlane_install",
        supporting_index_relation_oid: relations.get(
          "slowlane_install.installations_pkey",
        ),
        supporting_index_name: "installations_pkey",
        supporting_index_oid: relations.get(
          "slowlane_install.installations_pkey",
        ),
        supporting_index_columns: ["installation_id"],
      };
    });
}

type FakeScenario = {
  faultTrialKind?: BootstrapFaultTrialKind;
  baselineDrift?: boolean;
  mutationCode?: string;
  expireWorkAfterMutation?: boolean;
  hangAfterCancel?: boolean;
  loseOuterRollbackAck?: boolean;
  rejectDiscard?: boolean;
  probeTerminalReuse?: boolean;
  overlapCatalogCapture?: boolean;
  triggerProofMutation?: "wrong-fk" | "wrong-columns" | "wrong-index";
  useActualDriver?: boolean;
  rejectDriverShutdownOnce?: boolean;
  acquisitionAdvanceMs?: number;
  pidAdvanceMs?: number;
  cancelAdvanceMs?: number;
  cleanupMsOverride?: number;
  noInheritMutation?:
    | "primary-key"
    | "unique"
    | "foreign-key"
    | "check"
    | "not-null";
  sourceOrderImmutableTriggerDefinition?: boolean;
  changePidAfterFirstDdl?: boolean;
  hangOnP2?: boolean;
  statementMsOverride?: number;
  observerAcquisitionFailure?: boolean;
  observerQueryFailure?: boolean;
  observerQueryNeverSettles?: boolean;
  observerCloseFailure?: boolean;
  inspectionRollbackFailure?: boolean;
  t2ServerTimeoutWins?: boolean;
  failFaultCheckpointArtifact?: boolean;
};

function fakeSession(
  scenario: FakeScenario,
  onMutation: () => void = () => undefined,
  onPid: () => void = () => undefined,
  onCancel: () => void = () => undefined,
  afterDiscard: () => Promise<boolean> = async () => false,
) {
  const state = {
    bootstrap: false,
    disabled: false,
    installation: null as Record<string, unknown> | null,
    execution: null as Record<string, unknown> | null,
    aborted: false,
    savepoints: [] as Array<{
      name: string;
      bootstrap: boolean;
      disabled: boolean;
      installation: Record<string, unknown> | null;
      execution: Record<string, unknown> | null;
    }>,
    ddl: [] as string[],
    queries: [] as string[],
    queriesAttemptedInAbortedTransaction: [] as string[],
    pid: 14321,
    discarded: false,
    cancelled: false,
    active: 0,
    maxActive: 0,
    p2Hung: false,
    pendingResolve: null as
      | ((rows: Array<Record<string, unknown>>) => void)
      | null,
    failedMutation: false,
    terminalReuseRejected: false,
    overlapRejected: false,
    overlapAttempted: false,
    driverEndCalls: 0,
    driverRootClosed: false,
    acquisitionConnectTimeoutMs: 0,
    acquisitionCleanupMs: 0,
    fixedStimulusActive: false,
    observerDiscarded: false,
    observerEndCalls: 0,
    rollbackCount: 0,
    pendingStimulusReject: null as ((error: Error) => void) | null,
  };
  const query = (sql: string, parameters: readonly unknown[] = []) => {
    state.queries.push(sql);
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    const complete = async () => {
      try {
        if (
          state.aborted &&
          !/^ROLLBACK(?: TO SAVEPOINT)?\b/i.test(sql) &&
          !sql.includes("pid = $1::integer")
        ) {
          state.queriesAttemptedInAbortedTransaction.push(sql);
          const error = Object.assign(
            new Error("current transaction is aborted"),
            { code: "25P02" },
          );
          throw error;
        }
        if (sql === "SELECT pg_backend_pid() AS pid") {
          onPid();
          return [{ pid: state.pid }];
        }
        if (sql.includes("FROM pg_database d")) {
          return [
            {
              database_oid: SYNTHETIC_TARGET.databaseOid,
              database_name: SYNTHETIC_TARGET.databaseName,
              session_user: SYNTHETIC_TARGET.sessionUser,
              role: SYNTHETIC_TARGET.role,
              database_owner: SYNTHETIC_TARGET.databaseOwner,
              server_address: SYNTHETIC_TARGET.serverAddress,
              server_port: SYNTHETIC_TARGET.serverPort,
              server_version_num: SYNTHETIC_TARGET.serverVersionNum,
              postmaster_start: "2026-10-26T18:00:00.000Z",
            },
          ];
        }
        if (sql.includes("FROM pg_available_extensions")) {
          return [
            {
              name: "pgcrypto",
              default_version: "1.4",
              installed_version: null,
            },
          ];
        }
        if (sql.includes("FROM pg_stat_activity")) {
          const isObserverActivityQuery =
            sql.includes("pid = $1::integer") &&
            sql.includes("state = 'active'");
          if (isObserverActivityQuery && scenario.observerQueryFailure)
            throw new Error("synthetic observer query rejection");
          if (isObserverActivityQuery && scenario.observerQueryNeverSettles)
            return await new Promise<Array<Record<string, unknown>>>(() => {});
          if (
            sql.includes("pid = $1::integer") &&
            sql.includes("state = 'active'") &&
            state.fixedStimulusActive
          )
            return [
              {
                pid: String(state.pid),
                query: "SELECT pg_sleep(2)",
                state: "active",
                backend_start: "2026-10-26T20:00:00.000Z",
                query_start: "2026-10-26T20:00:00.000Z",
              },
            ];
          return [];
        }
        if (sql.includes("FROM pg_trigger t"))
          return syntheticInternalTriggerConstraintEvidence(
            state.bootstrap,
            state.disabled,
          ).map((row) => {
            if (scenario.triggerProofMutation === "wrong-fk")
              return { ...row, trigger_constraint_oid: "999999" };
            if (scenario.triggerProofMutation === "wrong-columns")
              return { ...row, parent_columns: ["wrong", "installation_id"] };
            if (scenario.triggerProofMutation === "wrong-index")
              return { ...row, supporting_index_oid: "999999" };
            return row;
          });
        if (
          sql === "SELECT synthetic canonical P2 inventory" ||
          sql === "SELECT synthetic supplemental catalog" ||
          sql === "SELECT synthetic original ledger"
        )
          return [];
        if (sql === "BEGIN" || sql === "BEGIN READ ONLY") return [];
        if (sql.startsWith("SAVEPOINT ")) {
          state.savepoints.push({
            name: sql.slice("SAVEPOINT ".length),
            bootstrap: state.bootstrap,
            disabled: state.disabled,
            installation: state.installation ? { ...state.installation } : null,
            execution: state.execution ? { ...state.execution } : null,
          });
          return [];
        }
        if (sql.startsWith("ROLLBACK TO SAVEPOINT ")) {
          const name = sql.slice("ROLLBACK TO SAVEPOINT ".length);
          const point = state.savepoints.at(-1);
          if (!point || point.name !== name)
            throw new Error("fake rollback savepoint order error");
          state.bootstrap = point.bootstrap;
          state.disabled = point.disabled;
          state.installation = point.installation
            ? { ...point.installation }
            : null;
          state.execution = point.execution ? { ...point.execution } : null;
          state.aborted = false;
          return [];
        }
        if (sql.startsWith("RELEASE SAVEPOINT ")) {
          const name = sql.slice("RELEASE SAVEPOINT ".length);
          if (state.savepoints.at(-1)?.name !== name)
            throw new Error("fake release savepoint order error");
          state.savepoints.pop();
          return [];
        }
        if (sql === "ROLLBACK") {
          state.rollbackCount += 1;
          state.bootstrap = false;
          state.disabled = false;
          state.installation = null;
          state.execution = null;
          state.aborted = false;
          state.savepoints = [];
          if (scenario.inspectionRollbackFailure && state.rollbackCount === 3)
            throw new Error(
              "synthetic inspection rollback acknowledgement lost",
            );
          if (scenario.loseOuterRollbackAck && state.ddl.length > 0)
            throw Object.assign(new Error("rollback acknowledgment lost"), {
              code: "08007",
            });
          return [];
        }
        if (
          sql.startsWith("CREATE SCHEMA") ||
          sql.startsWith("CREATE TABLE") ||
          sql.startsWith("CREATE FUNCTION") ||
          sql.startsWith("CREATE TRIGGER")
        ) {
          state.ddl.push(sql);
          state.bootstrap = true;
          if (scenario.changePidAfterFirstDdl && state.ddl.length === 1)
            state.pid += 1;
          return [];
        }
        if (
          sql ===
          "ALTER TABLE slowlane_install.executions DISABLE TRIGGER executions_no_truncate"
        ) {
          state.disabled = true;
          return [];
        }
        if (sql.startsWith("INSERT INTO slowlane_install.installations")) {
          state.installation = {
            installation_id: parameters[0],
            manifest_sha256: parameters[1],
            origin_kind: "fresh",
            origin_through_ordinal: -1,
            attestation_sha256: null,
            original_ledger_sha256: parameters[2],
            created_at: "2026-10-26T20:00:00.000Z",
          };
          return [{ installation_id: parameters[0] }];
        }
        if (sql.startsWith("INSERT INTO slowlane_install.executions")) {
          state.execution = {
            installation_id: parameters[0],
            ordinal: parameters[1],
            filename: parameters[2],
            file_sha256: parameters[3],
            previous_execution_sha256: null,
            execution_sha256: parameters[4],
            backend_pid: parameters[5],
            committed_at: parameters[6],
          };
          return [{ installation_id: parameters[0] }];
        }
        if (sql.startsWith("SELECT installation_id, manifest_sha256"))
          return state.installation ? [{ ...state.installation }] : [];
        if (sql.startsWith("SELECT installation_id, ordinal"))
          return state.execution ? [{ ...state.execution }] : [];
        if (/^(UPDATE|DELETE|TRUNCATE)\b/.test(sql)) {
          state.aborted = true;
          state.failedMutation = true;
          if (scenario.expireWorkAfterMutation) onMutation();
          const code = scenario.mutationCode ?? "P0001";
          const message =
            code === "P0001"
              ? "canonical installer ledger is append-only"
              : "synthetic foreign key violation";
          throw Object.assign(new Error(message), { code });
        }
        if (sql.includes("set_config("))
          return [{ lock_timeout: "3000ms", statement_timeout: "15000ms" }];
        return [];
      } finally {
        // Pending timeout fixtures release this counter through the Promise's
        // finally handler when cancellation settles them.
      }
    };
    if (
      scenario.hangOnP2 &&
      !state.p2Hung &&
      sql === "SELECT synthetic canonical P2 inventory"
    ) {
      state.p2Hung = true;
      const pending = new Promise<Array<Record<string, unknown>>>(
        (resolvePromise) => {
          state.pendingResolve = resolvePromise;
        },
      );
      return pending.finally(() => {
        state.active -= 1;
      });
    }
    if (
      sql === "SELECT pg_sleep(2)" &&
      scenario.faultTrialKind &&
      scenario.faultTrialKind !== "transport-rollback-ack-lost"
    ) {
      const stimulus = new Promise<Array<Record<string, unknown>>>(
        (_resolvePromise, rejectPromise) => {
          state.fixedStimulusActive = true;
          if (scenario.faultTrialKind === "postgres-statement-timeout") {
            queueMicrotask(() => {
              state.aborted = true;
              rejectPromise(
                Object.assign(
                  new Error("canceling statement due to statement timeout"),
                  { code: "57014" },
                ),
              );
            });
          } else if (scenario.faultTrialKind === "controller-deadline-cancel") {
            state.pendingStimulusReject = (error) => {
              state.aborted = true;
              rejectPromise(error);
            };
          } else {
            setTimeout(() => {
              state.aborted = true;
              rejectPromise(
                Object.assign(
                  new Error("canceling statement due to statement timeout"),
                  { code: "57014" },
                ),
              );
            }, 500);
          }
        },
      );
      return stimulus.finally(() => {
        state.fixedStimulusActive = false;
        state.pendingStimulusReject = null;
        state.active -= 1;
      });
    }
    return complete().finally(() => {
      state.active -= 1;
    });
  };
  return {
    state,
    session: {
      query,
      async release() {
        state.discarded = true;
      },
      async discard() {
        if (scenario.probeTerminalReuse)
          state.terminalReuseRejected = await afterDiscard();
        if (scenario.rejectDiscard)
          throw Object.assign(new Error("discard was not acknowledged"), {
            name: "SyntheticDiscardFailure",
          });
        state.discarded = true;
      },
      cancelCurrent() {
        state.cancelled = true;
        onCancel();
        if (scenario.hangAfterCancel) return;
        state.pendingResolve?.([]);
        state.pendingResolve = null;
      },
    },
  };
}

async function runSyntheticOrchestrator(scenario: FakeScenario) {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const webRootSource = fileURLToPath(new URL("../../", import.meta.url));
  const checkoutNodeModules = resolve(repoRoot, "apps/web/node_modules");
  let restoreNodeModulesTarget: string | null = null;
  try {
    const target = await readlink(checkoutNodeModules);
    if (target === "/workspace/slowlane-cloud-master/apps/web/node_modules") {
      restoreNodeModulesTarget = target;
      await unlink(checkoutNodeModules);
    }
  } catch {
    // A source-only checkout normally has no package symlink; if it does, only
    // the exact local test dependency link is temporarily removed.
  }
  const tempRoot = await mkdtemp(resolve(tmpdir(), "slowlane-bootstrap-test-"));
  const webRoot = resolve(tempRoot, "apps/web");
  const grantRunId = `synthetic-stage-b-${Math.random().toString(36).slice(2, 11)}`;
  const artifactParent = resolve(
    repoRoot,
    "apps/web/scripts/recovery/.work/canonical-bootstrap-evidence",
  );
  const artifactRoot = resolve(artifactParent, grantRunId);
  const grantRoot = resolve(
    webRoot,
    "scripts/recovery/.work/canonical-bootstrap-grants",
  );
  let fakeNow = Date.now();
  const dateNow = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
  let fakePerformanceNow = performance.now();
  const performanceNowSpy =
    scenario.acquisitionAdvanceMs ||
    scenario.pidAdvanceMs ||
    scenario.cancelAdvanceMs
      ? vi
          .spyOn(performance, "now")
          .mockImplementation(() => fakePerformanceNow)
      : null;
  const advancePerformance = (milliseconds: number | undefined) => {
    if (milliseconds) fakePerformanceNow += milliseconds;
  };
  let expireWork = () => undefined;
  let firstPidObserved = false;
  let savedCaptureQuery: ((sql: string) => Promise<unknown[]>) | null = null;
  const fake = fakeSession(
    scenario,
    () => expireWork(),
    () => {
      if (!firstPidObserved) {
        firstPidObserved = true;
        advancePerformance(scenario.pidAdvanceMs);
      }
    },
    () => advancePerformance(scenario.cancelAdvanceMs),
    async () => {
      if (!savedCaptureQuery) return false;
      try {
        await savedCaptureQuery("SELECT synthetic post-terminal reuse probe");
        return false;
      } catch {
        return true;
      }
    },
  );
  let syntheticClientId = 0;
  const syntheticFactory: PostgresJsFactory = () => {
    const clientId = ++syntheticClientId;
    return {
      reserve: async () => {
        if (clientId === 2 && scenario.observerAcquisitionFailure)
          throw new Error("synthetic observer acquisition failure");
        return {
          unsafe(sql, parameters) {
            const pending = fake.session.query(sql, parameters) as never;
            if (
              sql === "SELECT pg_sleep(2)" &&
              scenario.faultTrialKind === "controller-deadline-cancel"
            )
              Object.defineProperty(pending, "cancel", {
                value: () => {
                  const message = scenario.t2ServerTimeoutWins
                    ? "canceling statement due to statement timeout"
                    : "canceling statement due to user request";
                  fake.state.pendingStimulusReject?.(
                    Object.assign(new Error(message), { code: "57014" }),
                  );
                },
              });
            return pending;
          },
          release: async () => undefined,
        };
      },
      end: async () => {
        if (clientId === 1) {
          fake.state.driverEndCalls += 1;
          fake.state.discarded = true;
        } else {
          fake.state.observerEndCalls += 1;
          if (scenario.observerCloseFailure)
            throw new Error("synthetic observer shutdown acknowledgement lost");
          fake.state.observerDiscarded = true;
        }
      },
    };
  };
  const baseline = syntheticCatalog(false, false, scenario.baselineDrift);
  const baselineOriginalHash = sha256(stableJson(EMPTY_LEDGER));
  const artifacts = new Map<string, string>();
  try {
    await mkdir(webRoot, { recursive: true, mode: 0o700 });
    await cp(resolve(webRootSource, "drizzle"), resolve(webRoot, "drizzle"), {
      recursive: true,
    });
    await cp(
      resolve(webRootSource, "package.json"),
      resolve(webRoot, "package.json"),
    );
    await cp(
      resolve(repoRoot, "pnpm-lock.yaml"),
      resolve(tempRoot, "pnpm-lock.yaml"),
    );
    await symlink(
      "/workspace/slowlane-cloud-master/apps/web/node_modules",
      resolve(webRoot, "node_modules"),
      "dir",
    );
    await mkdir(grantRoot, { recursive: true, mode: 0o700 });

    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    const pins = (paths: readonly string[]) =>
      paths.map((path) => ({
        path,
        sha256: sha256(
          execFileSync("git", ["show", `${commit}:${path}`], { cwd: repoRoot }),
        ),
      }));
    const now = Date.now();
    const grant = validGrant();
    grant.runId = grantRunId;
    grant.issuedAt = new Date(now - 60_000).toISOString();
    grant.expiresAt = new Date(now + 120_000).toISOString();
    grant.cleanupExpiresAt = new Date(now + 180_000).toISOString();
    if (scenario.cleanupMsOverride)
      grant.budgets.cleanupMs = scenario.cleanupMsOverride;
    expireWork = () => {
      fakeNow = Date.parse(grant.expiresAt) + 1;
    };
    grant.planSha256 =
      "805b87cd5feee28cc88c28460862bde9112ff38e1a0626f4a464592e36413ab2";
    grant.sourceCommit = commit;
    grant.sourceFiles = pins(BOOTSTRAP_FIXTURE_SOURCE_PATHS);
    grant.dependencyCommits.files = pins(BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS);
    grant.target.postmasterStart = "2026-10-26T18:00:00.000Z";
    grant.target.emptyInventorySha256 = sha256(stableJson(baseline.inventory));
    grant.target.emptySupplementalSha256 = sha256(
      stableJson(baseline.supplemental),
    );
    grant.target.emptyOriginalLedgerSha256 = baselineOriginalHash;
    if (scenario.statementMsOverride)
      grant.budgets.statementMs = scenario.statementMsOverride;
    const storedGrant = scenario.faultTrialKind
      ? {
          ...grant,
          purpose: BOOTSTRAP_FAULT_TRIAL_PURPOSE,
          planSha256: BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256,
          trialKind: scenario.faultTrialKind,
          trialProfileSha256: BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256,
        }
      : grant;
    const grantPath = resolve(grantRoot, `${grantRunId}.json`);
    await writeFile(grantPath, `${stableJson(storedGrant)}\n`, { mode: 0o600 });
    await chmod(grantPath, 0o600);

    vi.resetModules();
    vi.doMock("./canonical-catalog-binding", () => ({
      captureSupplementalCatalog: async (
        queryFn: (sql: string) => Promise<unknown[]>,
      ) => {
        await queryFn("SELECT synthetic supplemental catalog");
        const supplemental = syntheticCatalog(
          fake.state.bootstrap,
          fake.state.disabled,
          false,
          scenario.sourceOrderImmutableTriggerDefinition,
        ).supplemental as {
          constraints: Array<Record<string, unknown>>;
        };
        const noInheritMutant =
          fake.state.bootstrap && scenario.noInheritMutation
            ? {
                "primary-key": "installations_pkey",
                unique: "executions_installation_id_execution_sha256_key",
                "foreign-key": "executions_installation_id_fkey",
                check: "executions_backend_pid_check",
                "not-null": "executions_backend_pid_not_null",
              }[scenario.noInheritMutation]
            : null;
        if (noInheritMutant) {
          const row = supplemental.constraints.find(
            (constraint) => constraint.name === noInheritMutant,
          );
          if (!row) throw new Error("synthetic no_inherit target is missing");
          row.no_inherit = !row.no_inherit;
        }
        return supplemental;
      },
      installerCatalogProjection: () => ({
        application: { schemas: [{ name: "slowlane_install" }] },
      }),
    }));
    vi.doMock("./canonical-driver", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("./canonical-driver")>();
      return {
        ...actual,
        acquirePostgresJsReservedSession: async (
          options: Parameters<
            typeof actual.acquirePostgresJsReservedSession
          >[0],
        ) => {
          fake.state.acquisitionConnectTimeoutMs = options.connectTimeoutMs;
          fake.state.acquisitionCleanupMs = options.cleanupMs;
          if (!scenario.useActualDriver && !scenario.faultTrialKind) {
            advancePerformance(scenario.acquisitionAdvanceMs);
            return fake.session;
          }
          if (scenario.faultTrialKind)
            return actual.acquirePostgresJsReservedSession(options);
          const factory = (() => ({
            reserve: async () => {
              advancePerformance(scenario.acquisitionAdvanceMs);
              return {
                unsafe: (sql: string, parameters?: readonly unknown[]) =>
                  fake.session.query(sql, parameters) as never,
                release: async () => undefined,
              };
            },
            end: async () => {
              fake.state.driverEndCalls += 1;
              if (fake.state.driverRootClosed) return;
              fake.state.driverRootClosed = true;
              if (
                scenario.rejectDriverShutdownOnce &&
                fake.state.driverEndCalls === 1
              )
                throw new Error("synthetic root.end rejection");
              fake.state.discarded = true;
            },
          })) as never;
          return actual.acquirePostgresJsReservedSession({
            ...options,
            factory,
          });
        },
      };
    });
    vi.doMock("./canonical-ledger-reader", () => ({
      createCanonicalLedgerReaders: () => ({
        readOriginalLedger: async (
          queryFn: (sql: string) => Promise<unknown[]>,
        ) => {
          await queryFn("SELECT synthetic original ledger");
          return EMPTY_LEDGER;
        },
      }),
    }));
    vi.doMock("./catalog", () => ({
      assertCompleteCatalogV2: () => undefined,
      captureCompleteCatalog: async (
        queryFn: (sql: string) => Promise<unknown[]>,
      ) => {
        savedCaptureQuery = queryFn;
        if (scenario.overlapCatalogCapture && !fake.state.overlapAttempted) {
          fake.state.overlapAttempted = true;
          const overlap = await Promise.allSettled([
            queryFn("SELECT synthetic canonical P2 inventory"),
            queryFn("SELECT synthetic overlapping catalog query"),
          ]);
          fake.state.overlapRejected = overlap.some(
            (result) =>
              result.status === "rejected" &&
              /overlapping session operations/.test(String(result.reason)),
          );
          if (!fake.state.overlapRejected)
            throw new Error("controller did not reject overlapping queries");
          throw new Error("synthetic overlap rejection observed");
        }
        await queryFn("SELECT synthetic canonical P2 inventory");
        return syntheticCatalog(
          fake.state.bootstrap,
          fake.state.disabled,
          scenario.baselineDrift && !fake.state.bootstrap,
          scenario.sourceOrderImmutableTriggerDefinition,
        ).inventory;
      },
    }));
    vi.doMock("./canonical-reference-fixture", () => ({
      writeReferenceArtifactOnce: async (
        _root: string,
        path: string,
        contents: string,
      ) => {
        if (
          scenario.failFaultCheckpointArtifact &&
          path === "trial/checkpoint.json"
        )
          throw new Error("synthetic checkpoint persistence failure");
        if (artifacts.has(path))
          throw new Error("synthetic write-once collision");
        artifacts.set(path, contents);
        return {
          path,
          sha256: sha256(contents),
          bytes: Buffer.byteLength(contents),
        };
      },
    }));
    const fixture = await import("./canonical-bootstrap-fixture");
    const runner = scenario.faultTrialKind
      ? fixture.runCanonicalBootstrapFaultTrial
      : fixture.runCanonicalBootstrapFixture;
    const result = await runner({
      repoRoot,
      webRoot,
      runId: grantRunId,
      connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BOOTSTRAP_FIXTURE_TARGET.databaseName}`,
      factory: scenario.faultTrialKind
        ? syntheticFactory
        : ((() => {
            throw new Error(
              "synthetic runner must use injected reserved session",
            );
          }) as never),
    });
    return {
      result,
      state: fake.state,
      artifacts,
      artifactRoot,
      artifactParent,
      grantPath,
      tempRoot,
    };
  } catch (error) {
    return {
      error,
      state: fake.state,
      artifacts,
      artifactRoot,
      artifactParent,
      grantPath: resolve(grantRoot, `${grantRunId}.json`),
      tempRoot,
    };
  } finally {
    dateNow.mockRestore();
    performanceNowSpy?.mockRestore();
    vi.doUnmock("./canonical-catalog-binding");
    vi.doUnmock("./canonical-driver");
    vi.doUnmock("./canonical-ledger-reader");
    vi.doUnmock("./catalog");
    vi.doUnmock("./canonical-reference-fixture");
    vi.resetModules();
    await rm(tempRoot, { recursive: true, force: true });
    await rm(artifactRoot, { recursive: true, force: true });
    if (restoreNodeModulesTarget)
      await symlink(restoreNodeModulesTarget, checkoutNodeModules, "dir");
  }
}

describe("synthetic rollback-only bootstrap orchestration", () => {
  it.each(BOOTSTRAP_FAULT_TRIAL_KINDS)(
    "runs the fixed %s stimulus only after the full bootstrap checkpoint and preserves HOLD semantics",
    async (faultTrialKind) => {
      const run = await runSyntheticOrchestrator({
        faultTrialKind,
        ...(faultTrialKind === "transport-cancel-unsettled"
          ? { cleanupMsOverride: 1_000 }
          : {}),
      });
      if (!run.result)
        throw new Error(
          `${String(run.error)}; ${run.artifacts.get("failure.json")}`,
        );
      if (run.result.outcome !== "HOLD")
        throw new Error("fault trial unexpectedly returned a positive result");
      expect(run.result.outcome).toBe("HOLD");
      expect(
        run.result.expectedPredicatePassed,
        run.artifacts.get("trial/receipt.json"),
      ).toBe(true);
      expect(run.result.ddlAcknowledgements).toBe(8);
      expect(run.result.sessionDiscard.acknowledged).toBe(true);
      expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
      expect(
        run.state.queries.some((sql) => sql.startsWith("INSERT INTO")),
      ).toBe(false);
      expect(run.artifacts.has("artifact-index.json")).toBe(false);
      expect(run.artifacts.has("trial/checkpoint.json")).toBe(true);
      expect(run.artifacts.has("trial/receipt.json")).toBe(true);
      expect(run.artifacts.has("trial/index.json")).toBe(true);
      const receipt = JSON.parse(
        run.artifacts.get("trial/receipt.json") ?? "null",
      ) as Record<string, unknown>;
      expect(receipt.expectedPredicatePassed).toBe(true);
      expect(receipt.independentInspection).toBe(
        "separate-root-receipt-required",
      );
      if (faultTrialKind === "controller-deadline-cancel") {
        expect(run.result.outerRollbackAcknowledged).toBe(true);
        expect(run.result.afterRollbackCaptured).toBe(false);
        expect(run.state.observerDiscarded).toBe(true);
        const observations = receipt.nativeObservations as {
          stimulusCancellationCause: string | null;
          stimulusSettlement: {
            sqlState: string | null;
            message: string | null;
          };
        };
        expect(observations.stimulusCancellationCause).toBe("user-request");
        expect(observations.stimulusSettlement).toMatchObject({
          sqlState: "57014",
          message: expect.stringMatching(/due to user request/i),
        });
      } else if (faultTrialKind === "postgres-statement-timeout") {
        expect(run.result.outerRollbackAcknowledged).toBe(true);
        expect(run.result.afterRollbackCaptured).toBe(true);
      } else {
        expect(run.result.outerRollbackAcknowledged).toBe(false);
        expect(run.result.afterRollbackCaptured).toBe(false);
      }
    },
  );

  it.each([
    ["observer acquisition failure", { observerAcquisitionFailure: true }],
    ["observer rejection", { observerQueryFailure: true }],
    ["observer timeout", { observerQueryNeverSettles: true }],
    ["observer close failure", { observerCloseFailure: true }],
    ["server timeout wins the cancel race", { t2ServerTimeoutWins: true }],
  ] as const)(
    "keeps T2 HOLD on %s without claiming a passed predicate",
    async (_label, scenario) => {
      const run = await runSyntheticOrchestrator({
        faultTrialKind: "controller-deadline-cancel",
        ...("observerQueryNeverSettles" in scenario
          ? { cleanupMsOverride: 500 }
          : {}),
        ...scenario,
      });
      const result = run.result;
      expect(result?.outcome).toBe("HOLD");
      expect(
        result && "expectedPredicatePassed" in result
          ? result.expectedPredicatePassed
          : false,
      ).toBe(false);
      expect(run.artifacts.has("artifact-index.json")).toBe(false);
      expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
      expect(
        run.state.queries.some((sql) => sql.startsWith("INSERT INTO")),
      ).toBe(false);
      if ("observerAcquisitionFailure" in scenario)
        expect(run.state.observerEndCalls).toBe(1);
      if ("observerCloseFailure" in scenario) {
        expect(run.state.observerEndCalls).toBe(1);
        expect(run.state.observerDiscarded).toBe(false);
      }
    },
  );

  it("does not pass T1 when the post-capture inspection ROLLBACK acknowledgement is lost", async () => {
    const run = await runSyntheticOrchestrator({
      faultTrialKind: "postgres-statement-timeout",
      inspectionRollbackFailure: true,
    });
    const result = run.result;
    expect(result?.outcome).toBe("HOLD");
    if (!result || !("expectedPredicatePassed" in result))
      throw new Error("fault-trial result was not persisted");
    expect(result.expectedPredicatePassed).toBe(false);
    expect(result.afterRollbackCaptured).toBe(false);
    expect(run.state.rollbackCount).toBe(3);
    expect(run.artifacts.has("after-rollback/inventory.json")).toBe(true);
    const receipt = JSON.parse(
      run.artifacts.get("trial/receipt.json") ?? "null",
    ) as {
      expectedPredicatePassed: boolean;
      controllerOutcome: {
        inspectionRollbackAcknowledged: boolean;
        afterRollbackInventorySha256: string | null;
      };
    };
    expect(receipt.expectedPredicatePassed).toBe(false);
    expect(receipt.controllerOutcome.inspectionRollbackAcknowledged).toBe(
      false,
    );
    expect(receipt.controllerOutcome.afterRollbackInventorySha256).not.toBe(
      null,
    );
  });

  it("does not intercept T4 rollback when checkpoint persistence failed", async () => {
    const run = await runSyntheticOrchestrator({
      faultTrialKind: "transport-rollback-ack-lost",
      failFaultCheckpointArtifact: true,
    });
    if (!run.result || !("expectedPredicatePassed" in run.result))
      throw new Error(String(run.error));
    expect(run.result.outcome).toBe("HOLD");
    expect(run.result.expectedPredicatePassed).toBe(false);
    expect(run.result.outerRollbackAcknowledged).toBe(true);
    expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
    expect(run.state.queries.some((sql) => sql.startsWith("INSERT INTO"))).toBe(
      false,
    );
    const receipt = JSON.parse(
      run.artifacts.get("trial/receipt.json") ?? "null",
    ) as {
      expectedPredicatePassed: boolean;
      nativeObservations: {
        checkpointArtifactAcknowledged: boolean;
        outerRollbackIntercepted: boolean;
        intentionalPreMutationProbeReached: boolean;
      };
    };
    expect(receipt.expectedPredicatePassed).toBe(false);
    expect(receipt.nativeObservations).toMatchObject({
      checkpointArtifactAcknowledged: false,
      outerRollbackIntercepted: false,
      intentionalPreMutationProbeReached: false,
    });
  });

  it("hashes the persisted terminal receipt independently of the later artifact index", async () => {
    const run = await runSyntheticOrchestrator({});
    if (!run.result)
      throw new Error(
        `${String(run.error)}; ${run.artifacts.get("failure.json")}`,
      );
    const persistedAttempt = run.artifacts.get("attempt.json");
    const persistedIndex = run.artifacts.get("artifact-index.json");
    expect(persistedAttempt).toBeDefined();
    expect(persistedIndex).toBeDefined();
    const terminal = JSON.parse(persistedAttempt ?? "null") as {
      artifacts: Array<Record<string, unknown>>;
    };
    const index = JSON.parse(persistedIndex ?? "null") as {
      artifacts: Array<Record<string, unknown>>;
      terminalSha256: string;
    };
    const persistedTerminalHash = sha256(stableJson(terminal));
    expect(index.terminalSha256).toBe(persistedTerminalHash);
    expect(
      index.artifacts.some((artifact) => artifact.path === "attempt.json"),
    ).toBe(true);
    expect(
      index.artifacts.some(
        (artifact) => artifact.path === "artifact-index.json",
      ),
    ).toBe(false);
    expect(
      terminal.artifacts.some((artifact) => artifact.path === "attempt.json"),
    ).toBe(false);
  });

  it("dispatches the exact DDL and exercises every savepoint control with 25P02-aware recovery", async () => {
    const run = await runSyntheticOrchestrator({});
    if (!run.result)
      throw new Error(
        `${String(run.error)}; ${run.artifacts.get("failure.json")}`,
      );
    if (run.result.outcome !== "observed-unreviewed")
      throw new Error("positive fixture returned a fault-trial result");
    expect(run.result.completedDdlStatements).toBe(
      INSTALLER_BOOTSTRAP_DDL.length,
    );
    expect(run.result.completedControls).toBe(6);
    expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
    const normalizedDdl = INSTALLER_BOOTSTRAP_DDL.map((statement) =>
      statement.replace(/\s+/g, " "),
    );
    expect(normalizedDdl).toContain(
      "CREATE TRIGGER installations_immutable BEFORE UPDATE OR DELETE ON slowlane_install.installations FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
    );
    expect(normalizedDdl).toContain(
      "CREATE TRIGGER executions_immutable BEFORE UPDATE OR DELETE ON slowlane_install.executions FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
    );
    expect(run.state.maxActive).toBe(1);
    expect(run.state.savepoints).toHaveLength(0);
    expect(run.state.discarded).toBe(true);
    expect(run.state.queries.some((sql) => /^TRUNCATE\b/.test(sql))).toBe(true);
    expect(run.state.queriesAttemptedInAbortedTransaction).toEqual([]);
    expect(
      run.artifacts.has("bootstrap/internal-trigger-constraints.raw.json"),
    ).toBe(true);
    const terminal = JSON.parse(
      run.artifacts.get("attempt.json") ?? "null",
    ) as Record<string, unknown>;
    expect(terminal.evidenceClassification).toBe("observed-unreviewed");
    expect(terminal.rootRatified).toBe(false);
    expect(terminal.metadataAdmission).toBe(false);
  });

  it("fails before DDL when the independently granted empty baseline has drifted", async () => {
    const run = await runSyntheticOrchestrator({ baselineDrift: true });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.ddl).toHaveLength(0);
    expect(run.state.discarded).toBe(true);
    expect(run.artifacts.has("failure.json")).toBe(true);
    expect(run.artifacts.has("bootstrap/receipt.json")).toBe(false);
  });

  it("rejects source-order SQL instead of the exact PG18 deparsed trigger profile", async () => {
    const run = await runSyntheticOrchestrator({
      sourceOrderImmutableTriggerDefinition: true,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
    expect(run.state.ddl).toHaveLength(INSTALLER_BOOTSTRAP_DDL.length);
    expect(run.state.discarded).toBe(true);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.evidenceClassification).toBe("HOLD");
    expect(
      String((failure.terminalSqlError as Record<string, unknown>)?.message),
    ).toContain(
      "installer trigger identity, definition, event or enabled state differs: installations_immutable",
    );
    expect(run.artifacts.has("bootstrap/receipt.json")).toBe(false);
  });

  it("full-rolls back an open savepoint on an unexpected mutation error and latches HOLD", async () => {
    const run = await runSyntheticOrchestrator({ mutationCode: "23503" });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
    expect(run.state.aborted).toBe(false);
    expect(run.state.savepoints).toHaveLength(0);
    expect(run.state.discarded).toBe(true);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.evidenceClassification).toBe("HOLD");
    expect(failure.outerRollbackAcknowledged).toBe(true);
  });

  it("uses the separate cleanup window to full-roll back after work expiry", async () => {
    const run = await runSyntheticOrchestrator({
      mutationCode: "23503",
      expireWorkAfterMutation: true,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.aborted).toBe(false);
    expect(run.state.savepoints).toHaveLength(0);
    expect(run.state.queries).toContain("ROLLBACK");
    expect(run.state.queriesAttemptedInAbortedTransaction).toEqual([]);
    expect(run.state.discarded).toBe(true);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.outerRollbackAcknowledged).toBe(true);
    expect(failure.evidenceClassification).toBe("HOLD");
  });

  it("latches and discards when backend PID continuity changes during DDL", async () => {
    const run = await runSyntheticOrchestrator({
      changePidAfterFirstDdl: true,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.ddl).toHaveLength(1);
    expect(run.state.discarded).toBe(true);
    expect(run.artifacts.has("bootstrap/receipt.json")).toBe(false);
  });

  it("settles cancellation, rolls back, and discards after a bounded injected query timeout", async () => {
    const run = await runSyntheticOrchestrator({
      hangOnP2: true,
      statementMsOverride: 15,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.cancelled).toBe(true);
    expect(run.state.discarded).toBe(true);
    expect(run.state.ddl).toHaveLength(0);
    expect(run.artifacts.has("failure.json")).toBe(true);
  });

  it("reports an uncooperative cancellation with acknowledged shutdown only", async () => {
    const run = await runSyntheticOrchestrator({
      hangOnP2: true,
      hangAfterCancel: true,
      statementMsOverride: 15,
      cleanupMsOverride: 1_000,
      cancelAdvanceMs: 751,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.cancelled).toBe(true);
    expect(run.state.discarded).toBe(true);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.outerRollbackAcknowledged).toBe(false);
    expect(failure.sessionDiscard).toEqual({
      attempted: true,
      acknowledged: true,
      errorName: null,
    });
  });

  it("does not claim shutdown when discard is rejected", async () => {
    const run = await runSyntheticOrchestrator({ rejectDiscard: true });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.discarded).toBe(false);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.sessionDiscard).toEqual({
      attempted: true,
      acknowledged: false,
      errorName: "SyntheticDiscardFailure",
    });
  });

  it("does not treat postgres-js closed-session no-op as a second discard acknowledgement", async () => {
    const run = await runSyntheticOrchestrator({
      useActualDriver: true,
      rejectDriverShutdownOnce: true,
      hangOnP2: true,
      hangAfterCancel: true,
      statementMsOverride: 15,
      cleanupMsOverride: 1_000,
      cancelAdvanceMs: 751,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.driverRootClosed).toBe(true);
    expect(run.state.driverEndCalls).toBe(1);
    expect(run.state.discarded).toBe(false);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.sessionDiscard).toEqual({
      attempted: true,
      acknowledged: false,
      errorName: "Error",
    });
  });

  it("bounds acquisition and initial PID inspection by the absolute work deadline", async () => {
    const acquireExpired = await runSyntheticOrchestrator({
      useActualDriver: true,
      acquisitionAdvanceMs: 120_001,
    });
    expect(acquireExpired.error).toBeInstanceOf(Error);
    expect(acquireExpired.state.queries).not.toContain(
      "SELECT pg_backend_pid() AS pid",
    );
    expect(acquireExpired.state.ddl).toHaveLength(0);
    expect(acquireExpired.state.discarded).toBe(true);
    expect(
      acquireExpired.state.acquisitionConnectTimeoutMs,
    ).toBeLessThanOrEqual(BOOTSTRAP_FIXTURE_BUDGET_CAPS.connectMs);
    expect(acquireExpired.state.acquisitionCleanupMs).toBeLessThanOrEqual(
      BOOTSTRAP_FIXTURE_BUDGET_CAPS.cleanupMs,
    );
    expect(
      acquireExpired.state.acquisitionConnectTimeoutMs +
        acquireExpired.state.acquisitionCleanupMs,
    ).toBeLessThanOrEqual(120_000);

    const pidExpired = await runSyntheticOrchestrator({
      pidAdvanceMs: 120_001,
    });
    expect(pidExpired.error).toBeInstanceOf(Error);
    expect(pidExpired.state.queries).toContain(
      "SELECT pg_backend_pid() AS pid",
    );
    expect(pidExpired.state.ddl).toHaveLength(0);
    expect(pidExpired.state.discarded).toBe(true);
  });

  it("rejects controller reuse after terminal rollback before SQL dispatch", async () => {
    const run = await runSyntheticOrchestrator({ probeTerminalReuse: true });
    if (!run.result)
      throw new Error(
        `${String(run.error)}; ${run.artifacts.get("failure.json")}`,
      );
    expect(run.state.terminalReuseRejected).toBe(true);
    expect(run.state.queries).not.toContain(
      "SELECT synthetic post-terminal reuse probe",
    );
    expect(run.state.discarded).toBe(true);
  });

  it("rejects a real overlapping capture query before any DDL", async () => {
    const run = await runSyntheticOrchestrator({
      overlapCatalogCapture: true,
    });
    expect(run.error).toBeInstanceOf(Error);
    expect(run.state.overlapAttempted).toBe(true);
    expect(run.state.overlapRejected).toBe(true);
    expect(run.state.ddl).toHaveLength(0);
    expect(run.state.queries.some((sql) => /^CREATE\b/.test(sql))).toBe(false);
  });

  it("keeps lost outer ROLLBACK acknowledgement in HOLD without inferring cleanup", async () => {
    const run = await runSyntheticOrchestrator({
      mutationCode: "23503",
      loseOuterRollbackAck: true,
    });
    expect(run.error).toBeInstanceOf(Error);
    const failure = JSON.parse(
      run.artifacts.get("failure.json") ?? "null",
    ) as Record<string, unknown>;
    expect(failure.outerRollbackAcknowledged).toBe(false);
    expect(failure.sessionDiscard).toMatchObject({ acknowledged: true });
    expect(run.state.queries).toContain("ROLLBACK");
  });

  it.each(["wrong-fk", "wrong-columns", "wrong-index"] as const)(
    "fails closed on tampered internal FK relationship evidence (%s)",
    async (triggerProofMutation) => {
      const run = await runSyntheticOrchestrator({ triggerProofMutation });
      expect(run.error).toBeInstanceOf(Error);
      expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
      expect(
        run.state.queries.some((sql) => sql.startsWith("INSERT INTO")),
      ).toBe(false);
      expect(run.artifacts.has("failure.json")).toBe(true);
    },
  );

  it.each([
    "primary-key",
    "unique",
    "foreign-key",
    "check",
    "not-null",
  ] as const)(
    "checks the PG18 no_inherit flag for the exact %s constraint profile",
    async (noInheritMutation) => {
      const run = await runSyntheticOrchestrator({ noInheritMutation });
      expect(run.error).toBeInstanceOf(Error);
      expect(run.state.ddl).toEqual(INSTALLER_BOOTSTRAP_DDL);
      expect(
        run.state.queries.some((sql) => sql.startsWith("INSERT INTO")),
      ).toBe(false);
      expect(run.artifacts.has("failure.json")).toBe(true);
    },
  );
});

it("rejects a write-once artifact collision", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "slowlane-bootstrap-artifact-"));
  try {
    const deadline = performance.now() + 5_000;
    const clock = () => performance.now();
    await writeReferenceArtifactOnce(
      root,
      "receipt.json",
      "first\n",
      deadline,
      clock,
    );
    await expect(
      writeReferenceArtifactOnce(
        root,
        "receipt.json",
        "second\n",
        deadline,
        clock,
      ),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("canonical bootstrap fixture grant and controls", () => {
  it("accepts only a complete root grant whose raw observed server CIDR is retained", () => {
    const grant = validGrant();
    expect(() => validate(grant)).not.toThrow();
    expect(grant.target.serverAddress).toBe("172.17.0.2/32");
  });

  it.each(BOOTSTRAP_FAULT_TRIAL_KINDS)(
    "accepts the fixed %s trial only under its separate root-grant purpose",
    (trialKind) => {
      const base = validGrant();
      const grant = {
        ...base,
        purpose: BOOTSTRAP_FAULT_TRIAL_PURPOSE,
        planSha256: BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256,
        trialKind,
        trialProfileSha256: BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256,
      };
      expect(() =>
        validateBootstrapFaultTrialGrant(grant, {
          now: NOW,
          currentSourceCommit: sourceCommit,
          currentSourceFiles: base.sourceFiles,
          currentDependencyFiles: base.dependencyCommits.files,
          currentToolchain: base.toolchain,
        }),
      ).not.toThrow();
      expect(() =>
        validateBootstrapFixtureGrant(grant, {
          now: NOW,
          currentSourceCommit: sourceCommit,
          currentSourceFiles: base.sourceFiles,
          currentDependencyFiles: base.dependencyCommits.files,
          currentToolchain: base.toolchain,
        }),
      ).toThrow();
    },
  );

  it.each([
    ["unknown trial", { trialKind: "caller-sql" }],
    ["wrong plan", { planSha256: "b".repeat(64) }],
    ["wrong profile", { trialProfileSha256: "c".repeat(64) }],
    ["caller override", { sql: "SELECT pg_sleep(999)" }],
  ])("rejects a mutated fault-trial grant (%s)", (_label, mutation) => {
    const base = validGrant();
    const grant: Record<string, unknown> = {
      ...base,
      purpose: BOOTSTRAP_FAULT_TRIAL_PURPOSE,
      planSha256: BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256,
      trialKind: BOOTSTRAP_FAULT_TRIAL_KINDS[0],
      trialProfileSha256: BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256,
      ...mutation,
    };
    expect(() =>
      validateBootstrapFaultTrialGrant(grant, {
        now: NOW,
        currentSourceCommit: sourceCommit,
        currentSourceFiles: base.sourceFiles,
        currentDependencyFiles: base.dependencyCommits.files,
        currentToolchain: base.toolchain,
      }),
    ).toThrow();
  });

  it.each([
    [
      "client port",
      (grant: BootstrapFixtureGrant) => {
        (grant.target as unknown as Record<string, unknown>).clientPort = 55433;
      },
    ],
    [
      "server address",
      (grant: BootstrapFixtureGrant) => {
        grant.target.serverAddress = "172.17.0.2/33";
      },
    ],
    [
      "server port",
      (grant: BootstrapFixtureGrant) => {
        grant.target.serverPort = 0;
      },
    ],
    [
      "expired work window",
      (grant: BootstrapFixtureGrant) => {
        grant.expiresAt = "2026-10-26T19:59:59.000Z";
      },
    ],
    [
      "unknown grant field",
      (grant: BootstrapFixtureGrant) => {
        (grant as unknown as Record<string, unknown>).selfApproved = true;
      },
    ],
  ])("fails closed for a mutated %s", (_label, mutate) => {
    const grant = validGrant();
    mutate(grant);
    expect(() => validate(grant)).toThrow();
  });

  it("binds exact reviewed source and dependency bytes instead of trusting names", () => {
    const grant = validGrant();
    const drifted = [...grant.sourceFiles];
    const sourcePin = drifted[0];
    if (!sourcePin) throw new Error("source pin fixture is incomplete");
    drifted[0] = { ...sourcePin, sha256: "c".repeat(64) };
    expect(() => validate(grant, drifted)).toThrow(/source-file pins/);
    const dependencyDrift = [...grant.dependencyCommits.files];
    const dependencyPin = dependencyDrift[3];
    if (!dependencyPin) throw new Error("dependency pin fixture is incomplete");
    dependencyDrift[3] = { ...dependencyPin, sha256: "d".repeat(64) };
    expect(() => validate(grant, grant.sourceFiles, dependencyDrift)).toThrow(
      /dependency pins/,
    );
  });

  it("rejects non-loopback endpoints, query overrides and wrong DB or role before acquisition", () => {
    const common = {
      role: BOOTSTRAP_FIXTURE_TARGET.role,
      databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
      host: "127.0.0.1:55432",
    };
    const good =
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_bootstrap_fixture_20261026";
    expect(() =>
      assertLocalTargetUrl({ ...common, connectionString: good }),
    ).not.toThrow();
    for (const connectionString of [
      good.replace("127.0.0.1", "172.17.0.2"),
      `${good}?sslmode=require`,
      good.replace("slowlane_test@", "other@"),
      good.replace("slowlane_metadata_bootstrap_fixture_20261026", "postgres"),
      good.replace(":55432", ":55433"),
    ]) {
      expect(() =>
        assertLocalTargetUrl({ ...common, connectionString }),
      ).toThrow();
    }
  });

  it("creates fixture-only values that cannot be mistaken for a canonical migration record", () => {
    const values = fixtureOnlyRows({
      grant: validGrant(),
      backendPid: 14321,
      originalLedgerSha256: DIGEST,
      committedAt: "2026-10-26T20:00:00.000Z",
    });
    expect(values.installation).toMatchObject({
      installation_id: "fixture-only:pure-control-20261026",
      origin_kind: "fresh",
      origin_through_ordinal: -1,
      attestation_sha256: null,
      original_ledger_sha256: DIGEST,
    });
    expect(values.execution).toMatchObject({
      installation_id: values.installation.installation_id,
      ordinal: 0,
      filename: "fixture-only-not-a-migration.sql",
      backend_pid: 14321,
      previous_execution_sha256: null,
    });
    expect(values.execution.file_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(values.execution.execution_sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("recognizes only the exact append-only trigger error, not arbitrary SQL failures", () => {
    expect(
      expectAppendOnlyError(
        { code: "P0001", message: "canonical installer ledger is append-only" },
        "synthetic",
      ),
    ).toEqual({
      sqlState: "P0001",
      message: "canonical installer ledger is append-only",
    });
    expect(() =>
      expectAppendOnlyError(
        { code: "23503", message: "foreign key violation" },
        "synthetic",
      ),
    ).toThrow(/exact append-only trigger error/);
    expect(() =>
      expectAppendOnlyError(
        { code: "P0001", message: "other trigger" },
        "synthetic",
      ),
    ).toThrow(/exact append-only trigger error/);
  });

  it("keeps its Stage B source identity separate from the Stage A base", () => {
    expect(BOOTSTRAP_FIXTURE_BASE_COMMIT).toBe(
      "2cd585f953f0ece5a73b8095004550f55f396dfd",
    );
    expect(BOOTSTRAP_FIXTURE_SOURCE_PATHS).toHaveLength(4);
    expect(BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS).toContain(
      "apps/web/scripts/recovery/catalog.ts",
    );
  });
});
