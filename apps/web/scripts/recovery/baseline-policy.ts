import {
  CANONICAL_MIGRATIONS,
  INHERITED_METADATA_SHA256,
  RECOVERY_SOURCE,
  sha256,
} from "./manifest";
import {
  compareSnapshotToCatalog,
  type ParityDifference,
  type SnapshotParityResult,
} from "./snapshot-parity";
import type {
  CanonicalFileEvidence,
  UnsupportedEvidenceAssessment,
  UnsupportedPolicyRequirement,
} from "./unsupported-semantics";
import { validateUnsupportedPolicyRequirements } from "./unsupported-semantics";

export const POLICY_DECISION_SHA256 =
  "ff9312bb27b6f5364fdf86d39cfd05d836cc753ede428f7d2d351d6b96084972";
export const POLICY_RATIFICATION_COMMIT =
  "74f02b49f667e0f31cc63e89377aa458b6d75ea1";
export const INDEPENDENT_PLAN_BODY_SHA256 =
  "7217e1372ea1b094ca12b356ac1ff1e11d9d7c39bcfca3259bf1c183d896a272";
export const ROOT_SOURCE_GO_PLAN_SHA256 =
  "8293c439b48442cd7087999f3e7f1d653d34d8f8d9f3c8a59b4f965230f05400";
export const B1_REPORTER_COMMIT = "bbb8620cc4c519ab3eff063f441af7eca614caba";
export const A2_HARNESS_COMMIT = "ab6ffa51b9960de98124d1fa72997f611d85edb6";
export const PRESERVED_B1_REPORT_SHA256 =
  "6d7235507f8b341da7f4bd08e817aeeb443f145adb6eb72eb64b692f712e0a7c";

export type RepresentationRuleId =
  | "varchar-keyword-alias-v1"
  | "boolean-default-literal-v1"
  | "integer-default-literal-v1"
  | "fk-public-schema-candidate-v1"
  | "default-opclass-candidate-v1"
  | "string-default-candidate-v1"
  | "physical-column-order-v1"
  | "exact-v1";

type VarcharPath = {
  prefix: 1 | 2;
  table: string;
  column: string;
  length: number;
  migration: string;
  declarationKind: "create-table" | "alter-add" | "alter-type";
};

type DefaultPath = {
  table: string;
  column: string;
  type: "boolean" | "integer";
  value: boolean | 0 | 1;
  literal: "true" | "false" | "0" | "1";
  migration: "0002_identity_foundation.sql";
};

