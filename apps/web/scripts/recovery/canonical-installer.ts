import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import {
  CanonicalHoldError,
  type CanonicalSession,
  type DriverBudgets,
  readPinnedBackendPid,
  withExplicitTransaction,
} from "./canonical-driver";
import {
  assertGrantAllows,
  type CanonicalGrant,
  type CanonicalGrantExpectation,
  validateCanonicalGrant,
} from "./canonical-grant";
import {
  type AdoptionAttestation,
  buildExecutionRecord,
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  type InstallationLedger,
  installationOriginHash,
  type OriginalLedgerSnapshot,
  stableJson,
  validateAdoptionAttestation,
  validateExecutionLedger,
  validateOriginalLedgerPrefix,
} from "./canonical-protocol";
import { sha256 } from "./manifest";

export const INSTALLER_INFRASTRUCTURE_OBJECTS = [
  "schema:slowlane_install",
  "table:slowlane_install.installations",
  "table:slowlane_install.executions",
  "constraint:slowlane_install.installations_pkey",
  "constraint:slowlane_install.installations_manifest_sha256_check",
  "constraint:slowlane_install.installations_origin_kind_check",
  "constraint:slowlane_install.installations_origin_through_ordinal_check",
  "constraint:slowlane_install.installations_attestation_sha256_check",
  "constraint:slowlane_install.installations_original_ledger_sha256_check",
  "constraint:slowlane_install.installations_origin_consistency_check",
  "constraint:slowlane_install.executions_pkey",
  "constraint:slowlane_install.executions_installation_id_fkey",
  "constraint:slowlane_install.executions_ordinal_check",
  "constraint:slowlane_install.executions_file_sha256_check",
  "constraint:slowlane_install.executions_previous_execution_sha256_check",
  "constraint:slowlane_install.executions_execution_sha256_check",
  "constraint:slowlane_install.executions_backend_pid_check",
  "constraint:slowlane_install.executions_installation_id_execution_sha256_key",
  "index:slowlane_install.installations_pkey",
  "index:slowlane_install.executions_pkey",
  "index:slowlane_install.executions_installation_id_execution_sha256_key",
  "function:slowlane_install.reject_mutation()",
  "trigger:slowlane_install.installations_immutable",
  "trigger:slowlane_install.installations_no_truncate",
  "trigger:slowlane_install.executions_immutable",
  "trigger:slowlane_install.executions_no_truncate",
] as const;

/** Proposed installer-owned infrastructure. It is never run by module import or proposal mode. */
export const INSTALLER_BOOTSTRAP_DDL = [
  `CREATE SCHEMA slowlane_install`,
  `CREATE TABLE slowlane_install.installations (
     installation_id text NOT NULL,
     manifest_sha256 text NOT NULL,
     origin_kind text NOT NULL,
     origin_through_ordinal integer NOT NULL,
     attestation_sha256 text,
     original_ledger_sha256 text,
     created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
     CONSTRAINT installations_pkey PRIMARY KEY (installation_id),
     CONSTRAINT installations_manifest_sha256_check CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT installations_origin_kind_check CHECK (origin_kind IN ('fresh', 'adopted-prefix')),
     CONSTRAINT installations_origin_through_ordinal_check CHECK (origin_through_ordinal BETWEEN -1 AND 12),
     CONSTRAINT installations_attestation_sha256_check CHECK (attestation_sha256 IS NULL OR attestation_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT installations_original_ledger_sha256_check CHECK (original_ledger_sha256 IS NULL OR original_ledger_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT installations_origin_consistency_check CHECK ((origin_kind = 'fresh' AND origin_through_ordinal = -1 AND attestation_sha256 IS NULL AND original_ledger_sha256 IS NOT NULL)
         OR (origin_kind = 'adopted-prefix' AND origin_through_ordinal >= 0 AND attestation_sha256 IS NOT NULL AND original_ledger_sha256 IS NOT NULL))
   )`,
  `CREATE TABLE slowlane_install.executions (
     installation_id text NOT NULL,
     ordinal integer NOT NULL,
     filename text NOT NULL,
     file_sha256 text NOT NULL,
     previous_execution_sha256 text,
     execution_sha256 text NOT NULL,
     backend_pid integer NOT NULL,
     committed_at timestamptz NOT NULL,
     CONSTRAINT executions_installation_id_fkey FOREIGN KEY (installation_id) REFERENCES slowlane_install.installations(installation_id),
     CONSTRAINT executions_ordinal_check CHECK (ordinal BETWEEN 0 AND 12),
     CONSTRAINT executions_file_sha256_check CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT executions_previous_execution_sha256_check CHECK (previous_execution_sha256 IS NULL OR previous_execution_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT executions_execution_sha256_check CHECK (execution_sha256 ~ '^[a-f0-9]{64}$'),
     CONSTRAINT executions_backend_pid_check CHECK (backend_pid > 0),
     CONSTRAINT executions_pkey PRIMARY KEY (installation_id, ordinal),
     CONSTRAINT executions_installation_id_execution_sha256_key UNIQUE (installation_id, execution_sha256)
   )`,
  `CREATE FUNCTION slowlane_install.reject_mutation() RETURNS trigger
   LANGUAGE plpgsql AS $canonical$
   BEGIN
     RAISE EXCEPTION 'canonical installer ledger is append-only';
   END;
   $canonical$`,
  `CREATE TRIGGER installations_immutable BEFORE UPDATE OR DELETE ON slowlane_install.installations
   FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()`,
  `CREATE TRIGGER executions_immutable BEFORE UPDATE OR DELETE ON slowlane_install.executions
   FOR EACH ROW EXECUTE FUNCTION slowlane_install.reject_mutation()`,
  `CREATE TRIGGER installations_no_truncate BEFORE TRUNCATE ON slowlane_install.installations
   FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()`,
  `CREATE TRIGGER executions_no_truncate BEFORE TRUNCATE ON slowlane_install.executions
   FOR EACH STATEMENT EXECUTE FUNCTION slowlane_install.reject_mutation()`,
] as const;

