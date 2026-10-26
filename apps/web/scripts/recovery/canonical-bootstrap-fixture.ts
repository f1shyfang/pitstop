import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { resolve } from "node:path";
import {
  captureSupplementalCatalog,
  installerCatalogProjection,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import {
  acquirePostgresJsReservedSession,
  assertLocalTargetUrl,
  type CancelableQuery,
  type CanonicalSession,
  type PostgresJsFactory,
} from "./canonical-driver";
import {
  INSTALLER_BOOTSTRAP_DDL,
  INSTALLER_INFRASTRUCTURE_OBJECTS,
} from "./canonical-installer";
import { createCanonicalLedgerReaders } from "./canonical-ledger-reader";
import {
  CANONICAL_MANIFEST_SHA256,
  type OriginalLedgerSnapshot,
  stableJson,
} from "./canonical-protocol";
import { writeReferenceArtifactOnce } from "./canonical-reference-fixture";
import {
  P2_SOURCE_COMMIT,
  P2_SOURCE_TREE_SHA256,
  P4_SOURCE_COMMIT,
  P4_SOURCE_TREE_SHA256,
  PINNED_LOCKFILE_SHA256,
  runtimeDatabaseIdentitySha256,
} from "./canonical-runtime-evidence";
import {
  assertCompleteCatalogV2,
  type CompleteCatalogInventoryV2,
  captureCompleteCatalog,
} from "./catalog";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

export const BOOTSTRAP_FIXTURE_PURPOSE =
  "slowlane-metadata-bootstrap-fixture" as const;
export const BOOTSTRAP_FIXTURE_PLAN_SHA256 =
  "805b87cd5feee28cc88c28460862bde9112ff38e1a0626f4a464592e36413ab2" as const;
export const BOOTSTRAP_FAULT_TRIAL_PURPOSE =
  "slowlane-metadata-bootstrap-fault-trial" as const;
export const BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256 =
  "a472350129d256f6e5aaa7512bfd98e32da018ba41e77fcbc028c8e1226e3110" as const;
export const BOOTSTRAP_FAULT_TRIAL_KINDS = [
  "postgres-statement-timeout",
  "controller-deadline-cancel",
  "transport-cancel-unsettled",
  "transport-rollback-ack-lost",
] as const;
export type BootstrapFaultTrialKind =
  (typeof BOOTSTRAP_FAULT_TRIAL_KINDS)[number];
const BOOTSTRAP_FAULT_TRIAL_PROFILE = {
  protocol: 1,
  checkpoint: "post-bootstrap-profile-validated-before-fixture-mutation",
  stimulusSql: "SELECT pg_sleep(2)",
  stimulus: {
    "postgres-statement-timeout": {
      serverStatementTimeoutMs: 250,
      controllerDeadlineMs: 5_000,
    },
    "controller-deadline-cancel": {
      serverStatementTimeoutMs: 5_000,
      controllerDeadlineMs: 250,
    },
    "transport-cancel-unsettled": {
      serverStatementTimeoutMs: 500,
      controllerDeadlineMs: 250,
    },
    "transport-rollback-ack-lost": {
      failureLabel: "fixed-post-bootstrap-before-mutation",
    },
  },
  t2Observer: {
    query: "pg_stat_activity exact target PID and fixed stimulus only",
    pollMs: 25,
    deadlineMs: 1_500,
    postFaultControllerCapture: "not-attempted-T2-observer-trial",
  },
} as const;
export const BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256 = sha256(
  stableJson(BOOTSTRAP_FAULT_TRIAL_PROFILE),
);
export const BOOTSTRAP_FIXTURE_BASE_COMMIT =
  "2cd585f953f0ece5a73b8095004550f55f396dfd" as const;
export const BOOTSTRAP_FIXTURE_TARGET = {
  clientHost: "127.0.0.1",
  clientPort: 55432,
  databaseName: "slowlane_metadata_bootstrap_fixture_20261026",
  role: "slowlane_test",
  databaseOwner: "slowlane_test",
  serverVersionNum: "180006",
  pgcryptoAvailableVersion: "1.4",
  plpgsqlVersion: "1.0",
} as const;
export const BOOTSTRAP_FIXTURE_BUDGET_CAPS = {
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 15_000,
  captureMs: 30_000,
  controlMs: 20_000,
  overallMs: 180_000,
  artifactMs: 10_000,
  cleanupMs: 20_000,
} as const;
export const BOOTSTRAP_FIXTURE_SOURCE_PATHS = [
  "apps/web/scripts/recovery/canonical-bootstrap-fixture.ts",
  "apps/web/scripts/recovery/canonical-bootstrap-fixture.test.ts",
  "apps/web/scripts/recovery/canonical-bootstrap.postgres.integration.test.ts",
  "apps/web/scripts/recovery/vitest.canonical-bootstrap.config.ts",
] as const;
export const BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS = [
  "apps/web/package.json",
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-driver.ts",
  "apps/web/scripts/recovery/canonical-grant.ts",
  "apps/web/scripts/recovery/canonical-installer.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-protocol.ts",
  "apps/web/scripts/recovery/canonical-reference-fixture.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/catalog.ts",
  "apps/web/scripts/recovery/manifest.ts",
  "apps/web/scripts/recovery/unsupported-semantics.ts",
  "pnpm-lock.yaml",
] as const;

const ARTIFACT_ROOT =
  "apps/web/scripts/recovery/.work/canonical-bootstrap-evidence";
const FIXTURE_CONTROL_PROFILE = {
  immutable: [
    "UPDATE slowlane_install.installations",
    "DELETE FROM slowlane_install.installations",
    "UPDATE slowlane_install.executions",
    "DELETE FROM slowlane_install.executions",
  ],
  truncate: [
    "TRUNCATE TABLE slowlane_install.executions",
    "ALTER TABLE slowlane_install.executions DISABLE TRIGGER executions_no_truncate",
    "TRUNCATE TABLE slowlane_install.installations CASCADE",
  ],
  savepoints: [
    "installations_update",
    "installations_delete",
    "executions_update",
    "executions_delete",
    "executions_truncate",
    "installations_truncate",
  ],
} as const;
export const BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256 = sha256(
  stableJson(FIXTURE_CONTROL_PROFILE),
);
const EMPTY_SHAPE_HASH = sha256(
  stableJson({
    protocol: 1,
    namespacePresent: false,
    shape: { namespace: [], relations: [], columns: [], constraints: [] },
  }),
);
const PROFILE_SQL = {
  target: `
    SELECT d.oid::text AS database_oid, current_database() AS database_name,
           session_user AS session_user, current_user AS role,
           pg_get_userbyid(d.datdba) AS database_owner,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start
      FROM pg_database d WHERE d.datname = current_database()
  `,
  availableExtensions: `
    SELECT name, default_version, installed_version
      FROM pg_available_extensions WHERE name = 'pgcrypto'
     ORDER BY name
  `,
  otherSessions: `
    SELECT pid::text AS pid
      FROM pg_stat_activity
     WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND pid <> pg_backend_pid()
     ORDER BY pid
  `,
  internalTriggerConstraints: `
    SELECT t.oid::text AS trigger_oid,
           t.tgconstraint::text AS trigger_constraint_oid,
           t.tgfoid::text AS function_oid,
           fn_ns.nspname AS function_schema,
           fn.proname AS function_name,
           t.tgtype::integer AS event_bits,
           trigger_table.oid::text AS trigger_relation_oid,
           trigger_ns.nspname AS trigger_schema,
           trigger_table.relname AS trigger_table,
           c.oid::text AS constraint_oid,
           c.conname AS constraint_name,
           c.contype AS constraint_type,
           child.oid::text AS child_relation_oid,
           child_ns.nspname AS child_schema,
           child.relname AS child_table,
           ARRAY(SELECT a.attname
                   FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                  ORDER BY k.ord) AS child_columns,
           parent_ns.nspname AS parent_schema,
           parent.oid::text AS parent_relation_oid,
           parent.relname AS parent_table,
           ARRAY(SELECT a.attname
                   FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                  ORDER BY k.ord) AS parent_columns,
           idx_ns.nspname AS supporting_index_schema,
           idx.oid::text AS supporting_index_relation_oid,
           idx.relname AS supporting_index_name,
           c.conindid::text AS supporting_index_oid,
           ARRAY(SELECT a.attname
                   FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                  WHERE k.ord <= i.indnkeyatts AND k.attnum > 0
                  ORDER BY k.ord) AS supporting_index_columns
      FROM pg_trigger t
      JOIN pg_class trigger_table ON trigger_table.oid = t.tgrelid
      JOIN pg_namespace trigger_ns ON trigger_ns.oid = trigger_table.relnamespace
      LEFT JOIN pg_constraint c ON c.oid = t.tgconstraint
      LEFT JOIN pg_class child ON child.oid = c.conrelid
      LEFT JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
      LEFT JOIN pg_class parent ON parent.oid = c.confrelid
      LEFT JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
      LEFT JOIN pg_class idx ON idx.oid = c.conindid
      LEFT JOIN pg_namespace idx_ns ON idx_ns.oid = idx.relnamespace
      LEFT JOIN pg_index i ON i.indexrelid = c.conindid
      JOIN pg_proc fn ON fn.oid = t.tgfoid
      JOIN pg_namespace fn_ns ON fn_ns.oid = fn.pronamespace
     WHERE trigger_ns.nspname = 'slowlane_install'
       AND t.tgisinternal
     ORDER BY t.oid
  `,
} as const;

export type BootstrapFixtureBudgets = typeof BOOTSTRAP_FIXTURE_BUDGET_CAPS;
export type BootstrapFixtureGrant = {
  protocol: 1;
  purpose: typeof BOOTSTRAP_FIXTURE_PURPOSE;
  issuedBy: "root";
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  planSha256: typeof BOOTSTRAP_FIXTURE_PLAN_SHA256;
  sourceCommit: string;
  sourceFiles: Array<{ path: string; sha256: string }>;
  dependencyCommits: {
    runtimeCommit: typeof P4_SOURCE_COMMIT;
    runtimeTreeSha256: typeof P4_SOURCE_TREE_SHA256;
    collectorCommit: typeof P2_SOURCE_COMMIT;
    collectorTreeSha256: typeof P2_SOURCE_TREE_SHA256;
    files: Array<{ path: string; sha256: string }>;
  };
  toolchain: {
    node: "24.22.1";
    pnpm: "12.14.0";
    postgresJs: "3.4.9";
    drizzleOrm: "0.44.7";
    drizzleKit: "0.31.11";
    lockfileSha256: typeof PINNED_LOCKFILE_SHA256;
  };
  canonicalInputs: Array<{ filename: string; sha256: string }>;
  bootstrapDdlSha256: string;
  controlProfileSha256: string;
  budgets: Record<keyof BootstrapFixtureBudgets, number>;
  target: {
    clientHost: typeof BOOTSTRAP_FIXTURE_TARGET.clientHost;
    clientPort: typeof BOOTSTRAP_FIXTURE_TARGET.clientPort;
    databaseName: typeof BOOTSTRAP_FIXTURE_TARGET.databaseName;
    databaseOid: string;
    role: typeof BOOTSTRAP_FIXTURE_TARGET.role;
    databaseOwner: typeof BOOTSTRAP_FIXTURE_TARGET.databaseOwner;
    serverAddress: string;
    serverPort: number;
    serverVersionNum: typeof BOOTSTRAP_FIXTURE_TARGET.serverVersionNum;
    postmasterStart: string;
    serverIdentityAttestationSha256: string;
    emptyInventorySha256: string;
    emptySupplementalSha256: string;
    emptyOriginalLedgerSha256: string;
  };
};
export type BootstrapFaultTrialGrant = Omit<
  BootstrapFixtureGrant,
  "purpose" | "planSha256"
> & {
  purpose: typeof BOOTSTRAP_FAULT_TRIAL_PURPOSE;
  planSha256: typeof BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256;
  trialKind: BootstrapFaultTrialKind;
  trialProfileSha256: typeof BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256;
};

export type BootstrapFixtureResult = {
  runId: string;
  outcome: "observed-unreviewed";
  artifactRoot: string;
  sourceCommit: string;
  completedDdlStatements: number;
  completedControls: number;
  baselineInventorySha256: string;
  baselineSupplementalSha256: string;
  afterRollbackInventorySha256: string;
  afterRollbackSupplementalSha256: string;
};
export type BootstrapFaultTrialResult = {
  runId: string;
  outcome: "HOLD";
  trialKind: BootstrapFaultTrialKind;
  artifactRoot: string;
  expectedPredicatePassed: boolean;
  ddlAcknowledgements: number;
  outerRollbackAcknowledged: boolean;
  afterRollbackCaptured: boolean;
  sessionDiscard: {
    attempted: boolean;
    acknowledged: boolean;
    errorName: string | null;
  };
};

type Pin = { path: string; sha256: string };
type Profile = {
  databaseOid: string;
  databaseName: string;
  sessionUser: string;
  role: string;
  databaseOwner: string;
  serverAddress: string;
  serverPort: number;
  serverVersionNum: string;
  postmasterStart: string;
  pgcryptoAvailableVersion: string;
};
type Snapshot = {
  inventory: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
  internalTriggerConstraints: Array<Record<string, unknown>>;
  originalLedger: OriginalLedgerSnapshot;
  profile: Profile;
  inventorySha256: string;
  supplementalSha256: string;
  originalLedgerSha256: string;
  identitySha256: string;
};
type Artifact = { path: string; sha256: string; bytes: number };
type TrialSettlement = {
  status: "fulfilled" | "rejected";
  sqlState: string | null;
  message: string | null;
};
type FaultTrialTelemetry = {
  kind: BootstrapFaultTrialKind;
  checkpointReached: boolean;
  checkpointReachedAt: string | null;
  checkpointArtifactAcknowledged: boolean;
  checkpointArtifactSha256: string | null;
  intentionalPreMutationProbeReached: boolean;
  intentionalPreMutationProbePhase: string | null;
  stimulusDispatched: boolean;
  stimulusDispatchedAt: string | null;
  stimulusSettlement: TrialSettlement | null;
  stimulusSettlementAt: string | null;
  stimulusCancellationCause:
    | "user-request"
    | "server-statement-timeout"
    | "unknown"
    | null;
  controllerSettlement: TrialSettlement | null;
  controllerSettlementAt: string | null;
  controllerCancelRequested: boolean;
  controllerCancelRequestedAt: string | null;
  cancelForwarded: boolean | null;
  wrapperReleased: boolean;
  wrapperReleasedAt: string | null;
  outerRollbackIntercepted: boolean;
  outerRollbackInterceptedAt: string | null;
  rollbackServerSettlement: TrialSettlement | null;
  rollbackServerSettlementAt: string | null;
  rollbackControllerAcknowledgementWithheld: boolean;
  rollbackControllerAcknowledgementWithheldAt: string | null;
  observerReady: boolean;
  observerReadyAt: string | null;
  observerActiveQuerySeen: boolean;
  observerActiveQuerySeenAt: string | null;
  observerClosed: boolean;
  observerClosedAt: string | null;
  postFaultControllerCapture:
    | "not-attempted-T2-observer-trial"
    | "normal-capture-path";
};
type TxEvent = Record<string, unknown>;
type FixtureRows = {
  installations: Array<Record<string, unknown>>;
  executions: Array<Record<string, unknown>>;
};

function hold(message: string): never {
  throw new Error(`Canonical bootstrap fixture HOLD: ${message}`);
}

function exactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    hold(`${label} is malformed`);
  if (
    JSON.stringify(Object.keys(value).sort()) !==
    JSON.stringify([...expected].sort())
  )
    hold(`${label} has unknown or missing properties`);
}

function digest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    hold(`${label} must be a lowercase SHA-256 digest`);
}

function safeRunId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(value) ||
    value === "." ||
    value === ".."
  )
    hold("run ID is malformed or unsafe");
}

function validIpCidr(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  if (parts.length > 2) return false;
  const family = isIP(parts[0]);
  if (!family) return false;
  if (parts.length === 1) return true;
  if (!/^(0|[1-9][0-9]*)$/.test(parts[1])) return false;
  return Number(parts[1]) <= (family === 4 ? 32 : 128);
}

function expectedCanonicalInputs(): Array<{
  filename: string;
  sha256: string;
}> {
  return CANONICAL_MIGRATIONS.map(([filename, fileSha256]) => ({
    filename,
    sha256: fileSha256,
  }));
}

function exactSourcePins(
  repoRoot: string,
  sourceCommit: string,
  paths: readonly string[],
): Pin[] {
  return paths.map((path) => ({
    path,
    sha256: createHash("sha256")
      .update(
        execFileSync("git", ["show", `${sourceCommit}:${path}`], {
          cwd: repoRoot,
        }),
      )
      .digest("hex"),
  }));
}

function requireCleanSource(repoRoot: string): string {
  const status = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 5_000,
    },
  );
  if (status !== "") hold("source checkout has tracked or untracked drift");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
  if (!/^[a-f0-9]{40}$/.test(commit))
    hold("source checkout commit is malformed");
  for (const dependency of [P4_SOURCE_COMMIT, P2_SOURCE_COMMIT]) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", dependency, "HEAD"], {
        cwd: repoRoot,
        stdio: "ignore",
        timeout: 5_000,
      });
    } catch {
      hold(`required source dependency is not an ancestor: ${dependency}`);
    }
  }
  try {
    execFileSync(
      "git",
      ["merge-base", "--is-ancestor", BOOTSTRAP_FIXTURE_BASE_COMMIT, "HEAD"],
      { cwd: repoRoot, stdio: "ignore", timeout: 5_000 },
    );
  } catch {
    hold(
      "Stage A reviewed source base is not an ancestor of this fixture checkout",
    );
  }
  return commit;
}