const varcharPaths: Record<string, VarcharPath> = {
  "1:tables.public.users.columns.email.type": {
    prefix: 1,
    table: "users",
    column: "email",
    length: 254,
    migration: "0001_sudden_salo.sql",
    declarationKind: "alter-type",
  },
  "2:tables.public.identity_audit_events.columns.actor_kind.type": {
    prefix: 2,
    table: "identity_audit_events",
    column: "actor_kind",
    length: 8,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_audit_events.columns.action.type": {
    prefix: 2,
    table: "identity_audit_events",
    column: "action",
    length: 100,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_audit_events.columns.target_type.type": {
    prefix: 2,
    table: "identity_audit_events",
    column: "target_type",
    length: 40,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_audit_events.columns.target_id.type": {
    prefix: 2,
    table: "identity_audit_events",
    column: "target_id",
    length: 120,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitation_attempts.columns.status.type": {
    prefix: 2,
    table: "identity_invitation_attempts",
    column: "status",
    length: 16,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitation_attempts.columns.provider_invitation_id.type":
    {
      prefix: 2,
      table: "identity_invitation_attempts",
      column: "provider_invitation_id",
      length: 255,
      migration: "0002_identity_foundation.sql",
      declarationKind: "create-table",
    },
  "2:tables.public.identity_invitation_attempts.columns.outcome_code.type": {
    prefix: 2,
    table: "identity_invitation_attempts",
    column: "outcome_code",
    length: 64,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.email.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "email",
    length: 254,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.key_id.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "key_id",
    length: 32,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.nonce.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "nonce",
    length: 64,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.token_hash.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "token_hash",
    length: 64,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.status.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "status",
    length: 16,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_invitations.columns.delivery_status.type": {
    prefix: 2,
    table: "identity_invitations",
    column: "delivery_status",
    length: 16,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_operations.columns.payload_hash.type": {
    prefix: 2,
    table: "identity_operations",
    column: "payload_hash",
    length: 64,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_preferences.columns.timezone.type": {
    prefix: 2,
    table: "identity_preferences",
    column: "timezone",
    length: 64,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_workspace_preferences.columns.language.type": {
    prefix: 2,
    table: "identity_workspace_preferences",
    column: "language",
    length: 32,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.identity_workspaces.columns.name.type": {
    prefix: 2,
    table: "identity_workspaces",
    column: "name",
    length: 80,
    migration: "0002_identity_foundation.sql",
    declarationKind: "create-table",
  },
  "2:tables.public.users.columns.email.type": {
    prefix: 2,
    table: "users",
    column: "email",
    length: 254,
    migration: "0001_sudden_salo.sql",
    declarationKind: "alter-type",
  },
  "2:tables.public.users.columns.clerk_user_id.type": {
    prefix: 2,
    table: "users",
    column: "clerk_user_id",
    length: 255,
    migration: "0002_identity_foundation.sql",
    declarationKind: "alter-add",
  },
  "2:tables.public.users.columns.display_name.type": {
    prefix: 2,
    table: "users",
    column: "display_name",
    length: 200,
    migration: "0002_identity_foundation.sql",
    declarationKind: "alter-add",
  },
  "2:tables.public.users.columns.image_url.type": {
    prefix: 2,
    table: "users",
    column: "image_url",
    length: 2048,
    migration: "0002_identity_foundation.sql",
    declarationKind: "alter-add",
  },
};

const defaultPaths: Record<string, DefaultPath> = {
  "tables.public.identity_invitations.columns.attempt_sequence.default": {
    table: "identity_invitations",
    column: "attempt_sequence",
    type: "integer",
    value: 0,
    literal: "0",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.ready_to_review.default": {
    table: "identity_member_preferences",
    column: "ready_to_review",
    type: "boolean",
    value: true,
    literal: "true",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.daily_digest.default": {
    table: "identity_member_preferences",
    column: "daily_digest",
    type: "boolean",
    value: true,
    literal: "true",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.urgent_decisions.default":
    {
      table: "identity_member_preferences",
      column: "urgent_decisions",
      type: "boolean",
      value: true,
      literal: "true",
      migration: "0002_identity_foundation.sql",
    },
  "tables.public.identity_member_preferences.columns.unfinished_work.default": {
    table: "identity_member_preferences",
    column: "unfinished_work",
    type: "boolean",
    value: false,
    literal: "false",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.usage_cap.default": {
    table: "identity_member_preferences",
    column: "usage_cap",
    type: "boolean",
    value: false,
    literal: "false",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.social_accounts.default": {
    table: "identity_member_preferences",
    column: "social_accounts",
    type: "boolean",
    value: true,
    literal: "true",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_member_preferences.columns.version.default": {
    table: "identity_member_preferences",
    column: "version",
    type: "integer",
    value: 1,
    literal: "1",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_preferences.columns.version.default": {
    table: "identity_preferences",
    column: "version",
    type: "integer",
    value: 1,
    literal: "1",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_workspace_preferences.columns.notification_email_enabled.default":
    {
      table: "identity_workspace_preferences",
      column: "notification_email_enabled",
      type: "boolean",
      value: true,
      literal: "true",
      migration: "0002_identity_foundation.sql",
    },
  "tables.public.identity_workspace_preferences.columns.failed_posts.default": {
    table: "identity_workspace_preferences",
    column: "failed_posts",
    type: "boolean",
    value: true,
    literal: "true",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_workspace_preferences.columns.disclosure_review.default":
    {
      table: "identity_workspace_preferences",
      column: "disclosure_review",
      type: "boolean",
      value: true,
      literal: "true",
      migration: "0002_identity_foundation.sql",
    },
  "tables.public.identity_workspace_preferences.columns.version.default": {
    table: "identity_workspace_preferences",
    column: "version",
    type: "integer",
    value: 1,
    literal: "1",
    migration: "0002_identity_foundation.sql",
  },
  "tables.public.identity_workspaces.columns.version.default": {
    table: "identity_workspaces",
    column: "version",
    type: "integer",
    value: 1,
    literal: "1",
    migration: "0002_identity_foundation.sql",
  },
};

const REQUIRED_CANONICAL_EVIDENCE_FILES = [
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0005_planning.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
] as const;

const policyCore = {
  policyId: "metadata-policy-b-final-prospective-v1",
  strategy: "final-prospective",
  baselineKind: "generation-only",
  independentPlanBodySha256: INDEPENDENT_PLAN_BODY_SHA256,
  rootSourceGoPlanSha256: ROOT_SOURCE_GO_PLAN_SHA256,
  policyDecisionSha256: POLICY_DECISION_SHA256,
  policyRatificationCommit: POLICY_RATIFICATION_COMMIT,
  sourcePins: {
    b1ReporterCommit: B1_REPORTER_COMMIT,
    a2HarnessCommit: A2_HARNESS_COMMIT,
    canonicalInputCommit: RECOVERY_SOURCE,
    preservedB1ReportSha256: PRESERVED_B1_REPORT_SHA256,
  },
  canonicalPrefixHashes: CANONICAL_MIGRATIONS.map(([file, hash], prefix) => ({
    prefix,
    file,
    sha256: hash,
  })),
  inheritedMetadataHashes: Object.entries(INHERITED_METADATA_SHA256).map(
    ([path, hash]) => ({ path, sha256: hash }),
  ),
  unsupportedRequirementIds: [
    "identity-owner-membership-deferred",
    "planning-canonical-jsonb",
    "publishing-credential-deferred",
    "advertising-mutation-routine",
    "trigger-advertising_audit_events_immutable",
    "trigger-advertising_reviews_snapshot_immutable",
    "trigger-advertising_operations_snapshot_immutable",
    "trigger-advertising_operation_steps_request_immutable",
    "pgcrypto-extension",
    "billing-ledger-mutation-routine",
    "billing-ledger-append-only-trigger",
  ],
  representationRules: [
    {
      id: "exact-v1",
      disposition: "strict-raw-equality",
    },
    {
      id: "varchar-keyword-alias-v1",
      disposition: "assess-exact-captured-paths-only",
      paths: Object.keys(varcharPaths).sort(),
    },
    {
      id: "boolean-default-literal-v1",
      disposition: "assess-exact-built-in-boolean-literals-only",
      paths: Object.keys(defaultPaths)
        .filter((path) => defaultPaths[path]?.type === "boolean")
        .sort(),
    },
    {
      id: "integer-default-literal-v1",
      disposition: "assess-exact-built-in-integer-literals-only",
      paths: Object.keys(defaultPaths)
        .filter((path) => defaultPaths[path]?.type === "integer")
        .sort(),
    },
    {
      id: "fk-public-schema-candidate-v1",
      disposition: "candidate-unproved",
    },
    {
      id: "default-opclass-candidate-v1",
      disposition: "candidate-unproved",
    },
    {
      id: "string-default-candidate-v1",
      disposition: "candidate-unproved",
    },
    {
      id: "physical-column-order-v1",
      disposition: "exact-ordered-array-fail-closed",
    },
  ],
  authority: {
    admission: "NOT_ESTABLISHED",
    generationAuthorized: false,
    nativeAuthorized: false,
    ledgerAdoptionAuthorized: false,
    canonicalLedgerMutationAuthorized: false,
    historicExecutionClaimsAuthorized: false,
  },
} as const;

function stableJson(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value))
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
  }
  return value;
}

export const BASELINE_POLICY_DESCRIPTOR = deepFreeze(policyCore);
export type BaselinePolicyDescriptor = typeof BASELINE_POLICY_DESCRIPTOR;

export function baselinePolicySha256(): string {
  return sha256(stableJson(BASELINE_POLICY_DESCRIPTOR));
}

export function validateBaselinePolicyDescriptor(
  value: unknown,
): BaselinePolicyDescriptor {
  if (
    !isRecord(value) ||
    stableJson(value) !== stableJson(BASELINE_POLICY_DESCRIPTOR)
  )
    throw new Error(
      "Baseline policy descriptor identity or authority is invalid",
    );
  return BASELINE_POLICY_DESCRIPTOR;
}

export type CanonicalPolicyFile = {
  file: string;
  contents: string;
  sha256: string;
};

export type BaselinePolicyEvidenceContext = {
  evidenceKind: "prospective-comparison";
  prefix: number;
  comparisonSourceCommit: string;
  canonicalInputCommit: string;
  a2HarnessCommit: string;
  originalReportSha256: string;
  independentPlanBodySha256: string;
  rootSourceGoPlanSha256: string;
  policySha256: string;
  snapshotBinding: {
    artifactSha256: string;
    objectSha256: string;
    verified: boolean;
  };
  catalogBinding: {
    artifactSha256: string;
    objectSha256: string;
    verified: boolean;
  };
  canonicalPrefixHashes: Array<{
    prefix: number;
    file: string;
    sha256: string;
  }>;
  inheritedMetadataHashes: Array<{ path: string; sha256: string }>;
  canonicalFiles: CanonicalPolicyFile[];
  unsupportedRequirements: readonly UnsupportedPolicyRequirement[];
  unsupportedAssessments: readonly UnsupportedEvidenceAssessment[];
  lineage: { kind: "prospective-candidate" };
};

export type DifferenceAssessment = {
  path: string;
  ruleId: RepresentationRuleId;
  status: "ASSESSED_EQUIVALENT" | "UNPROVED" | "STRUCTURAL_DIFFERENCE";
  raw: {
    expected: unknown;
    observed: unknown;
    kind: "missing" | "extra" | "different";
  };
  evidenceRefs: string[];
};

export type BaselinePolicyAssessment = {
  policyId: string;
  policySha256: string;
  evidenceValidity: "VALID" | "INVALID";
  invalidEvidence: string[];
  rawDiagnostic: {
    prefix: number;
    verdict: SnapshotParityResult["verdict"];
    matches: string[];
    differences: Array<{
      path: string;
      expected: unknown;
      observed: unknown;
      kind: "missing" | "extra" | "different";
    }>;
    coverageGaps: string[];
    observedNotNullConstraints: unknown[];
    observedTriggers: unknown[];
  };
  differences: DifferenceAssessment[];
  coverage: {
    status: "COMPLETE" | "INCOMPLETE";
    gaps: string[];
    unsupportedProofs: Array<{
      id: string;
      status: UnsupportedEvidenceAssessment["status"];
      observed: unknown;
      missingEvidence: string[];
      policyStatus: "UNPROVED";
    }>;
  };
  admission: "NOT_ESTABLISHED";
  generationAuthorized: false;
  nativeAuthorized: false;
  ledgerAdoptionAuthorized: false;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
}

function exactKeys(value: Record<string, unknown>, expected: string[]) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return stableJson(actual) === stableJson(wanted);
}