export type CompleteCatalogInventoryV2 = {
  formatVersion: 2;
  sections: Record<string, unknown> & {
    routines: unknown[];
    extensionMembership: unknown[];
    triggers: unknown[];
  };
};

/** P2 owns this binding. Missing completeness/projection validation is a hard stop. */
export type CanonicalCatalogBinding = {
  captureCompleteCatalog(
    query: (
      sql: string,
      parameters?: readonly unknown[],
    ) => Promise<Array<Record<string, unknown>>>,
  ): Promise<CompleteCatalogInventoryV2>;
  assertCompleteCatalogV2(inventory: CompleteCatalogInventoryV2): void;
  assertCanonicalPrefix(
    inventory: CompleteCatalogInventoryV2,
    throughOrdinal: number,
  ): void;
  assertInstallerInfrastructure(
    inventory: CompleteCatalogInventoryV2,
    present: boolean,
  ): void;
  assertFreshTargetEmpty(inventory: CompleteCatalogInventoryV2): void;
  assertCanonicalFileAdmissible(
    inventory: CompleteCatalogInventoryV2,
    ordinal: number,
  ): void;
};

export type CanonicalInstallerConfig = {
  mode: "fresh" | "upgrade" | "resume" | "adopt";
  grant: CanonicalGrant;
  grantExpectation: CanonicalGrantExpectation;
  webRoot: string;
  installationId: string;
  session: CanonicalSession;
  catalog: CanonicalCatalogBinding | null;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  budgets: DriverBudgets & {
    connectMs: number;
    lockMs: number;
    fileMs: number;
    runMs: number;
    postFailureInspectionMs: number;
    cleanupMs: number;
  };
  databaseIdentitySha256: string;
  readInstallationLedger: (
    query: (
      sql: string,
      parameters?: readonly unknown[],
    ) => Promise<Array<Record<string, unknown>>>,
  ) => Promise<InstallationLedger | null>;
  readOriginalLedger: (
    query: (
      sql: string,
      parameters?: readonly unknown[],
    ) => Promise<Array<Record<string, unknown>>>,
  ) => Promise<OriginalLedgerSnapshot>;
  loadAdoptionAttestation?: (
    throughOrdinal: number,
  ) => Promise<AdoptionAttestation>;
};

export type CanonicalInstallResult = {
  status: "committed" | "already-current";
  installationId: string;
  throughOrdinal: number;
  executionCount: number;
  chainSha256: string;
  databaseIdentitySha256: string;
};

export type CanonicalAttemptStatus =
  | "attempted"
  | "committed"
  | "rolled-back"
  | "uncertain"
  | "recovered-committed"
  | "recovered-not-committed";

export type CanonicalAttemptReceipt = {
  protocol: 1;
  receiptId: string;
  grantSha256: string;
  databaseIdentitySha256: string;
  manifestSha256: string;
  mode: "fresh" | "upgrade" | "resume" | "adopt";
  status: CanonicalAttemptStatus;
  startedAt: string;
  finishedAt: string | null;
  knownThroughOrdinal: number;
  observedExecutionLedgerSha256: string | null;
  observedCatalogSha256: string | null;
  rollbackAcknowledged: boolean;
  reasonCode:
    | "none"
    | "sql-failed"
    | "inspection-incomplete"
    | "commit-unknown"
    | "receipt-recovery";
};

export function createCanonicalAttemptReceipt(
  input: Omit<CanonicalAttemptReceipt, "protocol" | "receiptId">,
): CanonicalAttemptReceipt {
  return { protocol: 1, receiptId: randomUUID(), ...input };
}

