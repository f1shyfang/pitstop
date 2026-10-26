import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  CompleteCatalogInventoryV2,
  CompleteRoutineRow,
  CompleteTriggerRow,
  ExtensionMembershipRow,
} from "./catalog";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";
import {
  assessUnsupportedSemantics,
  assessUnsupportedSemanticsV2,
  buildUnsupportedPolicyRequirements,
  buildUnsupportedSemanticsSpec,
  type CanonicalFileEvidence,
  validateUnsupportedPolicyRequirements,
} from "./unsupported-semantics";

const REQUIRED_FILES = [
  "0002_identity_foundation.sql",
  "0005_planning.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
];

async function canonicalEvidence(): Promise<
  Record<string, CanonicalFileEvidence>
> {
  const root = resolve(import.meta.dirname, "../../drizzle");
  const evidence: Record<string, CanonicalFileEvidence> = {};
  for (const file of REQUIRED_FILES) {
    const contents = await readFile(resolve(root, file), "utf8");
    evidence[file] = { contents, sha256: sha256(contents) };
  }
  return evidence;
}

function routineFixture(
  entry: ReturnType<typeof buildUnsupportedSemanticsSpec>[number],
  routineOid: string,
): CompleteRoutineRow {
  const planning = entry.id === "planning-canonical-jsonb";
  const bodyStart = entry.statement.indexOf(" AS $$") + " AS $$".length;
  const bodyEnd = entry.statement.lastIndexOf("$$;");
  const source = entry.statement.slice(bodyStart, bodyEnd);
  return {
    routine_oid: routineOid,
    schema: "public",
    name: planning
      ? "planning_canonical_jsonb"
      : entry.id === "advertising-mutation-routine"
        ? "advertising_reject_evidence_mutation"
        : "billing_reject_ledger_mutation",
    kind: "f",
    identity_arguments: planning ? "jsonb" : "",
    arguments_declaration: planning ? "value jsonb" : "",
    input_argument_count: planning ? 1 : 0,
    default_argument_count: 0,
    argument_defaults: null,
    argument_types: planning
      ? [
          {
            position: 1,
            schema: "pg_catalog",
            name: "jsonb",
            formatted: "jsonb",
            mode: "i",
            argument_name: "value",
          },
        ]
      : [],
    return_type: planning
      ? { schema: "pg_catalog", name: "text", formatted: "text" }
      : { schema: "pg_catalog", name: "trigger", formatted: "trigger" },
    returns_set: false,
    language: planning ? "sql" : "plpgsql",
    definition: `CREATE FUNCTION public.${planning ? "planning_canonical_jsonb(jsonb)" : entry.id} ...`,
    source,
    volatility: planning ? "i" : "v",
    strict: false,
    security_definer: false,
    leakproof: false,
    parallel_safety: planning ? "s" : "u",
    cost: 100,
    estimated_rows: 0,
    owner: "recovery",
    acl: null,
    configuration: null,
    coverage_gaps: [],
  };
}

function extensionRoutineFixture(
  overrides: Partial<CompleteRoutineRow>,
): CompleteRoutineRow {
  return {
    routine_oid: "701",
    schema: "public",
    name: "digest",
    kind: "f",
    identity_arguments: "bytea, text",
    arguments_declaration: "bytea, text",
    input_argument_count: 2,
    default_argument_count: 0,
    argument_defaults: null,
    argument_types: [
      {
        position: 1,
        schema: "pg_catalog",
        name: "bytea",
        formatted: "bytea",
        mode: "i",
        argument_name: null,
      },
      {
        position: 2,
        schema: "pg_catalog",
        name: "text",
        formatted: "text",
        mode: "i",
        argument_name: null,
      },
    ],
    return_type: {
      schema: "pg_catalog",
      name: "bytea",
      formatted: "bytea",
    },
    returns_set: false,
    language: "c",
    definition: "CREATE FUNCTION public.digest(bytea, text) ...",
    source: "pg_digest",
    volatility: "i",
    strict: true,
    security_definer: false,
    leakproof: false,
    parallel_safety: "s",
    cost: 1,
    estimated_rows: 0,
    owner: "postgres",
    acl: null,
    configuration: null,
    coverage_gaps: [],
    ...overrides,
  } as CompleteRoutineRow;
}