function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneJson(item));
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, cloneJson(child)]),
    );
  return value;
}

function canonicalHashesMatch(
  value: unknown,
  expected: unknown[],
  identityField: "prefix" | "path",
): boolean {
  if (!Array.isArray(value) || value.length !== expected.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    const actual = value[index];
    const wanted = expected[index];
    if (!isRecord(actual) || !isRecord(wanted)) return false;
    const keys =
      identityField === "prefix"
        ? ["prefix", "file", "sha256"]
        : ["path", "sha256"];
    if (!exactKeys(actual, keys) || stableJson(actual) !== stableJson(wanted))
      return false;
  }
  return true;
}

function evidenceProblems(
  evidence: BaselinePolicyEvidenceContext,
  descriptor: BaselinePolicyDescriptor,
  snapshot: Record<string, unknown>,
  catalog: Record<string, unknown>,
  parity: SnapshotParityResult,
): string[] {
  const problems: string[] = [];
  if (
    !isRecord(snapshot) ||
    snapshot.version !== "7" ||
    snapshot.dialect !== "postgresql"
  )
    problems.push("snapshot is not version 7 PostgreSQL evidence");
  if (!isRecord(catalog)) problems.push("catalog evidence is not an object");
  if (
    !exactKeys(evidence as unknown as Record<string, unknown>, [
      "evidenceKind",
      "prefix",
      "comparisonSourceCommit",
      "canonicalInputCommit",
      "a2HarnessCommit",
      "originalReportSha256",
      "independentPlanBodySha256",
      "rootSourceGoPlanSha256",
      "policySha256",
      "snapshotBinding",
      "catalogBinding",
      "canonicalPrefixHashes",
      "inheritedMetadataHashes",
      "canonicalFiles",
      "unsupportedRequirements",
      "unsupportedAssessments",
      "lineage",
    ])
  )
    problems.push("evidence context has unknown or missing fields");
  if (evidence.evidenceKind !== "prospective-comparison")
    problems.push("evidence kind is not prospective comparison");
  if (
    !Number.isInteger(evidence.prefix) ||
    evidence.prefix < 0 ||
    evidence.prefix > 12 ||
    evidence.prefix !== parity.prefix
  )
    problems.push("prefix does not bind the raw comparison");
  if (!/^[a-f0-9]{40}$/.test(evidence.comparisonSourceCommit))
    problems.push("comparison source commit is invalid");
  if (evidence.canonicalInputCommit !== RECOVERY_SOURCE)
    problems.push("canonical input commit is not the pinned source");
  if (evidence.a2HarnessCommit !== A2_HARNESS_COMMIT)
    problems.push("A2 harness commit is not pinned");
  if (evidence.originalReportSha256 !== PRESERVED_B1_REPORT_SHA256)
    problems.push("preserved B1 report hash is not pinned");
  if (evidence.independentPlanBodySha256 !== INDEPENDENT_PLAN_BODY_SHA256)
    problems.push("independent policy plan body hash is not pinned");
  if (evidence.rootSourceGoPlanSha256 !== ROOT_SOURCE_GO_PLAN_SHA256)
    problems.push("root source GO plan hash is not pinned");
  if (evidence.policySha256 !== baselinePolicySha256())
    problems.push("baseline policy descriptor hash does not match");
  if (
    !isRecord(evidence.snapshotBinding) ||
    !exactKeys(evidence.snapshotBinding, [
      "artifactSha256",
      "objectSha256",
      "verified",
    ]) ||
    evidence.snapshotBinding.verified !== true
  )
    problems.push("snapshot hash binding is not explicitly verified");
  else {
    if (!/^[a-f0-9]{64}$/.test(evidence.snapshotBinding.artifactSha256))
      problems.push("snapshot artifact hash is invalid");
    if (evidence.snapshotBinding.objectSha256 !== sha256(stableJson(snapshot)))
      problems.push("snapshot object hash does not bind parsed input");
  }
  if (
    !isRecord(evidence.catalogBinding) ||
    !exactKeys(evidence.catalogBinding, [
      "artifactSha256",
      "objectSha256",
      "verified",
    ]) ||
    evidence.catalogBinding.verified !== true
  )
    problems.push("catalog hash binding is not explicitly verified");
  else {
    if (!/^[a-f0-9]{64}$/.test(evidence.catalogBinding.artifactSha256))
      problems.push("catalog artifact hash is invalid");
    if (evidence.catalogBinding.objectSha256 !== sha256(stableJson(catalog)))
      problems.push("catalog object hash does not bind parsed input");
  }
  const canonicalPrefixHashes = descriptor.canonicalPrefixHashes as unknown[];
  const inheritedMetadataHashes =
    descriptor.inheritedMetadataHashes as unknown[];
  if (
    !canonicalHashesMatch(
      evidence.canonicalPrefixHashes,
      canonicalPrefixHashes,
      "prefix",
    )
  )
    problems.push(
      "canonical0000-0012 hashes are missing, changed, or reordered",
    );
  if (
    !canonicalHashesMatch(
      evidence.inheritedMetadataHashes,
      inheritedMetadataHashes,
      "path",
    )
  )
    problems.push(
      "inherited snapshot/journal hashes are missing, changed, or reordered",
    );
  if (!Array.isArray(evidence.canonicalFiles))
    problems.push("canonical file evidence is malformed");
  else {
    const seen = new Set<string>();
    const canonicalEvidence: Record<string, CanonicalFileEvidence> = {};
    for (const file of evidence.canonicalFiles) {
      if (
        !isRecord(file) ||
        !exactKeys(file, ["file", "contents", "sha256"]) ||
        typeof file.file !== "string" ||
        typeof file.contents !== "string" ||
        typeof file.sha256 !== "string"
      ) {
        problems.push("canonical file evidence has an invalid shape");
        continue;
      }
      if (seen.has(file.file))
        problems.push(`duplicate canonical file ${file.file}`);
      seen.add(file.file);
      const pinned = CANONICAL_MIGRATIONS.find(
        ([name]) => name === file.file,
      )?.[1];
      if (!pinned || file.sha256 !== pinned || sha256(file.contents) !== pinned)
        problems.push(`canonical file hash is not pinned for ${file.file}`);
      canonicalEvidence[file.file] = {
        contents: file.contents,
        sha256: file.sha256,
      };
    }
    if (
      stableJson(
        evidence.canonicalFiles.map((file) =>
          isRecord(file) ? file.file : null,
        ),
      ) !== stableJson(REQUIRED_CANONICAL_EVIDENCE_FILES)
    )
      problems.push(
        "required canonical SQL evidence is missing, extra, or reordered",
      );
    if (
      !validateUnsupportedPolicyRequirements(
        evidence.unsupportedRequirements,
        canonicalEvidence,
      )
    )
      problems.push(
        "SQL-only requirements do not exactly match hash-verified canonical statements and proof rules",
      );
  }
  const requiredIds = descriptorUnsupportedIds(descriptor);
  if (
    !validateUnsupportedBindings(
      evidence.unsupportedRequirements,
      evidence.unsupportedAssessments,
      requiredIds,
    )
  )
    problems.push(
      "SQL-only requirement/evidence ledger is incomplete or unbound",
    );
  if (
    !isRecord(evidence.lineage) ||
    !exactKeys(evidence.lineage, ["kind"]) ||
    evidence.lineage.kind !== "prospective-candidate"
  )
    problems.push("lineage is not an unexecuted prospective candidate");
  if (
    !isRecord(parity) ||
    !exactKeys(parity, [
      "prefix",
      "verdict",
      "matches",
      "differences",
      "coverageGaps",
      "observedNotNullConstraints",
      "observedTriggers",
    ]) ||
    !Array.isArray(parity.matches) ||
    !parity.matches.every((item) => typeof item === "string") ||
    !Array.isArray(parity.differences) ||
    !parity.differences.every(
      (item) =>
        isRecord(item) &&
        exactKeys(item, ["path", "expected", "observed", "kind"]) &&
        typeof item.path === "string" &&
        ["missing", "extra", "different"].includes(String(item.kind)),
    ) ||
    !Array.isArray(parity.coverageGaps) ||
    !parity.coverageGaps.every((item) => typeof item === "string") ||
    !Array.isArray(parity.observedNotNullConstraints) ||
    !Array.isArray(parity.observedTriggers) ||
    !["PASS", "FAIL", "INCOMPLETE"].includes(parity.verdict)
  )
    problems.push("raw parity result shape is invalid");
  else {
    const expectedVerdict = parity.differences.length
      ? "FAIL"
      : parity.coverageGaps.length
        ? "INCOMPLETE"
        : "PASS";
    if (parity.verdict !== expectedVerdict)
      problems.push(
        "raw parity verdict does not match its differences and coverage",
      );
    try {
      const recomputed = compareSnapshotToCatalog({
        snapshot,
        catalog,
        prefix: evidence.prefix,
      });
      if (stableJson(recomputed) !== stableJson(parity))
        problems.push(
          "raw parity result is not exactly produced by the supplied snapshot and catalog",
        );
    } catch {
      problems.push(
        "snapshot or catalog cannot reproduce a valid raw parity result",
      );
    }
  }
  return [...new Set(problems)];
}