async function installedToolVersions(
  webRoot: string,
): Promise<BootstrapFixtureGrant["toolchain"]> {
  const packageVersion = async (name: string) => {
    const value = JSON.parse(
      await readFile(
        resolve(webRoot, "node_modules", name, "package.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    if (typeof value.version !== "string")
      hold(`${name} package version is malformed`);
    return value.version;
  };
  const pnpm = execFileSync("pnpm", ["--version"], {
    cwd: webRoot,
    encoding: "utf8",
    timeout: 5_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  return {
    node: process.version.replace(/^v/, "") as "24.22.1",
    pnpm: pnpm as "12.14.0",
    postgresJs: (await packageVersion("postgres")) as "3.4.9",
    drizzleOrm: (await packageVersion("drizzle-orm")) as "0.44.7",
    drizzleKit: (await packageVersion("drizzle-kit")) as "0.31.11",
    lockfileSha256: sha256(
      await readFile(resolve(webRoot, "..", "..", "pnpm-lock.yaml"), "utf8"),
    ) as typeof PINNED_LOCKFILE_SHA256,
  };
}

export function validateBootstrapFixtureGrant(
  value: unknown,
  input: {
    now: number;
    currentSourceCommit: string;
    currentSourceFiles: Pin[];
    currentDependencyFiles: Pin[];
    currentToolchain: BootstrapFixtureGrant["toolchain"];
  },
): asserts value is BootstrapFixtureGrant {
  exactKeys(
    value,
    [
      "protocol",
      "purpose",
      "issuedBy",
      "runId",
      "issuedAt",
      "expiresAt",
      "cleanupExpiresAt",
      "planSha256",
      "sourceCommit",
      "sourceFiles",
      "dependencyCommits",
      "toolchain",
      "canonicalInputs",
      "bootstrapDdlSha256",
      "controlProfileSha256",
      "budgets",
      "target",
    ],
    "bootstrap fixture grant",
  );
  const grant = value as unknown as BootstrapFixtureGrant;
  if (
    grant.protocol !== 1 ||
    grant.purpose !== BOOTSTRAP_FIXTURE_PURPOSE ||
    grant.issuedBy !== "root" ||
    grant.planSha256 !== BOOTSTRAP_FIXTURE_PLAN_SHA256 ||
    grant.sourceCommit !== input.currentSourceCommit
  )
    hold("grant purpose, issuer, protocol or reviewed source commit differs");
  safeRunId(grant.runId);
  const issuedAt = Date.parse(grant.issuedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  const cleanupExpiresAt = Date.parse(grant.cleanupExpiresAt);
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(cleanupExpiresAt) ||
    issuedAt > input.now ||
    expiresAt <= input.now ||
    cleanupExpiresAt <= expiresAt
  )
    hold("grant validity or separate cleanup interval is invalid");
  if (stableJson(grant.sourceFiles) !== stableJson(input.currentSourceFiles))
    hold("grant source-file pins differ from clean HEAD bytes");
  if (
    grant.sourceFiles.length !== BOOTSTRAP_FIXTURE_SOURCE_PATHS.length ||
    grant.sourceFiles.some(
      (pin, index) => pin.path !== BOOTSTRAP_FIXTURE_SOURCE_PATHS[index],
    )
  )
    hold("grant source path set is not the exact four-file scope");
  for (const [index, pin] of grant.sourceFiles.entries()) {
    exactKeys(pin, ["path", "sha256"], `source pin ${index}`);
    digest(pin.sha256, `source pin ${index}`);
  }
  exactKeys(
    grant.dependencyCommits,
    [
      "runtimeCommit",
      "runtimeTreeSha256",
      "collectorCommit",
      "collectorTreeSha256",
      "files",
    ],
    "dependency pins",
  );
  if (
    grant.dependencyCommits.runtimeCommit !== P4_SOURCE_COMMIT ||
    grant.dependencyCommits.runtimeTreeSha256 !== P4_SOURCE_TREE_SHA256 ||
    grant.dependencyCommits.collectorCommit !== P2_SOURCE_COMMIT ||
    grant.dependencyCommits.collectorTreeSha256 !== P2_SOURCE_TREE_SHA256 ||
    stableJson(grant.dependencyCommits.files) !==
      stableJson(input.currentDependencyFiles)
  )
    hold(
      "runtime or collector dependency pins differ from the accepted source lineage",
    );
  if (
    grant.dependencyCommits.files.length !==
      BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS.length ||
    grant.dependencyCommits.files.some(
      (pin, index) => pin.path !== BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS[index],
    )
  )
    hold("dependency file path set is not exact");
  exactKeys(
    grant.toolchain,
    [
      "node",
      "pnpm",
      "postgresJs",
      "drizzleOrm",
      "drizzleKit",
      "lockfileSha256",
    ],
    "toolchain pins",
  );
  if (
    stableJson(grant.toolchain) !== stableJson(input.currentToolchain) ||
    stableJson(grant.toolchain) !==
      stableJson({
        node: "24.22.1",
        pnpm: "12.14.0",
        postgresJs: "3.4.9",
        drizzleOrm: "0.44.7",
        drizzleKit: "0.31.11",
        lockfileSha256: PINNED_LOCKFILE_SHA256,
      })
  )
    hold("runtime toolchain or lockfile differs from the pinned toolchain");
  if (
    stableJson(grant.canonicalInputs) !== stableJson(expectedCanonicalInputs())
  )
    hold(
      "canonical input prerequisite hashes differ from the immutable manifest",
    );
  if (
    grant.canonicalInputs.length !== CANONICAL_MIGRATIONS.length ||
    grant.canonicalInputs.some(
      (row, index) => row.filename !== CANONICAL_MIGRATIONS[index][0],
    )
  )
    hold("canonical input prerequisite set is incomplete or reordered");
  for (const [index, row] of grant.canonicalInputs.entries()) {
    exactKeys(row, ["filename", "sha256"], `canonical input ${index}`);
    digest(row.sha256, `canonical input ${index}`);
  }
  digest(grant.bootstrapDdlSha256, "bootstrap DDL hash");
  digest(grant.controlProfileSha256, "fixed control profile hash");
  if (
    grant.bootstrapDdlSha256 !== sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)) ||
    grant.controlProfileSha256 !== BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256
  )
    hold(
      "bootstrap DDL or append-only control profile differs from reviewed source",
    );
  exactKeys(
    grant.budgets,
    Object.keys(BOOTSTRAP_FIXTURE_BUDGET_CAPS),
    "fixture budgets",
  );
  for (const [key, cap] of Object.entries(BOOTSTRAP_FIXTURE_BUDGET_CAPS)) {
    const budget = grant.budgets[key as keyof BootstrapFixtureBudgets];
    if (!Number.isSafeInteger(budget) || budget <= 0 || budget > cap)
      hold(`budget ${key} is invalid or exceeds its fixed cap`);
  }
  exactKeys(
    grant.target,
    [
      "clientHost",
      "clientPort",
      "databaseName",
      "databaseOid",
      "role",
      "databaseOwner",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
      "postmasterStart",
      "serverIdentityAttestationSha256",
      "emptyInventorySha256",
      "emptySupplementalSha256",
      "emptyOriginalLedgerSha256",
    ],
    "root target attestation",
  );
  if (
    grant.target.clientHost !== BOOTSTRAP_FIXTURE_TARGET.clientHost ||
    grant.target.clientPort !== BOOTSTRAP_FIXTURE_TARGET.clientPort ||
    grant.target.databaseName !== BOOTSTRAP_FIXTURE_TARGET.databaseName ||
    grant.target.role !== BOOTSTRAP_FIXTURE_TARGET.role ||
    grant.target.databaseOwner !== BOOTSTRAP_FIXTURE_TARGET.databaseOwner ||
    grant.target.serverVersionNum !== BOOTSTRAP_FIXTURE_TARGET.serverVersionNum
  )
    hold(
      "client endpoint, database or PG18 owner profile differs from the fixed target",
    );
  if (
    !/^[1-9][0-9]*$/.test(grant.target.databaseOid) ||
    !validIpCidr(grant.target.serverAddress) ||
    !Number.isSafeInteger(grant.target.serverPort) ||
    grant.target.serverPort < 1 ||
    grant.target.serverPort > 65_535
  )
    hold(
      "root-attested database OID, raw server address/CIDR or port is malformed",
    );
  const postmasterStart = Date.parse(grant.target.postmasterStart);
  if (!Number.isFinite(postmasterStart) || postmasterStart > input.now)
    hold("postmaster start time is malformed or in the future");
  for (const [name, value] of Object.entries({
    serverIdentityAttestationSha256:
      grant.target.serverIdentityAttestationSha256,
    emptyInventorySha256: grant.target.emptyInventorySha256,
    emptySupplementalSha256: grant.target.emptySupplementalSha256,
    emptyOriginalLedgerSha256: grant.target.emptyOriginalLedgerSha256,
  }))
    digest(value, `target ${name}`);
}

type GrantValidationContext = Parameters<
  typeof validateBootstrapFixtureGrant
>[1];

export function validateBootstrapFaultTrialGrant(
  value: unknown,
  input: GrantValidationContext,
): asserts value is BootstrapFaultTrialGrant {
  exactKeys(
    value,
    [
      "protocol",
      "purpose",
      "issuedBy",
      "runId",
      "issuedAt",
      "expiresAt",
      "cleanupExpiresAt",
      "planSha256",
      "sourceCommit",
      "sourceFiles",
      "dependencyCommits",
      "toolchain",
      "canonicalInputs",
      "bootstrapDdlSha256",
      "controlProfileSha256",
      "budgets",
      "target",
      "trialKind",
      "trialProfileSha256",
    ],
    "bootstrap fault-trial grant",
  );
  const grant = value as unknown as BootstrapFaultTrialGrant;
  if (
    grant.protocol !== 1 ||
    grant.purpose !== BOOTSTRAP_FAULT_TRIAL_PURPOSE ||
    grant.issuedBy !== "root" ||
    grant.planSha256 !== BOOTSTRAP_FAULT_TRIAL_PLAN_SHA256 ||
    !BOOTSTRAP_FAULT_TRIAL_KINDS.includes(grant.trialKind) ||
    grant.trialProfileSha256 !== BOOTSTRAP_FAULT_TRIAL_PROFILE_SHA256
  )
    hold("fault-trial purpose, plan, profile or fixed kind differs");
  const {
    purpose: _purpose,
    planSha256: _planSha256,
    trialKind: _trialKind,
    trialProfileSha256: _trialProfileSha256,
    ...shared
  } = grant;
  validateBootstrapFixtureGrant(
    {
      ...shared,
      purpose: BOOTSTRAP_FIXTURE_PURPOSE,
      planSha256: BOOTSTRAP_FIXTURE_PLAN_SHA256,
    },
    input,
  );
}

function normalizeFaultTrialGrant(
  grant: BootstrapFaultTrialGrant,
): BootstrapFixtureGrant {
  const {
    purpose: _purpose,
    planSha256: _planSha256,
    trialKind: _trialKind,
    trialProfileSha256: _trialProfileSha256,
    ...shared
  } = grant;
  return {
    ...shared,
    purpose: BOOTSTRAP_FIXTURE_PURPOSE,
    planSha256: BOOTSTRAP_FIXTURE_PLAN_SHA256,
  };
}

type GrantFile = {
  grant: unknown;
  bytes: string;
  sha256: string;
};

async function readPrivateGrant(
  webRoot: string,
  runId: string,
): Promise<GrantFile> {
  safeRunId(runId);
  const root = resolve(
    webRoot,
    "scripts/recovery/.work/canonical-bootstrap-grants",
  );
  const physicalRoot = await realpath(root).catch(() =>
    hold("private bootstrap grant root is absent"),
  );
  if (physicalRoot !== root)
    hold("private bootstrap grant root traverses a symlink");
  const rootStat = await lstat(root);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (rootStat.mode & 0o777) !== 0o700 ||
    (typeof process.getuid === "function" && rootStat.uid !== process.getuid())
  )
    hold("bootstrap grant root must be an owned private physical directory");
  const grantPath = resolve(root, `${runId}.json`);
  const before = await lstat(grantPath).catch(() =>
    hold("root bootstrap grant file is absent"),
  );
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    (before.mode & 0o777) !== 0o600 ||
    (typeof process.getuid === "function" && before.uid !== process.getuid())
  )
    hold("bootstrap grant must be an owned private regular file");
  if (before.size <= 0 || before.size > 64 * 1024)
    hold("bootstrap grant file size is invalid");
  const bytes = await readFile(grantPath, "utf8");
  const after = await stat(grantPath);
  if (
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    after.size !== before.size ||
    (after.mode & 0o777) !== 0o600
  )
    hold("bootstrap grant changed while it was read");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes) as unknown;
  } catch {
    hold("bootstrap grant is not valid JSON");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).runId !== runId
  )
    hold("bootstrap grant run ID differs from its private filename");
  if (`${stableJson(parsed)}\n` !== bytes)
    hold("bootstrap grant bytes are not the exact canonical serialized JSON");
  return {
    grant: parsed,
    bytes,
    sha256: sha256(bytes),
  };
}

function sourceObservation(
  repoRoot: string,
  sourceCommit: string,
): { sourceFiles: Pin[]; dependencyFiles: Pin[] } {
  const sourceFiles = exactSourcePins(
    repoRoot,
    sourceCommit,
    BOOTSTRAP_FIXTURE_SOURCE_PATHS,
  );
  const dependencyFiles = exactSourcePins(
    repoRoot,
    sourceCommit,
    BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS,
  );
  return { sourceFiles, dependencyFiles };
}

async function createArtifactRoot(
  repoRoot: string,
  runId: string,
): Promise<string> {
  safeRunId(runId);
  const physicalRepo = await realpath(repoRoot);
  const parent = resolve(physicalRepo, ARTIFACT_ROOT);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if ((await realpath(parent)) !== parent)
    hold("bootstrap artifact root traverses a symlink");
  const parentStat = await lstat(parent);
  if (
    !parentStat.isDirectory() ||
    parentStat.isSymbolicLink() ||
    (parentStat.mode & 0o777) !== 0o700 ||
    (typeof process.getuid === "function" &&
      parentStat.uid !== process.getuid())
  )
    hold("bootstrap artifact root must be an owned private physical directory");
  const root = resolve(parent, runId);
  await mkdir(root, { recursive: false, mode: 0o700 });
  const rootStat = await lstat(root);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (rootStat.mode & 0o777) !== 0o700 ||
    (typeof process.getuid === "function" && rootStat.uid !== process.getuid())
  )
    hold(
      "bootstrap run artifact directory is not a private physical directory",
    );
  return root;
}

function exactRowKeys(
  row: unknown,
  keys: readonly string[],
  label: string,
): asserts row is Record<string, unknown> {
  exactKeys(row, keys, label);
}

function parseProfile(targetRows: unknown, availableRows: unknown): Profile {
  if (
    !Array.isArray(targetRows) ||
    targetRows.length !== 1 ||
    !Array.isArray(availableRows) ||
    availableRows.length !== 1
  )
    hold(
      "target or extension availability query returned an unexpected row count",
    );
  const target = targetRows[0];
  const available = availableRows[0];
  exactRowKeys(
    target,
    [
      "database_oid",
      "database_name",
      "session_user",
      "role",
      "database_owner",
      "server_address",
      "server_port",
      "server_version_num",
      "postmaster_start",
    ],
    "target profile row",
  );
  exactRowKeys(
    available,
    ["name", "default_version", "installed_version"],
    "pgcrypto availability row",
  );
  if (
    available.name !== "pgcrypto" ||
    available.default_version !==
      BOOTSTRAP_FIXTURE_TARGET.pgcryptoAvailableVersion ||
    available.installed_version !== null
  )
    hold(
      "pgcrypto availability differs from the uninstalled root-attested profile",
    );
  const databaseOid = String(target.database_oid ?? "");
  const serverPort = Number(target.server_port);
  const serverVersionNum = String(target.server_version_num ?? "");
  if (
    !/^[1-9][0-9]*$/.test(databaseOid) ||
    !Number.isSafeInteger(serverPort) ||
    serverPort < 1 ||
    serverPort > 65_535 ||
    !/^\d+$/.test(serverVersionNum) ||
    typeof target.postmaster_start !== "string"
  )
    hold(
      "live target identity contains malformed OID, port, version or postmaster time",
    );
  return {
    databaseOid,
    databaseName: String(target.database_name ?? ""),
    sessionUser: String(target.session_user ?? ""),
    role: String(target.role ?? ""),
    databaseOwner: String(target.database_owner ?? ""),
    serverAddress: String(target.server_address ?? ""),
    serverPort,
    serverVersionNum,
    postmasterStart: target.postmaster_start,
    pgcryptoAvailableVersion: String(available.default_version),
  };
}

function assertTargetProfile(
  profile: Profile,
  grant: BootstrapFixtureGrant,
): string {
  const target = grant.target;
  if (
    profile.databaseOid !== target.databaseOid ||
    profile.databaseName !== target.databaseName ||
    profile.sessionUser !== target.role ||
    profile.role !== target.role ||
    profile.databaseOwner !== target.databaseOwner ||
    profile.serverAddress !== target.serverAddress ||
    profile.serverPort !== target.serverPort ||
    profile.serverVersionNum !== target.serverVersionNum ||
    profile.postmasterStart !== target.postmasterStart ||
    profile.pgcryptoAvailableVersion !==
      BOOTSTRAP_FIXTURE_TARGET.pgcryptoAvailableVersion
  )
    hold(
      "live server/database identity differs from the independent root attestation",
    );
  return runtimeDatabaseIdentitySha256({
    databaseName: profile.databaseName,
    databaseOid: profile.databaseOid,
    databaseOwner: profile.databaseOwner,
    role: profile.role,
    sessionUser: profile.sessionUser,
    clientHost: target.clientHost,
    clientPort: target.clientPort,
    serverAddress: profile.serverAddress,
    serverPort: profile.serverPort,
    serverVersionNum: profile.serverVersionNum,
    serverIdentityAttestationSha256: target.serverIdentityAttestationSha256,
    databaseIdentitySha256: "",
  });
}

function sha(value: unknown): string {
  return sha256(stableJson(value));
}

function assertEmptyBaseline(
  snapshot: Snapshot,
  grant: BootstrapFixtureGrant,
): void {
  const sections = snapshot.inventory.sections as Record<string, unknown>;
  const expectedExtensions = [
    {
      name: "plpgsql",
      version: BOOTSTRAP_FIXTURE_TARGET.plpgsqlVersion,
      schema: "pg_catalog",
    },
  ];
  if (
    stableJson(snapshot.inventory.sections.schemas.map((row) => row.name)) !==
      stableJson(["public"]) ||
    stableJson(snapshot.inventory.sections.extensions) !==
      stableJson(expectedExtensions) ||
    snapshot.inventory.sections.drizzleInfrastructure.length !== 0 ||
    snapshot.inventory.sections.routines.some(
      (routine) => routine.schema !== "pg_catalog",
    ) ||
    snapshot.inventory.sections.extensionMembership.some(
      (member) => member.extension_name !== "plpgsql",
    ) ||
    stableJson(
      snapshot.supplemental.namespaces.map((row) => row.name).sort(),
    ) !== stableJson(["public"]) ||
    snapshot.originalLedger.rows.length !== 0 ||
    snapshot.internalTriggerConstraints.length !== 0 ||
    snapshot.originalLedger.schemaSha256 !== EMPTY_SHAPE_HASH
  )
    hold(
      "root target is not the exact empty public/plpgsql/Drizzle-free baseline",
    );
  for (const [section, rows] of Object.entries(sections)) {
    if (
      ["schemas", "extensions", "routines", "extensionMembership"].includes(
        section,
      )
    )
      continue;
    if (!Array.isArray(rows) || rows.length !== 0)
      hold(`empty target contains application objects in ${section}`);
  }
  for (const section of Object.keys(snapshot.supplemental) as Array<
    keyof SupplementalCatalogInventory
  >) {
    if (["protocol", "target", "namespaces"].includes(section)) continue;
    const rows = snapshot.supplemental[section];
    if (!Array.isArray(rows) || rows.length !== 0)
      hold(`empty target contains supplemental objects in ${section}`);
  }
  if (
    snapshot.inventorySha256 !== grant.target.emptyInventorySha256 ||
    snapshot.supplementalSha256 !== grant.target.emptySupplementalSha256 ||
    snapshot.originalLedgerSha256 !== grant.target.emptyOriginalLedgerSha256
  )
    hold(
      "raw empty inventory, supplemental inventory or original-ledger hash differs from pre-grant root attestation",
    );
}

async function captureSnapshot(input: {
  controller: RollbackController;
  grant: BootstrapFixtureGrant;
  readers: ReturnType<typeof createCanonicalLedgerReaders>;
  deadlineAt: number;
  label: string;
  clock: () => number;
}): Promise<Snapshot> {
  const query = (sql: string, parameters: readonly unknown[] = []) =>
    input.controller.query(
      sql,
      parameters,
      input.deadlineAt,
      `${input.label}-collector`,
    );
  const targetRows = await query(PROFILE_SQL.target);
  const availableRows = await query(PROFILE_SQL.availableExtensions);
  const profile = parseProfile(targetRows, availableRows);
  const identitySha256 = assertTargetProfile(profile, input.grant);
  const sessions = await query(PROFILE_SQL.otherSessions);
  if (sessions.length !== 0)
    hold(
      "unexpected concurrent target sessions invalidate exclusive fixture assumptions",
    );
  const inventory = await captureCompleteCatalog(query);
  assertCompleteCatalogV2(inventory);
  const supplemental = await captureSupplementalCatalog(query);
  const internalTriggerConstraints = await query(
    PROFILE_SQL.internalTriggerConstraints,
  );
  const originalLedger = await input.readers.readOriginalLedger(query);
  const result: Snapshot = {
    inventory,
    supplemental,
    internalTriggerConstraints,
    originalLedger,
    profile,
    inventorySha256: sha(inventory),
    supplementalSha256: sha(supplemental),
    originalLedgerSha256: sha(originalLedger),
    identitySha256,
  };
  assertDeadline(input.deadlineAt, input.clock, `${input.label} capture`);
  return result;
}

function assertDeadline(
  deadlineAt: number,
  clock: () => number,
  label: string,
): void {
  if (clock() >= deadlineAt) hold(`${label} deadline expired`);
}

type ControllerState =
  | "idle"
  | "read-only"
  | "write"
  | "rolled-back"
  | "unusable"
  | "discarded";
const SAVEPOINTS = FIXTURE_CONTROL_PROFILE.savepoints;

function latchSessionDiscard(session: CanonicalSession): CanonicalSession {
  let originalAttempt: Promise<void> | null = null;
  return {
    query: (sql, parameters) => session.query(sql, parameters),
    release: () => session.release(),
    discard: () => {
      if (!originalAttempt) {
        try {
          originalAttempt = Promise.resolve(session.discard());
        } catch (error) {
          originalAttempt = Promise.reject(error);
        }
      }
      return originalAttempt;
    },
    cancelCurrent: () => session.cancelCurrent(),
  };
}

