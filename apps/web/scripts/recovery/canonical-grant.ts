import { CANONICAL_MANIFEST_SHA256, stableJson } from "./canonical-protocol";
import { sha256 } from "./manifest";

export const CANONICAL_BUDGET_CAPS = {
  connectMs: 10_000,
  lockMs: 5_000,
  statementMs: 30_000,
  inspectionMs: 10_000,
  fileMs: 120_000,
  runMs: 600_000,
  postFailureInspectionMs: 30_000,
} as const;

export type CanonicalMode =
  | "proposal"
  | "fresh"
  | "upgrade"
  | "resume"
  | "adopt";

export type CanonicalBudgets = {
  connectMs: number;
  lockMs: number;
  statementMs: number;
  inspectionMs: number;
  fileMs: number;
  runMs: number;
  postFailureInspectionMs: number;
  cleanupMs: number;
};

export type CanonicalGrant = {
  protocol: 1;
  grantId: string;
  issuedBy: "root";
  issuedAt: string;
  expiresAt: string;
  mode: CanonicalMode;
  source: {
    commit: string;
    treeSha256: string;
    manifestSha256: string;
    allowedPaths: string[];
  };
  target: {
    databaseIdentitySha256: string;
    role: string;
    databaseName: string;
    host: string;
  };
  budgets: CanonicalBudgets;
  adoptionAttestationSha256: string | null;
};

export type CanonicalGrantExpectation = {
  grantSha256: string;
  sourceCommit: string;
  sourceTreeSha256: string;
  mode: CanonicalMode;
  databaseIdentitySha256: string;
  now: number;
};

const EXACT_ALLOWED_PATHS = [
  "apps/web/scripts/recovery/canonical-protocol.ts",
  "apps/web/scripts/recovery/canonical-protocol.test.ts",
  "apps/web/scripts/recovery/canonical-driver.ts",
  "apps/web/scripts/recovery/canonical-driver.test.ts",
  "apps/web/scripts/recovery/canonical-installer.ts",
  "apps/web/scripts/recovery/canonical-installer.test.ts",
  "apps/web/scripts/recovery/canonical-adoption.ts",
  "apps/web/scripts/recovery/canonical-adoption.test.ts",
  "apps/web/scripts/recovery/canonical-grant.ts",
  "apps/web/scripts/recovery/canonical-grant.test.ts",
  "apps/web/scripts/recovery/canonical-cli.ts",
  "apps/web/scripts/recovery/vitest.config.ts",
].sort();

function reject(message: string): never {
  throw new Error(`Canonical grant rejected: ${message}`);
}

function assertExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    reject(`${label} must be an object`);
  const actual = Object.keys(value as Record<string, unknown>).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...keys].sort()))
    reject(`${label} has unknown or missing fields`);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function validateCanonicalGrant(
  grant: CanonicalGrant,
  expected: CanonicalGrantExpectation,
): void {
  if (!grant || typeof grant !== "object") reject("missing grant");
  assertExactKeys(
    grant,
    [
      "protocol",
      "grantId",
      "issuedBy",
      "issuedAt",
      "expiresAt",
      "mode",
      "source",
      "target",
      "budgets",
      "adoptionAttestationSha256",
    ],
    "grant",
  );
  assertExactKeys(
    grant.source,
    ["commit", "treeSha256", "manifestSha256", "allowedPaths"],
    "grant source",
  );
  assertExactKeys(
    grant.target,
    ["databaseIdentitySha256", "role", "databaseName", "host"],
    "grant target",
  );
  assertExactKeys(
    grant.budgets,
    [
      "connectMs",
      "lockMs",
      "statementMs",
      "inspectionMs",
      "fileMs",
      "runMs",
      "postFailureInspectionMs",
      "cleanupMs",
    ],
    "grant budgets",
  );
  if (
    !isSha256(expected.grantSha256) ||
    sha256(stableJson(grant)) !== expected.grantSha256
  )
    reject("grant body does not match the exact root-granted digest");
  if (grant.protocol !== 1 || grant.issuedBy !== "root" || !grant.grantId)
    reject("grant is not a root-issued canonical protocol grant");
  if (
    grant.mode !== expected.mode ||
    !["proposal", "fresh", "upgrade", "resume", "adopt"].includes(grant.mode)
  )
    reject("mode is absent or differs from the exact requested mode");
  if (
    !isSha256(grant.source.treeSha256) ||
    grant.source.treeSha256 !== expected.sourceTreeSha256 ||
    grant.source.commit !== expected.sourceCommit
  )
    reject("source commit or tree digest differs from the reviewed source");
  if (grant.source.manifestSha256 !== CANONICAL_MANIFEST_SHA256)
    reject("canonical source manifest digest differs");
  if (
    JSON.stringify([...grant.source.allowedPaths].sort()) !==
    JSON.stringify(EXACT_ALLOWED_PATHS)
  )
    reject("source paths do not equal the P4 allowlist");
  if (
    grant.target.databaseIdentitySha256 !== expected.databaseIdentitySha256 ||
    !isSha256(grant.target.databaseIdentitySha256)
  )
    reject("database identity differs from the explicitly granted target");
  if (!grant.target.role || !grant.target.databaseName || !grant.target.host)
    reject("target role, database, and host must all be explicit");
  if (
    !Number.isFinite(Date.parse(grant.issuedAt)) ||
    !Number.isFinite(Date.parse(grant.expiresAt))
  )
    reject("grant issue/expiry time is invalid");
  if (
    Date.parse(grant.issuedAt) > expected.now ||
    Date.parse(grant.expiresAt) <= expected.now
  )
    reject("grant is not currently valid");
  for (const [key, cap] of Object.entries(CANONICAL_BUDGET_CAPS)) {
    const value = grant.budgets[key as keyof typeof CANONICAL_BUDGET_CAPS];
    if (!Number.isSafeInteger(value) || value <= 0 || value > cap)
      reject(`${key} is absent, unbounded, or exceeds its hard cap`);
  }
  if (
    !Number.isSafeInteger(grant.budgets.cleanupMs) ||
    grant.budgets.cleanupMs <= 0 ||
    grant.budgets.cleanupMs > CANONICAL_BUDGET_CAPS.postFailureInspectionMs
  )
    reject("cleanup allowance is absent or exceeds its hard cap");
  if (grant.mode === "adopt") {
    if (!isSha256(grant.adoptionAttestationSha256))
      reject("adoption requires an exact root-granted attestation digest");
  } else if (grant.adoptionAttestationSha256 !== null) {
    reject("non-adoption grant cannot carry an attestation override");
  }
}

export function assertGrantAllows(
  grant: CanonicalGrant,
  mode: CanonicalMode,
): void {
  if (grant.mode !== mode)
    reject(`grant permits ${grant.mode}, requested ${mode}`);
  if (mode === "proposal" && grant.budgets.runMs > CANONICAL_BUDGET_CAPS.runMs)
    reject("proposal budget exceeds cap");
}

export function canonicalGrantAllowedPaths(): readonly string[] {
  return EXACT_ALLOWED_PATHS;
}
