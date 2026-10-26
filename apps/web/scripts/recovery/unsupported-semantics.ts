import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";
import type { DiagnosticRow } from "./snapshot-parity";

export type CanonicalFileEvidence = {
  contents: string;
  sha256: string;
};

export type UnsupportedSpec = {
  id: string;
  migration: string;
  introductionPrefix: number;
  migrationSha256: string;
  object: string;
  property: string;
  statement: string;
  catalogRequirement: string;
  behavioralProof: string;
  preservationRule: string;
};

export type UnsupportedPolicyRequirement = {
  id: string;
  classification: "sql-only-preservation";
  admissionEffect: "does-not-waive-supported-structure";
  migration: string;
  introductionPrefix: number;
  migrationSha256: string;
  object: string;
  statementSha256: string;
  requiredCatalogEvidence: string;
  requiredBehavioralProof: string;
  preservationRule: string;
  policyStatus: "UNPROVED_UNTIL_CATALOG_AND_BEHAVIORAL_PROOF";
};

type StatementSource = {
  id: string;
  migration: string;
  marker: string;
  terminator: "$$;" | ";";
  object: string;
  property: string;
  catalogRequirement: string;
  behavioralProof: string;
  preservationRule: string;
};

const SOURCES: StatementSource[] = [
  {
    id: "identity-owner-membership-deferred",
    migration: "0002_identity_foundation.sql",
    marker:
      'ALTER TABLE "identity_workspaces" ADD CONSTRAINT "identity_workspaces_owner_membership_fk"',
    terminator: ";",
    object:
      "public.identity_workspaces.identity_workspaces_owner_membership_fk",
    property:
      "DEFERRABLE INITIALLY DEFERRED is not represented by Kit v7 metadata; the FK structure remains parity-required.",
    catalogRequirement:
      "Exactly one validated FK on (id, owner_user_id) targeting public.identity_memberships(workspace_id, user_id), NO ACTION, deferrable and initially deferred.",
    behavioralProof:
      "In one transaction insert a workspace before its owner membership, add the membership, then commit; separately require an unresolved owner membership to fail at commit.",
    preservationRule:
      "Any generated DDL that recreates this FK must restore the exact deferred flags in reviewed canonical SQL.",
  },
  {
    id: "planning-canonical-jsonb",
    migration: "0005_planning.sql",
    marker: "CREATE FUNCTION planning_canonical_jsonb(value jsonb)",
    terminator: "$$;",
    object: "public.planning_canonical_jsonb(jsonb)",
    property:
      "Exact SQL body, argument/return type, language sql, IMMUTABLE and PARALLEL SAFE are SQL-only semantics.",
    catalogRequirement:
      "Exact qualified routine identity, body, return/argument types, language, volatility, parallel mode, security/configuration and owner.",
    behavioralProof:
      "Compare canonical JSON output for nested object key ordering, arrays, scalars, null and empty values; prove stable repeated output.",
    preservationRule:
      "Preserve the routine definition and all declared execution properties in canonical SQL; never infer them from dependent CHECK expressions.",
  },
  {
    id: "publishing-credential-deferred",
    migration: "0007_publishing.sql",
    marker:
      "ALTER TABLE publishing_accounts ADD CONSTRAINT publishing_accounts_credential_fk",
    terminator: ";",
    object: "public.publishing_accounts.publishing_accounts_credential_fk",
    property:
      "DEFERRABLE INITIALLY DEFERRED and tenant-composite target/action behavior are not fully represented by Kit v7 metadata.",
    catalogRequirement:
      "Exactly one validated FK on (workspace_id, credential_id) targeting public.publishing_credential_vault(workspace_id, id), NO ACTION, deferrable and initially deferred.",
    behavioralProof:
      "Prove temporarily unresolved same-transaction credential references can be repaired before commit, unresolved references fail at commit, and cross-tenant targets fail.",
    preservationRule:
      "Any generated DDL that recreates this FK must retain tenant-composite target and deferred flags in reviewed canonical SQL.",
  },
  {
    id: "advertising-mutation-routine",
    migration: "0008_advertising.sql",
    marker: "CREATE FUNCTION advertising_reject_evidence_mutation()",
    terminator: "$$;",
    object: "public.advertising_reject_evidence_mutation()",
    property:
      "Exact PL/pgSQL body and routine execution properties are SQL-only semantics.",
    catalogRequirement:
      "Exact qualified routine identity/body, return type, language, volatility, parallel/security/configuration and owner.",
    behavioralProof:
      "For each attached table, attempt the prohibited row mutation and assert rejection while allowed non-evidence operations remain unaffected.",
    preservationRule:
      "Preserve the exact routine body and execution properties; trigger references alone are not proof of routine behavior.",
  },
  ...[
    [
      "advertising_audit_events_immutable",
      "advertising_audit_events",
      "BEFORE UPDATE OR DELETE",
    ],
    [
      "advertising_reviews_snapshot_immutable",
      "advertising_reviews",
      "BEFORE UPDATE OF canonical_snapshot, snapshot_hash, dependency_versions, campaign_revision",
    ],
    [
      "advertising_operations_snapshot_immutable",
      "advertising_operations",
      "BEFORE UPDATE OF snapshot, snapshot_hash, request_key, request_hash, review_id",
    ],
    [
      "advertising_operation_steps_request_immutable",
      "advertising_operation_steps",
      "BEFORE UPDATE OF request, request_hash, stable_provider_key, ordinal, kind",
    ],
  ].map(([trigger, table, events]) => ({
    id: `trigger-${trigger}`,
    migration: "0008_advertising.sql",
    marker: `CREATE TRIGGER ${trigger}`,
    terminator: ";" as const,
    object: `public.${table}.${trigger}`,
    property: `Exact trigger event/column set, timing, enabled mode, row-level mode, and function target (${events}).`,
    catalogRequirement: `Exactly one enabled, noninternal row trigger on public.${table} with ${events} invoking public.advertising_reject_evidence_mutation().`,
    behavioralProof: `Exercise the ${events} event on ${table} and prove rejection through the canonical trigger/function while unrelated columns remain mutable where applicable.`,
    preservationRule:
      "Preserve trigger event scope, timing, enabled mode, row mode and function target in canonical SQL.",
  })),
  {
    id: "pgcrypto-extension",
    migration: "0009_performance.sql",
    marker: "CREATE EXTENSION IF NOT EXISTS pgcrypto",
    terminator: ";",
    object: "extension pgcrypto",
    property:
      "Extension identity, version 1.4, public schema and extension-owned object membership are not represented in snapshots.",
    catalogRequirement:
      "pgcrypto version 1.4 in public; independently enumerate exact pg_depend extension membership. Distinguish built-in plpgsql 1.0 in pg_catalog.",
    behavioralProof:
      "Verify the extension and its owned objects are present at the intended version/schema and that required functions resolve to the extension-owned objects.",
    preservationRule:
      "Do not drop, reinstall or silently ignore pgcrypto or its owned objects; retain exact extension identity and membership.",
  },
  {
    id: "billing-ledger-mutation-routine",
    migration: "0010_billing.sql",
    marker: "CREATE OR REPLACE FUNCTION billing_reject_ledger_mutation()",
    terminator: "$$;",
    object: "public.billing_reject_ledger_mutation()",
    property:
      "Exact PL/pgSQL body and routine execution properties are SQL-only semantics.",
    catalogRequirement:
      "Exact qualified routine identity/body, return type, language, volatility, parallel/security/configuration and owner.",
    behavioralProof:
      "Attempt UPDATE and DELETE on a disposable ledger fixture under the application role; require rejection and preserve append-only INSERT behavior.",
    preservationRule:
      "Preserve the exact routine body and execution properties; trigger references alone are not proof of routine behavior.",
  },
  {
    id: "billing-ledger-append-only-trigger",
    migration: "0010_billing.sql",
    marker: "CREATE TRIGGER billing_ledger_append_only",
    terminator: ";",
    object: "public.billing_ledger.billing_ledger_append_only",
    property:
      "Exact BEFORE UPDATE OR DELETE row-trigger attachment and function target are SQL-only semantics.",
    catalogRequirement:
      "Exactly one enabled, noninternal row trigger on public.billing_ledger invoking public.billing_reject_ledger_mutation().",
    behavioralProof:
      "Use a disposable billing ledger row and prove UPDATE and DELETE fail while append-only insertion succeeds.",
    preservationRule:
      "Preserve the exact trigger event, timing, enabled state and function target in canonical SQL.",
  },
];

