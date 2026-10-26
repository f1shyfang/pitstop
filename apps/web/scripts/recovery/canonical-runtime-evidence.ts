import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import {
  type CanonicalGrant,
  type CanonicalMode,
  validateCanonicalGrant,
} from "./canonical-grant";
import { INSTALLER_BOOTSTRAP_DDL } from "./canonical-installer";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  stableJson,
} from "./canonical-protocol";
import {
  assertCompleteCatalogV2,
  type CompleteCatalogInventoryV2,
} from "./catalog";
import { sha256 } from "./manifest";

export const RUNTIME_BINDING_PURPOSE =
  "slowlane-canonical-metadata-runtime-binding" as const;
export const P4_SOURCE_COMMIT =
  "a8c049a56552fcd388fa590eef567178251853ed" as const;
export const P4_SOURCE_TREE_SHA256 =
  "c21444c880cb7e8f9c55cd7a33acb447fb94ecdc0f960f2da89aae34a2f25637" as const;
export const P2_SOURCE_COMMIT =
  "6ccb5487c7f346406d98330c0736f46f44fc2f44" as const;
export const P2_SOURCE_TREE_SHA256 =
  "5e06494341a5b1617090391a53fb4db1bfebb9be64286a79f4c2cbe16e1bef9a" as const;
export const PINNED_LOCKFILE_SHA256 =
  "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd" as const;