function triggerFixture(
  inventoryRoutine: CompleteRoutineRow,
  name: string,
  table: string,
  oid: string,
  updateColumns: string[] = [],
  onDelete = false,
): CompleteTriggerRow {
  const onUpdate = true;
  const eventBits = 1 | 2 | 16 | (onDelete ? 8 : 0);
  const routineName = inventoryRoutine.name;
  return {
    schema: "public",
    table_name: table,
    name,
    definition: `CREATE TRIGGER ${name} BEFORE UPDATE ON public.${table} ...`,
    enabled: "O",
    trigger_oid: oid,
    function_oid: inventoryRoutine.routine_oid,
    event_bits: eventBits,
    internal: false,
    timing: "BEFORE",
    row_level: true,
    on_insert: false,
    on_delete: onDelete,
    on_update: onUpdate,
    on_truncate: false,
    update_of_columns: updateColumns,
    when_expression_raw: null,
    arguments_hex: "",
    old_transition_table: null,
    new_transition_table: null,
    is_constraint: false,
    deferrable: false,
    initially_deferred: false,
    parent_trigger_oid: null,
    routine_oid: inventoryRoutine.routine_oid,
    routine_schema: inventoryRoutine.schema,
    routine_name: routineName,
    routine_kind: inventoryRoutine.kind,
    routine_identity_arguments: inventoryRoutine.identity_arguments,
    routine: inventoryRoutine,
  };
}