function migrationHash(file: string): string {
  const pair = CANONICAL_MIGRATIONS.find(([name]) => name === file);
  if (!pair)
    throw new Error(`Unsupported semantics refers to unknown SQL ${file}`);
  return pair[1];
}

function extractStatement(contents: string, source: StatementSource): string {
  const start = contents.indexOf(source.marker);
  if (start < 0) throw new Error(`Canonical SQL is missing ${source.id}`);
  const end = contents.indexOf(source.terminator, start);
  if (end < 0)
    throw new Error(`Canonical SQL statement is unterminated for ${source.id}`);
  return contents.slice(start, end + source.terminator.length).trim();
}

export function buildUnsupportedSemanticsSpec(
  canonicalFiles: Record<string, CanonicalFileEvidence>,
): UnsupportedSpec[] {
  return SOURCES.map((source) => {
    const evidence = canonicalFiles[source.migration];
    if (!evidence)
      throw new Error(`Missing canonical SQL evidence for ${source.migration}`);
    const expectedHash = migrationHash(source.migration);
    if (
      evidence.sha256 !== expectedHash ||
      sha256(evidence.contents) !== expectedHash
    )
      throw new Error(`Canonical SQL hash mismatch for ${source.migration}`);
    const statement = extractStatement(evidence.contents, source);
    return {
      id: source.id,
      migration: source.migration,
      introductionPrefix: Number.parseInt(source.migration.slice(0, 4), 10),
      migrationSha256: expectedHash,
      object: source.object,
      property: source.property,
      statement,
      catalogRequirement: source.catalogRequirement,
      behavioralProof: source.behavioralProof,
      preservationRule: source.preservationRule,
    };
  });
}