const P4_SOURCE_PATHS = [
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

const P2_SOURCE_PATHS = [
  "apps/web/scripts/recovery/catalog.ts",
  "apps/web/scripts/recovery/catalog-controls.ts",
  "apps/web/scripts/recovery/recovery.test.ts",
  "apps/web/scripts/recovery/unsupported-semantics.ts",
  "apps/web/scripts/recovery/unsupported-semantics.test.ts",
].sort();

export const RUNTIME_BINDING_PATHS = [
  "apps/web/scripts/recovery/canonical-runtime.ts",
  "apps/web/scripts/recovery/canonical-runtime.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.test.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.test.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.test.ts",
  "apps/web/scripts/recovery/vitest.config.ts",
].sort();

export type RuntimeModeAuthority = {
  mode: CanonicalMode;
  authority: "read-only-proposal" | "canonical-write" | "adoption";
  expiresAt: string;
  budgets: {
    connectMs: number;
    lockMs: number;
    statementMs: number;
    inspectionMs: number;
    fileMs: number;
    runMs: number;
    cleanupMs: number;
  };
};

export type RuntimeBindingEnvelope = {
  protocol: 1;
  purpose: typeof RUNTIME_BINDING_PURPOSE;
  issuedBy: "root";
  issuedAt: string;
  expiresAt: string;
  canonicalGrantSha256: string;
  canonicalMode: CanonicalMode;
  runtimeSource: {
    commit: string;
    treeSha256: string;
    files: Array<{ path: string; sha256: string }>;
  };
  dependencies: {
    p4Commit: string;
    p4TreeSha256: string;
    p2Commit: string;
    p2TreeSha256: string;
    lockfileSha256: string;
    nodeVersion: string;
    pnpmVersion: string;
    postgresVersion: string;
    drizzleKitVersion: string;
    drizzleOrmVersion: string;
  };
  target: {
    databaseName: string;
    databaseOid: string;
    role: string;
    sessionUser: string;
    databaseOwner: string;
    clientHost: string;
    clientPort: number;
    serverAddress: string;
    serverPort: number;
    serverVersionNum: string;
    serverIdentityAttestationSha256: string;
    databaseIdentitySha256: string;
  };
  evidenceBundle: {
    rootPath: string;
    manifestPath: string;
    manifestSha256: string;
    bundleSha256: string;
  };
  modeAuthorities: RuntimeModeAuthority[];
};

export type EvidenceReference = { path: string; sha256: string };
export type RuntimeEvidenceManifest = {
  protocol: 1;
  purpose: "slowlane-canonical-metadata-runtime-evidence";
  p2NativeReceipt: EvidenceReference;
  canonicalInputs: EvidenceReference[];
  catalogReferences: Array<{
    throughOrdinal: number;
    inventory: EvidenceReference;
    supplemental: EvidenceReference;
    receipt: EvidenceReference;
  }>;
  installerInfrastructure: {
    ddlSha256: string;
    inventory: EvidenceReference;
    supplemental: EvidenceReference;
    receipt: EvidenceReference;
  };
  admissibilityRecord: EvidenceReference;
  projectionSpecification: EvidenceReference;
};

export type RuntimeSourceObservation = {
  commit: string;
  treeSha256: string;
  p4Commit: string;
  p4TreeSha256: string;
  p2Commit: string;
  p2TreeSha256: string;
  lockfileSha256: string;
  nodeVersion: string;
  pnpmVersion: string;
  postgresVersion: string;
  drizzleKitVersion: string;
  drizzleOrmVersion: string;
  files: Array<{ path: string; sha256: string }>;
};

export type LoadedRuntimeEvidence = {
  envelope: RuntimeBindingEnvelope;
  manifest: RuntimeEvidenceManifest;
  artifacts: ReadonlyMap<string, string>;
  missingProofs: readonly string[];
};

const verifiedBundles = new WeakMap<object, string>();

function fail(message: string): never {
  throw new Error(`Canonical runtime evidence rejected: ${message}`);
}

function exactKeys(value: unknown, keys: readonly string[], label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  if (
    JSON.stringify(Object.keys(value).sort()) !==
    JSON.stringify([...keys].sort())
  )
    fail(`${label} has unknown or missing fields`);
}

function hash(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    fail(`${label} must be a lowercase SHA-256 digest`);
}

function inventoryDigest(
  files: Array<{ path: string; sha256: string }>,
): string {
  return sha256(
    stableJson(
      [...files].sort((left, right) => left.path.localeCompare(right.path)),
    ),
  );
}

function parseJson<T>(bytes: string, label: string): T {
  try {
    return JSON.parse(bytes) as T;
  } catch {
    fail(`${label} is not valid JSON`);
  }
}

function pathRef(value: unknown, label: string): EvidenceReference {
  exactKeys(value, ["path", "sha256"], label);
  const ref = value as EvidenceReference;
  if (
    typeof ref.path !== "string" ||
    isAbsolute(ref.path) ||
    ref.path.split(/[\\/]/u).some((part) => part === ".." || part === "") ||
    ref.path.startsWith(".")
  )
    fail(
      `${label} path is absolute, ambiguous, or traverses its evidence root`,
    );
  hash(ref.sha256, `${label} digest`);
  return ref;
}

export function canonicalInputPaths(): readonly string[] {
  return [
    ...CANONICAL_FILE_MANIFEST.map(
      ({ filename }) => `apps/web/drizzle/${filename}`,
    ),
    "apps/web/drizzle/meta/0000_snapshot.json",
    "apps/web/drizzle/meta/0001_snapshot.json",
    "apps/web/drizzle/meta/0002_snapshot.json",
    "apps/web/drizzle/meta/_journal.json",
  ].sort();
}

export function runtimeDatabaseIdentitySha256(
  target: RuntimeBindingEnvelope["target"],
): string {
  return sha256(
    stableJson({
      databaseName: target.databaseName,
      databaseOid: target.databaseOid,
      databaseOwner: target.databaseOwner,
      role: target.role,
      host: target.serverAddress,
      port: target.serverPort,
      serverVersionNum: target.serverVersionNum,
    }),
  );
}

export function validateRuntimeEnvelope(
  value: unknown,
  expected: {
    envelopeSha256: string;
    grantSha256: string;
    grant: CanonicalGrant;
    source: RuntimeSourceObservation;
    now: number;
  },
): RuntimeBindingEnvelope {
  exactKeys(
    value,
    [
      "protocol",
      "purpose",
      "issuedBy",
      "issuedAt",
      "expiresAt",
      "canonicalGrantSha256",
      "canonicalMode",
      "runtimeSource",
      "dependencies",
      "target",
      "evidenceBundle",
      "modeAuthorities",
    ],
    "runtime envelope",
  );
  const envelope = value as RuntimeBindingEnvelope;
  hash(expected.envelopeSha256, "expected envelope digest");
  hash(expected.grantSha256, "expected canonical grant digest");
  if (sha256(stableJson(envelope)) !== expected.envelopeSha256)
    fail("runtime envelope differs from its root-supplied digest");
  if (
    envelope.protocol !== 1 ||
    envelope.purpose !== RUNTIME_BINDING_PURPOSE ||
    envelope.issuedBy !== "root" ||
    envelope.canonicalGrantSha256 !== expected.grantSha256 ||
    envelope.canonicalMode !== expected.grant.mode
  )
    fail("envelope purpose, issuer, nested grant, or mode differs");
  if (
    !Number.isFinite(Date.parse(envelope.issuedAt)) ||
    !Number.isFinite(Date.parse(envelope.expiresAt)) ||
    Date.parse(envelope.issuedAt) > expected.now ||
    Date.parse(envelope.expiresAt) <= expected.now
  )
    fail("runtime envelope is outside its root-granted time window");
  exactKeys(
    envelope.runtimeSource,
    ["commit", "treeSha256", "files"],
    "runtime source",
  );
  if (
    envelope.runtimeSource.commit !== expected.source.commit ||
    envelope.runtimeSource.treeSha256 !== expected.source.treeSha256 ||
    JSON.stringify(envelope.runtimeSource.files) !==
      JSON.stringify(expected.source.files)
  )
    fail(
      "runtime source commit/tree/path hashes differ from the observed checkout",
    );
  if (
    JSON.stringify(
      envelope.runtimeSource.files.map(({ path }) => path).sort(),
    ) !== JSON.stringify(RUNTIME_BINDING_PATHS)
  )
    fail("runtime source path set differs from the exact 11-file allowlist");
  if (
    expected.source.p4Commit !== P4_SOURCE_COMMIT ||
    expected.source.p4TreeSha256 !== P4_SOURCE_TREE_SHA256 ||
    expected.source.p2Commit !== P2_SOURCE_COMMIT ||
    expected.source.p2TreeSha256 !== P2_SOURCE_TREE_SHA256 ||
    expected.source.lockfileSha256 !== PINNED_LOCKFILE_SHA256 ||
    expected.source.nodeVersion !== "24.22.1" ||
    expected.source.pnpmVersion !== "12.14.0" ||
    expected.source.postgresVersion !== "3.4.9" ||
    expected.source.drizzleKitVersion !== "0.31.11" ||
    expected.source.drizzleOrmVersion !== "0.44.7"
  )
    fail(
      "observed dependency/toolchain versions differ from the frozen runtime pins",
    );
  exactKeys(
    envelope.dependencies,
    [
      "p4Commit",
      "p4TreeSha256",
      "p2Commit",
      "p2TreeSha256",
      "lockfileSha256",
      "nodeVersion",
      "pnpmVersion",
      "postgresVersion",
      "drizzleKitVersion",
      "drizzleOrmVersion",
    ],
    "runtime dependencies",
  );
  for (const key of [
    "p4Commit",
    "p4TreeSha256",
    "p2Commit",
    "p2TreeSha256",
    "lockfileSha256",
    "nodeVersion",
    "pnpmVersion",
    "postgresVersion",
    "drizzleKitVersion",
    "drizzleOrmVersion",
  ] as const) {
    if (envelope.dependencies[key] !== expected.source[key])
      fail(`runtime dependency ${key} differs from the observed pin`);
  }
  exactKeys(
    envelope.target,
    [
      "databaseName",
      "databaseOid",
      "role",
      "sessionUser",
      "databaseOwner",
      "clientHost",
      "clientPort",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
      "serverIdentityAttestationSha256",
      "databaseIdentitySha256",
    ],
    "runtime target",
  );
  hash(
    envelope.target.serverIdentityAttestationSha256,
    "server identity attestation",
  );
  hash(envelope.target.databaseIdentitySha256, "runtime target identity");
  if (
    !/^\d+$/.test(envelope.target.databaseOid) ||
    BigInt(envelope.target.databaseOid) <= BigInt(0) ||
    !Number.isSafeInteger(envelope.target.clientPort) ||
    envelope.target.clientPort < 1 ||
    envelope.target.clientPort > 65535 ||
    !Number.isSafeInteger(envelope.target.serverPort) ||
    envelope.target.serverPort < 1 ||
    envelope.target.serverPort > 65535 ||
    !/^\d+$/.test(envelope.target.serverVersionNum)
  )
    fail("runtime target OID, port, or server version is invalid");
  if (
    envelope.target.clientHost !== "127.0.0.1" ||
    envelope.target.databaseName !== expected.grant.target.databaseName ||
    envelope.target.role !== expected.grant.target.role ||
    `${envelope.target.clientHost}:${envelope.target.clientPort}` !==
      expected.grant.target.host ||
    envelope.target.databaseIdentitySha256 !==
      expected.grant.target.databaseIdentitySha256 ||
    runtimeDatabaseIdentitySha256(envelope.target) !==
      envelope.target.databaseIdentitySha256
  )
    fail(
      "runtime target does not agree with the nested grant and P4 identity encoding",
    );
  if (
    !envelope.target.sessionUser ||
    envelope.target.sessionUser !== envelope.target.role ||
    !envelope.target.databaseOwner ||
    !envelope.target.serverAddress
  )
    fail(
      "root-attested target owner, session role, or server endpoint is absent",
    );
  exactKeys(
    envelope.evidenceBundle,
    ["rootPath", "manifestPath", "manifestSha256", "bundleSha256"],
    "evidence bundle reference",
  );
  if (
    isAbsolute(envelope.evidenceBundle.rootPath) ||
    envelope.evidenceBundle.rootPath
      .split(/[\\/]/u)
      .some((part) => part === ".." || part === "") ||
    !envelope.evidenceBundle.rootPath.startsWith(
      "apps/web/scripts/recovery/.work/canonical-runtime-evidence/",
    )
  )
    fail(
      "evidence bundle root is outside the fixed ignored evidence directory",
    );
  pathRef(
    {
      path: envelope.evidenceBundle.manifestPath,
      sha256: envelope.evidenceBundle.manifestSha256,
    },
    "evidence manifest",
  );
  hash(envelope.evidenceBundle.bundleSha256, "evidence bundle digest");
  if (
    !Array.isArray(envelope.modeAuthorities) ||
    envelope.modeAuthorities.length === 0
  )
    fail("runtime envelope has no explicit mode authority");
  const seenModes = new Set<CanonicalMode>();
  for (const authority of envelope.modeAuthorities) {
    exactKeys(
      authority,
      ["mode", "authority", "expiresAt", "budgets"],
      "mode authority",
    );
    if (seenModes.has(authority.mode)) fail("duplicate mode authority");
    seenModes.add(authority.mode);
    if (
      !["proposal", "fresh", "upgrade", "resume", "adopt"].includes(
        authority.mode,
      ) ||
      !["read-only-proposal", "canonical-write", "adoption"].includes(
        authority.authority,
      ) ||
      !Number.isFinite(Date.parse(authority.expiresAt)) ||
      Date.parse(authority.expiresAt) > Date.parse(envelope.expiresAt) ||
      Date.parse(authority.expiresAt) <= expected.now
    )
      fail("mode authority is malformed or exceeds envelope expiry");
    exactKeys(
      authority.budgets,
      [
        "connectMs",
        "lockMs",
        "statementMs",
        "inspectionMs",
        "fileMs",
        "runMs",
        "cleanupMs",
      ],
      "mode budgets",
    );
    for (const [key, amount] of Object.entries(authority.budgets)) {
      const parent =
        expected.grant.budgets[key as keyof typeof expected.grant.budgets];
      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        typeof parent !== "number" ||
        amount > parent
      )
        fail(`mode budget ${key} is unbounded or exceeds the nested grant`);
    }
    if (authority.mode !== expected.grant.mode)
      fail("runtime envelope authorizes a mode outside the nested grant");
    if (
      (authority.mode === "proposal" &&
        authority.authority !== "read-only-proposal") ||
      (authority.mode === "adopt" && authority.authority !== "adoption") ||
      (!new Set<CanonicalMode>(["proposal", "adopt"]).has(authority.mode) &&
        authority.authority !== "canonical-write")
    )
      fail("mode authority class does not match the requested mode");
  }
  return envelope;
}

