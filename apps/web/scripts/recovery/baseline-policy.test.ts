import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  A2_HARNESS_COMMIT,
  assessBaselinePolicy,
  B1_REPORTER_COMMIT,
  BASELINE_POLICY_DESCRIPTOR,
  type BaselinePolicyEvidenceContext,
  baselinePolicySha256,
  buildPolicyEvidenceContext,
  type CanonicalPolicyFile,
  PRESERVED_B1_REPORT_SHA256,
  validateBaselinePolicyDescriptor,
  validateProspectivePolicyContext,
} from "./baseline-policy";
import {
  CANONICAL_MIGRATIONS,
  INHERITED_METADATA_SHA256,
  sha256,
} from "./manifest";
import {
  compareSnapshotToCatalog,
  type SnapshotParityResult,
} from "./snapshot-parity";
import {
  assessUnsupportedSemantics,
  buildUnsupportedPolicyRequirements,
  buildUnsupportedSemanticsSpec,
  type CanonicalFileEvidence,
} from "./unsupported-semantics";

const requiredSql = [
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0005_planning.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
];

async function canonicalEvidence() {
  const root = resolve(import.meta.dirname, "../../drizzle");
  const evidence: Record<string, CanonicalFileEvidence> = {};
  const files: CanonicalPolicyFile[] = [];
  for (const file of requiredSql) {
    const contents = await readFile(resolve(root, file), "utf8");
    const digest = sha256(contents);
    evidence[file] = { contents, sha256: digest };
    files.push({ file, contents, sha256: digest });
  }
  const spec = buildUnsupportedSemanticsSpec(evidence);
  return {
    files,
    requirements: buildUnsupportedPolicyRequirements(evidence),
    assessments: assessUnsupportedSemantics(spec, {
      constraints: [],
      extensions: [],
      triggers: [],
    }),
  };
}