function settlementRecord(
  status: "fulfilled" | "rejected",
  value: unknown,
): TrialSettlement {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    status,
    sqlState:
      typeof record.code === "string" && /^[A-Z0-9]{5}$/.test(record.code)
        ? record.code
        : null,
    message:
      value instanceof Error
        ? value.message.slice(0, 256)
        : typeof record.message === "string"
          ? record.message.slice(0, 256)
          : null,
  };
}

function classifyStimulusCancellationCause(
  value: unknown,
): "user-request" | "server-statement-timeout" | "unknown" {
  const settlement = settlementRecord("rejected", value);
  if (settlement.sqlState !== "57014" || !settlement.message) return "unknown";
  if (/canceling statement due to user request/i.test(settlement.message))
    return "user-request";
  if (/canceling statement due to statement timeout/i.test(settlement.message))
    return "server-statement-timeout";
  return "unknown";
}

function wrapFaultTrialFactory(
  factory: PostgresJsFactory,
  telemetry: FaultTrialTelemetry,
): PostgresJsFactory {
  return (connectionString, options) => {
    const root = factory(connectionString, options);
    let releaseControllerFacing: (() => void) | null = null;
    return {
      reserve: async () => {
        const reserved = await root.reserve();
        return {
          release: () => reserved.release(),
          unsafe(sql, parameters): CancelableQuery {
            const pending = reserved.unsafe(sql, parameters);
            if (sql === BOOTSTRAP_FAULT_TRIAL_PROFILE.stimulusSql) {
              telemetry.stimulusDispatched = true;
              telemetry.stimulusDispatchedAt = new Date().toISOString();
              void Promise.resolve(pending).then(
                (rows) => {
                  telemetry.stimulusSettlement = settlementRecord(
                    "fulfilled",
                    rows,
                  );
                  telemetry.stimulusSettlementAt = new Date().toISOString();
                },
                (error) => {
                  telemetry.stimulusSettlement = settlementRecord(
                    "rejected",
                    error,
                  );
                  telemetry.stimulusCancellationCause =
                    classifyStimulusCancellationCause(error);
                  telemetry.stimulusSettlementAt = new Date().toISOString();
                },
              );
              if (telemetry.kind === "transport-cancel-unsettled") {
                const withheld = new Promise<unknown[]>((_resolve, reject) => {
                  releaseControllerFacing = () =>
                    reject(
                      new Error(
                        "fault-trial controller settlement released after reserved session discard",
                      ),
                    );
                }) as CancelableQuery;
                Object.defineProperty(withheld, "cancel", {
                  configurable: false,
                  enumerable: false,
                  value: () => {
                    telemetry.controllerCancelRequested = true;
                    telemetry.controllerCancelRequestedAt =
                      new Date().toISOString();
                    telemetry.cancelForwarded = false;
                  },
                });
                void withheld.then(
                  (rows) => {
                    telemetry.controllerSettlement = settlementRecord(
                      "fulfilled",
                      rows,
                    );
                    telemetry.controllerSettlementAt = new Date().toISOString();
                  },
                  (error) => {
                    telemetry.controllerSettlement = settlementRecord(
                      "rejected",
                      error,
                    );
                    telemetry.controllerSettlementAt = new Date().toISOString();
                  },
                );
                return withheld;
              }
              const observed = Promise.resolve(pending).then(
                (rows) => rows,
                (error) => {
                  throw error;
                },
              ) as CancelableQuery;
              Object.defineProperty(observed, "cancel", {
                configurable: false,
                enumerable: false,
                value: () => {
                  telemetry.controllerCancelRequested = true;
                  telemetry.controllerCancelRequestedAt =
                    new Date().toISOString();
                  telemetry.cancelForwarded = true;
                  pending.cancel?.();
                },
              });
              void observed.then(
                (rows) => {
                  telemetry.controllerSettlement = settlementRecord(
                    "fulfilled",
                    rows,
                  );
                  telemetry.controllerSettlementAt = new Date().toISOString();
                },
                (error) => {
                  telemetry.controllerSettlement = settlementRecord(
                    "rejected",
                    error,
                  );
                  telemetry.controllerSettlementAt = new Date().toISOString();
                },
              );
              return observed;
            }
            if (
              telemetry.kind === "transport-rollback-ack-lost" &&
              telemetry.checkpointArtifactAcknowledged &&
              telemetry.intentionalPreMutationProbeReached &&
              telemetry.intentionalPreMutationProbePhase ===
                "fault-trial-transport-rollback-ack-lost" &&
              sql === "ROLLBACK" &&
              !telemetry.outerRollbackIntercepted
            ) {
              telemetry.outerRollbackIntercepted = true;
              telemetry.outerRollbackInterceptedAt = new Date().toISOString();
              const withheldAck = Promise.resolve(pending).then(
                (rows) => {
                  telemetry.rollbackServerSettlement = settlementRecord(
                    "fulfilled",
                    rows,
                  );
                  telemetry.rollbackServerSettlementAt =
                    new Date().toISOString();
                  telemetry.rollbackControllerAcknowledgementWithheld = true;
                  telemetry.rollbackControllerAcknowledgementWithheldAt =
                    new Date().toISOString();
                  throw new Error(
                    "fault-trial outer ROLLBACK acknowledgement withheld",
                  );
                },
                (error) => {
                  telemetry.rollbackServerSettlement = settlementRecord(
                    "rejected",
                    error,
                  );
                  telemetry.rollbackServerSettlementAt =
                    new Date().toISOString();
                  throw error;
                },
              ) as CancelableQuery;
              void withheldAck.catch(() => undefined);
              return withheldAck;
            }
            return pending;
          },
        };
      },
      end: async (endOptions) => {
        try {
          await root.end(endOptions);
        } finally {
          if (telemetry.kind === "transport-cancel-unsettled") {
            releaseControllerFacing?.();
            telemetry.wrapperReleased = true;
            telemetry.wrapperReleasedAt = new Date().toISOString();
          }
        }
      },
    };
  };
}

class RollbackController {
  private state: ControllerState = "idle";
  private busy = false;
  private readonly savepoints: string[] = [];
  private cleanupDeadlineAt: number | null = null;
  private cleanupMode = false;
  private discardAttempted = false;
  private discardAcknowledged = false;
  private discardErrorName: string | null = null;
  private pinnedBackendPid: number | null = null;
  readonly events: TxEvent[] = [];

  constructor(
    private readonly session: CanonicalSession,
    private readonly grant: BootstrapFixtureGrant,
    private readonly clock: () => number,
    private readonly wallClock: () => number,
  ) {}

  get backendPid(): number {
    if (this.pinnedBackendPid === null)
      hold("physical backend PID has not been pinned");
    return this.pinnedBackendPid;
  }

  async inspectInitialPid(deadlineAt: number): Promise<number> {
    if (this.state !== "idle" || this.pinnedBackendPid !== null)
      hold("initial backend PID inspection is out of order");
    this.assertUsable();
    this.busy = true;
    const attempt: TxEvent = {
      label: "initial-backend-pid",
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
    };
    this.events.push(attempt);
    try {
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      const pid = await this.readBackendPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
      attempt.rowCount = 1;
      this.pinnedBackendPid = pid;
      return pid;
    } catch (error) {
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      this.state = "unusable";
      throw error;
    } finally {
      this.busy = false;
    }
  }

  get currentState(): ControllerState {
    return this.state;
  }

  get cleanupDeadline(): number | null {
    return this.cleanupDeadlineAt;
  }

  get discardStatus(): {
    attempted: boolean;
    acknowledged: boolean;
    errorName: string | null;
  } {
    return {
      attempted: this.discardAttempted,
      acknowledged: this.discardAcknowledged,
      errorName: this.discardErrorName,
    };
  }

  startCleanupWindow(): number {
    if (this.cleanupDeadlineAt !== null) {
      this.cleanupMode = true;
      return this.cleanupDeadlineAt;
    }
    const started = this.clock();
    const remainingGrant =
      Date.parse(this.grant.cleanupExpiresAt) - this.wallClock();
    this.cleanupDeadlineAt = Math.min(
      started + this.grant.budgets.cleanupMs,
      started + Math.max(0, remainingGrant),
    );
    this.cleanupMode = true;
    return this.cleanupDeadlineAt;
  }

  private assertUsable(): void {
    if (
      this.state === "unusable" ||
      this.state === "discarded" ||
      this.state === "rolled-back"
    )
      hold(`session controller is terminal (${this.state})`);
    if (this.busy) hold("overlapping session operations are forbidden");
  }

  private checkTime(deadlineAt: number): number {
    const remaining = Math.floor(
      Math.min(
        this.grant.budgets.statementMs,
        deadlineAt - this.clock(),
        Date.parse(
          this.cleanupMode ? this.grant.cleanupExpiresAt : this.grant.expiresAt,
        ) - this.wallClock(),
      ),
    );
    if (remaining <= 0) hold("statement, overall or grant deadline expired");
    return remaining;
  }