export function parseRuntimeEvidenceManifest(
  value: unknown,
): RuntimeEvidenceManifest {
  exactKeys(
    value,
    [
      "protocol",
      "purpose",
      "p2NativeReceipt",
      "canonicalInputs",
      "catalogReferences",
      "installerInfrastructure",
      "admissibilityRecord",
      "projectionSpecification",
    ],
    "runtime evidence manifest",
  );
  const manifest = value as RuntimeEvidenceManifest;
  if (
    manifest.protocol !== 1 ||
    manifest.purpose !== "slowlane-canonical-metadata-runtime-evidence"
  )
    fail("evidence manifest protocol or purpose differs");
  pathRef(manifest.p2NativeReceipt, "P2 native receipt");
  if (
    !Array.isArray(manifest.canonicalInputs) ||
    manifest.canonicalInputs.length !== 17
  )
    fail("canonical evidence inventory must contain exactly 17 inputs");
  const inputs = manifest.canonicalInputs.map((ref, index) =>
    pathRef(ref, `canonical input ${index}`),
  );
  if (
    JSON.stringify(inputs.map(({ path }) => path).sort()) !==
    JSON.stringify(canonicalInputPaths())
  )
    fail(
      "canonical evidence input paths differ from the frozen 17-file inventory",
    );
  const inputByPath = new Map(
    inputs.map((reference) => [reference.path, reference]),
  );
  for (const file of CANONICAL_FILE_MANIFEST) {
    const path = `apps/web/drizzle/${file.filename}`;
    if (inputByPath.get(path)?.sha256 !== file.sha256)
      fail(
        `canonical SQL input hash differs from immutable manifest: ${file.filename}`,
      );
  }
  if (
    !Array.isArray(manifest.catalogReferences) ||
    manifest.catalogReferences.length !== 14
  )
    fail(
      "catalog reference set must contain empty prefix and all 13 canonical prefixes",
    );
  const expectedOrdinals = [
    -1,
    ...Array.from({ length: 13 }, (_, ordinal) => ordinal),
  ];
  for (let index = 0; index < manifest.catalogReferences.length; index += 1) {
    const entry = manifest.catalogReferences[index];
    exactKeys(
      entry,
      ["throughOrdinal", "inventory", "supplemental", "receipt"],
      "catalog reference",
    );
    if (entry.throughOrdinal !== expectedOrdinals[index])
      fail("catalog references are missing, duplicated, or reordered");
    pathRef(entry.inventory, "raw V2 inventory");
    pathRef(entry.supplemental, "supplemental catalog inventory");
    pathRef(entry.receipt, "catalog capture receipt");
  }
  exactKeys(
    manifest.installerInfrastructure,
    ["ddlSha256", "inventory", "supplemental", "receipt"],
    "installer infrastructure reference",
  );
  hash(manifest.installerInfrastructure.ddlSha256, "bootstrap DDL digest");
  if (
    manifest.installerInfrastructure.ddlSha256 !==
    sha256(stableJson(INSTALLER_BOOTSTRAP_DDL))
  )
    fail(
      "installer DDL reference is not bound to the frozen bootstrap DDL manifest",
    );
  pathRef(manifest.installerInfrastructure.inventory, "installer V2 inventory");
  pathRef(
    manifest.installerInfrastructure.supplemental,
    "installer supplemental inventory",
  );
  pathRef(
    manifest.installerInfrastructure.receipt,
    "installer fixture receipt",
  );
  pathRef(manifest.admissibilityRecord, "canonical file admissibility record");
  pathRef(manifest.projectionSpecification, "catalog projection specification");
  const referencePaths = collectEvidenceReferences(manifest).map(
    ({ path }) => path,
  );
  if (new Set(referencePaths).size !== referencePaths.length)
    fail("evidence manifest contains duplicate artifact paths");
  return manifest;
}