export async function writeOnceCanonicalAttemptReceipt(input: {
  webRoot: string;
  receipt: CanonicalAttemptReceipt;
}): Promise<{ path: string; sha256: string }> {
  const receipt = input.receipt;
  const expectedKeys = [
    "protocol",
    "receiptId",
    "grantSha256",
    "databaseIdentitySha256",
    "manifestSha256",
    "mode",
    "status",
    "startedAt",
    "finishedAt",
    "knownThroughOrdinal",
    "observedExecutionLedgerSha256",
    "observedCatalogSha256",
    "rollbackAcknowledged",
    "reasonCode",
  ].sort();
  if (
    JSON.stringify(Object.keys(receipt).sort()) !== JSON.stringify(expectedKeys)
  )
    reject("attempt receipt has unknown or missing fields");
  if (receipt.protocol !== 1 || !/^[0-9a-f-]{36}$/.test(receipt.receiptId))
    reject("attempt receipt identity or protocol is invalid");
  if (
    ![
      receipt.grantSha256,
      receipt.databaseIdentitySha256,
      receipt.manifestSha256,
    ].every((value) => /^[a-f0-9]{64}$/.test(value))
  )
    reject("attempt receipt hashes are malformed");
  if (
    !Number.isInteger(receipt.knownThroughOrdinal) ||
    receipt.knownThroughOrdinal < -1 ||
    receipt.knownThroughOrdinal > 12
  )
    reject("attempt receipt ordinal is outside canonical range");
  if (
    !Number.isFinite(Date.parse(receipt.startedAt)) ||
    (receipt.finishedAt !== null &&
      !Number.isFinite(Date.parse(receipt.finishedAt)))
  )
    reject("attempt receipt timestamps are invalid");
  if (
    ![
      "attempted",
      "committed",
      "rolled-back",
      "uncertain",
      "recovered-committed",
      "recovered-not-committed",
    ].includes(receipt.status)
  )
    reject("attempt receipt status is unsupported");
  if (!["fresh", "upgrade", "resume", "adopt"].includes(receipt.mode))
    reject("attempt receipt mode is unsupported");
  if (
    ![
      "none",
      "sql-failed",
      "inspection-incomplete",
      "commit-unknown",
      "receipt-recovery",
    ].includes(receipt.reasonCode)
  )
    reject("attempt receipt reason code is unsupported");
  if (receipt.finishedAt === null && receipt.status !== "attempted")
    reject("final attempt status requires a completion timestamp");
  if (
    (receipt.observedExecutionLedgerSha256 !== null &&
      !/^[a-f0-9]{64}$/.test(receipt.observedExecutionLedgerSha256)) ||
    (receipt.observedCatalogSha256 !== null &&
      !/^[a-f0-9]{64}$/.test(receipt.observedCatalogSha256))
  )
    reject("observed ledger/catalog digest is malformed");
  if (
    receipt.status === "committed" ||
    receipt.status === "recovered-committed"
  ) {
    if (
      receipt.knownThroughOrdinal !== 12 ||
      !receipt.observedExecutionLedgerSha256 ||
      !receipt.observedCatalogSha256
    )
      reject(
        "committed receipt requires observed final ledger and catalog proof",
      );
  }
  if (receipt.status === "rolled-back") {
    if (
      !receipt.rollbackAcknowledged ||
      !receipt.observedExecutionLedgerSha256 ||
      !receipt.observedCatalogSha256
    )
      reject(
        "not-committed receipt requires acknowledged rollback plus observed prefix proof",
      );
  }
  if (
    receipt.status === "recovered-not-committed" &&
    (!receipt.observedExecutionLedgerSha256 || !receipt.observedCatalogSha256)
  )
    reject(
      "recovered not-committed receipt requires exact absent-row and pre-prefix catalog proof",
    );
  if (receipt.status === "uncertain" && receipt.reasonCode === "none")
    reject("uncertain receipt requires an explicit content-free reason code");
  const bytes = `${stableJson(receipt)}\n`;
  const root = resolve(input.webRoot);
  const directory = resolve(root, ".work", "canonical-attempts");
  if (!directory.startsWith(`${root}${sep}`))
    reject("attempt receipt directory escaped web root");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const realRoot = await realpath(root);
  const realDirectory = await realpath(directory);
  if (!realDirectory.startsWith(`${realRoot}${sep}`))
    reject("attempt receipt directory resolves outside web root");
  const filename = `attempt-${receipt.receiptId}.json`;
  if (basename(filename) !== filename)
    reject("attempt receipt filename is invalid");
  const target = resolve(realDirectory, filename);
  if (dirname(target) !== realDirectory)
    reject("attempt receipt path escaped its fixed directory");
  const handle = await open(target, "wx", 0o600);
  try {
    await handle.writeFile(bytes, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  if ((await readFile(target, "utf8")) !== bytes)
    reject("attempt receipt bytes changed after exclusive write");
  return { path: target, sha256: sha256(stableJson(receipt)) };
}

function reject(message: string): never {
  throw new Error(`Canonical installer stopped: ${message}`);
}

function requireCatalogBinding(
  binding: CanonicalCatalogBinding | null,
): CanonicalCatalogBinding {
  if (
    !binding ||
    typeof binding.captureCompleteCatalog !== "function" ||
    typeof binding.assertCompleteCatalogV2 !== "function" ||
    typeof binding.assertCanonicalPrefix !== "function" ||
    typeof binding.assertInstallerInfrastructure !== "function" ||
    typeof binding.assertFreshTargetEmpty !== "function" ||
    typeof binding.assertCanonicalFileAdmissible !== "function"
  )
    reject("complete P2 CatalogInventoryV2 binding is absent");
  return binding;
}

async function readVerifiedFiles(
  webRoot: string,
): Promise<Array<{ filename: string; sha256: string; sql: string }>> {
  const files = [];
  for (const item of CANONICAL_FILE_MANIFEST) {
    const sql = await readFile(
      resolve(webRoot, "drizzle", item.filename),
      "utf8",
    );
    const digest = sha256(sql);
    if (digest !== item.sha256)
      reject(`canonical source changed: ${item.filename}`);
    files.push({ filename: item.filename, sha256: digest, sql });
  }
  return files;
}

function createQuery(
  session: CanonicalSession,
  statementMs: number,
  cleanupMs: number,
  deadlineAt: number,
  clock: () => number,
  markUnusable: () => void,
  operationDeadline: () => number,
) {
  return async (
    sql: string,
    parameters: readonly unknown[] = [],
    absoluteDeadlineAt?: number,
  ): Promise<Array<Record<string, unknown>>> => {
    const remaining = Math.floor(
      Math.min(
        statementMs,
        deadlineAt - clock(),
        operationDeadline() - clock(),
        absoluteDeadlineAt === undefined
          ? Number.POSITIVE_INFINITY
          : absoluteDeadlineAt - clock(),
      ),
    );
    if (remaining <= 0)
      throw new CanonicalHoldError(
        "run deadline exhausted before next SQL statement",
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const operation = session.query(sql, parameters);
    let timedOut = false;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, rejectPromise) => {
          timer = setTimeout(() => {
            timedOut = true;
            rejectPromise(
              new CanonicalHoldError(
                "SQL statement exceeded its finite budget",
              ),
            );
          }, remaining);
        }),
      ]);
    } catch (error) {
      if (!timedOut) {
        markUnusable();
        await session.discard();
        throw new CanonicalHoldError(
          "pinned session SQL failed; close without retrying or advancing",
          { cause: error },
        );
      }
      session.cancelCurrent();
      const settled = await Promise.race([
        operation.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolvePromise) =>
          setTimeout(() => resolvePromise(false), cleanupMs),
        ),
      ]);
      if (!settled) {
        markUnusable();
        await session.discard();
        throw new CanonicalHoldError(
          "timed-out SQL remained active; session discarded for bounded recovery inspection",
          { cause: error },
        );
      }
      markUnusable();
      await session.discard();
      throw new CanonicalHoldError(
        "timed-out SQL settled after cancellation; outcome remains unresolved",
        { cause: error },
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

async function captureAndValidate(
  catalog: CanonicalCatalogBinding,
  query: (
    sql: string,
    parameters?: readonly unknown[],
    absoluteDeadlineAt?: number,
  ) => Promise<Array<Record<string, unknown>>>,
  throughOrdinal: number,
  infrastructurePresent: boolean,
  clock: () => number,
  inspectionMs: number,
  outerDeadlineAt: number,
): Promise<CompleteCatalogInventoryV2> {
  const inventory = await captureCompleteCatalogWithinDeadline(
    catalog,
    query,
    clock,
    inspectionMs,
    outerDeadlineAt,
  );
  if (inventory?.formatVersion !== 2)
    reject("catalog collection did not return formatVersion 2");
  catalog.assertCompleteCatalogV2(inventory);
  catalog.assertInstallerInfrastructure(inventory, infrastructurePresent);
  if (throughOrdinal >= 0)
    catalog.assertCanonicalPrefix(inventory, throughOrdinal);
  return inventory;
}

async function captureCompleteCatalogWithinDeadline(
  catalog: CanonicalCatalogBinding,
  query: (
    sql: string,
    parameters?: readonly unknown[],
    absoluteDeadlineAt?: number,
  ) => Promise<Array<Record<string, unknown>>>,
  clock: () => number,
  inspectionMs: number,
  outerDeadlineAt: number,
): Promise<CompleteCatalogInventoryV2> {
  const deadlineAt = Math.min(outerDeadlineAt, clock() + inspectionMs);
  if (deadlineAt <= clock())
    throw new CanonicalHoldError(
      "complete catalog inspection deadline expired before its first query",
    );
  return catalog.captureCompleteCatalog((sql, parameters = []) =>
    query(sql, parameters, deadlineAt),
  );
}

async function assertTargetIdentity(
  query: (
    sql: string,
    parameters?: readonly unknown[],
    absoluteDeadlineAt?: number,
  ) => Promise<Array<Record<string, unknown>>>,
  expectedSha256: string,
): Promise<void> {
  const rows = await query(
    "SELECT d.oid::text AS database_oid, current_database() AS database_name, pg_get_userbyid(d.datdba) AS database_owner, current_user AS role_name, inet_server_addr()::text AS host, inet_server_port() AS port, current_setting('server_version_num') AS server_version_num FROM pg_database d WHERE d.datname = current_database()",
  );
  const row = rows[0];
  if (
    !row ||
    !/^\d+$/.test(String(row.database_oid ?? "")) ||
    typeof row.database_name !== "string" ||
    typeof row.database_owner !== "string" ||
    typeof row.role_name !== "string" ||
    !Number.isInteger(Number(row.port)) ||
    !/^\d+$/.test(String(row.server_version_num ?? "")) ||
    typeof row.host !== "string"
  )
    reject("database target identity could not be established");
  const actual = sha256(
    stableJson({
      databaseName: row.database_name,
      databaseOid: String(row.database_oid),
      databaseOwner: row.database_owner,
      role: row.role_name,
      host: row.host,
      port: Number(row.port),
      serverVersionNum: String(row.server_version_num),
    }),
  );
  if (actual !== expectedSha256)
    reject("connected database identity does not match grant");
}

function originalLedgerDigest(snapshot: OriginalLedgerSnapshot): string {
  if (
    !snapshot ||
    !/^[a-f0-9]{64}$/.test(snapshot.schemaSha256) ||
    !Array.isArray(snapshot.rows)
  )
    reject("original Drizzle ledger schema/order fingerprint is invalid");
  if (snapshot.rows.length === 0)
    return sha256(
      stableJson({ schemaSha256: snapshot.schemaSha256, rows: [] }),
    );
  return validateOriginalLedgerPrefix(snapshot, snapshot.rows.length - 1)
    .ledgerSha256;
}

async function acquireAdvisoryLock(
  query: (
    sql: string,
    parameters?: readonly unknown[],
  ) => Promise<Array<Record<string, unknown>>>,
  timeoutMs: number,
  clock: () => number,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  const deadline = clock() + timeoutMs;
  while (clock() < deadline) {
    const rows = await query(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
      ["slowlane:canonical-metadata:v1"],
    );
    if (rows[0]?.acquired === true) return;
    await sleep(Math.min(50, Math.max(1, deadline - clock())));
  }
  reject("advisory lock budget exhausted");
}

async function releaseAdvisoryLock(
  query: (
    sql: string,
    parameters?: readonly unknown[],
  ) => Promise<Array<Record<string, unknown>>>,
): Promise<void> {
  const rows = await query(
    "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released",
    ["slowlane:canonical-metadata:v1"],
  );
  if (rows[0]?.released !== true)
    throw new CanonicalHoldError("advisory lock release was not acknowledged");
}

export async function runCanonicalInstaller(
  config: CanonicalInstallerConfig,
): Promise<CanonicalInstallResult> {
  try {
    return await runCanonicalInstallerBound(config);
  } catch (error) {
    if (error instanceof CanonicalHoldError) {
      await config.session.discard().catch(() => undefined);
    } else {
      await config.session.release().catch(() => undefined);
    }
    throw error;
  }
}

async function runCanonicalInstallerBound(
  config: CanonicalInstallerConfig,
): Promise<CanonicalInstallResult> {
  validateCanonicalGrant(config.grant, config.grantExpectation);
  assertGrantAllows(config.grant, config.mode);
  const catalog = requireCatalogBinding(config.catalog);
  if (
    config.grant.target.databaseIdentitySha256 !== config.databaseIdentitySha256
  )
    reject("grant database identity differs from requested target");
  if (!config.installationId || config.installationId.length > 128)
    reject("installation identifier is absent or invalid");
  if (config.mode === "adopt" && !config.loadAdoptionAttestation)
    reject("exact root-granted adoption attestation is absent");
  if (config.mode !== "adopt" && config.loadAdoptionAttestation)
    reject("adoption attestation supplied for a non-adoption run");
  const files = await readVerifiedFiles(config.webRoot);
  const clock = config.clock ?? (() => performance.now());
  const sleep =
    config.sleep ??
    ((ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)));
  const runDeadline =
    clock() +
    Math.min(
      config.budgets.runMs,
      config.grant.budgets.runMs,
      Date.parse(config.grant.expiresAt) - Date.now(),
    );
  let sessionUnusable = false;
  let activeFileDeadline = runDeadline;
  const query = createQuery(
    config.session,
    Math.min(config.budgets.statementMs, config.grant.budgets.statementMs),
    Math.min(config.budgets.cleanupMs, config.grant.budgets.cleanupMs),
    runDeadline,
    clock,
    () => {
      sessionUnusable = true;
    },
    () => activeFileDeadline,
  );
  const capture = (
    throughOrdinal: number,
    infrastructurePresent: boolean,
    outerDeadlineAt = activeFileDeadline,
  ) =>
    captureAndValidate(
      catalog,
      query,
      throughOrdinal,
      infrastructurePresent,
      clock,
      Math.min(config.budgets.inspectionMs, config.grant.budgets.inspectionMs),
      outerDeadlineAt,
    );
  const pidInspectionBudget = () =>
    Math.min(
      config.budgets.inspectionMs,
      config.grant.budgets.inspectionMs,
      Math.floor(runDeadline - clock()),
      Math.floor(activeFileDeadline - clock()),
    );
  const initialPid = await readPinnedBackendPid({
    session: config.session,
    budgetMs: pidInspectionBudget(),
    cleanupMs: Math.min(
      config.budgets.cleanupMs,
      config.grant.budgets.cleanupMs,
    ),
  });
  await assertTargetIdentity(query, config.databaseIdentitySha256);
  const lockStarted = clock();
  await acquireAdvisoryLock(
    query,
    Math.min(config.budgets.lockMs, config.grant.budgets.lockMs),
    clock,
    sleep,
  );
  const lockedPid = await readPinnedBackendPid({
    session: config.session,
    budgetMs: pidInspectionBudget(),
    cleanupMs: Math.min(
      config.budgets.cleanupMs,
      config.grant.budgets.cleanupMs,
    ),
  });
  if (lockedPid !== initialPid) {
    await config.session.discard();
    throw new CanonicalHoldError(
      "backend PID changed while acquiring session lock",
    );
  }
  let lockHeld = true;
  let result: CanonicalInstallResult | null = null;
  let runError: unknown = null;
  try {
    const existing = await config.readInstallationLedger(query);
    let alreadyCurrent = false;
    if (existing) {
      const verified = validateExecutionLedger(existing);
      if (existing.installationId !== config.installationId)
        reject("an unrelated installation ledger is present");
      const observedOriginal = await config.readOriginalLedger(query);
      if (
        originalLedgerDigest(observedOriginal) !==
        existing.origin.originalLedgerSha256
      )
        reject(
          "original Drizzle ledger schema or rows drifted from immutable origin evidence",
        );
      if (verified.throughOrdinal === files.length - 1) {
        await capture(verified.throughOrdinal, true);
        result = {
          status: "already-current",
          installationId: existing.installationId,
          throughOrdinal: verified.throughOrdinal,
          executionCount: existing.executions.length,
          chainSha256: verified.chainSha256,
          databaseIdentitySha256: config.databaseIdentitySha256,
        };
        alreadyCurrent = true;
      }
    }
    if (!alreadyCurrent) {
      const originalLedger = await config.readOriginalLedger(query);
      const originalRowsDigest = originalLedgerDigest(originalLedger);
      activeFileDeadline = Math.min(
        runDeadline,
        clock() + Math.min(config.budgets.fileMs, config.grant.budgets.fileMs),
      );
      const ledger =
        existing ??
        (await createInstallationOrigin(
          config,
          originalLedger,
          query,
          catalog,
          runDeadline,
          clock,
        ));
      const before = validateExecutionLedger(ledger);
      if (
        config.mode === "fresh" &&
        (before.throughOrdinal !== -1 || originalLedger.rows.length !== 0)
      )
        reject(
          "fresh mode requires an empty original ledger and no existing canonical origin",
        );
      if (
        ["upgrade", "resume"].includes(config.mode) &&
        before.throughOrdinal < 0
      )
        reject(`${config.mode} requires an established prior prefix`);
      await capture(before.throughOrdinal, true);
      for (
        let ordinal = before.throughOrdinal + 1;
        ordinal < files.length;
        ordinal += 1
      ) {
        if (
          clock() >= runDeadline ||
          Date.now() >= Date.parse(config.grant.expiresAt)
        )
          throw new CanonicalHoldError(
            "run or grant deadline expired before the next canonical file",
          );
        const file = files[ordinal];
        const fileDeadline = Math.min(
          runDeadline,
          clock() +
            Math.min(config.budgets.fileMs, config.grant.budgets.fileMs),
        );
        activeFileDeadline = fileDeadline;
        const latest = await config.readInstallationLedger(query);
        if (!latest || latest.installationId !== config.installationId)
          reject("installation ledger disappeared or changed identity");
        const chain = validateExecutionLedger(latest);
        if (chain.throughOrdinal !== ordinal - 1)
          reject("execution ledger is stale, gapped, or advanced concurrently");
        await capture(ordinal - 1, true);
        const currentPid = await readPinnedBackendPid({
          session: config.session,
          budgetMs: pidInspectionBudget(),
          cleanupMs: Math.min(
            config.budgets.cleanupMs,
            config.grant.budgets.cleanupMs,
          ),
        });
        if (currentPid !== initialPid)
          throw new CanonicalHoldError(
            "backend PID changed before canonical BEGIN",
          );
        const beforeFile = await capture(ordinal - 1, true);
        catalog.assertCanonicalFileAdmissible(beforeFile, ordinal);
        const beforeFileDigest = sha256(stableJson(beforeFile));
        if (
          originalLedgerDigest(await config.readOriginalLedger(query)) !==
          originalRowsDigest
        )
          reject(
            "original Drizzle ledger changed during canonical installation",
          );
        const previous =
          latest.executions.at(-1)?.executionSha256 ??
          installationOriginHash(latest);
        const recordWithoutHash = await withExplicitTransaction({
          session: config.session,
          budgets: {
            statementMs: Math.min(
              config.budgets.statementMs,
              config.grant.budgets.statementMs,
            ),
            inspectionMs: Math.min(
              config.budgets.inspectionMs,
              config.grant.budgets.inspectionMs,
            ),
            cleanupMs: Math.min(
              config.budgets.cleanupMs,
              config.grant.budgets.cleanupMs,
            ),
          },
          deadlineAt: fileDeadline,
          clock,
          beforeCommit: () => {
            if (
              clock() >= runDeadline ||
              Date.now() >= Date.parse(config.grant.expiresAt)
            )
              throw new CanonicalHoldError(
                "run or grant deadline expired before COMMIT",
              );
          },
          work: async (tx) => {
            if (Date.now() >= Date.parse(config.grant.expiresAt))
              throw new CanonicalHoldError(
                "grant expired before canonical SQL",
              );
            const currentLedger = await config.readInstallationLedger(tx.query);
            if (
              !currentLedger ||
              validateExecutionLedger(currentLedger).throughOrdinal !==
                ordinal - 1
            )
              reject(
                "execution ledger changed before canonical SQL inside transaction",
              );
            const currentOriginal = await config.readOriginalLedger(tx.query);
            if (originalLedgerDigest(currentOriginal) !== originalRowsDigest)
              reject(
                "original Drizzle ledger changed before canonical SQL inside transaction",
              );
            const preSqlInventory = await captureCompleteCatalogWithinDeadline(
              catalog,
              (sql, parameters, deadlineAt) =>
                tx.query(sql, parameters, true, deadlineAt),
              clock,
              Math.min(
                config.budgets.inspectionMs,
                config.grant.budgets.inspectionMs,
              ),
              fileDeadline,
            );
            if (preSqlInventory.formatVersion !== 2)
              reject(
                "in-transaction pre-SQL catalog completeness evidence missing",
              );
            catalog.assertCompleteCatalogV2(preSqlInventory);
            catalog.assertInstallerInfrastructure(preSqlInventory, true);
            catalog.assertCanonicalPrefix(preSqlInventory, ordinal - 1);
            if (sha256(stableJson(preSqlInventory)) !== beforeFileDigest)
              reject(
                "catalog changed between grant-bound preflight and canonical transaction",
              );
            catalog.assertCanonicalFileAdmissible(preSqlInventory, ordinal);
            const lockedPidInTx = await tx.query(
              "SELECT pg_backend_pid() AS pid",
              [],
              true,
            );
            if (Number(lockedPidInTx[0]?.pid) !== initialPid) {
              await config.session.discard();
              throw new CanonicalHoldError(
                "backend PID changed inside canonical transaction",
              );
            }
            await tx.query(file.sql);
            if (Date.now() >= Date.parse(config.grant.expiresAt))
              throw new CanonicalHoldError(
                "grant expired during canonical SQL",
              );
            const currentInventory = await captureCompleteCatalogWithinDeadline(
              catalog,
              (sql, parameters, deadlineAt) =>
                tx.query(sql, parameters, true, deadlineAt),
              clock,
              Math.min(
                config.budgets.inspectionMs,
                config.grant.budgets.inspectionMs,
              ),
              fileDeadline,
            );
            if (currentInventory.formatVersion !== 2)
              reject("in-transaction catalog completeness evidence missing");
            catalog.assertCompleteCatalogV2(currentInventory);
            catalog.assertInstallerInfrastructure(currentInventory, true);
            catalog.assertCanonicalPrefix(currentInventory, ordinal);
            const serverTimeRows = await tx.query(
              "SELECT clock_timestamp() AS committed_at",
              [],
              true,
            );
            const committedAt = serverTimeRows[0]?.committed_at;
            if (
              typeof committedAt !== "string" &&
              !(committedAt instanceof Date)
            )
              reject("server timestamp is unavailable");
            const timestamp =
              committedAt instanceof Date
                ? committedAt.toISOString()
                : committedAt;
            const unsigned = {
              installationId: config.installationId,
              ordinal,
              filename: file.filename,
              fileSha256: file.sha256,
              previousExecutionSha256: previous,
              backendPid: initialPid,
              committedAt: timestamp,
            };
            const execution = buildExecutionRecord(unsigned);
            await tx.query(
              `INSERT INTO slowlane_install.executions
             (installation_id, ordinal, filename, file_sha256, previous_execution_sha256, execution_sha256, backend_pid, committed_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [
                execution.installationId,
                execution.ordinal,
                execution.filename,
                execution.fileSha256,
                execution.previousExecutionSha256,
                execution.executionSha256,
                execution.backendPid,
                execution.committedAt,
              ],
            );
            if (Date.now() >= Date.parse(config.grant.expiresAt))
              throw new CanonicalHoldError(
                "grant expired before execution row insertion completed",
              );
            return execution;
          },
        });
        let after: InstallationLedger | null;
        try {
          after = await config.readInstallationLedger(query);
        } catch (error) {
          throw new CanonicalHoldError(
            "post-COMMIT execution row inspection failed; do not retry the file",
            { cause: error },
          );
        }
        if (!after)
          throw new CanonicalHoldError(
            "committed execution row cannot be observed; hold for recovery inspection",
          );
        const verifiedAfter = validateExecutionLedger(after);
        if (
          verifiedAfter.throughOrdinal !== ordinal ||
          after.executions.at(-1)?.executionSha256 !==
            recordWithoutHash.executionSha256
        )
          throw new CanonicalHoldError(
            "post-COMMIT execution ledger differs from exact transaction record",
          );
        try {
          await capture(ordinal, true);
        } catch (error) {
          throw new CanonicalHoldError(
            "post-COMMIT catalog inspection is incomplete; do not schedule the next file",
            { cause: error },
          );
        }
        activeFileDeadline = runDeadline;
      }
      const finalLedger = await config.readInstallationLedger(query);
      if (!finalLedger) reject("final canonical execution ledger is absent");
      const final = validateExecutionLedger(finalLedger);
      if (final.throughOrdinal !== files.length - 1)
        reject("canonical chain did not reach ordinal 0012");
      await capture(final.throughOrdinal, true, runDeadline);
      result = {
        status: "committed",
        installationId: config.installationId,
        throughOrdinal: final.throughOrdinal,
        executionCount: finalLedger.executions.length,
        chainSha256: final.chainSha256,
        databaseIdentitySha256: config.databaseIdentitySha256,
      };
    }
  } catch (error) {
    if (error instanceof CanonicalHoldError) {
      sessionUnusable = true;
      await config.session.discard();
    }
    if (clock() - lockStarted > config.budgets.runMs)
      runError = new CanonicalHoldError(
        "run deadline exhausted with unresolved installer state",
        { cause: error },
      );
    else runError = error;
  }
  if (lockHeld && !sessionUnusable) {
    try {
      await releaseAdvisoryLock(query);
      lockHeld = false;
    } catch {
      await config.session.discard();
      sessionUnusable = true;
      runError = new CanonicalHoldError(
        "session lock release is uncertain; session discarded",
      );
    }
    if (!sessionUnusable) {
      try {
        await config.session.release();
      } catch (error) {
        await config.session.discard();
        sessionUnusable = true;
        runError = new CanonicalHoldError(
          "session release failed; handle discarded",
          { cause: error },
        );
      }
    }
  }
  if (runError) throw runError;
  if (!result) reject("installer ended without an explicit outcome");
  return result;
}

async function createInstallationOrigin(
  config: CanonicalInstallerConfig,
  originalLedger: OriginalLedgerSnapshot,
  query: (
    sql: string,
    parameters?: readonly unknown[],
  ) => Promise<Array<Record<string, unknown>>>,
  catalog: CanonicalCatalogBinding,
  runDeadline: number,
  clock: () => number,
): Promise<InstallationLedger> {
  const transactionBudgets: DriverBudgets = {
    statementMs: Math.min(
      config.budgets.statementMs,
      config.grant.budgets.statementMs,
    ),
    inspectionMs: Math.min(
      config.budgets.inspectionMs,
      config.grant.budgets.inspectionMs,
    ),
    cleanupMs: Math.min(
      config.budgets.cleanupMs,
      config.grant.budgets.cleanupMs,
    ),
  };
  const bootstrapDeadline = Math.min(
    runDeadline,
    clock() + Math.min(config.budgets.fileMs, config.grant.budgets.fileMs),
  );
  const originalRowsDigest = originalLedgerDigest(originalLedger);
  if (config.mode === "adopt") {
    const throughOrdinal = originalLedger.rows.length - 1;
    const verifiedRows = validateOriginalLedgerPrefix(
      originalLedger,
      throughOrdinal,
    );
    const loadAttestation = config.loadAdoptionAttestation;
    if (!loadAttestation)
      reject("exact root-granted adoption attestation is absent");
    const attestation = await loadAttestation(throughOrdinal);
    const inventory = await captureAndValidate(
      catalog,
      query,
      throughOrdinal,
      false,
      clock,
      transactionBudgets.inspectionMs,
      bootstrapDeadline,
    );
    catalog.assertCanonicalPrefix(inventory, throughOrdinal);
    const attestationSha256 = config.grant.adoptionAttestationSha256;
    if (!attestationSha256)
      reject("adoption grant does not bind an attestation digest");
    validateAdoptionAttestation(attestation, {
      sha256: attestationSha256,
      databaseIdentitySha256: config.databaseIdentitySha256,
      catalogSha256: sha256(stableJson(inventory)),
    });
    if (
      attestation.throughOrdinal !== throughOrdinal ||
      attestation.originalLedgerSha256 !== verifiedRows.ledgerSha256 ||
      attestation.originalLedgerSchemaSha256 !== originalLedger.schemaSha256
    )
      reject(
        "root-granted attestation does not match the exact original ledger prefix",
      );
    const attestedCatalogSha256 = sha256(stableJson(inventory));
    let postBootstrapCatalogSha256 = "";
    await withExplicitTransaction({
      session: config.session,
      budgets: transactionBudgets,
      deadlineAt: bootstrapDeadline,
      clock,
      beforeCommit: () => {
        if (Date.now() >= Date.parse(config.grant.expiresAt))
          throw new CanonicalHoldError(
            "grant expired before adoption bootstrap COMMIT",
          );
      },
      work: async (tx) => {
        const currentOriginal = await config.readOriginalLedger(tx.query);
        if (originalLedgerDigest(currentOriginal) !== originalRowsDigest)
          reject("original Drizzle ledger changed before adoption bootstrap");
        const beforeDdl = await captureCompleteCatalogWithinDeadline(
          catalog,
          (sql, parameters, deadlineAt) =>
            tx.query(sql, parameters, true, deadlineAt),
          clock,
          transactionBudgets.inspectionMs,
          bootstrapDeadline,
        );
        catalog.assertCompleteCatalogV2(beforeDdl);
        catalog.assertInstallerInfrastructure(beforeDdl, false);
        catalog.assertCanonicalPrefix(beforeDdl, throughOrdinal);
        if (sha256(stableJson(beforeDdl)) !== attestedCatalogSha256)
          reject(
            "catalog changed after adoption attestation and before bootstrap",
          );
        for (const statement of INSTALLER_BOOTSTRAP_DDL)
          await tx.query(statement);
        const afterDdl = await captureCompleteCatalogWithinDeadline(
          catalog,
          (sql, parameters, deadlineAt) =>
            tx.query(sql, parameters, true, deadlineAt),
          clock,
          transactionBudgets.inspectionMs,
          bootstrapDeadline,
        );
        catalog.assertCompleteCatalogV2(afterDdl);
        catalog.assertInstallerInfrastructure(afterDdl, true);
        catalog.assertCanonicalPrefix(afterDdl, throughOrdinal);
        postBootstrapCatalogSha256 = sha256(stableJson(afterDdl));
      },
    });
    const inserted = await withExplicitTransaction({
      session: config.session,
      budgets: transactionBudgets,
      deadlineAt: bootstrapDeadline,
      clock,
      beforeCommit: () => {
        if (Date.now() >= Date.parse(config.grant.expiresAt))
          throw new CanonicalHoldError(
            "grant expired before adoption origin COMMIT",
          );
      },
      work: async (tx) => {
        const currentOriginal = await config.readOriginalLedger(tx.query);
        if (originalLedgerDigest(currentOriginal) !== originalRowsDigest)
          reject("original Drizzle ledger changed after adoption attestation");
        const after = await captureCompleteCatalogWithinDeadline(
          catalog,
          (sql, parameters, deadlineAt) =>
            tx.query(sql, parameters, true, deadlineAt),
          clock,
          transactionBudgets.inspectionMs,
          bootstrapDeadline,
        );
        catalog.assertCompleteCatalogV2(after);
        catalog.assertInstallerInfrastructure(after, true);
        catalog.assertCanonicalPrefix(after, throughOrdinal);
        if (sha256(stableJson(after)) !== postBootstrapCatalogSha256)
          reject(
            "catalog changed after adoption bootstrap and before origin insertion",
          );
        return await tx.query(
          `INSERT INTO slowlane_install.installations
           (installation_id, manifest_sha256, origin_kind, origin_through_ordinal, attestation_sha256, original_ledger_sha256)
           VALUES ($1, $2, 'adopted-prefix', $3, $4, $5) RETURNING installation_id`,
          [
            config.installationId,
            CANONICAL_MANIFEST_SHA256,
            throughOrdinal,
            attestationSha256,
            attestation.originalLedgerSha256,
          ],
        );
      },
    });
    if (inserted.length !== 1)
      reject("adoption origin insertion acknowledgement missing");
    const readBack = await config.readInstallationLedger(query);
    if (!readBack) reject("adoption origin row is not visible after COMMIT");
    validateExecutionLedger(readBack);
    return readBack;
  }
  if (config.mode !== "fresh" || originalLedger.rows.length !== 0)
    reject("only fresh mode may initialize an empty canonical ledger");
  const inventory = await captureAndValidate(
    catalog,
    query,
    -1,
    false,
    clock,
    transactionBudgets.inspectionMs,
    bootstrapDeadline,
  );
  catalog.assertFreshTargetEmpty(inventory);
  const emptyCatalogSha256 = sha256(stableJson(inventory));
  let postBootstrapCatalogSha256 = "";
  await withExplicitTransaction({
    session: config.session,
    budgets: transactionBudgets,
    deadlineAt: bootstrapDeadline,
    clock,
    beforeCommit: () => {
      if (Date.now() >= Date.parse(config.grant.expiresAt))
        throw new CanonicalHoldError(
          "grant expired before fresh bootstrap COMMIT",
        );
    },
    work: async (tx) => {
      const currentOriginal = await config.readOriginalLedger(tx.query);
      if (
        currentOriginal.rows.length !== 0 ||
        sha256(stableJson(currentOriginal)) !== originalRowsDigest
      )
        reject("original Drizzle ledger changed before fresh bootstrap");
      const beforeDdl = await captureCompleteCatalogWithinDeadline(
        catalog,
        (sql, parameters, deadlineAt) =>
          tx.query(sql, parameters, true, deadlineAt),
        clock,
        transactionBudgets.inspectionMs,
        bootstrapDeadline,
      );
      catalog.assertCompleteCatalogV2(beforeDdl);
      catalog.assertInstallerInfrastructure(beforeDdl, false);
      catalog.assertFreshTargetEmpty(beforeDdl);
      if (sha256(stableJson(beforeDdl)) !== emptyCatalogSha256)
        reject("fresh catalog changed before installer bootstrap");
      for (const statement of INSTALLER_BOOTSTRAP_DDL)
        await tx.query(statement);
      const postBootstrap = await captureCompleteCatalogWithinDeadline(
        catalog,
        (sql, parameters, deadlineAt) =>
          tx.query(sql, parameters, true, deadlineAt),
        clock,
        transactionBudgets.inspectionMs,
        bootstrapDeadline,
      );
      catalog.assertCompleteCatalogV2(postBootstrap);
      catalog.assertInstallerInfrastructure(postBootstrap, true);
      postBootstrapCatalogSha256 = sha256(stableJson(postBootstrap));
    },
  });
  const inserted = await withExplicitTransaction({
    session: config.session,
    budgets: transactionBudgets,
    deadlineAt: bootstrapDeadline,
    clock,
    beforeCommit: () => {
      if (Date.now() >= Date.parse(config.grant.expiresAt))
        throw new CanonicalHoldError(
          "grant expired before fresh origin COMMIT",
        );
    },
    work: async (tx) => {
      const currentOriginal = await config.readOriginalLedger(tx.query);
      if (
        currentOriginal.rows.length !== 0 ||
        sha256(stableJson(currentOriginal)) !== originalRowsDigest
      )
        reject("original Drizzle ledger changed during fresh bootstrap");
      const after = await captureCompleteCatalogWithinDeadline(
        catalog,
        (sql, parameters, deadlineAt) =>
          tx.query(sql, parameters, true, deadlineAt),
        clock,
        transactionBudgets.inspectionMs,
        bootstrapDeadline,
      );
      catalog.assertCompleteCatalogV2(after);
      catalog.assertInstallerInfrastructure(after, true);
      if (sha256(stableJson(after)) !== postBootstrapCatalogSha256)
        reject(
          "fresh catalog changed after bootstrap and before origin insertion",
        );
      const rows = await tx.query(
        `INSERT INTO slowlane_install.installations
         (installation_id, manifest_sha256, origin_kind, origin_through_ordinal, original_ledger_sha256)
         VALUES ($1, $2, 'fresh', -1, $3) RETURNING installation_id`,
        [config.installationId, CANONICAL_MANIFEST_SHA256, originalRowsDigest],
      );
      return rows;
    },
  });
  if (inserted.length !== 1)
    reject("fresh installation origin insertion acknowledgement missing");
  const readBack = await config.readInstallationLedger(query);
  if (!readBack) reject("fresh origin row is not visible after COMMIT");
  validateExecutionLedger(readBack);
  return readBack;
}
