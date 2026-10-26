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
import type { SnapshotParityResult } from "./snapshot-parity";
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
    requirements: buildUnsupportedPolicyRequirements(spec),
    assessments: assessUnsupportedSemantics(spec, {
      constraints: [],
      extensions: [],
      triggers: [],
    }),
  };
}

function candidateInputs() {
  const snapshot = {
    version: "7",
    dialect: "postgresql",
    tables: {
      "public.users": {
        columns: {
          email: {
            name: "email",
            type: "varchar(254)",
            primaryKey: false,
            notNull: true,
          },
        },
      },
      "public.identity_member_preferences": {
        columns: {
          ready_to_review: {
            name: "ready_to_review",
            type: "boolean",
            primaryKey: false,
            notNull: true,
            default: true,
          },
        },
      },
      "public.identity_invitations": {
        columns: {
          attempt_sequence: {
            name: "attempt_sequence",
            type: "integer",
            primaryKey: false,
            notNull: true,
            default: 0,
          },
        },
      },
    },
  } as unknown as Record<string, unknown>;
  const catalog = {
    tablesAndColumns: [
      {
        schema: "public",
        name: "users",
        column_name: "email",
        type: "character varying(254)",
        default_expr: null,
      },
      {
        schema: "public",
        name: "identity_member_preferences",
        column_name: "ready_to_review",
        type: "boolean",
        default_expr: "true",
      },
      {
        schema: "public",
        name: "identity_invitations",
        column_name: "attempt_sequence",
        type: "integer",
        default_expr: "0",
      },
    ],
  } as unknown as Record<string, unknown>;
  return { snapshot, catalog };
}

function parity(
  prefix: number,
  differences: SnapshotParityResult["differences"],
  verdict: SnapshotParityResult["verdict"] = differences.length
    ? "FAIL"
    : "PASS",
): SnapshotParityResult {
  return {
    prefix,
    verdict,
    matches: [],
    differences,
    coverageGaps: [],
    observedNotNullConstraints: [],
    observedTriggers: [],
  };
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
    const raw = parity(1, [
      {
        path: "tables.public.users.columns.email.type",
        expected: "varchar(254)",
        observed: "character varying(254)",
        kind: "different",
      },
    ]);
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
    const differences: SnapshotParityResult["differences"] = [
      {
        path: "tables.public.identity_member_preferences.columns.ready_to_review.default",
        expected: true,
        observed: "true",
        kind: "different",
      },
      {
        path: "tables.public.identity_invitations.columns.attempt_sequence.default",
        expected: 0,
        observed: "0",
        kind: "different",
      },
    ];
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: parity(2, differences),
    });
    expect(
      assessment.differences.map(({ ruleId, status }) => [ruleId, status]),
    ).toEqual([
      ["boolean-default-literal-v1", "ASSESSED_EQUIVALENT"],
      ["integer-default-literal-v1", "ASSESSED_EQUIVALENT"],
    ]);
    expect(assessment.rawDiagnostic.differences).toEqual(differences);
    expect(assessment.admission).toBe("NOT_ESTABLISHED");

    const castCatalog = structuredClone(catalog);
    const rows = castCatalog.tablesAndColumns as Array<Record<string, unknown>>;
    const booleanRow = rows[1];
    const booleanDifference = differences[0];
    if (!booleanRow || !booleanDifference)
      throw new Error("Expected default policy fixture rows");
    booleanRow.default_expr = "'true'::boolean";
    const castDifference = {
      ...booleanDifference,
      observed: "'true'::boolean",
    };
    const castAssessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, castCatalog, 2),
      snapshot,
      catalog: castCatalog,
      parity: parity(2, [castDifference]),
    });
    expect(castAssessment.differences[0]?.status).toBe("UNPROVED");
    expect(castAssessment.rawDiagnostic.differences[0]?.observed).toBe(
      "'true'::boolean",
    );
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
      {
        path: "public.identity_memberships.indexes.identity_memberships_user_joined_idx.columns[0].opclass",
        expected: undefined,
        observed: "uuid_ops",
        kind: "extra",
      },
      {
        path: "tables.public.identity_invitation_attempts.columns.status.default",
        expected: "'queued'",
        observed: "'queued'::character varying",
        kind: "different",
      },
      {
        path: "tables.public.users.columnOrder",
        expected: ["id", "email", "clerk_user_id"],
        observed: ["id", "email", "created_at"],
        kind: "different",
      },
      {
        path: "public.identity_memberships.indexes.identity_memberships_user_joined_idx.columns[0].opclass",
        expected: "timestamptz_ops",
        observed: "uuid_ops",
        kind: "different",
      },
    ];
    const raw = parity(2, differences);
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: raw,
    });
    expect(assessment.differences.map(({ status }) => status)).toEqual([
      "UNPROVED",
      "UNPROVED",
      "UNPROVED",
      "STRUCTURAL_DIFFERENCE",
      "STRUCTURAL_DIFFERENCE",
    ]);
    expect(assessment.rawDiagnostic.verdict).toBe("FAIL");
    expect(assessment.rawDiagnostic.differences).toEqual(differences);
    expect(assessment.differences[3]?.ruleId).toBe("physical-column-order-v1");
    expect(assessment.differences[4]?.ruleId).toBe("exact-v1");
    expect(assessment.admission).toBe("NOT_ESTABLISHED");
    expect(assessment.coverage.status).toBe("INCOMPLETE");
  });

  it("returns invalid evidence without equivalence when hashes or context are missing, changed, or unknown", async () => {
    const { snapshot, catalog } = candidateInputs();
    const raw = parity(1, [
      {
        path: "tables.public.users.columns.email.type",
        expected: "varchar(254)",
        observed: "character varying(254)",
        kind: "different",
      },
    ]);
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
      parity: parity(1, raw.differences, "PASS"),
    });
    expect(inconsistentVerdict.evidenceValidity).toBe("INVALID");
    expect(inconsistentVerdict.differences[0]?.status).toBe("UNPROVED");
  });

  it("keeps a synthetic exact PASS separate from admission and retains SQL-only proof gaps", async () => {
    const { snapshot, catalog } = candidateInputs();
    const assessment = assessBaselinePolicy({
      descriptor: BASELINE_POLICY_DESCRIPTOR,
      evidence: await evidenceFor(snapshot, catalog, 2),
      snapshot,
      catalog,
      parity: parity(2, [], "PASS"),
    });
    expect(assessment.evidenceValidity).toBe("VALID");
    expect(assessment.rawDiagnostic.verdict).toBe("PASS");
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