async function readContained(
  root: string,
  reference: EvidenceReference,
): Promise<string> {
  const absoluteRoot = await realpath(root);
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory())
    fail("evidence root must be a real directory, not a symlink");
  const candidate = resolve(absoluteRoot, reference.path);
  if (!candidate.startsWith(`${absoluteRoot}${sep}`))
    fail(`artifact path escaped evidence root: ${reference.path}`);
  const metadata = await lstat(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile())
    fail(`artifact is not a regular non-symlink file: ${reference.path}`);
  const actualPath = await realpath(candidate);
  if (!actualPath.startsWith(`${absoluteRoot}${sep}`))
    fail(`artifact realpath escaped evidence root: ${reference.path}`);
  const bytes = await readFile(actualPath, "utf8");
  if (sha256(bytes) !== reference.sha256)
    fail(`artifact bytes differ from manifest: ${reference.path}`);
  return bytes;
}

async function inventoryEvidenceTree(
  root: string,
  relativePath = "",
): Promise<string[]> {
  const absolute = relativePath ? resolve(root, relativePath) : root;
  const entries = await readdir(absolute, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const relative = relativePath
      ? `${relativePath}/${entry.name}`
      : entry.name;
    if (entry.isSymbolicLink())
      fail(`evidence tree contains a symbolic link: ${relative}`);
    if (entry.isDirectory()) {
      paths.push(...(await inventoryEvidenceTree(root, relative)));
    } else if (entry.isFile()) {
      paths.push(relative);
    } else {
      fail(`evidence tree contains a non-file entry: ${relative}`);
    }
  }
  return paths;
}