function completeUnsupportedFixture(
  spec: ReturnType<typeof buildUnsupportedSemanticsSpec>,
): CompleteCatalogInventoryV2 {
  const planningEntry = spec.find(
    ({ id }) => id === "planning-canonical-jsonb",
  );
  const adsEntry = spec.find(({ id }) => id === "advertising-mutation-routine");
  const billingEntry = spec.find(
    ({ id }) => id === "billing-ledger-mutation-routine",
  );
  if (!planningEntry || !adsEntry || !billingEntry)
    throw new Error("Expected canonical routine requirements");
  const planning = routineFixture(planningEntry, "501");
  const advertising = routineFixture(adsEntry, "502");
  const billing = routineFixture(billingEntry, "503");
  const digest = extensionRoutineFixture({});
  const plpgsqlHandler = extensionRoutineFixture({
    routine_oid: "702",
    schema: "pg_catalog",
    name: "plpgsql_call_handler",
    identity_arguments: "",
    arguments_declaration: "",
    input_argument_count: 0,
    argument_types: [],
    return_type: {
      schema: "pg_catalog",
      name: "language_handler",
      formatted: "language_handler",
    },
    language: "c",
    definition: "CREATE FUNCTION pg_catalog.plpgsql_call_handler() ...",
    source: "plpgsql_call_handler",
    volatility: "v",
    strict: false,
    parallel_safety: "u",
    cost: 1,
  });
  const triggerSpecs = [
    [
      "advertising_audit_events_immutable",
      "advertising_audit_events",
      [],
      true,
      advertising,
    ],
    [
      "advertising_reviews_snapshot_immutable",
      "advertising_reviews",
      [
        "canonical_snapshot",
        "snapshot_hash",
        "dependency_versions",
        "campaign_revision",
      ],
      false,
      advertising,
    ],
    [
      "advertising_operations_snapshot_immutable",
      "advertising_operations",
      ["snapshot", "snapshot_hash", "request_key", "request_hash", "review_id"],
      false,
      advertising,
    ],
    [
      "advertising_operation_steps_request_immutable",
      "advertising_operation_steps",
      ["request", "request_hash", "stable_provider_key", "ordinal", "kind"],
      false,
      advertising,
    ],
    ["billing_ledger_append_only", "billing_ledger", [], true, billing],
  ] as const;
  const triggers = triggerSpecs.map(
    ([name, table, columns, onDelete, routine], index) =>
      triggerFixture(
        routine,
        name,
        table,
        String(601 + index),
        [...columns],
        onDelete,
      ),
  );
  const membership: ExtensionMembershipRow = {
    extension_name: "pgcrypto",
    extension_version: "1.4",
    extension_schema: "public",
    object_class: "pg_proc",
    object_oid: "701",
    object_subid: 0,
    object_type: "function",
    object_schema: "public",
    object_name: "digest",
    object_identity: "public.digest(bytea, text)",
  };
  const plpgsqlMembership: ExtensionMembershipRow = {
    extension_name: "plpgsql",
    extension_version: "1.0",
    extension_schema: "pg_catalog",
    object_class: "pg_proc",
    object_oid: "702",
    object_subid: 0,
    object_type: "function",
    object_schema: "pg_catalog",
    object_name: "plpgsql_call_handler",
    object_identity: "pg_catalog.plpgsql_call_handler()",
  };
  return {
    formatVersion: 2,
    sections: {
      schemas: [],
      drizzleInfrastructure: [],
      tablesAndColumns: [],
      enums: [],
      userTypes: [],
      constraints: [
        {
          schema: "public",
          table_name: "identity_workspaces",
          name: "identity_workspaces_owner_membership_fk",
          kind: "f",
          columns: ["id", "owner_user_id"],
          definition: "FOREIGN KEY (id, owner_user_id) ...",
          deferrable: true,
          initially_deferred: true,
          validated: true,
          target_columns: ["workspace_id", "user_id"],
          target: "public.identity_memberships",
          update_action: "a",
          delete_action: "a",
          match_type: "s",
        },
        {
          schema: "public",
          table_name: "publishing_accounts",
          name: "publishing_accounts_credential_fk",
          kind: "f",
          columns: ["workspace_id", "credential_id"],
          definition: "FOREIGN KEY (workspace_id, credential_id) ...",
          deferrable: true,
          initially_deferred: true,
          validated: true,
          target_columns: ["workspace_id", "id"],
          target: "public.publishing_credential_vault",
          update_action: "a",
          delete_action: "a",
          match_type: "s",
        },
      ],
      indexes: [],
      sequences: [],
      views: [],
      policies: [],
      triggers,
      extensions: [
        { name: "pgcrypto", version: "1.4", schema: "public" },
        { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ],
      routines: [planning, advertising, billing, digest, plpgsqlHandler],
      extensionMembership: [membership, plpgsqlMembership],
    },
  };
}

describe("SQL-only semantics inventory specification", () => {
  it("binds every minimum ledger item to its canonical introduction and exact SQL bytes", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    expect(spec).toHaveLength(11);
    for (const entry of spec) {
      const canonical = CANONICAL_MIGRATIONS.find(
        ([file]) => file === entry.migration,
      );
      expect(entry.migrationSha256).toBe(canonical?.[1]);
      expect(entry.introductionPrefix).toBe(
        Number.parseInt(entry.migration.slice(0, 4), 10),
      );
      expect(files[entry.migration].contents).toContain(entry.statement);
      expect(entry.object).toBeTruthy();
      expect(entry.catalogRequirement).toBeTruthy();
      expect(entry.behavioralProof).toBeTruthy();
      expect(entry.preservationRule).toBeTruthy();
    }
    expect(spec.find(({ id }) => id === "pgcrypto-extension")).toMatchObject({
      migration: "0009_performance.sql",
      object: "extension pgcrypto",
    });
    expect(
      spec
        .filter(({ id }) => id.startsWith("trigger-advertising_"))
        .map(({ id }) => id),
    ).toHaveLength(4);
  });

  it("builds only the exact ordered SQL-only policy ledger and rejects omissions or mutations", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    const requirements = buildUnsupportedPolicyRequirements(files);
    expect(requirements).toHaveLength(11);
    expect(requirements.map(({ id }) => id)).toEqual(spec.map(({ id }) => id));
    for (const requirement of requirements) {
      expect(requirement.classification).toBe("sql-only-preservation");
      expect(requirement.admissionEffect).toBe(
        "does-not-waive-supported-structure",
      );
      expect(requirement.policyStatus).toBe(
        "UNPROVED_UNTIL_CATALOG_AND_BEHAVIORAL_PROOF",
      );
      expect(requirement.migrationSha256).toBe(
        CANONICAL_MIGRATIONS.find(
          ([file]) => file === requirement.migration,
        )?.[1],
      );
      expect(requirement.statementSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(requirement.requiredCatalogEvidence).toBeTruthy();
      expect(requirement.requiredBehavioralProof).toBeTruthy();
      expect(requirement.preservationRule).toBeTruthy();
    }

    expect(validateUnsupportedPolicyRequirements(requirements, files)).toBe(
      true,
    );
    for (const [field, mutation] of [
      ["id", "unexpected"],
      ["migration", "0012_billing_resource_allocation_workspace_id_unique.sql"],
      ["introductionPrefix", 12],
      ["migrationSha256", "0".repeat(64)],
      ["object", "public.unrelated_object"],
      ["statementSha256", "f".repeat(64)],
      ["requiredCatalogEvidence", "weakened catalog requirement"],
      ["requiredBehavioralProof", "weakened behavioral proof"],
      ["preservationRule", "weakened preservation rule"],
      ["policyStatus", "PROVED"],
    ] as const) {
      const changed = structuredClone(requirements);
      const first = changed[0] as unknown as Record<string, unknown>;
      first[field] = mutation;
      expect(validateUnsupportedPolicyRequirements(changed, files)).toBe(false);
    }
    for (const [field, mutation] of [
      ["classification", "executable"],
      ["admissionEffect", "waives-supported-structure"],
    ] as const) {
      const changed = structuredClone(requirements);
      const first = changed[0] as unknown as Record<string, unknown>;
      first[field] = mutation;
      expect(validateUnsupportedPolicyRequirements(changed, files)).toBe(false);
    }
    const withUnknownField = structuredClone(requirements) as unknown as Array<
      Record<string, unknown>
    >;
    const firstWithUnknown = withUnknownField[0];
    if (!firstWithUnknown)
      throw new Error("Expected unsupported policy requirement fixture");
    firstWithUnknown.unknownField = "unclassified";
    expect(validateUnsupportedPolicyRequirements(withUnknownField, files)).toBe(
      false,
    );
    expect(
      validateUnsupportedPolicyRequirements(requirements.slice(1), files),
    ).toBe(false);
  });

  it("rejects missing or altered canonical evidence rather than emitting a partial ledger", async () => {
    const files = await canonicalEvidence();
    const missing = { ...files };
    delete missing["0010_billing.sql"];
    expect(() => buildUnsupportedSemanticsSpec(missing)).toThrow(
      /Missing canonical SQL/,
    );
    files["0008_advertising.sql"] = {
      ...files["0008_advertising.sql"],
      contents: `${files["0008_advertising.sql"].contents}\n-- changed`,
    };
    expect(() => buildUnsupportedSemanticsSpec(files)).toThrow(/hash mismatch/);
  });

  it("marks routine bodies and extension membership missing when A2 did not capture them", async () => {
    const spec = buildUnsupportedSemanticsSpec(await canonicalEvidence());
    const assessments = assessUnsupportedSemantics(spec, {
      constraints: [
        {
          schema: "public",
          table_name: "identity_workspaces",
          name: "identity_workspaces_owner_membership_fk",
          kind: "f",
          columns: ["id", "owner_user_id"],
          target: "public.identity_memberships",
          target_columns: ["workspace_id", "user_id"],
          deferrable: true,
          initially_deferred: true,
          validated: true,
          update_action: "a",
          delete_action: "a",
        },
      ],
      extensions: [
        { name: "pgcrypto", version: "1.4", schema: "public" },
        { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ],
      triggers: [],
    });
    expect(
      assessments.find(({ id }) => id === "identity-owner-membership-deferred")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "planning-canonical-jsonb")
        ?.missingEvidence,
    ).toContain("catalog.routines definitions are absent");
    expect(
      assessments.find(({ id }) => id === "pgcrypto-extension")
        ?.missingEvidence,
    ).toContain("extension-owned object membership was not captured");
    expect(
      assessments.every(({ missingEvidence }) =>
        missingEvidence.some((item) =>
          item.startsWith("behavioral proof not run:"),
        ),
      ),
    ).toBe(true);
  });

  it("requires deferred-FK owner/cardinality/actions and preserves unqualified trigger evidence", async () => {
    const spec = buildUnsupportedSemanticsSpec(await canonicalEvidence());
    const identityFk = {
      schema: "public",
      table_name: "identity_workspaces",
      name: "identity_workspaces_owner_membership_fk",
      kind: "f",
      columns: ["id", "owner_user_id"],
      target: "public.identity_memberships",
      target_columns: ["workspace_id", "user_id"],
      update_action: "a",
      delete_action: "a",
      deferrable: true,
      initially_deferred: true,
      validated: true,
    };
    const trigger = {
      schema: "public",
      table_name: "advertising_audit_events",
      name: "advertising_audit_events_immutable",
      definition:
        "CREATE TRIGGER advertising_audit_events_immutable BEFORE DELETE OR UPDATE ON advertising_audit_events FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation()",
      enabled: "O",
    };
    const assessment = assessUnsupportedSemantics(spec, {
      constraints: [identityFk, { ...identityFk, table_name: "wrong_table" }],
      triggers: [trigger],
    });
    expect(
      assessment.find(({ id }) => id === "identity-owner-membership-deferred")
        ?.status,
    ).toBe("catalog-mismatch");
    const triggerAssessment = assessment.find(
      ({ id }) => id === "trigger-advertising_audit_events_immutable",
    );
    expect(triggerAssessment?.status).toBe("missing-evidence");
    expect(triggerAssessment?.observed).toEqual(trigger);
    expect(triggerAssessment?.missingEvidence.join(" ")).toContain(
      "captured trigger definition is unqualified",
    );

    const qualified = {
      ...trigger,
      definition: trigger.definition.replace(
        "EXECUTE FUNCTION advertising_reject_evidence_mutation()",
        "EXECUTE FUNCTION public.advertising_reject_evidence_mutation()",
      ),
    };
    const qualifiedAssessment = assessUnsupportedSemantics(spec, {
      constraints: [],
      triggers: [qualified],
    }).find(({ id }) => id === "trigger-advertising_audit_events_immutable");
    expect(qualifiedAssessment?.status).toBe("missing-evidence");
    expect(qualifiedAssessment?.observed).toEqual(qualified);
    expect(qualifiedAssessment?.missingEvidence.join(" ")).toContain(
      "qualified trigger function identity is present; function body",
    );
  });

  it("assesses exact V2 routine and trigger catalog fields without granting behavior", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    const inventory = completeUnsupportedFixture(spec);
    const assessments = assessUnsupportedSemanticsV2(spec, inventory, files);
    expect(assessments).toHaveLength(11);
    expect(
      assessments.find(({ id }) => id === "identity-owner-membership-deferred")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "publishing-credential-deferred")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "planning-canonical-jsonb")?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "advertising-mutation-routine")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments.find(({ id }) => id === "billing-ledger-mutation-routine")
        ?.status,
    ).toBe("catalog-observed");
    expect(
      assessments
        .filter(({ id }) => id.startsWith("trigger-"))
        .every(({ status }) => status === "catalog-observed"),
    ).toBe(true);
    const pgcrypto = assessments.find(({ id }) => id === "pgcrypto-extension");
    expect(pgcrypto?.status).toBe("missing-evidence");
    expect(pgcrypto?.observed).toMatchObject({
      extensionMembership: [
        {
          object_class: "pg_proc",
          object_identity: "public.digest(bytea, text)",
        },
      ],
    });
    expect(pgcrypto?.missingEvidence.join(" ")).toContain(
      "no independently reviewed expected-member manifest",
    );
    expect(
      assessments.every(({ missingEvidence }) =>
        missingEvidence.some((item) =>
          item.startsWith("behavioral proof not run:"),
        ),
      ),
    ).toBe(true);
  });

  it("rejects V2 body, overload target, trigger mode/column, and dependency-class mutations", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    const source = completeUnsupportedFixture(spec);
    const changedBody = structuredClone(source);
    const advertising = changedBody.sections.routines.find(
      ({ name }) => name === "advertising_reject_evidence_mutation",
    );
    if (!advertising) throw new Error("Expected advertising routine fixture");
    advertising.source = " BEGIN RAISE EXCEPTION 'changed'; END ";
    for (const trigger of changedBody.sections.triggers) {
      if (trigger.function_oid === advertising.routine_oid)
        trigger.routine.source = advertising.source;
    }
    const bodyAssessment = assessUnsupportedSemanticsV2(
      spec,
      changedBody,
      files,
    );
    expect(
      bodyAssessment.find(({ id }) => id === "advertising-mutation-routine")
        ?.status,
    ).toBe("catalog-mismatch");
    expect(
      bodyAssessment
        .filter(({ id }) => id.startsWith("trigger-advertising_"))
        .every(({ status }) => status === "catalog-mismatch"),
    ).toBe(true);

    const wrongSchema = structuredClone(source);
    const wrongRoutine = wrongSchema.sections.routines.find(
      ({ name }) => name === "advertising_reject_evidence_mutation",
    );
    if (!wrongRoutine) throw new Error("Expected advertising routine fixture");
    wrongRoutine.schema = "lookalike";
    for (const trigger of wrongSchema.sections.triggers) {
      if (trigger.function_oid === wrongRoutine.routine_oid) {
        trigger.routine.schema = "lookalike";
        trigger.routine_schema = "lookalike";
      }
    }
    const schemaAssessment = assessUnsupportedSemanticsV2(
      spec,
      wrongSchema,
      files,
    );
    expect(
      schemaAssessment.find(({ id }) => id === "advertising-mutation-routine")
        ?.status,
    ).toBe("catalog-mismatch");

    const changedTrigger = structuredClone(source);
    const reviewTrigger = changedTrigger.sections.triggers.find(
      ({ name }) => name === "advertising_reviews_snapshot_immutable",
    );
    if (!reviewTrigger) throw new Error("Expected review trigger fixture");
    reviewTrigger.enabled = "D";
    const disabledAssessment = assessUnsupportedSemanticsV2(
      spec,
      changedTrigger,
      files,
    );
    expect(
      disabledAssessment.find(
        ({ id }) => id === "trigger-advertising_reviews_snapshot_immutable",
      )?.status,
    ).toBe("catalog-mismatch");

    const changedColumns = structuredClone(source);
    const operationTrigger = changedColumns.sections.triggers.find(
      ({ name }) => name === "advertising_operations_snapshot_immutable",
    );
    if (!operationTrigger)
      throw new Error("Expected operations trigger fixture");
    operationTrigger.update_of_columns = ["request_key", "snapshot"];
    const columnAssessment = assessUnsupportedSemanticsV2(
      spec,
      changedColumns,
      files,
    );
    expect(
      columnAssessment.find(
        ({ id }) => id === "trigger-advertising_operations_snapshot_immutable",
      )?.status,
    ).toBe("catalog-mismatch");

    const changedDependency = structuredClone(source);
    const membership = changedDependency.sections.extensionMembership[0];
    if (!membership) throw new Error("Expected extension member fixture");
    membership.object_class = "pg_class";
    const membershipAssessment = assessUnsupportedSemanticsV2(
      spec,
      changedDependency,
      files,
    );
    const pgcryptoAssessment = membershipAssessment.find(
      ({ id }) => id === "pgcrypto-extension",
    );
    expect(pgcryptoAssessment?.status).toBe("missing-evidence");
    const observedMembership = (
      pgcryptoAssessment?.observed as
        | { extensionMembership: Array<Record<string, unknown>> }
        | undefined
    )?.extensionMembership;
    expect(observedMembership?.[0]?.object_class).toBe("pg_class");
  });

  it("requires the exact ordered ledger regenerated from hash-pinned canonical SQL", async () => {
    const files = await canonicalEvidence();
    const spec = buildUnsupportedSemanticsSpec(files);
    const inventory = completeUnsupportedFixture(spec);
    expect(() =>
      assessUnsupportedSemanticsV2(spec, inventory, files),
    ).not.toThrow();

    expect(() =>
      assessUnsupportedSemanticsV2(spec.slice(1), inventory, files),
    ).toThrow(/missing, reordered, duplicated, or differs/);
    const first = spec[0];
    if (!first) throw new Error("Expected first canonical ledger row");
    expect(() =>
      assessUnsupportedSemanticsV2([...spec, first], inventory, files),
    ).toThrow(/missing, reordered, duplicated, or differs/);

    for (const [field, value] of [
      ["statement", "SELECT 1;"],
      ["migrationSha256", "0".repeat(64)],
      ["object", "public.unrelated()"],
      ["catalogRequirement", "weakened catalog descriptor"],
      ["behavioralProof", "proof omitted"],
      ["preservationRule", "weakened preservation descriptor"],
    ] as const) {
      const mutated = structuredClone(spec);
      const first = mutated[0] as unknown as Record<string, unknown>;
      first[field] = value;
      expect(() =>
        assessUnsupportedSemanticsV2(mutated, inventory, files),
      ).toThrow(/missing, reordered, duplicated, or differs/);
    }

    const changedFiles = { ...files };
    changedFiles["0008_advertising.sql"] = {
      ...changedFiles["0008_advertising.sql"],
      contents: `${changedFiles["0008_advertising.sql"].contents}\n-- changed`,
    };
    expect(() =>
      assessUnsupportedSemanticsV2(spec, inventory, changedFiles),
    ).toThrow(/Canonical SQL hash mismatch/);
  });
});