function candidateInputs() {
  const table = (name: string, columns: Record<string, unknown>) => ({
    name,
    schema: "public",
    columns,
    indexes: {},
    foreignKeys: {},
    compositePrimaryKeys: {},
    uniqueConstraints: {},
    policies: {},
    checkConstraints: {},
    isRLSEnabled: false,
  });
  const snapshot = {
    id: "prospective-fixture",
    prevId: "",
    version: "7",
    dialect: "postgresql",
    tables: {
      "public.users": table("users", {
        email: {
          name: "email",
          type: "varchar(254)",
          primaryKey: false,
          notNull: true,
        },
      }),
      "public.identity_member_preferences": table(
        "identity_member_preferences",
        {
          ready_to_review: {
            name: "ready_to_review",
            type: "boolean",
            primaryKey: false,
            notNull: true,
            default: true,
          },
        },
      ),
      "public.identity_invitations": table("identity_invitations", {
        attempt_sequence: {
          name: "attempt_sequence",
          type: "integer",
          primaryKey: false,
          notNull: true,
          default: 0,
        },
      }),
    },
    enums: {},
    schemas: {},
    sequences: {},
    roles: {},
    policies: {},
    views: {},
    _meta: { columns: {}, schemas: {}, tables: {} },
  } as unknown as Record<string, unknown>;
  const catalog = {
    schemas: [{ name: "public", owner: "pg_database_owner" }],
    drizzleInfrastructure: [],
    tablesAndColumns: [
      {
        schema: "public",
        name: "users",
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: 1,
        column_name: "email",
        type: "character varying(254)",
        not_null: true,
        default_expr: null,
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
      {
        schema: "public",
        name: "identity_member_preferences",
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: 1,
        column_name: "ready_to_review",
        type: "boolean",
        not_null: true,
        default_expr: "true",
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
      {
        schema: "public",
        name: "identity_invitations",
        kind: "r",
        persistence: "p",
        row_security: false,
        force_row_security: false,
        ordinal: 1,
        column_name: "attempt_sequence",
        type: "integer",
        not_null: true,
        default_expr: "0",
        identity_kind: "",
        generated_kind: "",
        collation: null,
      },
    ],
    enums: [],
    userTypes: [],
    constraints: [],
    indexes: [],
    sequences: [],
    views: [],
    policies: [],
    triggers: [],
    extensions: [],
  } as unknown as Record<string, unknown>;
  return { snapshot, catalog };
}

function parity(
  snapshot: Record<string, unknown>,
  catalog: Record<string, unknown>,
  prefix: number,
): SnapshotParityResult {
  return compareSnapshotToCatalog({ snapshot, catalog, prefix });
}

async function evidenceFor(
  snapshot: Record<string, unknown>,
  catalog: Record<string, unknown>,
  prefix: number,
  files?: CanonicalPolicyFile[],
  verified = true,
): Promise<BaselinePolicyEvidenceContext> {
  const evidence = await canonicalEvidence();
  return buildPolicyEvidenceContext({
    comparisonSourceCommit: "1".repeat(40),
    prefix,
    snapshot,
    catalog,
    snapshotArtifactSha256: "2".repeat(64),
    snapshotArtifactVerified: verified,
    catalogArtifactSha256: "3".repeat(64),
    catalogArtifactVerified: verified,
    canonicalPrefixHashes: CANONICAL_MIGRATIONS.map(
      ([file, digest], index) => ({
        prefix: index,
        file,
        sha256: digest,
      }),
    ),
    inheritedMetadataHashes: Object.entries(INHERITED_METADATA_SHA256).map(
      ([path, digest]) => ({ path, sha256: digest }),
    ),
    canonicalFiles: files ?? evidence.files,
    unsupportedRequirements: evidence.requirements,
    unsupportedAssessments: evidence.assessments,
    lineage: { kind: "prospective-candidate" },
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
  }
  return value;
}

describe("prospective baseline policy identity and limits", () => {
  it("binds policy identity to ratification, all canonical prefixes, and preserved history without authority", () => {
    expect(BASELINE_POLICY_DESCRIPTOR.strategy).toBe("final-prospective");
    expect(BASELINE_POLICY_DESCRIPTOR.baselineKind).toBe("generation-only");
    expect(BASELINE_POLICY_DESCRIPTOR.canonicalPrefixHashes).toHaveLength(13);
    expect(BASELINE_POLICY_DESCRIPTOR.canonicalPrefixHashes[12]).toMatchObject({
      prefix: 12,
      file: "0012_billing_resource_allocation_workspace_id_unique.sql",
    });
    expect(BASELINE_POLICY_DESCRIPTOR.inheritedMetadataHashes).toHaveLength(4);
    expect(BASELINE_POLICY_DESCRIPTOR.sourcePins.b1ReporterCommit).toBe(
      B1_REPORTER_COMMIT,
    );
    expect(BASELINE_POLICY_DESCRIPTOR.sourcePins.a2HarnessCommit).toBe(
      A2_HARNESS_COMMIT,
    );
    expect(BASELINE_POLICY_DESCRIPTOR.sourcePins.preservedB1ReportSha256).toBe(
      PRESERVED_B1_REPORT_SHA256,
    );
    expect(BASELINE_POLICY_DESCRIPTOR.authority).toEqual({
      admission: "NOT_ESTABLISHED",
      generationAuthorized: false,
      nativeAuthorized: false,
      ledgerAdoptionAuthorized: false,
      canonicalLedgerMutationAuthorized: false,
      historicExecutionClaimsAuthorized: false,
    });
    expect(baselinePolicySha256()).toMatch(/^[a-f0-9]{64}$/);
    expect(validateBaselinePolicyDescriptor(BASELINE_POLICY_DESCRIPTOR)).toBe(
      BASELINE_POLICY_DESCRIPTOR,
    );

    const extraField = JSON.parse(
      JSON.stringify(BASELINE_POLICY_DESCRIPTOR),
    ) as Record<string, unknown>;
    extraField.historicExecution = true;
    expect(() => validateBaselinePolicyDescriptor(extraField)).toThrow(
      /identity or authority/,
    );
    const canExecute = JSON.parse(
      JSON.stringify(BASELINE_POLICY_DESCRIPTOR),
    ) as { authority: Record<string, unknown> };
    canExecute.authority.generationAuthorized = true;
    expect(() => validateBaselinePolicyDescriptor(canExecute)).toThrow(
      /identity or authority/,
    );
    const context = {
      evidenceKind: "prospective-comparison",
      lineage: "prospective-candidate",
      policySha256: baselinePolicySha256(),
    };
    expect(() => validateProspectivePolicyContext(context)).not.toThrow();
    expect(() =>
      validateProspectivePolicyContext({
        ...context,
        lineage: "historical-execution",
      }),
    ).toThrow(/rejected/);
    expect(() =>
      validateProspectivePolicyContext({
        ...context,
        appliedLedgerMutation: true,
      }),
    ).toThrow(/unknown or missing/);
  });

  it("assesses only hash-bound varchar alias while retaining the raw difference and preventing admission", async () => {
    const { snapshot, catalog } = candidateInputs();
    deepFreeze(snapshot);
    deepFreeze(catalog);
    const raw = parity(snapshot, catalog, 1);
    deepFreeze(raw);
    const before = JSON.stringify({ snapshot, catalog, raw });
    const evidence = await evidenceFor(snapshot, catalog, 1);
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence,
      snapshot,
      catalog,
      parity: raw,
    });

    expect(assessment.evidenceValidity).toBe("VALID");
    expect(assessment.rawDiagnostic.verdict).toBe("FAIL");
    expect(assessment.differences[0]).toMatchObject({
      ruleId: "varchar-keyword-alias-v1",
      status: "ASSESSED_EQUIVALENT",
      raw: {
        expected: "varchar(254)",
        observed: "character varying(254)",
      },
    });
    expect(assessment.rawDiagnostic.differences).toEqual(raw.differences);
    expect(assessment.admission).toBe("NOT_ESTABLISHED");
    expect(assessment.generationAuthorized).toBe(false);
    expect(assessment.nativeAuthorized).toBe(false);
    expect(assessment.ledgerAdoptionAuthorized).toBe(false);
    expect(JSON.stringify({ snapshot, catalog, raw })).toBe(before);
  });

  it("assesses only exact built-in boolean and integer literals and leaves cast forms unproved", async () => {
    const { snapshot, catalog } = candidateInputs();
    const differences = parity(snapshot, catalog, 2).differences;
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: parity(snapshot, catalog, 2),
    });
    expect(
      assessment.differences.map(({ ruleId, status }) => [ruleId, status]),
    ).toEqual([
      ["varchar-keyword-alias-v1", "ASSESSED_EQUIVALENT"],
      ["boolean-default-literal-v1", "ASSESSED_EQUIVALENT"],
      ["integer-default-literal-v1", "ASSESSED_EQUIVALENT"],
    ]);
    expect(assessment.rawDiagnostic.differences).toEqual(differences);
    expect(assessment.admission).toBe("NOT_ESTABLISHED");

    const castCatalog = structuredClone(catalog);
    const rows = castCatalog.tablesAndColumns as Array<Record<string, unknown>>;
    const booleanRow = rows[1];
    if (!booleanRow) throw new Error("Expected default policy fixture rows");
    booleanRow.default_expr = "'true'::boolean";
    const castAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, castCatalog, 2),
      snapshot,
      catalog: castCatalog,
      parity: parity(snapshot, castCatalog, 2),
    });
    const castResult = castAssessment.differences.find(
      ({ ruleId }) => ruleId === "boolean-default-literal-v1",
    );
    expect(castResult?.status).toBe("UNPROVED");
    expect(castResult?.raw.observed).toBe("'true'::boolean");

    const wrongSnapshot = structuredClone(snapshot);
    const preference = (
      wrongSnapshot.tables as Record<string, Record<string, unknown>>
    )["public.identity_member_preferences"]?.columns as Record<
      string,
      Record<string, unknown>
    >;
    const preferenceColumn = preference.ready_to_review;
    if (!preferenceColumn)
      throw new Error("Expected boolean snapshot fixture column");
    preferenceColumn.default = false;
    const wrongSnapshotParity = parity(wrongSnapshot, catalog, 2);
    const wrongSnapshotAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(wrongSnapshot, catalog, 2),
      snapshot: wrongSnapshot,
      catalog,
      parity: wrongSnapshotParity,
    });
    expect(wrongSnapshotAssessment.evidenceValidity).toBe("VALID");
    expect(
      wrongSnapshotAssessment.differences.find(
        ({ ruleId }) => ruleId === "boolean-default-literal-v1",
      )?.status,
    ).toBe("UNPROVED");

    const wrongCatalog = structuredClone(catalog);
    const wrongCatalogRows = wrongCatalog.tablesAndColumns as Array<
      Record<string, unknown>
    >;
    const wrongBooleanRow = wrongCatalogRows[1];
    if (!wrongBooleanRow)
      throw new Error("Expected boolean catalog fixture row");
    wrongBooleanRow.default_expr = "false";
    const wrongCatalogAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, wrongCatalog, 2),
      snapshot,
      catalog: wrongCatalog,
      parity: parity(snapshot, wrongCatalog, 2),
    });
    expect(wrongCatalogAssessment.evidenceValidity).toBe("VALID");
    expect(
      wrongCatalogAssessment.differences.find(
        ({ ruleId }) => ruleId === "boolean-default-literal-v1",
      )?.status,
    ).toBe("UNPROVED");
  });

  it("rejects stale or forged parity results instead of assessing their supplied differences", async () => {
    const { snapshot, catalog } = candidateInputs();
    const computed = parity(snapshot, catalog, 2);
    const removedDifference = {
      ...computed,
      differences: computed.differences.slice(1),
    };
    const stale = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: removedDifference,
    });
    expect(stale.evidenceValidity).toBe("INVALID");
    expect(
      stale.differences.every(({ status }) => status !== "ASSESSED_EQUIVALENT"),
    ).toBe(true);

    const extraColumnSnapshot = structuredClone(snapshot);
    const users = (
      extraColumnSnapshot.tables as Record<string, Record<string, unknown>>
    )["public.users"];
    const usersColumns = users?.columns as Record<string, unknown> | undefined;
    if (!usersColumns) throw new Error("Expected users snapshot columns");
    usersColumns.created_at = {
      name: "created_at",
      type: "timestamp without time zone",
      primaryKey: false,
      notNull: true,
    };
    const structuralResult = parity(extraColumnSnapshot, catalog, 2);
    expect(
      structuralResult.differences.some(
        ({ path }) => path === "tables.public.users.columnOrder",
      ),
    ).toBe(true);
    const omittedStructural = {
      ...structuralResult,
      differences: structuralResult.differences.filter(
        ({ path }) => path !== "tables.public.users.columnOrder",
      ),
    };
    const omittedStructuralAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(extraColumnSnapshot, catalog, 2),
      snapshot: extraColumnSnapshot,
      catalog,
      parity: omittedStructural,
    });
    expect(omittedStructuralAssessment.evidenceValidity).toBe("INVALID");
    expect(
      omittedStructuralAssessment.differences.every(
        ({ status }) => status !== "ASSESSED_EQUIVALENT",
      ),
    ).toBe(true);

    const alteredCatalog = structuredClone(catalog);
    const alteredRows = alteredCatalog.tablesAndColumns as Array<
      Record<string, unknown>
    >;
    const emailRow = alteredRows[0];
    if (!emailRow) throw new Error("Expected catalog email fixture row");
    emailRow.type = "text";
    const altered = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, alteredCatalog, 2),
      snapshot,
      catalog: alteredCatalog,
      parity: computed,
    });
    expect(altered.evidenceValidity).toBe("INVALID");
    expect(
      altered.differences.every(
        ({ status }) => status !== "ASSESSED_EQUIVALENT",
      ),
    ).toBe(true);

    const malformedCatalog = { tablesAndColumns: [] };
    const malformed = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, malformedCatalog, 2),
      snapshot,
      catalog: malformedCatalog,
      parity: computed,
    });
    expect(malformed.evidenceValidity).toBe("INVALID");
    expect(
      malformed.differences.every(
        ({ status }) => status !== "ASSESSED_EQUIVALENT",
      ),
    ).toBe(true);

    const malformedSnapshot = { version: "7", dialect: "postgresql" };
    const malformedSnapshotAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(malformedSnapshot, catalog, 2),
      snapshot: malformedSnapshot,
      catalog,
      parity: computed,
    });
    expect(malformedSnapshotAssessment.evidenceValidity).toBe("INVALID");
    expect(
      malformedSnapshotAssessment.differences.every(
        ({ status }) => status !== "ASSESSED_EQUIVALENT",
      ),
    ).toBe(true);
  });

  it("keeps FK schema, default opclass, string defaults, and physical order unproved or structural", async () => {
    const { snapshot, catalog } = candidateInputs();
    const differences: SnapshotParityResult["differences"] = [
      {
        path: "public.identity_workspaces.foreignKeys.identity_workspaces_owner_membership_fk.schemaTo",
        expected: undefined,
        observed: "public",
        kind: "extra",
      },
    ];
    const raw = parity(snapshot, catalog, 2);
    const forged = {
      ...raw,
      differences: [...raw.differences, ...differences],
      verdict: "FAIL" as const,
    };
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: forged,
    });
    expect(assessment.evidenceValidity).toBe("INVALID");
    expect(assessment.differences.at(-1)?.status).toBe("UNPROVED");
    expect(assessment.rawDiagnostic.verdict).toBe("FAIL");
    expect(assessment.rawDiagnostic.differences.at(-1)).toEqual(differences[0]);
    expect(assessment.admission).toBe("NOT_ESTABLISHED");
    expect(assessment.coverage.status).toBe("INCOMPLETE");
  });

  it("returns invalid evidence without equivalence when hashes or context are missing, changed, or unknown", async () => {
    const { snapshot, catalog } = candidateInputs();
    const raw = parity(snapshot, catalog, 1);
    const unverified = await evidenceFor(
      snapshot,
      catalog,
      1,
      undefined,
      false,
    );
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: unverified,
      snapshot,
      catalog,
      parity: raw,
    });
    expect(assessment.evidenceValidity).toBe("INVALID");
    expect(assessment.differences[0]?.status).toBe("UNPROVED");
    expect(assessment.admission).toBe("NOT_ESTABLISHED");

    const missingCanonical = await evidenceFor(snapshot, catalog, 1);
    const withoutVarcharDeclaration = {
      ...missingCanonical,
      canonicalFiles: missingCanonical.canonicalFiles.filter(
        ({ file }) => file !== "0001_sudden_salo.sql",
      ),
    };
    const missingAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: withoutVarcharDeclaration,
      snapshot,
      catalog,
      parity: raw,
    });
    expect(missingAssessment.evidenceValidity).toBe("INVALID");
    expect(missingAssessment.differences[0]?.status).toBe("UNPROVED");

    const unknownContext = {
      ...missingCanonical,
      appliedLedgerMutation: true,
    } as BaselinePolicyEvidenceContext;
    const unknownAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: unknownContext,
      snapshot,
      catalog,
      parity: raw,
    });
    expect(unknownAssessment.evidenceValidity).toBe("INVALID");
    expect(unknownAssessment.differences[0]?.status).toBe("UNPROVED");

    const reordered = {
      ...missingCanonical,
      canonicalPrefixHashes: [
        ...missingCanonical.canonicalPrefixHashes,
      ].reverse(),
    };
    const reorderedAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: reordered,
      snapshot,
      catalog,
      parity: raw,
    });
    expect(reorderedAssessment.evidenceValidity).toBe("INVALID");
    expect(reorderedAssessment.differences[0]?.status).toBe("UNPROVED");

    const wrongVersionSnapshot = structuredClone(snapshot);
    wrongVersionSnapshot.version = "6";
    const wrongVersion = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(wrongVersionSnapshot, catalog, 1),
      snapshot: wrongVersionSnapshot,
      catalog,
      parity: raw,
    });
    expect(wrongVersion.evidenceValidity).toBe("INVALID");
    expect(wrongVersion.differences[0]?.status).toBe("UNPROVED");

    const inconsistentVerdict = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 1),
      snapshot,
      catalog,
      parity: { ...raw, verdict: "PASS" },
    });
    expect(inconsistentVerdict.evidenceValidity).toBe("INVALID");
    expect(inconsistentVerdict.differences[0]?.status).toBe("UNPROVED");
  });

  it("keeps an exact comparator result separate from admission and retains SQL-only proof gaps", async () => {
    const { snapshot, catalog } = candidateInputs();
    const exactCatalog = structuredClone(catalog);
    const exactRows = exactCatalog.tablesAndColumns as Array<
      Record<string, unknown>
    >;
    const userRow = exactRows[0];
    const booleanRow = exactRows[1];
    const integerRow = exactRows[2];
    const preferenceColumn = (
      snapshot.tables as Record<string, Record<string, unknown>>
    )["public.identity_member_preferences"]?.columns as Record<
      string,
      Record<string, unknown>
    >;
    const invitationColumn = (
      snapshot.tables as Record<string, Record<string, unknown>>
    )["public.identity_invitations"]?.columns as Record<
      string,
      Record<string, unknown>
    >;
    if (
      !userRow ||
      !booleanRow ||
      !integerRow ||
      !preferenceColumn ||
      !invitationColumn
    )
      throw new Error("Expected policy fixture rows");
    userRow.type = "varchar(254)";
    booleanRow.default_expr = null;
    integerRow.default_expr = null;
    delete preferenceColumn.ready_to_review?.default;
    delete invitationColumn.attempt_sequence?.default;
    const raw = parity(snapshot, exactCatalog, 2);
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, exactCatalog, 2),
      snapshot,
      catalog: exactCatalog,
      parity: raw,
    });
    expect(assessment.evidenceValidity).toBe("VALID");
    expect(assessment.rawDiagnostic.differences).toHaveLength(0);
    expect(assessment.rawDiagnostic.verdict).toBe(raw.verdict);
    expect(assessment.coverage.status).toBe("INCOMPLETE");
    expect(assessment.coverage.unsupportedProofs).toHaveLength(11);
    expect(
      assessment.coverage.unsupportedProofs.every(
        ({ policyStatus }) => policyStatus === "UNPROVED",
      ),
    ).toBe(true);
    expect(assessment.admission).toBe("NOT_ESTABLISHED");
    expect(assessment.generationAuthorized).toBe(false);
    expect(assessment.ledgerAdoptionAuthorized).toBe(false);
  });
});