export async function loadRuntimeEvidence(input: {
  repoRoot: string;
  webRoot: string;
  envelope: RuntimeBindingEnvelope;
}): Promise<LoadedRuntimeEvidence> {
  const evidenceRoot = resolve(
    input.repoRoot,
    input.envelope.evidenceBundle.rootPath,
  );
  const manifestBytes = await readContained(evidenceRoot, {
    path: input.envelope.evidenceBundle.manifestPath,
    sha256: input.envelope.evidenceBundle.manifestSha256,
  });
  const manifest = parseRuntimeEvidenceManifest(
    parseJson<unknown>(manifestBytes, "runtime evidence manifest"),
  );
  const refs = collectEvidenceReferences(manifest);
  const refPaths = refs.map(({ path }) => path);
  if (new Set(refPaths).size !== refPaths.length)
    fail("evidence bundle contains duplicate artifact paths");
  const expectedTreePaths = [
    ...refPaths,
    input.envelope.evidenceBundle.manifestPath,
  ].sort();
  const actualTreePaths = (await inventoryEvidenceTree(evidenceRoot)).sort();
  if (stableJson(actualTreePaths) !== stableJson(expectedTreePaths))
    fail("evidence root contains missing or unreferenced files");
  const bundleDigest = sha256(
    stableJson({
      manifestSha256: input.envelope.evidenceBundle.manifestSha256,
      artifacts: refs.map(({ path, sha256: digest }) => ({
        path,
        sha256: digest,
      })),
    }),
  );
  if (bundleDigest !== input.envelope.evidenceBundle.bundleSha256)
    fail("complete evidence bundle digest differs from root envelope");
  const artifacts = new Map<string, string>();
  for (const reference of refs)
    artifacts.set(reference.path, await readContained(evidenceRoot, reference));
  for (const reference of manifest.canonicalInputs)
    artifacts.set(
      reference.path,
      await readSourceContained(input.repoRoot, reference),
    );
  const missingProofs = validateEvidenceArtifacts(
    manifest,
    artifacts,
    input.envelope,
  );
  const loaded: LoadedRuntimeEvidence = {
    envelope: input.envelope,
    manifest,
    artifacts,
    missingProofs: Object.freeze([...missingProofs]),
  };
  verifiedBundles.set(loaded, loadedEvidenceDigest(loaded));
  return loaded;
}

function loadedEvidenceDigest(value: LoadedRuntimeEvidence): string {
  return sha256(
    stableJson({
      envelope: value.envelope,
      manifest: value.manifest,
      artifacts: [...value.artifacts.entries()],
      missingProofs: value.missingProofs,
    }),
  );
}

export function isLoadedRuntimeEvidence(
  value: unknown,
): value is LoadedRuntimeEvidence {
  if (!value || typeof value !== "object") return false;
  const expected = verifiedBundles.get(value);
  if (!expected) return false;
  try {
    return loadedEvidenceDigest(value as LoadedRuntimeEvidence) === expected;
  } catch {
    return false;
  }
}

function collectEvidenceReferences(
  manifest: RuntimeEvidenceManifest,
): EvidenceReference[] {
  return [
    manifest.p2NativeReceipt,
    ...manifest.catalogReferences.flatMap(
      ({ inventory, supplemental, receipt }) => [
        inventory,
        supplemental,
        receipt,
      ],
    ),
    manifest.installerInfrastructure.inventory,
    manifest.installerInfrastructure.supplemental,
    manifest.installerInfrastructure.receipt,
    manifest.admissibilityRecord,
    manifest.projectionSpecification,
  ];
}

async function readSourceContained(
  root: string,
  reference: EvidenceReference,
): Promise<string> {
  const absoluteRoot = await realpath(root);
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory())
    fail("repository root must be a real directory, not a symlink");
  const candidate = resolve(absoluteRoot, reference.path);
  if (!candidate.startsWith(`${absoluteRoot}${sep}`))
    fail(`canonical input escaped repository root: ${reference.path}`);
  const metadata = await lstat(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile())
    fail(
      `canonical input is not a regular non-symlink file: ${reference.path}`,
    );
  const actualPath = await realpath(candidate);
  if (!actualPath.startsWith(`${absoluteRoot}${sep}`))
    fail(`canonical input realpath escaped repository root: ${reference.path}`);
  const bytes = await readFile(actualPath, "utf8");
  if (sha256(bytes) !== reference.sha256)
    fail(
      `canonical input bytes differ from evidence manifest: ${reference.path}`,
    );
  return bytes;
}