function descriptorUnsupportedIds(
  descriptor: BaselinePolicyDescriptor,
): string[] {
  const known = (descriptor as unknown as Record<string, unknown>)
    .unsupportedRequirementIds;
  return Array.isArray(known)
    ? known.filter((item): item is string => typeof item === "string")
    : [];
}

function validateUnsupportedBindings(
  requirements: readonly UnsupportedPolicyRequirement[],
  assessments: readonly UnsupportedEvidenceAssessment[],
  expectedIds: string[],
): boolean {
  if (
    !expectedIds.length ||
    !Array.isArray(requirements) ||
    !Array.isArray(assessments)
  )
    return false;
  if (!requirements.every(isRecord) || !assessments.every(isRecord))
    return false;
  const requirementIds = requirements.map((item) => item.id);
  const assessmentIds = assessments.map((item) => item.id);
  if (
    stableJson(requirementIds) !== stableJson(expectedIds) ||
    stableJson(assessmentIds) !== stableJson(expectedIds)
  )
    return false;
  return (
    requirements.every(
      (item) =>
        exactKeys(item as unknown as Record<string, unknown>, [
          "id",
          "classification",
          "admissionEffect",
          "migration",
          "introductionPrefix",
          "migrationSha256",
          "object",
          "statementSha256",
          "requiredCatalogEvidence",
          "requiredBehavioralProof",
          "preservationRule",
          "policyStatus",
        ]) &&
        item.classification === "sql-only-preservation" &&
        item.admissionEffect === "does-not-waive-supported-structure" &&
        item.migrationSha256 ===
          CANONICAL_MIGRATIONS.find(([file]) => file === item.migration)?.[1] &&
        typeof item.statementSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(item.statementSha256) &&
        item.policyStatus === "UNPROVED_UNTIL_CATALOG_AND_BEHAVIORAL_PROOF" &&
        typeof item.object === "string" &&
        typeof item.requiredCatalogEvidence === "string" &&
        typeof item.requiredBehavioralProof === "string" &&
        typeof item.preservationRule === "string" &&
        Boolean(
          item.object &&
            item.requiredCatalogEvidence &&
            item.requiredBehavioralProof &&
            item.preservationRule,
        ),
    ) &&
    assessments.every(
      (item) =>
        exactKeys(item as unknown as Record<string, unknown>, [
          "id",
          "status",
          "observed",
          "missingEvidence",
        ]) &&
        typeof item.status === "string" &&
        ["catalog-observed", "catalog-mismatch", "missing-evidence"].includes(
          item.status,
        ) &&
        Array.isArray(item.missingEvidence) &&
        item.missingEvidence.every((entry) => typeof entry === "string"),
    )
  );
}