  private async settleAfterCancel<T>(
    pending: Promise<T>,
    deadlineAt: number,
  ): Promise<boolean> {
    const remaining = Math.floor(
      Math.min(
        deadlineAt - this.clock(),
        Date.parse(this.grant.cleanupExpiresAt) - this.wallClock(),
      ),
    );
    if (remaining <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), remaining);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async raw(
    sql: string,
    parameters: readonly unknown[],
    deadlineAt: number,
  ): Promise<Array<Record<string, unknown>>> {
    const budget = this.checkTime(deadlineAt);
    let pending: ReturnType<CanonicalSession["query"]> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      pending = this.session.query(sql, parameters);
      const rows = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error("bootstrap fixture query deadline expired"));
          }, budget);
        }),
      ]);
      return rows;
    } catch (error) {
      if (timedOut && pending) {
        this.startCleanupWindow();
        try {
          this.session.cancelCurrent();
        } catch (cancelError) {
          this.state = "unusable";
          await this.discard(this.cleanupDeadlineAt ?? deadlineAt).catch(
            () => undefined,
          );
          hold(
            `query cancellation failed (${errorName(cancelError)}); discard acknowledged=${this.discardAcknowledged}`,
          );
        }
        const settled = await this.settleAfterCancel(
          pending,
          Math.max(
            this.clock(),
            (this.cleanupDeadlineAt ?? deadlineAt) -
              Math.max(1, Math.floor(this.grant.budgets.cleanupMs / 4)),
          ),
        );
        if (!settled) {
          this.state = "unusable";
          await this.discard(this.cleanupDeadlineAt ?? deadlineAt).catch(
            () => undefined,
          );
          hold(
            `query cancellation settlement is uncertain; discard acknowledged=${this.discardAcknowledged}`,
          );
        }
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async assertPid(deadlineAt: number): Promise<void> {
    this.checkTime(deadlineAt);
    let observed: number;
    try {
      observed = await this.readBackendPid(deadlineAt);
    } catch (error) {
      this.state = "unusable";
      throw error;
    }
    if (observed !== this.backendPid) {
      this.state = "unusable";
      this.startCleanupWindow();
      await this.discard(this.cleanupDeadlineAt ?? deadlineAt).catch(
        () => undefined,
      );
      hold("physical backend PID changed during rollback-only fixture");
    }
  }

  private async readBackendPid(deadlineAt: number): Promise<number> {
    this.checkTime(deadlineAt);
    const rows = await this.raw(
      "SELECT pg_backend_pid() AS pid",
      [],
      deadlineAt,
    );
    assertDeadline(deadlineAt, this.clock, "backend PID inspection");
    const pid = Number(rows[0]?.pid);
    if (!Number.isSafeInteger(pid) || pid <= 0)
      hold("backend PID query returned an invalid value");
    return pid;
  }

  private async dispatch(
    sql: string,
    parameters: readonly unknown[],
    deadlineAt: number,
    label: string,
  ): Promise<Array<Record<string, unknown>>> {
    this.assertUsable();
    if (
      /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ALTER\s+TABLE|TRUNCATE|CREATE)\b/i.test(
        sql,
      )
    )
      hold(
        "raw SQL transaction boundaries and DDL are forbidden through the generic query path",
      );
    this.busy = true;
    try {
      await this.assertPid(deadlineAt);
      assertDeadline(deadlineAt, this.clock, label);
      const startedAt = new Date(this.wallClock()).toISOString();
      const rows = await this.raw(sql, parameters, deadlineAt);
      await this.assertPid(deadlineAt);
      this.events.push({
        label,
        statementSha256: sha256(sql),
        statementBytes: Buffer.byteLength(sql),
        startedAt,
        acknowledgedAt: new Date(this.wallClock()).toISOString(),
        rowCount: rows.length,
        status: "acknowledged",
      });
      return rows;
    } catch (error) {
      this.events.push({
        label,
        statementSha256: sha256(sql),
        statementBytes: Buffer.byteLength(sql),
        status: "rejected-or-uncertain",
        errorName: errorName(error),
      });
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async query(
    sql: string,
    parameters: readonly unknown[],
    deadlineAt: number,
    label: string,
  ): Promise<Array<Record<string, unknown>>> {
    return this.dispatch(sql, parameters, deadlineAt, label);
  }

  async executeAllowedTruncate(
    sql: string,
    deadlineAt: number,
    label: string,
  ): Promise<Array<Record<string, unknown>>> {
    const allowed = new Map([
      ["TRUNCATE TABLE slowlane_install.executions", "executions_truncate"],
      [
        "TRUNCATE TABLE slowlane_install.installations CASCADE",
        "installations_truncate",
      ],
    ]);
    const expectedSavepoint = allowed.get(sql);
    if (
      this.state !== "write" ||
      !expectedSavepoint ||
      this.savepoints.at(-1) !== expectedSavepoint
    )
      hold("TRUNCATE is outside the two fixed append-only savepoint controls");
    this.assertUsable();
    this.busy = true;
    const attempt: TxEvent = {
      label,
      statementSha256: sha256(sql),
      statementBytes: Buffer.byteLength(sql),
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
    };
    this.events.push(attempt);
    try {
      await this.assertPid(deadlineAt);
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      const rows = await this.raw(sql, [], deadlineAt);
      await this.assertPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
      return rows;
    } catch (error) {
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  private async boundary(
    sql: string,
    deadlineAt: number,
    label: string,
  ): Promise<void> {
    this.assertUsable();
    this.busy = true;
    const attempt: TxEvent = {
      label,
      boundary: sql,
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
    };
    this.events.push(attempt);
    try {
      await this.assertPid(deadlineAt);
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      await this.raw(sql, [], deadlineAt);
      await this.assertPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
    } catch (error) {
      const dispatched = attempt.status !== "preflight";
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      if (dispatched) this.state = "unusable";
      throw error;
    } finally {
      this.busy = false;
    }
  }

  private async recoveryBoundary(
    sql: string,
    deadlineAt: number,
    label: string,
  ): Promise<void> {
    this.assertUsable();
    this.busy = true;
    const attempt: TxEvent = {
      label,
      boundary: sql,
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
      stateAwareRecovery: true,
    };
    this.events.push(attempt);
    try {
      // A trigger error leaves PostgreSQL in 25P02. Only fixed rollback
      // commands may run before a PID query can succeed again.
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      await this.raw(sql, [], deadlineAt);
      await this.assertPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
    } catch (error) {
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      if (attempt.status !== "not-dispatched") this.state = "unusable";
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async beginReadOnly(deadlineAt: number): Promise<void> {
    if (this.state !== "idle" && this.state !== "rolled-back")
      hold(
        "read-only baseline transaction cannot start from the current session state",
      );
    this.state = "idle";
    await this.boundary("BEGIN READ ONLY", deadlineAt, "begin-read-only");
    this.state = "read-only";
  }

  async beginWrite(deadlineAt: number): Promise<void> {
    if (this.state !== "idle" && this.state !== "rolled-back")
      hold(
        "bootstrap write transaction cannot start from the current session state",
      );
    this.state = "idle";
    await this.boundary("BEGIN", deadlineAt, "begin-bootstrap");
    this.state = "write";
  }

  async executeBootstrapDdl(
    statement: string,
    index: number,
    deadlineAt: number,
  ): Promise<void> {
    if (this.state !== "write" || INSTALLER_BOOTSTRAP_DDL[index] !== statement)
      hold("bootstrap DDL is not the exact next exported statement");
    this.busy = true;
    const attempt: TxEvent = {
      label: "bootstrap-ddl",
      ordinal: index,
      statementSha256: sha256(statement),
      statementBytes: Buffer.byteLength(statement),
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
    };
    this.events.push(attempt);
    try {
      await this.assertPid(deadlineAt);
      assertDeadline(deadlineAt, this.clock, "bootstrap DDL");
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      await this.raw(statement, [], deadlineAt);
      await this.assertPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
    } catch (error) {
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async createSavepoint(name: string, deadlineAt: number): Promise<void> {
    if (
      this.state !== "write" ||
      !SAVEPOINTS.includes(name as (typeof SAVEPOINTS)[number]) ||
      this.savepoints.includes(name)
    )
      hold("savepoint is outside the fixed append-only control plan");
    await this.boundary(`SAVEPOINT ${name}`, deadlineAt, `savepoint-${name}`);
    this.savepoints.push(name);
  }

  async rollbackToSavepoint(name: string, deadlineAt: number): Promise<void> {
    if (this.state !== "write" || this.savepoints.at(-1) !== name)
      hold("savepoint rollback is out of order");
    await this.recoveryBoundary(
      `ROLLBACK TO SAVEPOINT ${name}`,
      deadlineAt,
      `rollback-to-${name}`,
    );
  }

  async releaseSavepoint(name: string, deadlineAt: number): Promise<void> {
    if (this.state !== "write" || this.savepoints.at(-1) !== name)
      hold("savepoint release is out of order");
    await this.boundary(
      `RELEASE SAVEPOINT ${name}`,
      deadlineAt,
      `release-savepoint-${name}`,
    );
    this.savepoints.pop();
  }

  async executeOneControlDdl(sql: string, deadlineAt: number): Promise<void> {
    const onlyAllowed =
      "ALTER TABLE slowlane_install.executions DISABLE TRIGGER executions_no_truncate";
    if (
      this.state !== "write" ||
      sql !== onlyAllowed ||
      !this.savepoints.includes("installations_truncate")
    )
      hold(
        "only the savepoint-scoped executions TRUNCATE trigger disable is authorized",
      );
    this.busy = true;
    const attempt: TxEvent = {
      label: "savepoint-control-ddl",
      statementSha256: sha256(sql),
      statementBytes: Buffer.byteLength(sql),
      status: "preflight",
      startedAt: new Date(this.wallClock()).toISOString(),
    };
    this.events.push(attempt);
    try {
      await this.assertPid(deadlineAt);
      this.checkTime(deadlineAt);
      attempt.status = "dispatched";
      await this.raw(sql, [], deadlineAt);
      await this.assertPid(deadlineAt);
      attempt.status = "acknowledged";
      attempt.acknowledgedAt = new Date(this.wallClock()).toISOString();
    } catch (error) {
      attempt.status =
        attempt.status === "preflight"
          ? "not-dispatched"
          : "rejected-or-outcome-uncertain";
      attempt.errorName = errorName(error);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async rollbackOuter(deadlineAt: number): Promise<void> {
    if (this.state !== "write" && this.state !== "read-only")
      hold("outer ROLLBACK requested without an active fixture transaction");
    await this.recoveryBoundary("ROLLBACK", deadlineAt, "outer-rollback");
    this.savepoints.length = 0;
    this.state = "rolled-back";
  }

  async discard(deadlineAt: number): Promise<void> {
    if (this.state === "discarded") return;
    const remaining = Math.floor(deadlineAt - this.clock());
    if (remaining <= 0)
      hold("cleanup deadline expired before reserved-session discard");
    this.discardAttempted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = this.session.discard();
      const done = await Promise.race([
        pending.then(
          () => true,
          (error) => {
            this.discardErrorName = errorName(error);
            return false;
          },
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), remaining);
        }),
      ]);
      if (!done || this.clock() >= deadlineAt) {
        void pending.catch(() => undefined);
        this.state = "unusable";
        this.discardErrorName ??= "DiscardUnacknowledged";
        hold(
          "reserved-session discard was not acknowledged inside cleanup allowance",
        );
      }
      this.discardAcknowledged = true;
      this.state = "discarded";
    } catch (error) {
      this.state = "unusable";
      this.discardErrorName ??= errorName(error);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function errorName(error: unknown): string {
  return error && typeof error === "object" && "name" in error
    ? String(error.name)
    : "FixtureError";
}

function sanitizedSqlError(error: unknown): {
  code: string | null;
  message: string | null;
} {
  if (!error || typeof error !== "object") return { code: null, message: null };
  const record = error as Record<string, unknown>;
  return {
    code:
      typeof record.code === "string" && /^[A-Z0-9]{5}$/.test(record.code)
        ? record.code
        : null,
    message:
      typeof record.message === "string" && record.message.length <= 256
        ? record.message
        : null,
  };
}

const EXPECTED_TRIGGER_DEFINITIONS = {
  installations_immutable:
    "CREATE TRIGGER installations_immutable BEFORE DELETE OR UPDATE ON slowlane_install.installations FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
  installations_no_truncate:
    "CREATE TRIGGER installations_no_truncate BEFORE TRUNCATE ON slowlane_install.installations FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()",
  executions_immutable:
    "CREATE TRIGGER executions_immutable BEFORE DELETE OR UPDATE ON slowlane_install.executions FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()",
  executions_no_truncate:
    "CREATE TRIGGER executions_no_truncate BEFORE TRUNCATE ON slowlane_install.executions FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()",
} as const;
const TRIGGER_STATE_ENABLED = {
  installations_immutable: "O",
  installations_no_truncate: "O",
  executions_immutable: "O",
  executions_no_truncate: "O",
} as const;
const INSTALLER_COLUMNS = {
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
} as const;
const INSTALLER_CONSTRAINTS: Record<string, Record<string, string>> = {
  installations: {
    installations_pkey: "p",
    installations_manifest_sha256_check: "c",
    installations_origin_kind_check: "c",
    installations_origin_through_ordinal_check: "c",
    installations_attestation_sha256_check: "c",
    installations_original_ledger_sha256_check: "c",
    installations_origin_consistency_check: "c",
  },
  executions: {
    executions_installation_id_fkey: "f",
    executions_ordinal_check: "c",
    executions_file_sha256_check: "c",
    executions_previous_execution_sha256_check: "c",
    executions_execution_sha256_check: "c",
    executions_backend_pid_check: "c",
    executions_pkey: "p",
    executions_installation_id_execution_sha256_key: "u",
  },
};
const INSTALLER_NOT_NULL_COLUMNS = {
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
} as const;

function installerObjectInventory(
  inventory: CompleteCatalogInventoryV2,
): string[] {
  const sections = inventory.sections;
  const rows: string[] = [];
  for (const schema of sections.schemas) {
    if (schema.name === "slowlane_install")
      rows.push("schema:slowlane_install");
  }
  const tables = new Set<string>();
  for (const row of sections.tablesAndColumns) {
    if (row.schema === "slowlane_install") tables.add(String(row.name));
  }
  for (const table of tables) rows.push(`table:slowlane_install.${table}`);
  for (const row of sections.constraints) {
    if (row.schema === "slowlane_install" && row.kind !== "n")
      rows.push(`constraint:slowlane_install.${String(row.name)}`);
  }
  for (const row of sections.indexes) {
    if (row.schema === "slowlane_install")
      rows.push(`index:slowlane_install.${String(row.name)}`);
  }
  for (const row of sections.routines) {
    if (row.schema === "slowlane_install")
      rows.push(
        `function:slowlane_install.${String(row.name)}(${String(row.identity_arguments)})`,
      );
  }
  for (const row of sections.triggers) {
    if (row.schema === "slowlane_install")
      rows.push(`trigger:slowlane_install.${String(row.name)}`);
  }
  for (const section of [
    "enums",
    "userTypes",
    "sequences",
    "views",
    "policies",
  ] as const) {
    if (sections[section].some((row) => row.schema === "slowlane_install"))
      hold(`unexpected installer object in ${section}`);
  }
  if (
    sections.extensionMembership.some(
      (row) => row.object_schema === "slowlane_install",
    )
  )
    hold("installer infrastructure unexpectedly belongs to an extension");
  return rows.sort();
}

function assertInstallerInfrastructure(
  inventory: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
  present: boolean,
  triggerState: Record<string, "O" | "D"> = TRIGGER_STATE_ENABLED,
  internalTriggerConstraints: Array<Record<string, unknown>> = [],
): void {
  assertInternalTriggerConstraintBindings(
    inventory,
    supplemental,
    internalTriggerConstraints,
    present,
  );
  const objects = installerObjectInventory(inventory);
  const expected = present ? [...INSTALLER_INFRASTRUCTURE_OBJECTS].sort() : [];
  if (stableJson(objects) !== stableJson(expected))
    hold(
      `captured bootstrap object inventory differs from exported infrastructure: ${objects.join(",")}`,
    );
  const inInstallerSchema = <T extends Record<string, unknown>>(rows: T[]) =>
    rows.filter((row) => row.schema === "slowlane_install");
  const installerNamespaces = supplemental.namespaces.filter(
    (row) => row.name === "slowlane_install",
  );
  if (!present) {
    if (
      installerNamespaces.length !== 0 ||
      supplemental.relations.some((row) => row.schema === "slowlane_install") ||
      supplemental.types.some((row) => row.schema === "slowlane_install") ||
      supplemental.routines.some((row) => row.schema === "slowlane_install") ||
      supplemental.triggers.some((row) => row.schema === "slowlane_install") ||
      supplemental.policies.some((row) => row.schema === "slowlane_install") ||
      supplemental.constraints.some(
        (row) => row.schema === "slowlane_install",
      ) ||
      supplemental.collations.some(
        (row) => row.schema === "slowlane_install",
      ) ||
      supplemental.operators.some((row) => row.schema === "slowlane_install") ||
      supplemental.operatorClasses.some(
        (row) => row.schema === "slowlane_install",
      ) ||
      supplemental.operatorFamilies.some(
        (row) => row.schema === "slowlane_install",
      )
    )
      hold("empty catalog contains objects in slowlane_install");
    return;
  }

  if (
    installerNamespaces.length !== 1 ||
    installerNamespaces[0]?.owner !== BOOTSTRAP_FIXTURE_TARGET.databaseOwner ||
    installerNamespaces[0]?.acl !== null ||
    !/^\d+$/.test(String(installerNamespaces[0]?.namespace_oid ?? ""))
  )
    hold(
      "installer namespace identity or ownership differs from the exact fixture profile",
    );

  const relationRows = inInstallerSchema(supplemental.relations);
  const expectedRelations = new Map([
    ["executions|r", null],
    [
      "executions_installation_id_execution_sha256_key|i",
      "slowlane_install.executions",
    ],
    ["executions_pkey|i", "slowlane_install.executions"],
    ["installations|r", null],
    ["installations_pkey|i", "slowlane_install.installations"],
  ]);
  if (relationRows.length !== expectedRelations.size)
    hold(
      "installer relation closure is not the exact PG18 table/index profile",
    );
  const seenRelations = new Set<string>();
  for (const row of relationRows) {
    exactKeys(
      row,
      [
        "schema",
        "object_oid",
        "name",
        "kind",
        "persistence",
        "owner",
        "acl",
        "row_security",
        "force_row_security",
        "owner_reference",
      ],
      "installer supplemental relation",
    );
    const key = `${String(row.name)}|${String(row.kind)}`;
    if (
      !expectedRelations.has(key) ||
      seenRelations.has(key) ||
      row.schema !== "slowlane_install" ||
      !/^\d+$/.test(String(row.object_oid)) ||
      row.persistence !== "p" ||
      row.owner !== BOOTSTRAP_FIXTURE_TARGET.databaseOwner ||
      row.acl !== null ||
      row.row_security !== false ||
      row.force_row_security !== false ||
      row.owner_reference !== expectedRelations.get(key)
    )
      hold(`unexpected installer relation identity/profile: ${key}`);
    seenRelations.add(key);
  }

  const expectedTypes = new Map([
    ["_executions|b", null],
    ["_installations|b", null],
    ["executions|c", "executions"],
    ["installations|c", "installations"],
  ]);
  const typeRows = inInstallerSchema(supplemental.types);
  if (typeRows.length !== expectedTypes.size)
    hold(
      "installer type closure is not the exact PG18 composite/array profile",
    );
  const seenTypes = new Set<string>();
  for (const row of typeRows) {
    exactKeys(
      row,
      [
        "schema",
        "object_oid",
        "name",
        "kind",
        "owner",
        "acl",
        "not_null",
        "default_expr",
        "relation_name",
      ],
      "installer supplemental type",
    );
    const key = `${String(row.name)}|${String(row.kind)}`;
    if (
      !expectedTypes.has(key) ||
      seenTypes.has(key) ||
      row.schema !== "slowlane_install" ||
      !/^\d+$/.test(String(row.object_oid)) ||
      row.owner !== BOOTSTRAP_FIXTURE_TARGET.databaseOwner ||
      row.acl !== null ||
      row.not_null !== false ||
      row.default_expr !== null ||
      row.relation_name !== expectedTypes.get(key)
    )
      hold(`unexpected installer type identity/profile: ${key}`);
    seenTypes.add(key);
  }

  const columnRows = inventory.sections.tablesAndColumns.filter(
    (row) => row.schema === "slowlane_install",
  );
  const expectedColumns = new Map<
    string,
    { type: string; notNull: boolean; defaultExpr: unknown }
  >();
  for (const [table, columns] of Object.entries(INSTALLER_COLUMNS)) {
    for (const [column, type, notNull, defaultExpr] of columns) {
      expectedColumns.set(`${table}.${column}`, { type, notNull, defaultExpr });
    }
  }
  if (columnRows.length !== expectedColumns.size)
    hold("installer column inventory is not the exact exported DDL shape");
  const seenColumns = new Set<string>();
  for (const row of columnRows) {
    exactKeys(
      row,
      [
        "schema",
        "name",
        "kind",
        "persistence",
        "row_security",
        "force_row_security",
        "ordinal",
        "column_name",
        "type",
        "not_null",
        "default_expr",
        "identity_kind",
        "generated_kind",
        "collation",
      ],
      "installer P2 table column",
    );
    const key = `${String(row.name)}.${String(row.column_name)}`;
    const shape = expectedColumns.get(key);
    if (
      !shape ||
      seenColumns.has(key) ||
      row.schema !== "slowlane_install" ||
      row.kind !== "r" ||
      row.persistence !== "p" ||
      row.row_security !== false ||
      row.force_row_security !== false ||
      row.type !== shape.type ||
      row.not_null !== shape.notNull ||
      row.default_expr !== shape.defaultExpr ||
      row.identity_kind !== "" ||
      row.generated_kind !== "" ||
      row.collation !== (shape.type === "text" ? "default" : null)
    )
      hold(`installer column differs from its exact DDL shape: ${key}`);
    seenColumns.add(key);
  }

  const explicitConstraintKeys = new Set<string>();
  for (const [table, names] of Object.entries(INSTALLER_CONSTRAINTS)) {
    for (const [name, kind] of Object.entries(names))
      explicitConstraintKeys.add(`${table}.${name}|${kind}`);
  }
  const notNullKeys = new Set<string>();
  for (const [table, columns] of Object.entries(INSTALLER_NOT_NULL_COLUMNS)) {
    for (const column of columns)
      notNullKeys.add(`${table}.${table}_${column}_not_null|n`);
  }
  const expectedConstraintNoInherit = new Map<string, boolean>();
  for (const [table, constraints] of Object.entries(INSTALLER_CONSTRAINTS)) {
    for (const [name, kind] of Object.entries(constraints)) {
      const key = `${table}.${name}|${kind}`;
      expectedConstraintNoInherit.set(
        key,
        kind === "p" || kind === "u" || kind === "f",
      );
    }
  }
  for (const key of notNullKeys) expectedConstraintNoInherit.set(key, false);
  const expectedConstraintColumns: Record<string, string[]> = {
    "installations.installations_pkey|p": ["installation_id"],
    "installations.installations_manifest_sha256_check|c": ["manifest_sha256"],
    "installations.installations_origin_kind_check|c": ["origin_kind"],
    "installations.installations_origin_through_ordinal_check|c": [
      "origin_through_ordinal",
    ],
    "installations.installations_attestation_sha256_check|c": [
      "attestation_sha256",
    ],
    "installations.installations_original_ledger_sha256_check|c": [
      "original_ledger_sha256",
    ],
    "installations.installations_origin_consistency_check|c": [
      "origin_kind",
      "origin_through_ordinal",
      "attestation_sha256",
      "original_ledger_sha256",
    ],
    "executions.executions_installation_id_fkey|f": ["installation_id"],
    "executions.executions_ordinal_check|c": ["ordinal"],
    "executions.executions_file_sha256_check|c": ["file_sha256"],
    "executions.executions_previous_execution_sha256_check|c": [
      "previous_execution_sha256",
    ],
    "executions.executions_execution_sha256_check|c": ["execution_sha256"],
    "executions.executions_backend_pid_check|c": ["backend_pid"],
    "executions.executions_pkey|p": ["installation_id", "ordinal"],
    "executions.executions_installation_id_execution_sha256_key|u": [
      "installation_id",
      "execution_sha256",
    ],
  };
  const p2Constraints = inventory.sections.constraints.filter(
    (row) => row.schema === "slowlane_install",
  );
  const supplementalConstraints = inInstallerSchema(supplemental.constraints);
  if (
    p2Constraints.length !== explicitConstraintKeys.size + notNullKeys.size ||
    supplementalConstraints.length !== p2Constraints.length ||
    expectedConstraintNoInherit.size !== p2Constraints.length
  )
    hold(
      "installer constraints are not the exact PG18 explicit/NOT NULL closure",
    );
  const supplementalConstraintByIdentity = new Map<
    string,
    Record<string, unknown>
  >();
  for (const row of supplementalConstraints) {
    exactKeys(
      row,
      [
        "schema",
        "table_name",
        "constraint_oid",
        "name",
        "kind",
        "definition",
        "deferrable",
        "initially_deferred",
        "validated",
        "is_local",
        "inheritance_count",
        "no_inherit",
        "nulls_not_distinct",
      ],
      "installer supplemental constraint",
    );
    const key = `${String(row.table_name)}.${String(row.name)}|${String(row.kind)}`;
    const isExplicit = explicitConstraintKeys.has(key);
    const isNotNull = notNullKeys.has(key);
    if (
      (!isExplicit && !isNotNull) ||
      supplementalConstraintByIdentity.has(key) ||
      row.schema !== "slowlane_install" ||
      !/^\d+$/.test(String(row.constraint_oid)) ||
      typeof row.definition !== "string" ||
      !row.definition ||
      row.deferrable !== false ||
      row.initially_deferred !== false ||
      row.validated !== true ||
      row.is_local !== true ||
      row.inheritance_count !== 0 ||
      row.no_inherit !== expectedConstraintNoInherit.get(key) ||
      row.nulls_not_distinct !==
        (row.kind === "p" || row.kind === "u" ? false : null) ||
      (isNotNull &&
        row.definition !==
          `NOT NULL ${String(row.name).slice(String(row.table_name).length + 1, -9)}`)
    )
      hold(`installer constraint identity/profile is unexpected: ${key}`);
    supplementalConstraintByIdentity.set(key, row);
  }
  const p2ConstraintByIdentity = new Map<string, Record<string, unknown>>();
  for (const row of p2Constraints) {
    const key = `${String(row.table_name)}.${String(row.name)}|${String(row.kind)}`;
    const supplementalRow = supplementalConstraintByIdentity.get(key);
    const expectedColumns =
      expectedConstraintColumns[key] ??
      (() => {
        for (const [table, columns] of Object.entries(
          INSTALLER_NOT_NULL_COLUMNS,
        )) {
          for (const column of columns) {
            if (key === `${table}.${table}_${column}_not_null|n`)
              return [column];
          }
        }
        return null;
      })();
    if (
      !supplementalRow ||
      p2ConstraintByIdentity.has(key) ||
      !expectedColumns ||
      stableJson(row.columns) !== stableJson(expectedColumns) ||
      supplementalRow.definition !== row.definition ||
      supplementalRow.deferrable !== row.deferrable ||
      supplementalRow.initially_deferred !== row.initially_deferred ||
      supplementalRow.validated !== row.validated
    )
      hold(`P2 and supplemental constraint identity disagree: ${key}`);
    if (key === "executions.executions_installation_id_fkey|f") {
      if (
        row.target !== "slowlane_install.installations" ||
        stableJson(row.target_columns) !== stableJson(["installation_id"]) ||
        row.update_action !== "a" ||
        row.delete_action !== "a" ||
        row.match_type !== "s" ||
        !String(row.definition).includes(
          "REFERENCES slowlane_install.installations(installation_id)",
        )
      )
        hold("installer FK does not match its exact PG18 parent/child profile");
    }
    p2ConstraintByIdentity.set(key, row);
  }

  const p2Routines = inventory.sections.routines.filter(
    (row) => row.schema === "slowlane_install",
  );
  const supplementalRoutines = inInstallerSchema(supplemental.routines);
  if (p2Routines.length !== 1 || supplementalRoutines.length !== 1)
    hold("installer routine closure is not exactly reject_mutation()");
  const p2Routine = p2Routines.at(0);
  const supplementalRoutine = supplementalRoutines.at(0);
  if (!p2Routine || !supplementalRoutine)
    hold("installer routine closure lost its unique qualified identity");
  exactKeys(
    supplementalRoutine,
    [
      "schema",
      "object_oid",
      "name",
      "kind",
      "identity_arguments",
      "owner",
      "acl",
      "configuration",
      "security_definer",
      "volatility",
      "definition",
    ],
    "installer supplemental routine",
  );
  if (
    p2Routine.name !== "reject_mutation" ||
    p2Routine.identity_arguments !== "" ||
    p2Routine.language !== "plpgsql" ||
    p2Routine.security_definer !== false ||
    p2Routine.owner !== BOOTSTRAP_FIXTURE_TARGET.databaseOwner ||
    typeof p2Routine.definition !== "string" ||
    !p2Routine.definition.includes(
      "canonical installer ledger is append-only",
    ) ||
    supplementalRoutine.name !== p2Routine.name ||
    supplementalRoutine.identity_arguments !== p2Routine.identity_arguments ||
    supplementalRoutine.kind !== p2Routine.kind ||
    supplementalRoutine.owner !== p2Routine.owner ||
    supplementalRoutine.definition !== p2Routine.definition ||
    supplementalRoutine.object_oid !== p2Routine.routine_oid ||
    supplementalRoutine.acl !== null ||
    supplementalRoutine.security_definer !== false
  )
    hold(
      "installer rejection routine differs from its exact qualified P2/supplemental identity",
    );

  if (
    supplemental.policies.some((row) => row.schema === "slowlane_install") ||
    supplemental.collations.some((row) => row.schema === "slowlane_install") ||
    supplemental.operators.some((row) => row.schema === "slowlane_install") ||
    supplemental.operatorClasses.some(
      (row) => row.schema === "slowlane_install",
    ) ||
    supplemental.operatorFamilies.some(
      (row) => row.schema === "slowlane_install",
    )
  )
    hold(
      "installer schema contains unexpected policy/operator/collation objects",
    );

  const triggers = inventory.sections.triggers.filter(
    (row) => row.schema === "slowlane_install",
  );
  const expectedNames = present
    ? Object.keys(EXPECTED_TRIGGER_DEFINITIONS).sort()
    : [];
  if (
    stableJson(triggers.map((row) => row.name).sort()) !==
    stableJson(expectedNames)
  )
    hold("installer TRIGGER names differ from the exported bootstrap profile");
  for (const row of triggers) {
    const name = String(row.name) as keyof typeof EXPECTED_TRIGGER_DEFINITIONS;
    const definition = EXPECTED_TRIGGER_DEFINITIONS[name];
    const truncate = name.endsWith("no_truncate");
    const expectedEnabled = triggerState[name];
    if (
      !definition ||
      row.table_name !==
        (name.startsWith("installations_") ? "installations" : "executions") ||
      row.definition !== definition ||
      row.enabled !== expectedEnabled ||
      row.event_bits !== (truncate ? 34 : 27) ||
      row.function_oid !== row.routine_oid ||
      row.routine_schema !== "slowlane_install" ||
      row.routine_name !== "reject_mutation" ||
      row.routine_identity_arguments !== "" ||
      row.internal !== false ||
      row.timing !== "BEFORE" ||
      row.row_level !== !truncate ||
      row.on_insert !== false ||
      row.on_delete !== !truncate ||
      row.on_update !== !truncate ||
      row.on_truncate !== truncate ||
      row.arguments_hex !== "" ||
      row.deferrable !== false ||
      row.initially_deferred !== false ||
      row.is_constraint !== false ||
      row.new_transition_table !== null ||
      row.old_transition_table !== null ||
      row.parent_trigger_oid !== null ||
      stableJson(row.update_of_columns) !== stableJson([]) ||
      row.when_expression_raw !== null
    )
      hold(
        `installer trigger identity, definition, event or enabled state differs: ${name}`,
      );
  }

  const supplementalTriggers = inInstallerSchema(supplemental.triggers);
  if (supplementalTriggers.length !== 8)
    hold(
      "installer trigger closure must include four application and four FK triggers",
    );
  const p2TriggerById = new Map(
    triggers.map((row) => [String(row.trigger_oid), row]),
  );
  const supplementalTriggerIds = new Set<string>();
  const internalTriggerProfiles = new Map([
    ["installations|RI_FKey_noaction_del", 9],
    ["installations|RI_FKey_noaction_upd", 17],
    ["executions|RI_FKey_check_ins", 5],
    ["executions|RI_FKey_check_upd", 17],
  ]);
  const internalTriggerSeen = new Set<string>();
  for (const row of supplementalTriggers) {
    exactKeys(
      row,
      [
        "schema",
        "table_name",
        "trigger_oid",
        "name",
        "function_oid",
        "function_schema",
        "function_name",
        "function_identity_arguments",
        "enabled",
        "event_bits",
        "internal",
        "update_of_columns",
        "when_expression_raw",
        "definition",
        "old_transition_table",
        "new_transition_table",
      ],
      "installer supplemental trigger",
    );
    const oid = String(row.trigger_oid);
    if (
      !/^\d+$/.test(oid) ||
      supplementalTriggerIds.has(oid) ||
      row.schema !== "slowlane_install"
    )
      hold(
        "installer supplemental trigger has malformed/duplicate raw identity",
      );
    supplementalTriggerIds.add(oid);
    if (row.internal === false) {
      const p2 = p2TriggerById.get(oid);
      if (
        !p2 ||
        row.table_name !== p2.table_name ||
        row.name !== p2.name ||
        row.function_oid !== p2.function_oid ||
        row.function_schema !== p2.routine_schema ||
        row.function_name !== p2.routine_name ||
        row.function_identity_arguments !== p2.routine_identity_arguments ||
        row.definition !== p2.definition ||
        row.enabled !== p2.enabled ||
        row.internal !== false ||
        row.event_bits !==
          (String(row.name).endsWith("no_truncate") ? 34 : 27) ||
        stableJson(row.update_of_columns) !== stableJson([]) ||
        row.when_expression_raw !== null ||
        row.old_transition_table !== null ||
        row.new_transition_table !== null
      )
        hold(
          "application trigger identity does not join exactly between P2 and supplemental catalogs",
        );
      continue;
    }
    const key = `${String(row.table_name)}|${String(row.function_name)}`;
    const expectedEventBits = internalTriggerProfiles.get(key);
    if (
      !expectedEventBits ||
      internalTriggerSeen.has(key) ||
      row.function_schema !== "pg_catalog" ||
      row.function_identity_arguments !== "" ||
      row.enabled !== "O" ||
      row.event_bits !== expectedEventBits ||
      !/^\d+$/.test(String(row.function_oid)) ||
      !Array.isArray(row.update_of_columns) ||
      row.update_of_columns.length !== 0 ||
      row.when_expression_raw !== null ||
      row.old_transition_table !== null ||
      row.new_transition_table !== null ||
      typeof row.definition !== "string" ||
      !row.definition.includes(`ON slowlane_install.${String(row.table_name)}`)
    )
      hold(
        `internal FK trigger differs from the exact PG18 parent/child closure: ${key}`,
      );
    internalTriggerSeen.add(key);
  }
  if (
    supplementalTriggerIds.size !== 8 ||
    p2TriggerById.size !== 4 ||
    internalTriggerSeen.size !== 4
  )
    hold("installer application/internal trigger join coverage is incomplete");
}

function assertInternalTriggerConstraintBindings(
  inventory: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
  rows: Array<Record<string, unknown>>,
  present: boolean,
): void {
  if (!present) {
    if (rows.length !== 0)
      hold("empty installer schema has internal FK-trigger evidence");
    return;
  }
  if (rows.length !== 4)
    hold(
      "internal trigger-to-FK relationship evidence is missing or incomplete",
    );
  const expected = new Map([
    ["installations|RI_FKey_noaction_del|9", "installations"],
    ["installations|RI_FKey_noaction_upd|17", "installations"],
    ["executions|RI_FKey_check_ins|5", "executions"],
    ["executions|RI_FKey_check_upd|17", "executions"],
  ]);
  const supplementalInternal = new Map(
    supplemental.triggers
      .filter((row) => row.schema === "slowlane_install" && row.internal)
      .map((row) => [String(row.trigger_oid), row]),
  );
  const installerRelations = new Map(
    supplemental.relations
      .filter((row) => row.schema === "slowlane_install")
      .map((row) => [`${row.schema}.${row.name}`, String(row.object_oid)]),
  );
  const seen = new Set<string>();
  const triggerOids = new Set<string>();
  let foreignKeyOid: string | null = null;
  for (const row of rows) {
    exactKeys(
      row,
      [
        "trigger_oid",
        "trigger_constraint_oid",
        "function_oid",
        "function_schema",
        "function_name",
        "event_bits",
        "trigger_relation_oid",
        "trigger_schema",
        "trigger_table",
        "constraint_oid",
        "constraint_name",
        "constraint_type",
        "child_relation_oid",
        "child_schema",
        "child_table",
        "child_columns",
        "parent_relation_oid",
        "parent_schema",
        "parent_table",
        "parent_columns",
        "supporting_index_schema",
        "supporting_index_relation_oid",
        "supporting_index_name",
        "supporting_index_oid",
        "supporting_index_columns",
      ],
      "internal trigger FK relationship evidence",
    );
    const triggerOid = String(row.trigger_oid);
    const trigger = supplementalInternal.get(triggerOid);
    const table = String(row.trigger_table);
    const functionName = String(row.function_name);
    const key = `${table}|${functionName}|${String(row.event_bits)}`;
    if (
      !/^\d+$/.test(triggerOid) ||
      triggerOids.has(triggerOid) ||
      !trigger ||
      !expected.has(key) ||
      seen.has(key) ||
      row.trigger_constraint_oid !== row.constraint_oid ||
      !/^\d+$/.test(String(row.constraint_oid)) ||
      !/^\d+$/.test(String(row.function_oid)) ||
      row.function_schema !== "pg_catalog" ||
      row.constraint_name !== "executions_installation_id_fkey" ||
      row.constraint_type !== "f" ||
      row.child_schema !== "slowlane_install" ||
      row.child_table !== "executions" ||
      row.child_relation_oid !==
        installerRelations.get("slowlane_install.executions") ||
      stableJson(row.child_columns) !== stableJson(["installation_id"]) ||
      row.parent_schema !== "slowlane_install" ||
      row.parent_table !== "installations" ||
      row.parent_relation_oid !==
        installerRelations.get("slowlane_install.installations") ||
      stableJson(row.parent_columns) !== stableJson(["installation_id"]) ||
      row.supporting_index_schema !== "slowlane_install" ||
      row.supporting_index_name !== "installations_pkey" ||
      row.supporting_index_oid !== row.supporting_index_relation_oid ||
      row.supporting_index_relation_oid !==
        installerRelations.get("slowlane_install.installations_pkey") ||
      stableJson(row.supporting_index_columns) !==
        stableJson(["installation_id"]) ||
      row.trigger_schema !== "slowlane_install" ||
      row.trigger_relation_oid !==
        installerRelations.get(`slowlane_install.${table}`) ||
      String(trigger.table_name) !== table ||
      trigger.function_name !== functionName ||
      trigger.function_oid !== row.function_oid ||
      trigger.event_bits !== row.event_bits ||
      trigger.internal !== true
    )
      hold(
        "internal trigger does not join to the exact qualified bootstrap FK/index profile",
      );
    if (foreignKeyOid !== null && foreignKeyOid !== row.constraint_oid)
      hold("internal FK trigger rows resolve to different constraints");
    foreignKeyOid = String(row.constraint_oid);
    triggerOids.add(triggerOid);
    seen.add(key);
  }
  if (
    seen.size !== expected.size ||
    supplementalInternal.size !== expected.size
  )
    hold(
      "internal FK trigger evidence does not cover every expected function/event pair",
    );
  const p2ForeignKey = inventory.sections.constraints.find(
    (row) =>
      row.schema === "slowlane_install" &&
      row.name === "executions_installation_id_fkey" &&
      row.kind === "f",
  );
  const supplementalForeignKey = supplemental.constraints.find(
    (row) =>
      row.schema === "slowlane_install" &&
      row.name === "executions_installation_id_fkey" &&
      row.kind === "f",
  );
  if (
    !p2ForeignKey ||
    !supplementalForeignKey ||
    String(supplementalForeignKey.constraint_oid) !== foreignKeyOid ||
    p2ForeignKey.table_name !== "executions" ||
    stableJson(p2ForeignKey.columns) !== stableJson(["installation_id"]) ||
    stableJson(p2ForeignKey.target_columns) !== stableJson(["installation_id"])
  )
    hold(
      "raw internal-trigger relationship does not match P2/supplemental FK identities",
    );
}

function outsideInstallerSchema(
  inventory: CompleteCatalogInventoryV2,
): Record<string, unknown[]> {
  const sections: Record<string, unknown[]> = {};
  for (const [name, rows] of Object.entries(inventory.sections)) {
    if (!Array.isArray(rows)) hold(`catalog section ${name} is malformed`);
    if (name === "schemas") {
      sections[name] = rows.filter((row) => row.name !== "slowlane_install");
    } else if (name === "extensionMembership") {
      sections[name] = rows.filter(
        (row) => row.object_schema !== "slowlane_install",
      );
    } else {
      sections[name] = rows.filter(
        (row) =>
          !row ||
          typeof row !== "object" ||
          !("schema" in row) ||
          (row as Record<string, unknown>).schema !== "slowlane_install",
      );
    }
  }
  return sections;
}

function assertOutsideInstallerUnchanged(
  before: CompleteCatalogInventoryV2,
  after: CompleteCatalogInventoryV2,
  label: string,
): void {
  if (
    stableJson(outsideInstallerSchema(before)) !==
    stableJson(outsideInstallerSchema(after))
  )
    hold(`${label} changed catalog objects outside slowlane_install`);
}

function assertProjectionContainsInfrastructure(
  inventory: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): Record<string, unknown> {
  const projection = installerCatalogProjection(
    inventory,
    supplemental,
  ) as unknown as Record<string, unknown>;
  const application = projection.application as Record<string, unknown[]>;
  const firstSchema = Array.isArray(application?.schemas)
    ? application.schemas[0]
    : null;
  if (
    !application ||
    !Array.isArray(application.schemas) ||
    application.schemas.length !== 1 ||
    !firstSchema ||
    typeof firstSchema !== "object" ||
    (firstSchema as Record<string, unknown>).name !== "slowlane_install"
  )
    hold(
      "derived installer projection is not limited to the exact installer schema",
    );
  return projection;
}

function sameTriggerState(
  inventory: CompleteCatalogInventoryV2,
): Record<string, "O" | "D"> {
  const rows = inventory.sections.triggers.filter(
    (row) => row.schema === "slowlane_install",
  );
  const state: Record<string, "O" | "D"> = {};
  for (const row of rows) {
    const name = String(row.name);
    if (
      !(name in EXPECTED_TRIGGER_DEFINITIONS) ||
      (row.enabled !== "O" && row.enabled !== "D")
    )
      hold("captured installer trigger has an unknown name or enabled state");
    state[name] = row.enabled;
  }
  return state;
}

export function fixtureOnlyRows(input: {
  grant: BootstrapFixtureGrant;
  backendPid: number;
  originalLedgerSha256: string;
  committedAt: string;
}): {
  installation: Record<string, unknown>;
  execution: Record<string, unknown>;
} {
  const installationId = `fixture-only:${input.grant.runId}`;
  const fileName = "fixture-only-not-a-migration.sql";
  const fileSha256 = sha256(fileName);
  const executionSha256 = sha256(
    stableJson({
      purpose: "bootstrap-shape-control-only",
      runId: input.grant.runId,
      installationId,
      ordinal: 0,
      filename: fileName,
      fileSha256,
    }),
  );
  return {
    installation: {
      installation_id: installationId,
      manifest_sha256: CANONICAL_MANIFEST_SHA256,
      origin_kind: "fresh",
      origin_through_ordinal: -1,
      attestation_sha256: null,
      original_ledger_sha256: input.originalLedgerSha256,
    },
    execution: {
      installation_id: installationId,
      ordinal: 0,
      filename: fileName,
      file_sha256: fileSha256,
      previous_execution_sha256: null,
      execution_sha256: executionSha256,
      backend_pid: input.backendPid,
      committed_at: input.committedAt,
    },
  };
}

function assertFixtureRows(
  rows: FixtureRows,
  values: ReturnType<typeof fixtureOnlyRows>,
): void {
  if (rows.installations.length !== 1 || rows.executions.length !== 1)
    hold("fixture-only installation/execution row count is not exactly one");
  const installation = rows.installations[0];
  const execution = rows.executions[0];
  for (const [label, row, keys] of [
    [
      "fixture installation row",
      installation,
      [
        "installation_id",
        "manifest_sha256",
        "origin_kind",
        "origin_through_ordinal",
        "attestation_sha256",
        "original_ledger_sha256",
        "created_at",
      ],
    ],
    [
      "fixture execution row",
      execution,
      [
        "installation_id",
        "ordinal",
        "filename",
        "file_sha256",
        "previous_execution_sha256",
        "execution_sha256",
        "backend_pid",
        "committed_at",
      ],
    ],
  ] as const)
    exactRowKeys(row, keys, label);
  for (const [key, value] of Object.entries(values.installation)) {
    if (installation[key] !== value)
      hold(`fixture installation row differs from fixed shape value ${key}`);
  }
  for (const [key, value] of Object.entries(values.execution)) {
    if (key === "committed_at") {
      if (Date.parse(String(execution[key])) !== Date.parse(String(value)))
        hold(
          "fixture execution committed timestamp differs from its inserted instant",
        );
    } else if (execution[key] !== value)
      hold(`fixture execution row differs from fixed shape value ${key}`);
  }
  if (
    typeof installation.created_at !== "string" ||
    typeof execution.committed_at !== "string"
  )
    hold(
      "fixture-only created/committed timestamp is not preserved as raw text",
    );
}

function parseFixtureRows(
  installationRows: unknown,
  executionRows: unknown,
): FixtureRows {
  if (
    !Array.isArray(installationRows) ||
    !Array.isArray(executionRows) ||
    !installationRows.every(
      (row) => row && typeof row === "object" && !Array.isArray(row),
    ) ||
    !executionRows.every(
      (row) => row && typeof row === "object" && !Array.isArray(row),
    )
  )
    hold("fixture row query returned malformed data");
  return {
    installations: installationRows as Array<Record<string, unknown>>,
    executions: executionRows as Array<Record<string, unknown>>,
  };
}

const FIXTURE_ROW_SQL = {
  installations: `SELECT installation_id, manifest_sha256, origin_kind, origin_through_ordinal, attestation_sha256, original_ledger_sha256, created_at::text AS created_at FROM slowlane_install.installations ORDER BY installation_id`,
  executions: `SELECT installation_id, ordinal, filename, file_sha256, previous_execution_sha256, execution_sha256, backend_pid, committed_at::text AS committed_at FROM slowlane_install.executions ORDER BY installation_id, ordinal`,
  insertInstallation: `INSERT INTO slowlane_install.installations (installation_id, manifest_sha256, origin_kind, origin_through_ordinal, attestation_sha256, original_ledger_sha256) VALUES ($1, $2, 'fresh', -1, NULL, $3) RETURNING installation_id`,
  insertExecution: `INSERT INTO slowlane_install.executions (installation_id, ordinal, filename, file_sha256, previous_execution_sha256, execution_sha256, backend_pid, committed_at) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7) RETURNING installation_id`,
} as const;

async function readFixtureRows(
  controller: RollbackController,
  deadlineAt: number,
  label: string,
): Promise<FixtureRows> {
  const installations = await controller.query(
    FIXTURE_ROW_SQL.installations,
    [],
    deadlineAt,
    `${label}-installations`,
  );
  const executions = await controller.query(
    FIXTURE_ROW_SQL.executions,
    [],
    deadlineAt,
    `${label}-executions`,
  );
  return parseFixtureRows(installations, executions);
}

function rawTriggerState(
  inventory: CompleteCatalogInventoryV2,
): Record<string, "O" | "D"> {
  const state = sameTriggerState(inventory);
  if (Object.keys(state).length !== 4)
    hold("bootstrap capture does not contain all four exact trigger rows");
  return state;
}

function assertRowsPreserved(
  before: FixtureRows,
  after: FixtureRows,
  label: string,
): void {
  if (stableJson(before) !== stableJson(after))
    hold(`${label} changed fixture rows after savepoint rollback`);
}

export function expectAppendOnlyError(
  error: unknown,
  label: string,
): { sqlState: string; message: string } {
  const observed = sanitizedSqlError(error);
  if (
    observed.code !== "P0001" ||
    observed.message !== "canonical installer ledger is append-only"
  )
    hold(
      `${label} did not produce the exact append-only trigger error (observed SQLSTATE ${observed.code ?? "unknown"})`,
    );
  return { sqlState: observed.code, message: observed.message };
}

async function expectMutationRejected(input: {
  controller: RollbackController;
  savepoint: string;
  statement: string;
  parameters: readonly unknown[];
  label: string;
  deadlineAt: number;
}): Promise<{ sqlState: string; message: string }> {
  await input.controller.createSavepoint(input.savepoint, input.deadlineAt);
  let observed: { sqlState: string; message: string } | null = null;
  try {
    await input.controller.query(
      input.statement,
      input.parameters,
      input.deadlineAt,
      input.label,
    );
  } catch (error) {
    observed = expectAppendOnlyError(error, input.label);
  }
  if (!observed)
    hold(
      `${input.label} unexpectedly succeeded; outer transaction must roll back`,
    );
  await input.controller.rollbackToSavepoint(input.savepoint, input.deadlineAt);
  await input.controller.releaseSavepoint(input.savepoint, input.deadlineAt);
  return observed;
}

async function verifyTriggerProfile(
  controller: RollbackController,
  grant: BootstrapFixtureGrant,
  readers: ReturnType<typeof createCanonicalLedgerReaders>,
  deadlineAt: number,
  label: string,
  expectedState: Record<string, "O" | "D">,
  clock: () => number,
): Promise<Snapshot> {
  const snapshot = await captureSnapshot({
    controller,
    grant,
    readers,
    deadlineAt,
    label,
    clock,
  });
  assertInstallerInfrastructure(
    snapshot.inventory,
    snapshot.supplemental,
    true,
    expectedState,
    snapshot.internalTriggerConstraints,
  );
  if (
    stableJson(rawTriggerState(snapshot.inventory)) !==
    stableJson(expectedState)
  )
    hold(`${label} trigger state differs from the expected explicit state map`);
  return snapshot;
}

async function executeRowControls(input: {
  controller: RollbackController;
  grant: BootstrapFixtureGrant;
  values: ReturnType<typeof fixtureOnlyRows>;
  root: string;
  append: (
    path: string,
    value: unknown,
    deadlineAt: number,
  ) => Promise<Artifact>;
  clock: () => number;
  overallDeadlineAt: number;
}): Promise<number> {
  let completed = 0;
  const controls = [
    {
      name: "installations-update",
      savepoint: "installations_update",
      sql: "UPDATE slowlane_install.installations SET manifest_sha256 = $2 WHERE installation_id = $1 RETURNING installation_id",
      parameters: [
        input.values.installation.installation_id,
        input.values.installation.manifest_sha256,
      ],
    },
    {
      name: "installations-delete",
      savepoint: "installations_delete",
      sql: "DELETE FROM slowlane_install.installations WHERE installation_id = $1 RETURNING installation_id",
      parameters: [input.values.installation.installation_id],
    },
    {
      name: "executions-update",
      savepoint: "executions_update",
      sql: "UPDATE slowlane_install.executions SET filename = $3 WHERE installation_id = $1 AND ordinal = $2 RETURNING installation_id",
      parameters: [
        input.values.execution.installation_id,
        input.values.execution.ordinal,
        input.values.execution.filename,
      ],
    },
    {
      name: "executions-delete",
      savepoint: "executions_delete",
      sql: "DELETE FROM slowlane_install.executions WHERE installation_id = $1 AND ordinal = $2 RETURNING installation_id",
      parameters: [
        input.values.execution.installation_id,
        input.values.execution.ordinal,
      ],
    },
  ] as const;
  for (const control of controls) {
    const deadlineAt = Math.min(
      input.overallDeadlineAt,
      input.clock() + input.grant.budgets.controlMs,
    );
    const before = await readFixtureRows(
      input.controller,
      deadlineAt,
      `${control.name}-before`,
    );
    assertFixtureRows(before, input.values);
    const error = await expectMutationRejected({
      controller: input.controller,
      savepoint: control.savepoint,
      statement: control.sql,
      parameters: control.parameters,
      label: control.name,
      deadlineAt,
    });
    const after = await readFixtureRows(
      input.controller,
      deadlineAt,
      `${control.name}-after`,
    );
    assertRowsPreserved(before, after, control.name);
    assertFixtureRows(after, input.values);
    const receipt = {
      evidenceClassification: "observed-unreviewed",
      fixtureOnly: true,
      purpose: "append-only-ledger-trigger-shape-control",
      control: control.name,
      sqlSha256: sha256(control.sql),
      expected: {
        sqlState: "P0001",
        message: "canonical installer ledger is append-only",
      },
      observed: error,
      backendPid: input.controller.backendPid,
      beforeRows: before,
      afterSavepointRollbackRows: after,
      rowPreservationSha256: sha256(stableJson({ before, after })),
      noCanonicalExecutionClaim: true,
    };
    await input.append(
      `controls/${control.name}/receipt.json`,
      receipt,
      deadlineAt,
    );
    completed += 1;
  }
  return completed;
}

async function executeTruncateControls(input: {
  controller: RollbackController;
  grant: BootstrapFixtureGrant;
  readers: ReturnType<typeof createCanonicalLedgerReaders>;
  values: ReturnType<typeof fixtureOnlyRows>;
  bootstrapSnapshot: Snapshot;
  append: (
    path: string,
    value: unknown,
    deadlineAt: number,
  ) => Promise<Artifact>;
  clock: () => number;
  overallDeadlineAt: number;
}): Promise<number> {
  let completed = 0;
  const executionsDeadline = Math.min(
    input.overallDeadlineAt,
    input.clock() + input.grant.budgets.controlMs,
  );
  const executionsBefore = await readFixtureRows(
    input.controller,
    executionsDeadline,
    "executions-truncate-before",
  );
  assertFixtureRows(executionsBefore, input.values);
  const triggerBefore = rawTriggerState(input.bootstrapSnapshot.inventory);
  await input.controller.createSavepoint(
    "executions_truncate",
    executionsDeadline,
  );
  const executionsError = await expectMutationErrorDirect({
    controller: input.controller,
    statement: "TRUNCATE TABLE slowlane_install.executions",
    label: "executions-truncate",
    deadlineAt: executionsDeadline,
  });
  await input.controller.rollbackToSavepoint(
    "executions_truncate",
    executionsDeadline,
  );
  await input.controller.releaseSavepoint(
    "executions_truncate",
    executionsDeadline,
  );
  const executionsRestoredSnapshot = await verifyTriggerProfile(
    input.controller,
    input.grant,
    input.readers,
    executionsDeadline,
    "executions-truncate-restored",
    TRIGGER_STATE_ENABLED,
    input.clock,
  );
  const executionsAfter = await readFixtureRows(
    input.controller,
    executionsDeadline,
    "executions-truncate-after",
  );
  assertRowsPreserved(executionsBefore, executionsAfter, "executions TRUNCATE");
  assertFixtureRows(executionsAfter, input.values);
  if (
    stableJson(executionsRestoredSnapshot.inventory) !==
      stableJson(input.bootstrapSnapshot.inventory) ||
    stableJson(executionsRestoredSnapshot.supplemental) !==
      stableJson(input.bootstrapSnapshot.supplemental) ||
    stableJson(triggerBefore) !==
      stableJson(rawTriggerState(executionsRestoredSnapshot.inventory))
  )
    hold(
      "executions TRUNCATE savepoint rollback did not restore exact catalog/trigger state",
    );
  await input.append(
    "controls/executions-truncate/receipt.json",
    {
      evidenceClassification: "observed-unreviewed",
      fixtureOnly: true,
      control: "executions-truncate",
      sqlSha256: sha256("TRUNCATE TABLE slowlane_install.executions"),
      expected: {
        sqlState: "P0001",
        message: "canonical installer ledger is append-only",
      },
      observed: executionsError,
      triggerStateBefore: triggerBefore,
      triggerStateAfterRollback: rawTriggerState(
        executionsRestoredSnapshot.inventory,
      ),
      beforeRows: executionsBefore,
      afterSavepointRollbackRows: executionsAfter,
      rawCatalogRestored: true,
      backendPid: input.controller.backendPid,
      noCanonicalExecutionClaim: true,
    },
    executionsDeadline,
  );
  completed += 1;

  const installationsDeadline = Math.min(
    input.overallDeadlineAt,
    input.clock() + input.grant.budgets.controlMs,
  );
  const installationsBefore = await readFixtureRows(
    input.controller,
    installationsDeadline,
    "installations-truncate-before",
  );
  assertFixtureRows(installationsBefore, input.values);
  const beforeTriggerState = rawTriggerState(input.bootstrapSnapshot.inventory);
  await input.controller.createSavepoint(
    "installations_truncate",
    installationsDeadline,
  );
  const disableSql =
    "ALTER TABLE slowlane_install.executions DISABLE TRIGGER executions_no_truncate";
  await input.controller.executeOneControlDdl(
    disableSql,
    installationsDeadline,
  );
  const disabledSnapshot = await captureSnapshot({
    controller: input.controller,
    grant: input.grant,
    readers: input.readers,
    deadlineAt: installationsDeadline,
    label: "installations-truncate-intermediate-disabled-trigger",
    clock: input.clock,
  });
  const disabledState = {
    ...TRIGGER_STATE_ENABLED,
    executions_no_truncate: "D" as const,
  };
  assertInstallerInfrastructure(
    disabledSnapshot.inventory,
    disabledSnapshot.supplemental,
    true,
    disabledState,
    disabledSnapshot.internalTriggerConstraints,
  );
  if (
    stableJson(rawTriggerState(disabledSnapshot.inventory)) !==
    stableJson(disabledState)
  )
    hold(
      "temporary TRUNCATE-control DDL changed any trigger except executions_no_truncate",
    );
  assertOutsideInstallerUnchanged(
    input.bootstrapSnapshot.inventory,
    disabledSnapshot.inventory,
    "temporary TRUNCATE control",
  );
  await input.append(
    "controls/installations-truncate/trigger-disabled.json",
    {
      evidenceClassification: "observed-unreviewed",
      fixtureOnly: true,
      control: "installations-truncate-cascade",
      exactAuthorizedDdl: disableSql,
      sqlSha256: sha256(disableSql),
      triggerStateBefore: beforeTriggerState,
      triggerStateInsideSavepoint: rawTriggerState(disabledSnapshot.inventory),
      fullInventorySha256: disabledSnapshot.inventorySha256,
      supplementalSha256: disabledSnapshot.supplementalSha256,
      noTriggerRepair: true,
    },
    installationsDeadline,
  );
  const installationsError = await expectMutationErrorDirect({
    controller: input.controller,
    statement: "TRUNCATE TABLE slowlane_install.installations CASCADE",
    label: "installations-truncate-cascade",
    deadlineAt: installationsDeadline,
  });
  await input.controller.rollbackToSavepoint(
    "installations_truncate",
    installationsDeadline,
  );
  await input.controller.releaseSavepoint(
    "installations_truncate",
    installationsDeadline,
  );
  const installationsRestoredSnapshot = await verifyTriggerProfile(
    input.controller,
    input.grant,
    input.readers,
    installationsDeadline,
    "installations-truncate-rollback-restored",
    TRIGGER_STATE_ENABLED,
    input.clock,
  );
  const installationsAfter = await readFixtureRows(
    input.controller,
    installationsDeadline,
    "installations-truncate-after",
  );
  assertRowsPreserved(
    installationsBefore,
    installationsAfter,
    "installations TRUNCATE CASCADE",
  );
  assertFixtureRows(installationsAfter, input.values);
  if (
    stableJson(installationsRestoredSnapshot.inventory) !==
      stableJson(input.bootstrapSnapshot.inventory) ||
    stableJson(installationsRestoredSnapshot.supplemental) !==
      stableJson(input.bootstrapSnapshot.supplemental) ||
    stableJson(beforeTriggerState) !==
      stableJson(rawTriggerState(installationsRestoredSnapshot.inventory))
  )
    hold(
      "installation TRUNCATE savepoint rollback did not restore exact DDL trigger state and rows",
    );
  await input.append(
    "controls/installations-truncate/receipt.json",
    {
      evidenceClassification: "observed-unreviewed",
      fixtureOnly: true,
      control: "installations-truncate-cascade",
      sqlSha256: sha256(
        "TRUNCATE TABLE slowlane_install.installations CASCADE",
      ),
      expected: {
        sqlState: "P0001",
        message: "canonical installer ledger is append-only",
      },
      observed: installationsError,
      triggerStateBefore: beforeTriggerState,
      triggerStateWhileExecutionsTriggerDisabled: rawTriggerState(
        disabledSnapshot.inventory,
      ),
      triggerStateAfterSavepointRollback: rawTriggerState(
        installationsRestoredSnapshot.inventory,
      ),
      beforeRows: installationsBefore,
      afterSavepointRollbackRows: installationsAfter,
      rawCatalogRestored: true,
      backendPid: input.controller.backendPid,
      noCanonicalExecutionClaim: true,
    },
    installationsDeadline,
  );
  completed += 1;
  return completed;
}

async function expectMutationErrorDirect(input: {
  controller: RollbackController;
  statement: string;
  label: string;
  deadlineAt: number;
}): Promise<{ sqlState: string; message: string }> {
  try {
    await input.controller.executeAllowedTruncate(
      input.statement,
      input.deadlineAt,
      input.label,
    );
  } catch (error) {
    return expectAppendOnlyError(error, input.label);
  }
  hold(
    `${input.label} unexpectedly succeeded; outer transaction must roll back`,
  );
}

async function verifyCanonicalInputs(
  webRoot: string,
  grant: BootstrapFixtureGrant,
  deadlineAt: number,
  clock: () => number,
): Promise<
  Array<{ ordinal: number; filename: string; sha256: string; bytes: number }>
> {
  const result: Array<{
    ordinal: number;
    filename: string;
    sha256: string;
    bytes: number;
  }> = [];
  for (const [ordinal, input] of grant.canonicalInputs.entries()) {
    assertDeadline(deadlineAt, clock, "canonical input verification");
    const bytes = await readFile(
      resolve(webRoot, "drizzle", input.filename),
      "utf8",
    );
    if (sha256(bytes) !== input.sha256)
      hold(
        `canonical SQL prerequisite ${input.filename} differs from its fixed manifest hash`,
      );
    result.push({
      ordinal,
      filename: input.filename,
      sha256: input.sha256,
      bytes: Buffer.byteLength(bytes),
    });
  }
  return result;
}

function targetIdentityRecord(
  grant: BootstrapFixtureGrant,
  identitySha256: string,
): Record<string, unknown> {
  return {
    clientHost: grant.target.clientHost,
    clientPort: grant.target.clientPort,
    databaseName: grant.target.databaseName,
    databaseOid: grant.target.databaseOid,
    role: grant.target.role,
    databaseOwner: grant.target.databaseOwner,
    serverAddress: grant.target.serverAddress,
    serverPort: grant.target.serverPort,
    serverVersionNum: grant.target.serverVersionNum,
    postmasterStart: grant.target.postmasterStart,
    serverIdentityAttestationSha256:
      grant.target.serverIdentityAttestationSha256,
    databaseIdentitySha256: identitySha256,
  };
}

function originalLedgerArtifact(
  snapshot: OriginalLedgerSnapshot,
): Record<string, unknown> {
  return {
    evidenceClassification: "observed-unreviewed",
    namespacePresent: false,
    schemaSha256: snapshot.schemaSha256,
    ledgerSha256: sha(snapshot),
    rowsSha256: sha(snapshot.rows),
    rowCount: snapshot.rows.length,
    rows: snapshot.rows,
  };
}

export function bootstrapFixtureGrantPath(
  webRoot: string,
  runId: string,
): string {
  safeRunId(runId);
  return resolve(
    webRoot,
    "scripts/recovery/.work/canonical-bootstrap-grants",
    `${runId}.json`,
  );
}

const FAULT_TRIAL_ACTIVITY_SQL = `
  SELECT pid::text AS pid, query, state, backend_start::text AS backend_start,
         query_start::text AS query_start
    FROM pg_stat_activity
   WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
     AND pid = $1::integer AND state = 'active'
   ORDER BY pid
`;

type FaultTrialObserver = {
  pollFixedStimulus(deadlineAt: number): Promise<boolean>;
  close(deadlineAt: number): Promise<void>;
};

async function boundedObserverQuery<T>(
  dispatch: () => Promise<T>,
  deadlineAt: number,
  label: string,
): Promise<T> {
  const remaining = Math.floor(deadlineAt - performance.now());
  if (remaining <= 0) throw new Error(`${label} deadline expired`);
  const operation = Promise.resolve(dispatch());
  void operation.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} exceeded its finite deadline`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function acquireFaultTrialObserver(input: {
  factory: PostgresJsFactory;
  connectionString: string;
  grant: BootstrapFixtureGrant;
  backendPid: number;
  workDeadlineAt: number;
  cleanupDeadline: () => number;
}): Promise<FaultTrialObserver> {
  let root: ReturnType<PostgresJsFactory> | null = null;
  let reserved: Awaited<
    ReturnType<ReturnType<PostgresJsFactory>["reserve"]>
  > | null = null;
  let open = false;
  const outstandingOperations = new Set<Promise<unknown>>();
  const trackOperation = <T>(operation: Promise<T>): Promise<T> => {
    const tracked = Promise.resolve(operation);
    outstandingOperations.add(tracked);
    void tracked.then(
      () => outstandingOperations.delete(tracked),
      () => outstandingOperations.delete(tracked),
    );
    return tracked;
  };
  try {
    assertDeadline(
      input.workDeadlineAt,
      () => performance.now(),
      "T2 observer acquisition",
    );
    assertLocalTargetUrl({
      connectionString: input.connectionString,
      role: BOOTSTRAP_FIXTURE_TARGET.role,
      databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
      host: `${BOOTSTRAP_FIXTURE_TARGET.clientHost}:${BOOTSTRAP_FIXTURE_TARGET.clientPort}`,
    });
    root = input.factory(input.connectionString, {
      max: 1,
      connect_timeout: Math.max(
        1,
        Math.min(
          3,
          Math.floor((input.workDeadlineAt - performance.now()) / 1_000),
        ),
      ),
    });
    reserved = await boundedObserverQuery(
      () => trackOperation(root?.reserve() as Promise<never>),
      input.workDeadlineAt,
      "T2 observer reservation",
    );
    const query = (sql: string, parameters?: readonly unknown[]) =>
      reserved?.unsafe(sql, parameters) as CancelableQuery;
    const dispatchQuery = (sql: string, parameters?: readonly unknown[]) =>
      trackOperation(Promise.resolve(query(sql, parameters)));
    const setupDeadline = Math.min(
      input.workDeadlineAt,
      performance.now() + 3_000,
    );
    await boundedObserverQuery(
      () => dispatchQuery("BEGIN READ ONLY"),
      setupDeadline,
      "T2 observer read-only begin",
    );
    await boundedObserverQuery(
      () =>
        dispatchQuery(
          "SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
          ["500ms", "1000ms"],
        ),
      setupDeadline,
      "T2 observer query bounds",
    );
    const identity = await boundedObserverQuery(
      () =>
        dispatchQuery(`
          SELECT d.oid::text AS database_oid, current_database() AS database_name,
                 session_user AS session_user, current_user AS role,
                 pg_get_userbyid(d.datdba) AS database_owner,
                 inet_server_addr()::text AS server_address,
                 inet_server_port() AS server_port,
                 current_setting('server_version_num') AS server_version_num,
                 pg_postmaster_start_time()::text AS postmaster_start
            FROM pg_database d WHERE d.datname = current_database()
        `),
      setupDeadline,
      "T2 observer target identity",
    );
    const row = identity[0];
    if (
      !row ||
      row.database_oid !== input.grant.target.databaseOid ||
      row.database_name !== input.grant.target.databaseName ||
      row.session_user !== input.grant.target.role ||
      row.role !== input.grant.target.role ||
      row.database_owner !== input.grant.target.databaseOwner ||
      row.server_address !== input.grant.target.serverAddress ||
      row.server_port !== input.grant.target.serverPort ||
      row.server_version_num !== input.grant.target.serverVersionNum ||
      row.postmaster_start !== input.grant.target.postmasterStart
    )
      throw new Error("T2 observer connected to a different attested target");
    open = true;
    return {
      async pollFixedStimulus(deadlineAt) {
        const stopAt = Math.min(
          deadlineAt,
          performance.now() +
            BOOTSTRAP_FAULT_TRIAL_PROFILE.t2Observer.deadlineMs,
        );
        while (performance.now() < stopAt) {
          const rows = await boundedObserverQuery(
            () => dispatchQuery(FAULT_TRIAL_ACTIVITY_SQL, [input.backendPid]),
            Math.min(stopAt, performance.now() + 500),
            "T2 observer activity query",
          );
          if (
            rows.length === 1 &&
            Number(rows[0]?.pid) === input.backendPid &&
            rows[0]?.state === "active" &&
            typeof rows[0]?.query === "string" &&
            rows[0].query.trim() === BOOTSTRAP_FAULT_TRIAL_PROFILE.stimulusSql
          )
            return true;
          await new Promise((resolvePromise) =>
            setTimeout(
              resolvePromise,
              Math.min(
                BOOTSTRAP_FAULT_TRIAL_PROFILE.t2Observer.pollMs,
                Math.max(1, stopAt - performance.now()),
              ),
            ),
          );
        }
        return false;
      },
      async close(deadlineAt) {
        if (!open || !root || !reserved)
          throw new Error("T2 observer close requested before acquisition");
        const cleanupErrors: unknown[] = [];
        try {
          await boundedObserverQuery(
            () => Promise.resolve(root?.end({ timeout: 0 })),
            deadlineAt,
            "T2 observer shutdown acknowledgement",
          );
        } catch (error) {
          cleanupErrors.push(error);
        }
        try {
          await boundedObserverQuery(
            () =>
              Promise.allSettled([...outstandingOperations]).then(
                () => undefined,
              ),
            deadlineAt,
            "T2 observer outstanding-query drain",
          );
        } catch (error) {
          cleanupErrors.push(error);
        }
        if (cleanupErrors.length > 0)
          throw new AggregateError(
            cleanupErrors,
            "T2 observer close is uncertain",
          );
        open = false;
      },
    };
  } catch (error) {
    if (root) {
      const cleanupErrors: unknown[] = [];
      let cleanupDeadlineAt: number;
      try {
        cleanupDeadlineAt = input.cleanupDeadline();
      } catch (deadlineError) {
        cleanupErrors.push(deadlineError);
        cleanupDeadlineAt = performance.now();
      }
      try {
        await boundedObserverQuery(
          () => Promise.resolve(root?.end({ timeout: 0 })),
          cleanupDeadlineAt,
          "T2 observer acquisition cleanup",
        );
      } catch (shutdownError) {
        cleanupErrors.push(shutdownError);
      }
      try {
        await boundedObserverQuery(
          () =>
            Promise.allSettled([...outstandingOperations]).then(
              () => undefined,
            ),
          cleanupDeadlineAt,
          "T2 observer acquisition-query drain",
        );
      } catch (drainError) {
        cleanupErrors.push(drainError);
      }
      if (cleanupErrors.length > 0) {
        throw new Error(
          `T2 observer acquisition failed and cleanup is uncertain: ${errorName(error)}`,
        );
      }
    }
    throw error;
  }
}

type BootstrapFixtureInput = {
  repoRoot: string;
  webRoot: string;
  runId: string;
  connectionString: string;
  factory: PostgresJsFactory;
};

export function runCanonicalBootstrapFixture(
  input: BootstrapFixtureInput,
): Promise<BootstrapFixtureResult> {
  return runBootstrapFixtureCore(
    input,
    false,
  ) as Promise<BootstrapFixtureResult>;
}

export function runCanonicalBootstrapFaultTrial(
  input: BootstrapFixtureInput,
): Promise<BootstrapFaultTrialResult> {
  return runBootstrapFixtureCore(
    input,
    true,
  ) as Promise<BootstrapFaultTrialResult>;
}

async function runBootstrapFixtureCore(
  input: BootstrapFixtureInput,
  faultTrialMode: boolean,
): Promise<BootstrapFixtureResult | BootstrapFaultTrialResult> {
  const clock = () => performance.now();
  const wallClock = () => Date.now();
  const workStartedAt = clock();
  const runId = input.runId;
  safeRunId(runId);
  const grantFile = await readPrivateGrant(input.webRoot, runId);
  const sourceCommit = requireCleanSource(input.repoRoot);
  const sourcePins = sourceObservation(input.repoRoot, sourceCommit);
  const currentToolchain = await installedToolVersions(input.webRoot);
  const validationContext = {
    now: wallClock(),
    currentSourceCommit: sourceCommit,
    currentSourceFiles: sourcePins.sourceFiles,
    currentDependencyFiles: sourcePins.dependencyFiles,
    currentToolchain,
  } satisfies GrantValidationContext;
  let faultGrant: BootstrapFaultTrialGrant | null = null;
  if (faultTrialMode) {
    validateBootstrapFaultTrialGrant(grantFile.grant, validationContext);
    faultGrant = grantFile.grant;
  } else validateBootstrapFixtureGrant(grantFile.grant, validationContext);
  assertLocalTargetUrl({
    connectionString: input.connectionString,
    role: BOOTSTRAP_FIXTURE_TARGET.role,
    databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
    host: `${BOOTSTRAP_FIXTURE_TARGET.clientHost}:${BOOTSTRAP_FIXTURE_TARGET.clientPort}`,
  });
  const grant = faultGrant
    ? normalizeFaultTrialGrant(faultGrant)
    : (grantFile.grant as BootstrapFixtureGrant);
  const faultTelemetry: FaultTrialTelemetry | null = faultGrant
    ? {
        kind: faultGrant.trialKind,
        checkpointReached: false,
        checkpointReachedAt: null,
        checkpointArtifactAcknowledged: false,
        checkpointArtifactSha256: null,
        intentionalPreMutationProbeReached: false,
        intentionalPreMutationProbePhase: null,
        stimulusDispatched: false,
        stimulusDispatchedAt: null,
        stimulusSettlement: null,
        stimulusSettlementAt: null,
        stimulusCancellationCause: null,
        controllerSettlement: null,
        controllerSettlementAt: null,
        controllerCancelRequested: false,
        controllerCancelRequestedAt: null,
        cancelForwarded: null,
        wrapperReleased: false,
        wrapperReleasedAt: null,
        outerRollbackIntercepted: false,
        outerRollbackInterceptedAt: null,
        rollbackServerSettlement: null,
        rollbackServerSettlementAt: null,
        rollbackControllerAcknowledgementWithheld: false,
        rollbackControllerAcknowledgementWithheldAt: null,
        observerReady: false,
        observerReadyAt: null,
        observerActiveQuerySeen: false,
        observerActiveQuerySeenAt: null,
        observerClosed: false,
        observerClosedAt: null,
        postFaultControllerCapture:
          faultGrant.trialKind === "controller-deadline-cancel"
            ? "not-attempted-T2-observer-trial"
            : "normal-capture-path",
      }
    : null;
  let faultObserver: FaultTrialObserver | null = null;
  let expectedFaultPredicatePassed = false;
  const overallDeadlineAt = Math.min(
    workStartedAt + grant.budgets.overallMs,
    workStartedAt + Math.max(0, Date.parse(grant.expiresAt) - wallClock()),
  );
  const clockLimit = (cap: number) =>
    Math.min(overallDeadlineAt, clock() + cap);
  const canonicalInputs = await verifyCanonicalInputs(
    input.webRoot,
    grant,
    overallDeadlineAt,
    clock,
  );
  const artifactRoot = await createArtifactRoot(input.repoRoot, runId);
  const artifacts: Artifact[] = [];
  const append = async (
    path: string,
    value: unknown,
    deadlineAt: number,
  ): Promise<Artifact> => {
    const boundedDeadline = Math.min(
      deadlineAt,
      clock() + grant.budgets.artifactMs,
    );
    const artifact = await writeReferenceArtifactOnce(
      artifactRoot,
      path,
      `${stableJson(value)}\n`,
      boundedDeadline,
      clock,
    );
    artifacts.push(artifact);
    return artifact;
  };
  let phase = "preflight";
  const progress = {
    ddlAcknowledgements: 0,
    controlsAcknowledged: 0,
    baselineCaptured: false,
    bootstrapCaptured: false,
    outerRollbackAcknowledged: false,
    afterRollbackCaptured: false,
    inspectionRollbackAcknowledged: false,
    backendPid: null as number | null,
  };
  let session: CanonicalSession | null = null;
  let controller: RollbackController | null = null;
  let readers: ReturnType<typeof createCanonicalLedgerReaders> | null = null;
  let terminalFailure: unknown = null;
  let cleanupFailure: unknown = null;
  const cleanupFailures: unknown[] = [];
  let bootstrapStarted = false;
  let baselineSnapshot: Snapshot | null = null;
  let bootstrapSnapshot: Snapshot | null = null;
  let finalSnapshot: Snapshot | null = null;
  let fixtureRows: FixtureRows | null = null;
  let controlsCompleted = 0;
  let cleanupDeadlineAt: number | null = null;
  try {
    assertDeadline(overallDeadlineAt, clock, "overall fixture");
    phase = "inputs-artifact";
    await append(
      "inputs.json",
      {
        evidenceClassification: "observed-unreviewed",
        purpose: faultGrant?.purpose ?? BOOTSTRAP_FIXTURE_PURPOSE,
        runId,
        planSha256: faultGrant?.planSha256 ?? BOOTSTRAP_FIXTURE_PLAN_SHA256,
        bootstrapFixturePlanSha256: BOOTSTRAP_FIXTURE_PLAN_SHA256,
        sourceCommit,
        sourceFiles: sourcePins.sourceFiles,
        dependencyCommits: grant.dependencyCommits,
        dependencyFilePins: sourcePins.dependencyFiles,
        toolchain: currentToolchain,
        grantSha256: grantFile.sha256,
        canonicalInputs,
        bootstrapDdlSha256: grant.bootstrapDdlSha256,
        bootstrapDdlStatementCount: INSTALLER_BOOTSTRAP_DDL.length,
        bootstrapDdlStatementHashes: INSTALLER_BOOTSTRAP_DDL.map(
          (statement, index) => ({
            index,
            sha256: sha256(statement),
            bytes: Buffer.byteLength(statement),
          }),
        ),
        controlProfileSha256: grant.controlProfileSha256,
        faultTrial: faultGrant
          ? {
              trialKind: faultGrant.trialKind,
              trialProfileSha256: faultGrant.trialProfileSha256,
              trialPlanSha256: faultGrant.planSha256,
              noCanonicalExecutionClaim: true,
            }
          : null,
        rootEmptyBaselinePrerequisite: {
          binding: "separate-root-read-only-capture-before-execution-grant",
          inventorySha256: grant.target.emptyInventorySha256,
          supplementalSha256: grant.target.emptySupplementalSha256,
          originalLedgerSha256: grant.target.emptyOriginalLedgerSha256,
          syntheticHashesAccepted: false,
        },
        target: {
          clientHost: grant.target.clientHost,
          clientPort: grant.target.clientPort,
          databaseName: grant.target.databaseName,
          databaseOid: grant.target.databaseOid,
          role: grant.target.role,
          databaseOwner: grant.target.databaseOwner,
          serverAddress: grant.target.serverAddress,
          serverPort: grant.target.serverPort,
          serverVersionNum: grant.target.serverVersionNum,
          postmasterStart: grant.target.postmasterStart,
          serverIdentityAttestationSha256:
            grant.target.serverIdentityAttestationSha256,
        },
        limitations: [
          "bootstrap DDL and fixture rows are rolled back and are not applied migrations",
          "fixture-only execution row is not canonical execution-chain evidence",
          "observations are unreviewed and do not admit installer or adoption state",
        ],
      },
      overallDeadlineAt,
    );

    phase = "reserved-session-acquisition";
    const acquisitionRemainingMs = Math.floor(
      Math.min(
        overallDeadlineAt - clock(),
        Date.parse(grant.expiresAt) - wallClock(),
      ),
    );
    const acquisitionCleanupRemainingMs = Math.floor(
      Date.parse(grant.cleanupExpiresAt) - wallClock(),
    );
    const acquisitionCleanupMs = Math.min(
      grant.budgets.cleanupMs,
      Math.max(
        1,
        Math.floor(
          Math.min(acquisitionRemainingMs, acquisitionCleanupRemainingMs) / 4,
        ),
      ),
    );
    const connectTimeoutMs = Math.min(
      grant.budgets.connectMs,
      acquisitionRemainingMs - acquisitionCleanupMs,
    );
    if (
      acquisitionRemainingMs <= 0 ||
      acquisitionCleanupRemainingMs <= 0 ||
      connectTimeoutMs <= 0
    )
      hold(
        "no bounded work time remains for reserved-session acquisition and shutdown",
      );
    session = await acquirePostgresJsReservedSession({
      connectionString: input.connectionString,
      target: {
        role: BOOTSTRAP_FIXTURE_TARGET.role,
        databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
        host: `${BOOTSTRAP_FIXTURE_TARGET.clientHost}:${BOOTSTRAP_FIXTURE_TARGET.clientPort}`,
      },
      connectTimeoutMs,
      cleanupMs: acquisitionCleanupMs,
      verifiedPackageVersion: currentToolchain.postgresJs,
      factory: faultTelemetry
        ? wrapFaultTrialFactory(input.factory, faultTelemetry)
        : input.factory,
    });
    session = latchSessionDiscard(session);
    controller = new RollbackController(session, grant, clock, wallClock);
    const backendPid = await controller.inspectInitialPid(overallDeadlineAt);
    progress.backendPid = backendPid;
    readers = createCanonicalLedgerReaders({
      expectedOwner: grant.target.databaseOwner,
    });

    phase = "before-ddl-read-only-capture";
    const beforeDeadline = clockLimit(grant.budgets.captureMs);
    await controller.beginReadOnly(beforeDeadline);
    await controller.query(
      "SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
      [`${grant.budgets.lockMs}ms`, `${grant.budgets.statementMs}ms`],
      beforeDeadline,
      "before-capture-timeouts",
    );
    baselineSnapshot = await captureSnapshot({
      controller,
      grant,
      readers,
      deadlineAt: beforeDeadline,
      label: "before-ddl",
      clock,
    });
    progress.baselineCaptured = true;
    await append(
      "before/inventory.json",
      baselineSnapshot.inventory,
      beforeDeadline,
    );
    await append(
      "before/supplemental.json",
      baselineSnapshot.supplemental,
      beforeDeadline,
    );
    await append(
      "before/internal-trigger-constraints.raw.json",
      baselineSnapshot.internalTriggerConstraints,
      beforeDeadline,
    );
    await append(
      "before/original-ledger.json",
      originalLedgerArtifact(baselineSnapshot.originalLedger),
      beforeDeadline,
    );
    assertEmptyBaseline(baselineSnapshot, grant);
    await append(
      "before/receipt.json",
      {
        evidenceClassification: "observed-unreviewed",
        rawInventorySha256: baselineSnapshot.inventorySha256,
        rawSupplementalSha256: baselineSnapshot.supplementalSha256,
        originalLedgerSha256: baselineSnapshot.originalLedgerSha256,
        targetIdentity: targetIdentityRecord(
          grant,
          baselineSnapshot.identitySha256,
        ),
        rootPreGrantReadOnlyHashesMatched: true,
        transaction: controller.events,
      },
      beforeDeadline,
    );
    await controller.rollbackOuter(beforeDeadline);

    phase = "bootstrap-transaction";
    const ddlDeadline = clockLimit(grant.budgets.overallMs);
    await controller.beginWrite(ddlDeadline);
    await controller.query(
      "SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
      [`${grant.budgets.lockMs}ms`, `${grant.budgets.statementMs}ms`],
      ddlDeadline,
      "bootstrap-timeouts",
    );
    for (const [index, statement] of INSTALLER_BOOTSTRAP_DDL.entries()) {
      bootstrapStarted = true;
      await controller.executeBootstrapDdl(statement, index, ddlDeadline);
      progress.ddlAcknowledgements += 1;
    }
    phase = "post-bootstrap-capture";
    const bootstrapCaptureDeadline = Math.min(
      ddlDeadline,
      clock() + grant.budgets.captureMs,
    );
    bootstrapSnapshot = await captureSnapshot({
      controller,
      grant,
      readers,
      deadlineAt: bootstrapCaptureDeadline,
      label: "post-bootstrap",
      clock,
    });
    await append(
      "bootstrap/inventory.json",
      bootstrapSnapshot.inventory,
      bootstrapCaptureDeadline,
    );
    await append(
      "bootstrap/supplemental.json",
      bootstrapSnapshot.supplemental,
      bootstrapCaptureDeadline,
    );
    await append(
      "bootstrap/internal-trigger-constraints.raw.json",
      bootstrapSnapshot.internalTriggerConstraints,
      bootstrapCaptureDeadline,
    );
    await append(
      "bootstrap/original-ledger.json",
      originalLedgerArtifact(bootstrapSnapshot.originalLedger),
      bootstrapCaptureDeadline,
    );
    assertInstallerInfrastructure(
      bootstrapSnapshot.inventory,
      bootstrapSnapshot.supplemental,
      true,
      undefined,
      bootstrapSnapshot.internalTriggerConstraints,
    );
    assertOutsideInstallerUnchanged(
      baselineSnapshot.inventory,
      bootstrapSnapshot.inventory,
      "bootstrap DDL",
    );
    if (
      bootstrapSnapshot.originalLedgerSha256 !==
        baselineSnapshot.originalLedgerSha256 ||
      bootstrapSnapshot.originalLedger.rows.length !== 0
    )
      hold("bootstrap DDL changed the original Drizzle ledger snapshot");
    const derivedProjection = assertProjectionContainsInfrastructure(
      bootstrapSnapshot.inventory,
      bootstrapSnapshot.supplemental,
    );
    await append(
      "bootstrap/installer-projection.derived.json",
      {
        evidenceClassification: "derived-unreviewed",
        derivation:
          "installerCatalogProjection(raw P2 V2 inventory, raw supplemental inventory)",
        sourceInventorySha256: bootstrapSnapshot.inventorySha256,
        sourceSupplementalSha256: bootstrapSnapshot.supplementalSha256,
        projection: derivedProjection,
        doesNotReplaceRawInventories: true,
        doesNotAuthorizeInstallerBinding: true,
      },
      bootstrapCaptureDeadline,
    );
    await append(
      "bootstrap/receipt.json",
      {
        evidenceClassification: "observed-unreviewed",
        bootstrapDdlSha256: grant.bootstrapDdlSha256,
        ddlAcknowledgements: progress.ddlAcknowledgements,
        inventorySha256: bootstrapSnapshot.inventorySha256,
        supplementalSha256: bootstrapSnapshot.supplementalSha256,
        originalLedgerSha256: bootstrapSnapshot.originalLedgerSha256,
        identitySha256: bootstrapSnapshot.identitySha256,
        triggers: bootstrapSnapshot.inventory.sections.triggers.filter(
          (row) => row.schema === "slowlane_install",
        ),
        internalTriggerConstraintsRaw:
          bootstrapSnapshot.internalTriggerConstraints,
      },
      bootstrapCaptureDeadline,
    );
    progress.bootstrapCaptured = true;

    if (faultGrant && faultTelemetry) {
      faultTelemetry.checkpointReached = true;
      faultTelemetry.checkpointReachedAt = new Date(wallClock()).toISOString();
      phase = `fault-trial-${faultGrant.trialKind}`;
      const checkpointArtifact = await append(
        "trial/checkpoint.json",
        {
          evidenceClassification: "observed-unreviewed",
          trialKind: faultGrant.trialKind,
          trialProfileSha256: faultGrant.trialProfileSha256,
          ddlAcknowledgements: progress.ddlAcknowledgements,
          bootstrapInventorySha256: bootstrapSnapshot.inventorySha256,
          bootstrapSupplementalSha256: bootstrapSnapshot.supplementalSha256,
          bootstrapOriginalLedgerSha256: bootstrapSnapshot.originalLedgerSha256,
          originalLedgerSha256: bootstrapSnapshot.originalLedgerSha256,
          backendPid,
          noFixtureRowsOrControlsDispatched: true,
        },
        bootstrapCaptureDeadline,
      );
      faultTelemetry.checkpointArtifactAcknowledged = true;
      faultTelemetry.checkpointArtifactSha256 = checkpointArtifact.sha256;
      if (faultGrant.trialKind === "transport-rollback-ack-lost") {
        faultTelemetry.intentionalPreMutationProbeReached = true;
        faultTelemetry.intentionalPreMutationProbePhase = phase;
        throw new Error("fixed-post-bootstrap-before-mutation");
      }

      const serverTimeoutMs =
        faultGrant.trialKind === "postgres-statement-timeout"
          ? 250
          : faultGrant.trialKind === "controller-deadline-cancel"
            ? 5_000
            : 500;
      const controllerDeadlineMs =
        faultGrant.trialKind === "postgres-statement-timeout" ? 5_000 : 250;
      await controller.query(
        "SELECT set_config('statement_timeout', $1, true)",
        [`${serverTimeoutMs}ms`],
        Math.min(overallDeadlineAt, clock() + grant.budgets.controlMs),
        "fixed-fault-trial-statement-timeout",
      );
      if (faultGrant.trialKind === "controller-deadline-cancel") {
        faultObserver = await acquireFaultTrialObserver({
          factory: input.factory,
          connectionString: input.connectionString,
          grant,
          backendPid,
          workDeadlineAt: overallDeadlineAt,
          cleanupDeadline: () => {
            if (!controller)
              throw new Error(
                "T2 observer cleanup lacks the shared controller",
              );
            return controller.startCleanupWindow();
          },
        });
        faultTelemetry.observerReady = true;
        faultTelemetry.observerReadyAt = new Date(wallClock()).toISOString();
      }
      const activeObservation = faultObserver
        ? faultObserver.pollFixedStimulus(overallDeadlineAt).then(
            (seen) => ({ seen }),
            (error: unknown) => ({ error }),
          )
        : null;
      const stimulus = controller.query(
        BOOTSTRAP_FAULT_TRIAL_PROFILE.stimulusSql,
        [],
        Math.min(overallDeadlineAt, clock() + controllerDeadlineMs),
        "fixed-fault-trial-stimulus",
      );
      let stimulusError: unknown = null;
      try {
        await stimulus;
      } catch (error) {
        stimulusError = error;
      }
      if (activeObservation) {
        const observation = await activeObservation;
        if ("error" in observation) throw observation.error;
        faultTelemetry.observerActiveQuerySeen = observation.seen;
        if (faultTelemetry.observerActiveQuerySeen)
          faultTelemetry.observerActiveQuerySeenAt = new Date(
            wallClock(),
          ).toISOString();
      }
      if (faultGrant.trialKind === "postgres-statement-timeout") {
        const observed = sanitizedSqlError(stimulusError);
        if (
          observed.code !== "57014" ||
          !observed.message?.toLowerCase().includes("statement timeout")
        )
          hold("T1 did not observe the exact PostgreSQL statement timeout");
      } else if (faultGrant.trialKind === "controller-deadline-cancel") {
        if (
          !stimulusError ||
          !faultTelemetry.controllerCancelRequested ||
          !faultTelemetry.cancelForwarded ||
          faultTelemetry.stimulusCancellationCause !== "user-request" ||
          !faultTelemetry.observerActiveQuerySeen
        )
          hold(
            "T2 controller cancellation, forwarded cancel or active-query observation is incomplete",
          );
      } else if (faultGrant.trialKind === "transport-cancel-unsettled") {
        if (
          !stimulusError ||
          !faultTelemetry.controllerCancelRequested ||
          faultTelemetry.cancelForwarded !== false
        )
          hold("T3 explicit cancellation suppression was not observed");
      }
      throw (
        stimulusError ??
        new Error(`fixed fault trial stimulus reached: ${faultGrant.trialKind}`)
      );
    }

    phase = "fixture-row-inserts";
    const controlDeadline = clockLimit(grant.budgets.controlMs);
    const committedAt = new Date(wallClock()).toISOString();
    const values = fixtureOnlyRows({
      grant,
      backendPid,
      originalLedgerSha256: baselineSnapshot.originalLedgerSha256,
      committedAt,
    });
    const installationInsert = await controller.query(
      FIXTURE_ROW_SQL.insertInstallation,
      [
        values.installation.installation_id,
        values.installation.manifest_sha256,
        values.installation.original_ledger_sha256,
      ],
      controlDeadline,
      "fixture-only-installation-insert",
    );
    if (installationInsert.length !== 1)
      hold("fixture-only installation INSERT acknowledgement is missing");
    const executionInsert = await controller.query(
      FIXTURE_ROW_SQL.insertExecution,
      [
        values.execution.installation_id,
        values.execution.ordinal,
        values.execution.filename,
        values.execution.file_sha256,
        values.execution.execution_sha256,
        values.execution.backend_pid,
        values.execution.committed_at,
      ],
      controlDeadline,
      "fixture-only-execution-insert",
    );
    if (executionInsert.length !== 1)
      hold("fixture-only execution INSERT acknowledgement is missing");
    fixtureRows = await readFixtureRows(
      controller,
      controlDeadline,
      "fixture-only-readback",
    );
    assertFixtureRows(fixtureRows, values);
    await append(
      "controls/fixture-rows.json",
      {
        evidenceClassification: "observed-unreviewed",
        purpose: "database-shape-and-trigger-controls-only",
        fixtureOnly: true,
        canonicalExecutionEvidence: false,
        installation: values.installation,
        execution: values.execution,
        readBack: fixtureRows,
        backendPid,
        createdTimestampPreserved: true,
      },
      controlDeadline,
    );

    phase = "append-only-controls";
    controlsCompleted = await executeRowControls({
      controller,
      grant,
      values,
      root: artifactRoot,
      append,
      clock,
      overallDeadlineAt,
    });
    controlsCompleted += await executeTruncateControls({
      controller,
      grant,
      readers,
      values,
      bootstrapSnapshot,
      append,
      clock,
      overallDeadlineAt,
    });
    progress.controlsAcknowledged = controlsCompleted;

    phase = "outer-rollback";
    cleanupDeadlineAt = controller.startCleanupWindow();
    await controller.rollbackOuter(cleanupDeadlineAt);
    progress.outerRollbackAcknowledged = true;
    phase = "post-rollback-read-only-capture";
    const afterCaptureDeadline = Math.min(
      cleanupDeadlineAt,
      clock() + grant.budgets.captureMs,
    );
    await controller.beginReadOnly(afterCaptureDeadline);
    const afterRollback = await captureSnapshot({
      controller,
      grant,
      readers,
      deadlineAt: afterCaptureDeadline,
      label: "after-rollback",
      clock,
    });
    finalSnapshot = afterRollback;
    await append(
      "after-rollback/inventory.json",
      afterRollback.inventory,
      cleanupDeadlineAt,
    );
    await append(
      "after-rollback/supplemental.json",
      afterRollback.supplemental,
      cleanupDeadlineAt,
    );
    await append(
      "after-rollback/internal-trigger-constraints.raw.json",
      afterRollback.internalTriggerConstraints,
      cleanupDeadlineAt,
    );
    await append(
      "after-rollback/original-ledger.json",
      originalLedgerArtifact(afterRollback.originalLedger),
      cleanupDeadlineAt,
    );
    assertEmptyBaseline(afterRollback, grant);
    assertInstallerInfrastructure(
      afterRollback.inventory,
      afterRollback.supplemental,
      false,
      undefined,
      afterRollback.internalTriggerConstraints,
    );
    if (
      afterRollback.inventorySha256 !== baselineSnapshot.inventorySha256 ||
      afterRollback.supplementalSha256 !==
        baselineSnapshot.supplementalSha256 ||
      afterRollback.originalLedgerSha256 !==
        baselineSnapshot.originalLedgerSha256
    )
      hold(
        "outer ROLLBACK did not restore exact independently root-attested raw baseline hashes",
      );
    await controller.rollbackOuter(cleanupDeadlineAt);
    progress.inspectionRollbackAcknowledged = true;
    progress.afterRollbackCaptured = true;
  } catch (error) {
    terminalFailure = error;
  }

  if (!cleanupDeadlineAt) {
    if (controller) cleanupDeadlineAt = controller.startCleanupWindow();
    else {
      const cleanupStarted = clock();
      cleanupDeadlineAt = Math.min(
        cleanupStarted + grant.budgets.cleanupMs,
        cleanupStarted +
          Math.max(0, Date.parse(grant.cleanupExpiresAt) - wallClock()),
      );
    }
  }
  if (faultObserver) {
    try {
      await faultObserver.close(cleanupDeadlineAt);
      if (faultTelemetry) {
        faultTelemetry.observerClosed = true;
        faultTelemetry.observerClosedAt = new Date(wallClock()).toISOString();
      }
    } catch (error) {
      cleanupFailure ??= error;
      cleanupFailures.push(error);
    }
  }
  if (controller) {
    if (
      controller.currentState === "write" ||
      controller.currentState === "read-only"
    ) {
      try {
        await controller.rollbackOuter(cleanupDeadlineAt);
        progress.outerRollbackAcknowledged = true;
      } catch (error) {
        cleanupFailure = error;
        cleanupFailures.push(error);
      }
    }
    if (
      bootstrapStarted &&
      progress.outerRollbackAcknowledged &&
      !progress.afterRollbackCaptured &&
      faultTelemetry?.kind !== "controller-deadline-cancel" &&
      controller.currentState === "rolled-back" &&
      readers
    ) {
      try {
        const postFailureDeadline = Math.min(
          cleanupDeadlineAt,
          clock() + grant.budgets.captureMs,
        );
        await controller.beginReadOnly(postFailureDeadline);
        const afterRollback = await captureSnapshot({
          controller,
          grant,
          readers,
          deadlineAt: postFailureDeadline,
          label: "after-rollback-hold-inspection",
          clock,
        });
        finalSnapshot = afterRollback;
        await append(
          "after-rollback/inventory.json",
          afterRollback.inventory,
          cleanupDeadlineAt,
        );
        await append(
          "after-rollback/supplemental.json",
          afterRollback.supplemental,
          cleanupDeadlineAt,
        );
        await append(
          "after-rollback/internal-trigger-constraints.raw.json",
          afterRollback.internalTriggerConstraints,
          cleanupDeadlineAt,
        );
        await append(
          "after-rollback/original-ledger.json",
          originalLedgerArtifact(afterRollback.originalLedger),
          cleanupDeadlineAt,
        );
        assertEmptyBaseline(afterRollback, grant);
        assertInstallerInfrastructure(
          afterRollback.inventory,
          afterRollback.supplemental,
          false,
          undefined,
          afterRollback.internalTriggerConstraints,
        );
        await controller.rollbackOuter(cleanupDeadlineAt);
        progress.inspectionRollbackAcknowledged = true;
        progress.afterRollbackCaptured = true;
      } catch (error) {
        cleanupFailure = error;
        cleanupFailures.push(error);
      }
    }
    try {
      await controller.discard(cleanupDeadlineAt);
    } catch (error) {
      cleanupFailure ??= error;
      cleanupFailures.push(error);
    }
  }
  if (
    terminalFailure ||
    cleanupFailure ||
    !progress.outerRollbackAcknowledged ||
    !progress.afterRollbackCaptured
  ) {
    const failure = {
      evidenceClassification: "HOLD",
      purpose: faultGrant?.purpose ?? BOOTSTRAP_FIXTURE_PURPOSE,
      runId,
      phase,
      completedDdlStatements: progress.ddlAcknowledgements,
      completedControls: controlsCompleted,
      baselineCaptured: progress.baselineCaptured,
      bootstrapCaptured: progress.bootstrapCaptured,
      outerRollbackAcknowledged: progress.outerRollbackAcknowledged,
      afterRollbackCaptured: progress.afterRollbackCaptured,
      backendPid: progress.backendPid,
      transactionEvents: controller?.events ?? [],
      sessionDiscard: controller?.discardStatus ?? {
        attempted: false,
        acknowledged: false,
        errorName: null,
      },
      terminalErrorName: errorName(terminalFailure),
      terminalSqlError: sanitizedSqlError(terminalFailure),
      cleanupErrorName: cleanupFailure ? errorName(cleanupFailure) : null,
      grantSha256: grantFile.sha256,
      artifacts,
      reviewed: false,
      rootRatified: false,
      noCanonicalExecutionClaim: true,
      faultTrial: faultTelemetry,
    };
    let artifactFailure: unknown = null;
    let terminalAttempt: Record<string, unknown> | null = null;
    try {
      await append("failure.json", failure, cleanupDeadlineAt);
      terminalAttempt = {
        ...failure,
        outcome: "HOLD",
        finalInventorySha256: finalSnapshot?.inventorySha256 ?? null,
        finalSupplementalSha256: finalSnapshot?.supplementalSha256 ?? null,
        artifacts: artifacts.map((artifact) => ({ ...artifact })),
      };
      await append("attempt.json", terminalAttempt, cleanupDeadlineAt);
      if (faultGrant && faultTelemetry) {
        const sqlError = sanitizedSqlError(terminalFailure);
        const discard = controller?.discardStatus ?? {
          attempted: false,
          acknowledged: false,
          errorName: null,
        };
        expectedFaultPredicatePassed =
          progress.ddlAcknowledgements === INSTALLER_BOOTSTRAP_DDL.length &&
          progress.bootstrapCaptured &&
          discard.acknowledged &&
          baselineSnapshot?.inventorySha256 ===
            grant.target.emptyInventorySha256 &&
          baselineSnapshot?.supplementalSha256 ===
            grant.target.emptySupplementalSha256 &&
          baselineSnapshot?.originalLedgerSha256 ===
            grant.target.emptyOriginalLedgerSha256 &&
          (faultGrant.trialKind === "postgres-statement-timeout"
            ? sqlError.code === "57014" &&
              Boolean(
                sqlError.message?.toLowerCase().includes("statement timeout"),
              ) &&
              progress.outerRollbackAcknowledged &&
              progress.afterRollbackCaptured
            : faultGrant.trialKind === "controller-deadline-cancel"
              ? faultTelemetry.controllerCancelRequested &&
                faultTelemetry.cancelForwarded === true &&
                faultTelemetry.stimulusCancellationCause === "user-request" &&
                faultTelemetry.controllerSettlement?.status === "rejected" &&
                faultTelemetry.controllerSettlement.sqlState === "57014" &&
                faultTelemetry.observerReady &&
                faultTelemetry.observerActiveQuerySeen &&
                faultTelemetry.observerClosed &&
                progress.outerRollbackAcknowledged &&
                !progress.afterRollbackCaptured &&
                cleanupFailures.length === 0
              : faultGrant.trialKind === "transport-cancel-unsettled"
                ? faultTelemetry.controllerCancelRequested &&
                  faultTelemetry.cancelForwarded === false &&
                  faultTelemetry.stimulusSettlement?.status === "rejected" &&
                  faultTelemetry.stimulusSettlement.sqlState === "57014" &&
                  faultTelemetry.wrapperReleased &&
                  !progress.outerRollbackAcknowledged &&
                  !progress.afterRollbackCaptured &&
                  cleanupFailures.length === 0
                : faultTelemetry.outerRollbackIntercepted &&
                  faultTelemetry.checkpointArtifactAcknowledged &&
                  Boolean(faultTelemetry.checkpointArtifactSha256) &&
                  faultTelemetry.intentionalPreMutationProbeReached &&
                  faultTelemetry.intentionalPreMutationProbePhase ===
                    "fault-trial-transport-rollback-ack-lost" &&
                  phase === "fault-trial-transport-rollback-ack-lost" &&
                  terminalFailure instanceof Error &&
                  terminalFailure.message ===
                    "fixed-post-bootstrap-before-mutation" &&
                  faultTelemetry.rollbackServerSettlement?.status ===
                    "fulfilled" &&
                  faultTelemetry.rollbackControllerAcknowledgementWithheld &&
                  !progress.outerRollbackAcknowledged &&
                  !progress.afterRollbackCaptured &&
                  cleanupFailures.length === 1 &&
                  cleanupFailure instanceof Error &&
                  cleanupFailure.message ===
                    "fault-trial outer ROLLBACK acknowledgement withheld") &&
          (faultGrant.trialKind === "postgres-statement-timeout"
            ? cleanupFailure === null &&
              progress.inspectionRollbackAcknowledged &&
              finalSnapshot?.inventorySha256 ===
                baselineSnapshot?.inventorySha256 &&
              finalSnapshot?.supplementalSha256 ===
                baselineSnapshot?.supplementalSha256 &&
              finalSnapshot?.originalLedgerSha256 ===
                baselineSnapshot?.originalLedgerSha256 &&
              finalSnapshot?.inventorySha256 ===
                grant.target.emptyInventorySha256 &&
              finalSnapshot?.supplementalSha256 ===
                grant.target.emptySupplementalSha256 &&
              finalSnapshot?.originalLedgerSha256 ===
                grant.target.emptyOriginalLedgerSha256
            : faultGrant.trialKind === "transport-rollback-ack-lost"
              ? true
              : cleanupFailure === null);
        const trialReceipt = {
          evidenceClassification: expectedFaultPredicatePassed
            ? "observed-unreviewed"
            : "HOLD",
          purpose: BOOTSTRAP_FAULT_TRIAL_PURPOSE,
          trialKind: faultGrant.trialKind,
          trialPlanSha256: faultGrant.planSha256,
          trialProfileSha256: faultGrant.trialProfileSha256,
          stimulusSqlSha256:
            faultGrant.trialKind === "transport-rollback-ack-lost"
              ? null
              : sha256(BOOTSTRAP_FAULT_TRIAL_PROFILE.stimulusSql),
          fixedFailureLabel:
            faultGrant.trialKind === "transport-rollback-ack-lost"
              ? "fixed-post-bootstrap-before-mutation"
              : null,
          checkpointReached: faultTelemetry.checkpointReached,
          ddlAcknowledgements: progress.ddlAcknowledgements,
          controllerOutcome: {
            phase,
            terminalErrorName: errorName(terminalFailure),
            terminalSqlError: sqlError,
            transactionEvents: controller?.events ?? [],
            outerRollbackAcknowledged: progress.outerRollbackAcknowledged,
            afterRollbackCaptured: progress.afterRollbackCaptured,
            inspectionRollbackAcknowledged:
              progress.inspectionRollbackAcknowledged,
            baselineInventorySha256: baselineSnapshot?.inventorySha256 ?? null,
            baselineSupplementalSha256:
              baselineSnapshot?.supplementalSha256 ?? null,
            baselineOriginalLedgerSha256:
              baselineSnapshot?.originalLedgerSha256 ?? null,
            afterRollbackInventorySha256:
              finalSnapshot?.inventorySha256 ?? null,
            afterRollbackSupplementalSha256:
              finalSnapshot?.supplementalSha256 ?? null,
            afterRollbackOriginalLedgerSha256:
              finalSnapshot?.originalLedgerSha256 ?? null,
            afterRollbackHashesMatchGrantedEmptyBaseline:
              progress.afterRollbackCaptured
                ? finalSnapshot?.inventorySha256 ===
                    grant.target.emptyInventorySha256 &&
                  finalSnapshot?.supplementalSha256 ===
                    grant.target.emptySupplementalSha256 &&
                  finalSnapshot?.originalLedgerSha256 ===
                    grant.target.emptyOriginalLedgerSha256
                : null,
            postFaultControllerCapture:
              faultTelemetry.postFaultControllerCapture,
            sessionDiscard: discard,
          },
          nativeObservations: faultTelemetry,
          expectedPredicatePassed: expectedFaultPredicatePassed,
          independentInspection: "separate-root-receipt-required",
          reviewed: false,
          rootRatified: false,
          metadataAdmission: false,
          noCanonicalExecutionClaim: true,
        };
        await append("trial/receipt.json", trialReceipt, cleanupDeadlineAt);
        await append(
          "trial/index.json",
          {
            evidenceClassification: "observed-unreviewed",
            includesIndexItself: false,
            trialKind: faultGrant.trialKind,
            files: artifacts.map((artifact) => ({ ...artifact })),
            terminalSha256: sha256(stableJson(terminalAttempt)),
            expectedPredicatePassed: expectedFaultPredicatePassed,
            reviewed: false,
            rootRatified: false,
          },
          cleanupDeadlineAt,
        );
      }
    } catch (error) {
      artifactFailure = error;
    }
    if (faultGrant && faultTelemetry && !artifactFailure)
      return {
        runId,
        outcome: "HOLD",
        trialKind: faultGrant.trialKind,
        artifactRoot,
        expectedPredicatePassed: expectedFaultPredicatePassed,
        ddlAcknowledgements: progress.ddlAcknowledgements,
        outerRollbackAcknowledged: progress.outerRollbackAcknowledged,
        afterRollbackCaptured: progress.afterRollbackCaptured,
        sessionDiscard: controller?.discardStatus ?? {
          attempted: false,
          acknowledged: false,
          errorName: null,
        },
      };
    if (artifactFailure)
      hold(
        `fixture HOLD at ${phase}; cleanup/artifact failure: ${errorName(artifactFailure)}`,
      );
    hold(
      `fixture stopped at ${phase}; no success or rollback state was inferred (${terminalFailure ? errorName(terminalFailure) : errorName(cleanupFailure)})`,
    );
  }

  const successDeadline = cleanupDeadlineAt;
  const terminal = {
    evidenceClassification: "observed-unreviewed",
    purpose: BOOTSTRAP_FIXTURE_PURPOSE,
    runId,
    sourceCommit,
    ddlAcknowledgements: progress.ddlAcknowledgements,
    controlsAcknowledged: progress.controlsAcknowledged,
    backendPid: progress.backendPid,
    outerRollbackAcknowledged: progress.outerRollbackAcknowledged,
    baselineInventorySha256: baselineSnapshot?.inventorySha256,
    baselineSupplementalSha256: baselineSnapshot?.supplementalSha256,
    afterRollbackInventorySha256: finalSnapshot?.inventorySha256,
    afterRollbackSupplementalSha256: finalSnapshot?.supplementalSha256,
    transactionEvents: controller?.events ?? [],
    sessionDiscard: controller?.discardStatus ?? {
      attempted: false,
      acknowledged: false,
      errorName: null,
    },
    artifacts: artifacts.map((artifact) => ({ ...artifact })),
    reviewed: false,
    rootRatified: false,
    metadataAdmission: false,
    noCanonicalExecutionClaim: true,
  };
  await append("attempt.json", terminal, successDeadline);
  await append(
    "artifact-index.json",
    {
      evidenceClassification: "observed-unreviewed",
      includesIndexItself: false,
      artifacts,
      terminalSha256: sha256(stableJson(terminal)),
      reviewed: false,
      rootRatified: false,
    },
    successDeadline,
  );
  return {
    runId,
    outcome: "observed-unreviewed",
    artifactRoot,
    sourceCommit,
    completedDdlStatements: progress.ddlAcknowledgements,
    completedControls: progress.controlsAcknowledged,
    baselineInventorySha256: baselineSnapshot?.inventorySha256 ?? "",
    baselineSupplementalSha256: baselineSnapshot?.supplementalSha256 ?? "",
    afterRollbackInventorySha256: finalSnapshot?.inventorySha256 ?? "",
    afterRollbackSupplementalSha256: finalSnapshot?.supplementalSha256 ?? "",
  };
}