function validateEvidenceArtifacts(
  manifest: RuntimeEvidenceManifest,
  artifacts: ReadonlyMap<string, string>,
  envelope: RuntimeBindingEnvelope,
): string[] {
  const missing: string[] = [];
  const receipt = parseJson<Record<string, unknown>>(
    artifacts.get(manifest.p2NativeReceipt.path) ?? "",
    "P2 native receipt",
  );
  exactKeys(
    receipt,
    [
      "protocol",
      "status",
      "collectorCommit",
      "querySha256",
      "targetIdentitySha256",
      "serverIdentityAttestationSha256",
      "serverVersionNum",
      "serverAddress",
      "issuedBy",
      "reviewId",
      "proofStatus",
    ],
    "P2 native receipt",
  );
  if (
    receipt.protocol !== 1 ||
    receipt.status !== "native-query-controls-passed" ||
    receipt.collectorCommit !== P2_SOURCE_COMMIT ||
    typeof receipt.querySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(receipt.querySha256) ||
    typeof receipt.targetIdentitySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(receipt.targetIdentitySha256) ||
    receipt.serverIdentityAttestationSha256 !==
      envelope.target.serverIdentityAttestationSha256 ||
    receipt.serverVersionNum !== envelope.target.serverVersionNum ||
    receipt.serverAddress !== envelope.target.serverAddress ||
    receipt.issuedBy !== "root" ||
    typeof receipt.reviewId !== "string" ||
    receipt.reviewId.length === 0
  )
    fail(
      "P2 native receipt is incomplete or points at a different collector pin",
    );
  if (receipt.proofStatus !== "independently-root-ratified")
    missing.push("independently root-ratified P2 native collector receipt");
  for (const reference of manifest.catalogReferences) {
    const inventory = parseJson<CompleteCatalogInventoryV2>(
      artifacts.get(reference.inventory.path) ?? "",
      `catalog inventory ${reference.throughOrdinal}`,
    );
    const supplemental = parseJson<unknown>(
      artifacts.get(reference.supplemental.path) ?? "",
      `supplemental inventory ${reference.throughOrdinal}`,
    );
    const capture = parseJson<Record<string, unknown>>(
      artifacts.get(reference.receipt.path) ?? "",
      `catalog receipt ${reference.throughOrdinal}`,
    );
    try {
      assertCompleteCatalogV2(inventory);
    } catch {
      fail(
        `catalog reference ${reference.throughOrdinal} is not complete P2 V2 evidence`,
      );
    }
    const supplementalTarget = validateSupplementalInventory(supplemental);
    exactKeys(
      capture,
      [
        "protocol",
        "kind",
        "throughOrdinal",
        "inventorySha256",
        "supplementalSha256",
        "targetIdentitySha256",
        "collectorCommit",
        "canonicalManifestSha256",
        "sourceCommit",
        "serverVersionNum",
        "serverIdentityAttestationSha256",
        "serverAddress",
        "querySha256",
        "status",
        "proofStatus",
        "issuedBy",
        "reviewId",
      ],
      "catalog capture receipt",
    );
    if (
      capture.protocol !== 1 ||
      capture.kind !== "canonical-prefix-catalog" ||
      capture.throughOrdinal !== reference.throughOrdinal ||
      capture.inventorySha256 !== reference.inventory.sha256 ||
      capture.supplementalSha256 !== reference.supplemental.sha256 ||
      capture.status !== "complete" ||
      capture.collectorCommit !== P2_SOURCE_COMMIT ||
      capture.canonicalManifestSha256 !== CANONICAL_MANIFEST_SHA256 ||
      typeof capture.sourceCommit !== "string" ||
      capture.serverVersionNum !== envelope.target.serverVersionNum ||
      capture.serverAddress !== envelope.target.serverAddress ||
      capture.serverIdentityAttestationSha256 !==
        envelope.target.serverIdentityAttestationSha256 ||
      !/^[a-f0-9]{64}$/.test(String(capture.targetIdentitySha256 ?? "")) ||
      !/^[a-f0-9]{64}$/.test(String(capture.querySha256 ?? "")) ||
      capture.issuedBy !== "root" ||
      typeof capture.reviewId !== "string"
    )
      fail(
        `catalog reference ${reference.throughOrdinal} has inconsistent receipt linkage`,
      );
    if (capture.targetIdentitySha256 !== supplementalTarget.identitySha256)
      fail(
        `catalog reference ${reference.throughOrdinal} target identity differs from its supplemental capture`,
      );
    if (
      capture.proofStatus !== "independently-root-ratified" ||
      typeof capture.reviewId !== "string" ||
      capture.reviewId.length === 0
    )
      missing.push(
        `root-ratified catalog reference ${reference.throughOrdinal}`,
      );
  }
  const infrastructure = parseJson<Record<string, unknown>>(
    artifacts.get(manifest.installerInfrastructure.receipt.path) ?? "",
    "installer infrastructure receipt",
  );
  const infraInventory = parseJson<CompleteCatalogInventoryV2>(
    artifacts.get(manifest.installerInfrastructure.inventory.path) ?? "",
    "installer infrastructure inventory",
  );
  try {
    assertCompleteCatalogV2(infraInventory);
  } catch {
    fail("installer infrastructure inventory is not complete P2 V2 evidence");
  }
  const infraSupplement = validateSupplementalInventory(
    parseJson<unknown>(
      artifacts.get(manifest.installerInfrastructure.supplemental.path) ?? "",
      "installer supplemental inventory",
    ),
  );
  exactKeys(
    infrastructure,
    [
      "protocol",
      "kind",
      "ddlSha256",
      "inventorySha256",
      "supplementalSha256",
      "targetIdentitySha256",
      "serverIdentityAttestationSha256",
      "serverVersionNum",
      "serverAddress",
      "status",
      "proofStatus",
      "issuedBy",
      "reviewId",
    ],
    "installer infrastructure receipt",
  );
  if (
    infrastructure.protocol !== 1 ||
    infrastructure.kind !== "installer-infrastructure-fixture" ||
    infrastructure.ddlSha256 !== manifest.installerInfrastructure.ddlSha256 ||
    infrastructure.inventorySha256 !==
      manifest.installerInfrastructure.inventory.sha256 ||
    infrastructure.supplementalSha256 !==
      manifest.installerInfrastructure.supplemental.sha256 ||
    infrastructure.status !== "complete" ||
    infrastructure.serverIdentityAttestationSha256 !==
      envelope.target.serverIdentityAttestationSha256 ||
    infrastructure.serverVersionNum !== envelope.target.serverVersionNum ||
    infrastructure.serverAddress !== envelope.target.serverAddress ||
    infrastructure.targetIdentitySha256 !== infraSupplement.identitySha256 ||
    infrastructure.issuedBy !== "root" ||
    typeof infrastructure.reviewId !== "string" ||
    infrastructure.reviewId.length === 0
  )
    fail("installer infrastructure receipt linkage is inconsistent");
  if (infrastructure.proofStatus !== "independently-root-ratified")
    missing.push("independently reviewed installer infrastructure fixture");
  const admissibility = parseJson<Record<string, unknown>>(
    artifacts.get(manifest.admissibilityRecord.path) ?? "",
    "canonical admissibility record",
  );
  if (
    admissibility.protocol !== 1 ||
    !Array.isArray(admissibility.files) ||
    admissibility.files.length !== CANONICAL_FILE_MANIFEST.length
  )
    fail("canonical admissibility record must contain exactly 13 files");
  for (
    let ordinal = 0;
    ordinal < CANONICAL_FILE_MANIFEST.length;
    ordinal += 1
  ) {
    const entry = admissibility.files[ordinal] as Record<string, unknown>;
    const predecessor = manifest.catalogReferences.find(
      (reference) => reference.throughOrdinal === ordinal - 1,
    );
    exactKeys(
      entry,
      [
        "ordinal",
        "filename",
        "sha256",
        "reviewStatus",
        "reviewId",
        "reviewedBy",
        "predecessorThroughOrdinal",
        "predecessorCatalogSha256",
        "runtimePredicateSha256",
        "serverVersionNum",
        "extensionPreconditions",
      ],
      `admissibility entry ${ordinal}`,
    );
    if (
      !entry ||
      entry.ordinal !== ordinal ||
      entry.filename !== CANONICAL_FILE_MANIFEST[ordinal].filename ||
      entry.sha256 !== CANONICAL_FILE_MANIFEST[ordinal].sha256 ||
      entry.reviewStatus !== "transactional-whole-file-approved" ||
      typeof entry.reviewId !== "string" ||
      entry.reviewId.length === 0 ||
      typeof entry.reviewedBy !== "string" ||
      entry.reviewedBy.length === 0 ||
      entry.predecessorThroughOrdinal !== ordinal - 1 ||
      entry.predecessorCatalogSha256 !== predecessor?.inventory.sha256 ||
      entry.runtimePredicateSha256 !==
        manifest.projectionSpecification.sha256 ||
      entry.serverVersionNum !== envelope.target.serverVersionNum ||
      !Array.isArray(entry.extensionPreconditions)
    )
      fail(`canonical file ${ordinal} lacks exact independent review linkage`);
    if (ordinal === 9) {
      if (entry.extensionPreconditions.length !== 1)
        fail("canonical 0009 extension preconditions are absent or ambiguous");
      const extension = entry.extensionPreconditions[0] as Record<
        string,
        unknown
      >;
      exactKeys(
        extension,
        [
          "name",
          "beforePrefix",
          "afterPrefix",
          "schema",
          "version",
          "beforeState",
          "afterState",
          "sqlSha256",
          "controlFileSha256",
          "privilegeReviewId",
        ],
        "0009 pgcrypto precondition",
      );
      if (
        extension.name !== "pgcrypto" ||
        extension.beforePrefix !== 8 ||
        extension.afterPrefix !== 9 ||
        extension.schema !== "public" ||
        typeof extension.version !== "string" ||
        extension.version.length === 0 ||
        extension.beforeState !== "absent" ||
        extension.afterState !== "present" ||
        extension.sqlSha256 !== CANONICAL_FILE_MANIFEST[ordinal].sha256 ||
        typeof extension.controlFileSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(extension.controlFileSha256) ||
        typeof extension.privilegeReviewId !== "string" ||
        extension.privilegeReviewId.length === 0
      )
        fail(
          "canonical 0009 pgcrypto identity/schema/privilege assumptions are not concretely bound",
        );
    } else if (entry.extensionPreconditions.length !== 0) {
      fail(`canonical file ${ordinal} has unexpected extension preconditions`);
    }
  }
  if (admissibility.status !== "independently-root-ratified")
    missing.push("independent 13-file transactional admissibility review");
  const projection = parseJson<Record<string, unknown>>(
    artifacts.get(manifest.projectionSpecification.path) ?? "",
    "catalog projection specification",
  );
  if (
    projection.protocol !== 1 ||
    projection.status !== "independently-root-ratified"
  )
    missing.push(
      "independently root-ratified catalog projection specification",
    );
  if (missing.length > 0)
    missing.unshift(
      "runtime evidence bundle is incomplete for write/adoption admission",
    );
  return missing;
}