/** Bind the immutable SQL-only inventory to policy without implying proof. */
export function buildUnsupportedPolicyRequirements(
  canonicalFiles: Record<string, CanonicalFileEvidence>,
): readonly UnsupportedPolicyRequirement[] {
  const spec = buildUnsupportedSemanticsSpec(canonicalFiles);
  if (!Array.isArray(spec) || spec.length !== SOURCES.length)
    throw new Error(
      "Unsupported SQL ledger must contain the exact pinned entries",
    );
  const expectedIds = SOURCES.map(({ id }) => id);
  if (JSON.stringify(spec.map(({ id }) => id)) !== JSON.stringify(expectedIds))
    throw new Error(
      "Unsupported SQL ledger identities are missing, reordered, or duplicated",
    );
  return Object.freeze(
    spec.map((entry, index) => {
      const source = SOURCES[index];
      if (!source) throw new Error("Unsupported SQL ledger source is missing");
      const expectedHash = migrationHash(source.migration);
      if (
        entry.migration !== source.migration ||
        entry.introductionPrefix !==
          Number.parseInt(source.migration.slice(0, 4), 10) ||
        entry.migrationSha256 !== expectedHash ||
        entry.object !== source.object ||
        !entry.statement.includes(source.marker) ||
        !entry.catalogRequirement ||
        !entry.behavioralProof ||
        !entry.preservationRule
      )
        throw new Error(
          `Unsupported SQL requirement is not bound to ${source.id}`,
        );
      return Object.freeze({
        id: entry.id,
        classification: "sql-only-preservation" as const,
        admissionEffect: "does-not-waive-supported-structure" as const,
        migration: entry.migration,
        introductionPrefix: entry.introductionPrefix,
        migrationSha256: entry.migrationSha256,
        object: entry.object,
        statementSha256: sha256(entry.statement),
        requiredCatalogEvidence: entry.catalogRequirement,
        requiredBehavioralProof: entry.behavioralProof,
        preservationRule: entry.preservationRule,
        policyStatus: "UNPROVED_UNTIL_CATALOG_AND_BEHAVIORAL_PROOF" as const,
      });
    }),
  );
}