function declarationIsPresent(
  contents: string,
  path: VarcharPath | DefaultPath,
  kind: "varchar" | "default",
): boolean {
  if (kind === "varchar" && "declarationKind" in path) {
    const type = `varchar(${path.length})`;
    if (path.declarationKind === "alter-type")
      return contents.includes(
        `ALTER TABLE "${path.table}" ALTER COLUMN "${path.column}" SET DATA TYPE ${type};`,
      );
    if (path.declarationKind === "alter-add")
      return contents.includes(
        `ALTER TABLE "${path.table}" ADD COLUMN "${path.column}" ${type};`,
      );
    const start = contents.indexOf(`CREATE TABLE "${path.table}" (`);
    if (start < 0) return false;
    const end = contents.indexOf(");", start);
    if (end < 0) return false;
    const body = contents.slice(start, end);
    return new RegExp(
      `^\\s*"${escapeRegExp(path.column)}" ${escapeRegExp(type)}(?:\\s|,)`,
      "m",
    ).test(body);
  }
  if (kind === "default" && "literal" in path) {
    const start = contents.indexOf(`CREATE TABLE "${path.table}" (`);
    if (start < 0) return false;
    const end = contents.indexOf(");", start);
    if (end < 0) return false;
    const body = contents.slice(start, end);
    return new RegExp(
      `^\\s*"${escapeRegExp(path.column)}" ${path.type} DEFAULT ${path.literal}(?:\\s|,)`,
      "m",
    ).test(body);
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tableColumn(
  snapshot: Record<string, unknown>,
  table: string,
  column: string,
): Record<string, unknown> | null {
  const tables = snapshot.tables;
  if (!isRecord(tables)) return null;
  const tableObject = tables[`public.${table}`];
  if (!isRecord(tableObject) || !isRecord(tableObject.columns)) return null;
  const selected = tableObject.columns[column];
  return isRecord(selected) ? selected : null;
}

function catalogColumn(
  catalog: Record<string, unknown>,
  table: string,
  column: string,
): Record<string, unknown> | null {
  if (!Array.isArray(catalog.tablesAndColumns)) return null;
  const rows = catalog.tablesAndColumns.filter(
    (row) =>
      isRecord(row) &&
      row.schema === "public" &&
      row.name === table &&
      row.column_name === column,
  );
  return rows.length === 1 && isRecord(rows[0]) ? rows[0] : null;
}

function canonicalFile(
  evidence: BaselinePolicyEvidenceContext,
  fileName: string,
): CanonicalPolicyFile | null {
  if (!Array.isArray(evidence.canonicalFiles)) return null;
  const value = evidence.canonicalFiles.find(
    (item) => isRecord(item) && item.file === fileName,
  );
  if (
    !isRecord(value) ||
    typeof value.contents !== "string" ||
    typeof value.sha256 !== "string"
  )
    return null;
  const pinned = CANONICAL_MIGRATIONS.find(([name]) => name === fileName)?.[1];
  return value.sha256 === pinned && sha256(value.contents) === pinned
    ? value
    : null;
}

function assessDifference(
  difference: ParityDifference,
  evidenceValid: boolean,
  evidence: BaselinePolicyEvidenceContext,
  snapshot: Record<string, unknown>,
  catalog: Record<string, unknown>,
  prefix: number,
): DifferenceAssessment {
  const raw = {
    expected: cloneJson(difference.expected),
    observed: cloneJson(difference.observed),
    kind: difference.kind,
  };
  const result = (
    ruleId: RepresentationRuleId,
    status: DifferenceAssessment["status"],
    evidenceRefs: string[] = [],
  ): DifferenceAssessment => ({
    path: difference.path,
    ruleId,
    status,
    raw,
    evidenceRefs,
  });

  const varchar = varcharPaths[`${prefix}:${difference.path}`];
  if (varchar) {
    const expectedType = `varchar(${varchar.length})`;
    const observedType = `character varying(${varchar.length})`;
    const column = tableColumn(snapshot, varchar.table, varchar.column);
    const observedColumn = catalogColumn(
      catalog,
      varchar.table,
      varchar.column,
    );
    const file = canonicalFile(evidence, varchar.migration);
    const exactValues =
      difference.expected === expectedType &&
      difference.observed === observedType;
    const declared = file
      ? declarationIsPresent(file.contents, varchar, "varchar")
      : false;
    const typed =
      column?.type === expectedType &&
      column.typeSchema === undefined &&
      observedColumn?.type === observedType;
    if (evidenceValid && exactValues && declared && typed)
      return result("varchar-keyword-alias-v1", "ASSESSED_EQUIVALENT", [
        `snapshot:${difference.path}:${expectedType}`,
        `catalog:public.${varchar.table}.${varchar.column}:${observedType}`,
        `canonical:${varchar.migration}:${file?.sha256}`,
      ]);
    return result("varchar-keyword-alias-v1", "UNPROVED", [
      `candidate:${difference.path}`,
      `canonical:${varchar.migration}`,
    ]);
  }

  const defaultRule = defaultPaths[difference.path];
  if (defaultRule) {
    const column = tableColumn(snapshot, defaultRule.table, defaultRule.column);
    const observedColumn = catalogColumn(
      catalog,
      defaultRule.table,
      defaultRule.column,
    );
    const file = canonicalFile(evidence, defaultRule.migration);
    const expectedType = defaultRule.type;
    const exactValues =
      difference.expected === defaultRule.value &&
      difference.observed === defaultRule.literal;
    const declared = file
      ? declarationIsPresent(file.contents, defaultRule, "default")
      : false;
    const typed =
      column?.type === expectedType &&
      column.typeSchema === undefined &&
      observedColumn?.type === expectedType &&
      column.default === defaultRule.value &&
      observedColumn.default_expr === defaultRule.literal;
    const rule =
      defaultRule.type === "boolean"
        ? "boolean-default-literal-v1"
        : "integer-default-literal-v1";
    if (evidenceValid && prefix === 2 && exactValues && declared && typed)
      return result(rule, "ASSESSED_EQUIVALENT", [
        `snapshot:${difference.path}:${String(defaultRule.value)}`,
        `catalog:public.${defaultRule.table}.${defaultRule.column}:${defaultRule.literal}`,
        `canonical:${defaultRule.migration}:${file?.sha256}`,
      ]);
    return result(rule, "UNPROVED", [
      `candidate:${difference.path}`,
      `canonical:${defaultRule.migration}`,
    ]);
  }

  if (
    /^public\..+\.foreignKeys\..+\.schemaTo$/.test(difference.path) &&
    difference.expected === undefined &&
    difference.observed === "public"
  )
    return result("fk-public-schema-candidate-v1", "UNPROVED", [
      `raw:${difference.path}`,
    ]);
  if (
    /^public\..+\.indexes\..+\.columns\[\d+\]\.opclass$/.test(
      difference.path,
    ) &&
    difference.expected === undefined
  )
    return result("default-opclass-candidate-v1", "UNPROVED", [
      `raw:${difference.path}`,
    ]);
  if (
    /^tables\.public\..+\.columns\..+\.default$/.test(difference.path) &&
    typeof difference.expected === "string" &&
    typeof difference.observed === "string"
  )
    return result("string-default-candidate-v1", "UNPROVED", [
      `raw:${difference.path}`,
    ]);
  if (difference.path.endsWith(".columnOrder"))
    return result("physical-column-order-v1", "STRUCTURAL_DIFFERENCE", [
      `ordered-array:${difference.path}`,
    ]);
  return result("exact-v1", "STRUCTURAL_DIFFERENCE", [
    `raw:${difference.path}`,
  ]);
}

export function assessBaselinePolicy(input: {
  descriptor: unknown;
  evidence: BaselinePolicyEvidenceContext;
  snapshot: Record<string, unknown>;
  catalog: Record<string, unknown>;
  parity: SnapshotParityResult;
}): BaselinePolicyAssessment {
  const descriptor = validateBaselinePolicyDescriptor(input.descriptor);
  const problems = evidenceProblems(
    input.evidence,
    descriptor,
    input.snapshot,
    input.catalog,
    input.parity,
  );
  const evidenceValidity = problems.length ? "INVALID" : "VALID";
  const differences = input.parity.differences.map((difference) =>
    assessDifference(
      difference,
      evidenceValidity === "VALID",
      input.evidence,
      input.snapshot,
      input.catalog,
      input.parity.prefix,
    ),
  );
  const unsupportedProofs = input.evidence.unsupportedAssessments.map(
    (item) => ({
      id: item.id,
      status: item.status,
      observed: cloneJson(item.observed),
      missingEvidence: [...item.missingEvidence],
      policyStatus: "UNPROVED" as const,
    }),
  );
  const gaps = [
    ...input.parity.coverageGaps,
    ...differences
      .filter((item) => item.status === "UNPROVED")
      .map((item) => `${item.path}:policy-assessment-unproved`),
    ...problems.map((problem) => `evidence:${problem}`),
    ...unsupportedProofs.map(
      (item) => `unsupported.${item.id}:behavioral-proof-unproved`,
    ),
  ];
  return {
    policyId: descriptor.policyId,
    policySha256: baselinePolicySha256(),
    evidenceValidity,
    invalidEvidence: [...problems],
    rawDiagnostic: {
      prefix: input.parity.prefix,
      verdict: input.parity.verdict,
      matches: [...input.parity.matches],
      differences: input.parity.differences.map((item) => ({
        path: item.path,
        expected: cloneJson(item.expected),
        observed: cloneJson(item.observed),
        kind: item.kind,
      })),
      coverageGaps: [...input.parity.coverageGaps],
      observedNotNullConstraints: cloneJson(
        input.parity.observedNotNullConstraints,
      ) as unknown[],
      observedTriggers: cloneJson(input.parity.observedTriggers) as unknown[],
    },
    differences,
    coverage: {
      status: gaps.length ? "INCOMPLETE" : "COMPLETE",
      gaps: [...new Set(gaps)],
      unsupportedProofs,
    },
    admission: "NOT_ESTABLISHED",
    generationAuthorized: false,
    nativeAuthorized: false,
    ledgerAdoptionAuthorized: false,
  };
}

export function buildPolicyEvidenceContext(input: {
  comparisonSourceCommit: string;
  prefix: number;
  snapshot: Record<string, unknown>;
  catalog: Record<string, unknown>;
  snapshotArtifactSha256: string;
  snapshotArtifactVerified: boolean;
  catalogArtifactSha256: string;
  catalogArtifactVerified: boolean;
  canonicalPrefixHashes: BaselinePolicyEvidenceContext["canonicalPrefixHashes"];
  inheritedMetadataHashes: BaselinePolicyEvidenceContext["inheritedMetadataHashes"];
  canonicalFiles: CanonicalPolicyFile[];
  unsupportedRequirements: readonly UnsupportedPolicyRequirement[];
  unsupportedAssessments: readonly UnsupportedEvidenceAssessment[];
  lineage: unknown;
}): BaselinePolicyEvidenceContext {
  if (
    !isRecord(input.lineage) ||
    !exactKeys(input.lineage, ["kind"]) ||
    input.lineage.kind !== "prospective-candidate"
  )
    throw new Error("Only prospective-candidate evidence is accepted");
  const unsupportedRequirementIds = input.unsupportedRequirements.map(
    ({ id }) => id,
  );
  const unsupportedAssessmentIds = input.unsupportedAssessments.map(
    ({ id }) => id,
  );
  const expectedIds = descriptorUnsupportedIds(BASELINE_POLICY_DESCRIPTOR);
  if (
    stableJson(unsupportedRequirementIds) !== stableJson(expectedIds) ||
    stableJson(unsupportedAssessmentIds) !== stableJson(expectedIds)
  )
    throw new Error(
      "SQL-only evidence ledger must contain the exact ordered requirement set",
    );
  return {
    evidenceKind: "prospective-comparison",
    prefix: input.prefix,
    comparisonSourceCommit: input.comparisonSourceCommit,
    canonicalInputCommit: RECOVERY_SOURCE,
    a2HarnessCommit: A2_HARNESS_COMMIT,
    originalReportSha256: PRESERVED_B1_REPORT_SHA256,
    independentPlanBodySha256: INDEPENDENT_PLAN_BODY_SHA256,
    rootSourceGoPlanSha256: ROOT_SOURCE_GO_PLAN_SHA256,
    policySha256: baselinePolicySha256(),
    snapshotBinding: {
      artifactSha256: input.snapshotArtifactSha256,
      objectSha256: sha256(stableJson(input.snapshot)),
      verified: input.snapshotArtifactVerified,
    },
    catalogBinding: {
      artifactSha256: input.catalogArtifactSha256,
      objectSha256: sha256(stableJson(input.catalog)),
      verified: input.catalogArtifactVerified,
    },
    canonicalPrefixHashes: input.canonicalPrefixHashes.map((item) => ({
      ...item,
    })),
    inheritedMetadataHashes: input.inheritedMetadataHashes.map((item) => ({
      ...item,
    })),
    canonicalFiles: input.canonicalFiles.map((item) => ({ ...item })),
    unsupportedRequirements: input.unsupportedRequirements.map((item) => ({
      ...item,
    })),
    unsupportedAssessments: input.unsupportedAssessments.map((item) => ({
      ...item,
      missingEvidence: [...item.missingEvidence],
    })),
    lineage: { kind: "prospective-candidate" },
  };
}

export function buildUnsupportedPolicyLedger(
  requirements: readonly UnsupportedPolicyRequirement[],
): readonly UnsupportedPolicyRequirement[] {
  const expected = descriptorUnsupportedIds(BASELINE_POLICY_DESCRIPTOR);
  if (
    !Array.isArray(requirements) ||
    stableJson(requirements.map(({ id }) => id)) !== stableJson(expected)
  )
    throw new Error(
      "Unsupported SQL ledger does not match the pinned policy inventory",
    );
  return Object.freeze(requirements.map((item) => Object.freeze({ ...item })));
}

export function validateProspectivePolicyContext(value: unknown): void {
  if (!isRecord(value)) throw new Error("Policy context must be an object");
  if (!exactKeys(value, ["evidenceKind", "lineage", "policySha256"]))
    throw new Error("Policy context has unknown or missing fields");
  if (
    value.evidenceKind !== "prospective-comparison" ||
    value.lineage !== "prospective-candidate" ||
    value.policySha256 !== baselinePolicySha256()
  )
    throw new Error(
      "Historical, executable, or unpinned policy context is rejected",
    );
}