function validateSupplementalInventory(value: unknown): {
  identitySha256: string;
} {
  exactKeys(
    value,
    [
      "protocol",
      "target",
      "namespaces",
      "relations",
      "types",
      "routines",
      "triggers",
      "policies",
      "constraints",
      "collations",
      "operators",
      "operatorClasses",
      "operatorFamilies",
      "dependencies",
    ],
    "supplemental catalog inventory",
  );
  const supplement = value as Record<string, unknown>;
  if (supplement.protocol !== 1) fail("supplemental catalog protocol differs");
  for (const section of [
    "namespaces",
    "relations",
    "types",
    "routines",
    "triggers",
    "policies",
    "constraints",
    "collations",
    "operators",
    "operatorClasses",
    "operatorFamilies",
    "dependencies",
  ]) {
    if (!Array.isArray(supplement[section]))
      fail(`supplemental catalog section ${section} is missing`);
  }
  exactKeys(
    supplement.target,
    [
      "databaseName",
      "databaseOid",
      "sessionUser",
      "role",
      "databaseOwner",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
    ],
    "supplemental target identity",
  );
  const target = supplement.target as Record<string, unknown>;
  if (
    !/^\d+$/.test(String(target.databaseOid ?? "")) ||
    BigInt(String(target.databaseOid)) <= BigInt(0) ||
    typeof target.databaseName !== "string" ||
    typeof target.role !== "string" ||
    target.sessionUser !== target.role ||
    typeof target.databaseOwner !== "string" ||
    typeof target.serverAddress !== "string" ||
    !Number.isSafeInteger(target.serverPort) ||
    !/^\d+$/.test(String(target.serverVersionNum ?? ""))
  )
    fail(
      "supplemental target identity fields are malformed or role-inconsistent",
    );
  const identitySha256 = sha256(
    stableJson({
      databaseName: target.databaseName,
      databaseOid: target.databaseOid,
      databaseOwner: target.databaseOwner,
      role: target.role,
      host: target.serverAddress,
      port: target.serverPort,
      serverVersionNum: target.serverVersionNum,
    }),
  );
  return { identitySha256 };
}