function stablePolicyJson(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value))
    return `[${value.map((item) => stablePolicyJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stablePolicyJson(record[key])}`)
    .join(",")}}`;
}

export function validateUnsupportedPolicyRequirements(
  requirements: unknown,
  canonicalFiles: Record<string, CanonicalFileEvidence>,
): boolean {
  try {
    return (
      stablePolicyJson(requirements) ===
      stablePolicyJson(buildUnsupportedPolicyRequirements(canonicalFiles))
    );
  } catch {
    return false;
  }
}

export type UnsupportedEvidenceAssessment = {
  id: string;
  status: "catalog-observed" | "catalog-mismatch" | "missing-evidence";
  observed: unknown;
  missingEvidence: string[];
};

export function assessUnsupportedSemantics(
  spec: UnsupportedSpec[],
  catalog: Record<string, unknown>,
): UnsupportedEvidenceAssessment[] {
  const constraints = Array.isArray(catalog.constraints)
    ? (catalog.constraints as DiagnosticRow[])
    : [];
  const triggers = Array.isArray(catalog.triggers)
    ? (catalog.triggers as DiagnosticRow[])
    : [];
  const extensions = Array.isArray(catalog.extensions)
    ? (catalog.extensions as DiagnosticRow[])
    : [];
  const routines = Array.isArray(catalog.routines)
    ? (catalog.routines as DiagnosticRow[])
    : null;
  const membership = Array.isArray(catalog.extensionMembership)
    ? (catalog.extensionMembership as DiagnosticRow[])
    : null;

  return spec.map((entry) => {
    const missingEvidence: string[] = [
      `behavioral proof not run: ${entry.behavioralProof}`,
    ];
    if (entry.id.includes("deferred")) {
      const name = entry.object.split(".").at(-1);
      const [expectedSchema, expectedTable] = entry.object.split(".");
      const rows = constraints.filter((candidate) => candidate.name === name);
      const row = rows.length === 1 ? rows[0] : undefined;
      if (!row)
        return {
          id: entry.id,
          status: "catalog-mismatch",
          observed: rows,
          missingEvidence,
        };
      const expected = entry.id.startsWith("identity")
        ? {
            columns: ["id", "owner_user_id"],
            target: "public.identity_memberships",
            target_columns: ["workspace_id", "user_id"],
          }
        : {
            columns: ["workspace_id", "credential_id"],
            target: "public.publishing_credential_vault",
            target_columns: ["workspace_id", "id"],
          };
      const correct =
        row.schema === expectedSchema &&
        row.table_name === expectedTable &&
        row.kind === "f" &&
        JSON.stringify(row.columns) === JSON.stringify(expected.columns) &&
        row.target === expected.target &&
        JSON.stringify(row.target_columns) ===
          JSON.stringify(expected.target_columns) &&
        row.update_action === "a" &&
        row.delete_action === "a" &&
        row.deferrable === true &&
        row.initially_deferred === true &&
        row.validated === true;
      return {
        id: entry.id,
        status: correct ? "catalog-observed" : "catalog-mismatch",
        observed: row,
        missingEvidence,
      };
    }
    if (entry.id === "pgcrypto-extension") {
      const pgcrypto = extensions.find((row) => row.name === "pgcrypto");
      const plpgsql = extensions.find((row) => row.name === "plpgsql");
      if (!pgcrypto)
        return {
          id: entry.id,
          status: "catalog-mismatch",
          observed: { pgcrypto, plpgsql },
          missingEvidence: [...missingEvidence, "pgcrypto identity is absent"],
        };
      if (!membership)
        missingEvidence.push(
          "extension-owned object membership was not captured",
        );
      const correct =
        pgcrypto.version === "1.4" &&
        pgcrypto.schema === "public" &&
        plpgsql?.version === "1.0" &&
        plpgsql.schema === "pg_catalog";
      return {
        id: entry.id,
        status: correct ? "missing-evidence" : "catalog-mismatch",
        observed: { pgcrypto, plpgsql, extensionMembership: membership },
        missingEvidence,
      };
    }
    if (entry.object.endsWith(")")) {
      if (!routines)
        missingEvidence.push("catalog.routines definitions are absent");
      return {
        id: entry.id,
        status: "missing-evidence",
        observed:
          routines?.find((row) => row.identity === entry.object) ?? null,
        missingEvidence,
      };
    }
    const triggerName = entry.object.split(".").at(-1);
    const row = triggers.find((candidate) => candidate.name === triggerName);
    if (!row)
      return {
        id: entry.id,
        status: "catalog-mismatch",
        observed: null,
        missingEvidence,
      };
    const definition = String(row.definition ?? "");
    const tableName = entry.object.split(".")[1];
    const functionName = entry.id.includes("advertising")
      ? "advertising_reject_evidence_mutation"
      : "billing_reject_ledger_mutation";
    const unqualifiedTarget = definition.includes(
      `EXECUTE FUNCTION ${functionName}()`,
    );
    const qualifiedTarget = definition.includes(
      `EXECUTE FUNCTION public.${functionName}()`,
    );
    const correct =
      row.schema === "public" &&
      row.table_name === tableName &&
      definition.includes("BEFORE") &&
      (unqualifiedTarget || qualifiedTarget);
    if (correct && unqualifiedTarget)
      missingEvidence.push(
        `captured trigger definition is unqualified; qualified pg_proc identity and function body are missing: ${definition}`,
      );
    else if (correct)
      missingEvidence.push(
        "qualified trigger function identity is present; function body, complete event-column set, enabled mode and ownership require direct catalog inventory",
      );
    return {
      id: entry.id,
      status: correct ? "missing-evidence" : "catalog-mismatch",
      observed: row,
      missingEvidence,
    };
  });
}