export async function observeRuntimeSource(input: {
  cwd: string;
  webRoot: string;
}): Promise<RuntimeSourceObservation> {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: input.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const gitBytes = (args: string[]) =>
    execFileSync("git", args, {
      cwd: input.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const commit = git(["rev-parse", "HEAD"]);
  if (git(["status", "--porcelain", "--untracked-files=all"]) !== "")
    fail("source checkout has tracked or untracked drift");
  for (const dependency of [P4_SOURCE_COMMIT, P2_SOURCE_COMMIT]) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", dependency, "HEAD"], {
        cwd: input.cwd,
        stdio: "ignore",
      });
    } catch {
      fail(`required source dependency is not an ancestor: ${dependency}`);
    }
  }
  const commitInventory = (sourceCommit: string, paths: string[]) =>
    paths.map((path) => ({
      path,
      sha256: createHash("sha256")
        .update(gitBytes(["show", `${sourceCommit}:${path}`]))
        .digest("hex"),
    }));
  for (const [sourceCommit, paths] of [
    [P4_SOURCE_COMMIT, P4_SOURCE_PATHS],
    [P2_SOURCE_COMMIT, P2_SOURCE_PATHS],
  ] as const) {
    for (const path of paths) {
      const historical = gitBytes(["show", `${sourceCommit}:${path}`]);
      const loadedHead = gitBytes(["show", `HEAD:${path}`]);
      if (
        sourceCommit === P4_SOURCE_COMMIT &&
        path === "apps/web/scripts/recovery/vitest.config.ts"
      ) {
        const historicalText = historical.toString("utf8");
        const acceptedText = historicalText.replace(
          '      "scripts/recovery/canonical-grant.test.ts",\n',
          [
            '      "scripts/recovery/canonical-grant.test.ts",',
            '      "scripts/recovery/canonical-runtime.test.ts",',
            '      "scripts/recovery/canonical-runtime-evidence.test.ts",',
            '      "scripts/recovery/canonical-catalog-binding.test.ts",',
            '      "scripts/recovery/canonical-ledger-reader.test.ts",',
            '      "scripts/recovery/canonical-runtime-cli.test.ts",',
            "",
          ].join("\n"),
        );
        if (
          acceptedText === historicalText ||
          !loadedHead.equals(Buffer.from(acceptedText, "utf8"))
        )
          fail(
            "loaded Vitest config differs from the ratified test-suite delta",
          );
        continue;
      }
      if (
        createHash("sha256").update(historical).digest("hex") !==
        createHash("sha256").update(loadedHead).digest("hex")
      )
        fail(`loaded HEAD dependency bytes differ from reviewed pin: ${path}`);
    }
  }
  const p4TreeSha256 = inventoryDigest(
    commitInventory(P4_SOURCE_COMMIT, P4_SOURCE_PATHS),
  );
  const p2TreeSha256 = inventoryDigest(
    commitInventory(P2_SOURCE_COMMIT, P2_SOURCE_PATHS),
  );
  if (
    p4TreeSha256 !== P4_SOURCE_TREE_SHA256 ||
    p2TreeSha256 !== P2_SOURCE_TREE_SHA256
  )
    fail("P4 or P2 dependency tree differs from its reviewed pin");
  const files = [];
  for (const path of RUNTIME_BINDING_PATHS) {
    const bytes = await readFile(resolve(input.cwd, path));
    const committed = gitBytes(["show", `${commit}:${path}`]);
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      createHash("sha256").update(committed).digest("hex")
    )
      fail(`working source differs from committed bytes: ${path}`);
    files.push({ path, sha256: sha256(bytes) });
  }
  const treeSha256 = inventoryDigest(files);
  const lockfileSha256 = sha256(
    await readFile(resolve(input.cwd, "pnpm-lock.yaml"), "utf8"),
  );
  if (lockfileSha256 !== PINNED_LOCKFILE_SHA256)
    fail("workspace lockfile differs from the reviewed runtime dependency pin");
  const pnpmVersion = execFileSync("pnpm", ["--version"], {
    cwd: input.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const packageVersion = async (path: string) => {
    const pkg = parseJson<{ version?: string }>(
      await readFile(resolve(input.webRoot, path), "utf8"),
      path,
    );
    if (!pkg.version) fail(`installed package version is unavailable: ${path}`);
    return pkg.version;
  };
  return {
    commit,
    treeSha256,
    p4Commit: P4_SOURCE_COMMIT,
    p4TreeSha256,
    p2Commit: P2_SOURCE_COMMIT,
    p2TreeSha256,
    lockfileSha256,
    nodeVersion: process.versions.node,
    pnpmVersion,
    postgresVersion: await packageVersion("node_modules/postgres/package.json"),
    drizzleKitVersion: await packageVersion(
      "node_modules/drizzle-kit/package.json",
    ),
    drizzleOrmVersion: await packageVersion(
      "node_modules/drizzle-orm/package.json",
    ),
    files,
  };
}

export function validateRuntimeGrant(
  grant: CanonicalGrant,
  rawGrantSha256: string,
  source: RuntimeSourceObservation,
  now: number,
): void {
  validateCanonicalGrant(grant, {
    grantSha256: rawGrantSha256,
    sourceCommit: P4_SOURCE_COMMIT,
    sourceTreeSha256: P4_SOURCE_TREE_SHA256,
    mode: grant.mode,
    databaseIdentitySha256: grant.target.databaseIdentitySha256,
    now,
  });
  if (
    source.p4Commit !== P4_SOURCE_COMMIT ||
    source.p4TreeSha256 !== P4_SOURCE_TREE_SHA256
  )
    fail(
      "observed P4 source dependency differs from the original 12-path grant",
    );
}
