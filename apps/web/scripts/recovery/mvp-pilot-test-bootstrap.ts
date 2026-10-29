import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import {
  assertExactTargetIdentity,
  assertRunnerExecution,
  assertTargetConnectionOptions,
  assertInvocationReceiptGrant,
  BOOTSTRAP_BUDGETS,
  CANONICAL_SQL,
  type FixtureGrant,
  PLAN_SHA256,
  parseGrant,
  readInvocationReceipt,
  SOURCE_BASE_COMMIT,
  sha256,
  TARGET,
  verifySourceFiles,
  verifyPrivateArtifactFile,
  verifyToolPins,
} from "./mvp-pilot-test-authority";
import {
  CATALOG_QUERIES,
  captureCatalog,
  extensionDefinitionManifestSha256,
  extensionMembersReceiptSha256,
  validateLiveRoleReview,
  validateFreshBaseline,
} from "./mvp-pilot-test-catalog";

const execFileAsync = promisify(execFile);
const PLAN_FILE =
  "/workspace/slowlane-mvp-pilot-policy-plan-20261029/docs/slowlane/recovery/mvp-fresh-pilot-schema-fixture-plan-20261029.md";
const ADDITIVE_DDL =
  "apps/web/src/modules/billing/infrastructure/pilot-schema.sql";
const CANONICAL_DIRECTORY = "apps/web/drizzle";
const OUTPUT_ROOT = ".work/mvp-pilot-test";

const TARGET_IDENTITY_SQL = `SELECT d.oid::text AS database_oid, current_database() AS database_name,
  pg_get_userbyid(d.datdba) AS database_owner, current_user AS current_role, session_user,
  inet_server_addr()::cidr::text AS server_address, inet_server_port() AS server_port,
  current_setting('server_version_num')::integer AS server_version_num,
  current_setting('server_version') AS server_version,
  to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS postmaster_start,
  (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier
  FROM pg_database d WHERE d.datname = current_database()`;
const OTHER_SESSION_SQL = `SELECT pid, application_name, usename, state FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
  ORDER BY pid`;
const OWNED_SESSION_SQL = `SELECT pid, application_name, usename, state, xact_start FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
  ORDER BY pid`;
const PID_SQL = "SELECT pg_backend_pid()::integer AS pid";
const FINAL_EXTENSIONS_SQL = `SELECT e.extname AS name, e.extversion AS version,
  pg_get_userbyid(e.extowner) AS owner, n.nspname AS schema
   FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  ORDER BY e.extname`;

export type OperationHandle<T> = PromiseLike<T> & {
  cancel?: () => void | Promise<void>;
};
export type CancelledOperation = Error & {
  stage: string;
  cancelAcknowledged: boolean;
  operationOutcome: "resolved" | "rejected" | "still-pending";
  lateError?: unknown;
};

export class BootstrapHoldError extends Error {
  readonly hold = true;
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "BootstrapHoldError";
  }
}

export class DeadlineExceededError extends Error {
  cancelAcknowledged?: boolean;
  constructor(
    readonly stage: string,
    readonly outcome: CancelledOperation["operationOutcome"],
    readonly lateError?: unknown,
  ) {
    super(`deadline exceeded during ${stage}; original operation ${outcome}`);
    this.name = "DeadlineExceededError";
  }
}

function findDeadlineError(value: unknown, seen = new Set<unknown>()): DeadlineExceededError | undefined {
  if (!value || (typeof value !== "object" && typeof value !== "function") || seen.has(value)) return undefined;
  seen.add(value);
  if (value instanceof DeadlineExceededError) return value;
  const record = value as Record<string, unknown>;
  return findDeadlineError(record.cause, seen) ??
    findDeadlineError(record.originalFailure, seen) ??
    findDeadlineError(record.rollbackFailure, seen);
}

export function remainingMs(
  deadline: number,
  now = Date.now(),
  cap = Number.POSITIVE_INFINITY,
): number {
  const remaining = deadline - now;
  if (remaining <= 0)
    throw new DeadlineExceededError("shared-work-budget", "still-pending");
  return Math.max(1, Math.min(remaining, cap));
}

/** A timeout latches HOLD, cancels only this query handle, and drains its original promise. */
export async function awaitWithCancellation<T>(
  operation: OperationHandle<T>,
  timeoutMs: number,
  stage: string,
  cancel?: () => void | Promise<void>,
  now: () => number = Date.now,
  onTimeout?: (at: number) => number | undefined,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let lateError: unknown;
  let cleanupExpiresAt: number | undefined;
  const original = Promise.resolve(operation).then(
    (value) => ({ kind: "resolved" as const, value }),
    (error: unknown) => {
      lateError = error;
      return { kind: "rejected" as const, error };
    },
  );
  const timeout = new Promise<{ kind: "timeout" }>((resolveTimeout) => {
    timer = setTimeout(() => {
      timedOut = true;
      cleanupExpiresAt =
        onTimeout?.(now()) ??
        now() + Math.floor(BOOTSTRAP_BUDGETS.cleanupMs / 4);
      resolveTimeout({ kind: "timeout" });
    }, timeoutMs);
  });
  const winner = await Promise.race([original, timeout]);
  if (timer) clearTimeout(timer);
  if (winner.kind === "resolved") return winner.value;
  if (winner.kind === "rejected") throw winner.error;
  if (!timedOut) throw new Error("unreachable timeout state");

  let cancelAcknowledged = false;
  const cleanupDeadline =
    cleanupExpiresAt ?? now() + BOOTSTRAP_BUDGETS.cleanupMs;
  const raceCleanup = async <V>(
    promise: PromiseLike<V>,
  ): Promise<{ done: true; value: V } | { done: false }> => {
    const remaining = Math.max(0, cleanupDeadline - now());
    if (!remaining) return { done: false };
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      Promise.resolve(promise).then((value) => ({
        done: true as const,
        value,
      })),
      new Promise<{ done: false }>((resolveTimeout) => {
        cleanupTimer = setTimeout(
          () => resolveTimeout({ done: false }),
          remaining,
        );
      }),
    ]);
    if (cleanupTimer) clearTimeout(cleanupTimer);
    return result;
  };
  try {
    const cancelOperation = cancel ?? operation.cancel;
    if (!cancelOperation) {
      lateError = new Error(
        "original operation exposes no cancellation handle",
      );
    } else {
      const raw = cancelOperation();
      if (raw && typeof (raw as Promise<void>).then === "function") {
        const result = await raceCleanup(raw);
        cancelAcknowledged = result.done;
        if (!result.done)
          lateError = new Error("cancel acknowledgement deadline expired");
      } else {
        lateError = new Error("cancel request had no acknowledgement promise");
      }
    }
  } catch (error) {
    lateError = error;
  }
  const drain = await Promise.race([
    raceCleanup(original),
    new Promise<{ kind: "cleanup-timeout" }>((resolveTimeout) => {
      timer = setTimeout(
        () => resolveTimeout({ kind: "cleanup-timeout" }),
        Math.max(0, cleanupDeadline - now()),
      );
    }),
  ]);
  if (timer) clearTimeout(timer);
  const drainResult = "kind" in drain ? undefined : drain;
  const outcome = !drainResult || !drainResult.done ? "still-pending" : drainResult.value.kind;
  if (drainResult && drainResult.done && drainResult.value.kind === "rejected")
    lateError = drainResult.value.error;
  const error = new DeadlineExceededError(
    stage,
    outcome,
    lateError,
  ) as DeadlineExceededError & {
    cancelAcknowledged: boolean;
  };
  error.cancelAcknowledged = cancelAcknowledged;
  throw error;
}

export type Deadline = {
  expiresAt: number;
  now: () => number;
  beginCleanup?: (at: number) => number;
  assertWindow?: () => void;
};

async function bounded<T>(
  operation: OperationHandle<T>,
  deadline: Deadline,
  stage: string,
  capMs: number,
): Promise<T> {
  deadline.assertWindow?.();
  return awaitWithCancellation(
    operation,
    remainingMs(deadline.expiresAt, deadline.now(), capMs),
    stage,
    () => operation.cancel?.(),
    deadline.now,
    deadline.beginCleanup,
  );
}

async function awaitUntil<T>(
  operation: PromiseLike<T>,
  deadline: number,
  now: () => number,
  stage: string,
  beginCleanup?: (at: number) => number,
  assertWindow?: () => void,
): Promise<T> {
  const original = Promise.resolve(operation).then(
    (value) => ({ kind: "resolved" as const, value }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );
  const drainUntilCleanup = async (gateError?: unknown): Promise<never> => {
    const cleanupDeadline = beginCleanup?.(now()) ?? now();
    const cleanupLeft = Math.max(0, cleanupDeadline - now());
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      original.then((outcome) => ({ done: true as const, outcome })),
      new Promise<{ done: false }>((resolveTimeout) => {
        cleanupTimer = setTimeout(() => resolveTimeout({ done: false }), cleanupLeft);
      }),
    ]);
    if (cleanupTimer) clearTimeout(cleanupTimer);
    const outcome = drained.done ? drained.outcome.kind : "still-pending";
    const lateError = drained.done && drained.outcome.kind === "rejected"
      ? drained.outcome.error
      : gateError;
    const error = new DeadlineExceededError(stage, outcome, lateError) as DeadlineExceededError & { cancelAcknowledged: boolean };
    error.cancelAcknowledged = false;
    throw error;
  };
  try {
    assertWindow?.();
  } catch (error) {
    return drainUntilCleanup(error);
  }
  const left = deadline - now();
  if (left <= 0) return drainUntilCleanup();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    original.then((outcome) => ({ ok: true as const, outcome })),
    new Promise<{ ok: false }>((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout({ ok: false }), left);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (result.ok) {
    if (result.outcome.kind === "rejected") throw result.outcome.error;
    assertWindow?.();
    return result.outcome.value;
  }
  return drainUntilCleanup();
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function assertExtensionMemberReceipts(
  catalog: Record<string, unknown[]>,
  expected: Array<Record<string, unknown>>,
  phase: string,
) {
  for (const extension of expected) {
    if (
      extensionMembersReceiptSha256(catalog, String(extension.name)) !==
      extension.membersReceiptSha256
    )
      throw new BootstrapHoldError(
        `${phase} extension member receipt differs for ${String(extension.name)}`,
      );
  }
}

function assertExtensionDefinitionManifests(
  catalog: Record<string, unknown[]>,
  extensionRows: Array<Record<string, unknown>>,
  expected: Array<Record<string, unknown>>,
  hostExtensionFiles: Array<Record<string, unknown>>,
) {
  if (extensionRows.length !== expected.length)
    throw new BootstrapHoldError("extension definition manifest set has changed");
  for (const pin of expected) {
    const actual = extensionRows.find((row) => row.name === pin.name);
    const files = hostExtensionFiles.find((row) => row.extension === pin.name);
    if (!actual || !files ||
      extensionDefinitionManifestSha256(catalog, actual, files) !== pin.definitionManifestSha256)
      throw new BootstrapHoldError(`extension definition manifest differs for ${String(pin.name)}`);
  }
}

export function serializeArtifact(payload: unknown): string {
  return `${stableJson(payload)}\n`;
}

type SqlClient = {
  unsafe(text: string, values?: readonly unknown[]): OperationHandle<unknown[]>;
  end(options?: { timeout?: number }): Promise<void>;
};
type ClientFactory = (options: Record<string, unknown>) => SqlClient;

function authorizeBootstrapSql(
  grant: FixtureGrant,
  owner: "mutator" | "observer",
  sql: string,
  values: readonly unknown[] = [],
  assertWindow?: () => void,
) {
  assertWindow?.();
  if (grant.purpose !== "mvp-pilot-test-bootstrap")
    throw new BootstrapHoldError(
      "native authority cannot dispatch bootstrap SQL",
    );
  if (values.length !== 0)
    throw new BootstrapHoldError(
      "bootstrap SQL parameters are outside the fixed empty-parameter contract",
    );
  const digest = sha256(sql);
  const scope = grant.authority.sqlScope as Record<string, unknown>;
  if (owner === "mutator") {
    const canonical = scope.canonicalFiles as Array<Record<string, unknown>>;
    if (canonical.some((pin) => pin.sha256 === digest)) return;
    const additive = scope.additiveDdl as Record<string, unknown>;
    if (additive.sha256 === digest && additive.path === ADDITIVE_DDL) return;
  }
  const commands = scope.commands as Array<Record<string, unknown>>;
  const command = commands.find(
    (entry) =>
      entry.sqlSha256 === digest &&
      Array.isArray(entry.allowedPhases) &&
      entry.allowedPhases.includes("bootstrap"),
  );
  if (!command)
    throw new BootstrapHoldError(
      `SQL is outside the finite bootstrap command manifest (${owner})`,
    );
  const sourcePath = String(command.sourcePath);
  const expectedSourcePath = Object.values(CATALOG_QUERIES).includes(sql)
    ? "apps/web/scripts/recovery/mvp-pilot-test-catalog.ts"
    : "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts";
  if (sourcePath !== expectedSourcePath)
    throw new BootstrapHoldError("fixed SQL command source path differs from its pinned collector");
  if (owner === "observer") {
    if (
      !/^\s*SELECT\b/i.test(sql) ||
      sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK"
    )
      throw new BootstrapHoldError(
        "observer is restricted to pinned identity/session/catalog SELECT commands",
      );
  }
}

function guardedClient(
  client: SqlClient,
  grant: FixtureGrant,
  owner: "mutator" | "observer",
  assertWindow?: () => void,
): SqlClient {
  return {
    unsafe(text, values = []) {
      authorizeBootstrapSql(grant, owner, text, values, assertWindow);
      return client.unsafe(text, values);
    },
    end(options) {
      return client.end(options);
    },
  };
}

function assertBootstrapSqlCoverage(grant: FixtureGrant) {
  const scope = grant.authority.sqlScope as Record<string, unknown>;
  const canonical = scope.canonicalFiles as Array<Record<string, unknown>>;
  if (canonical.length !== CANONICAL_SQL.length)
    throw new BootstrapHoldError(
      "Root SQL scope does not freeze all thirteen canonical files",
    );
  for (let ordinal = 0; ordinal < CANONICAL_SQL.length; ordinal += 1) {
    const [name, digest] = CANONICAL_SQL[ordinal];
    const pin = canonical[ordinal];
    if (
      pin.ordinal !== ordinal ||
      pin.path !== `${CANONICAL_DIRECTORY}/${name}` ||
      pin.sha256 !== digest
    )
      throw new BootstrapHoldError(
        `Root SQL scope differs at canonical ordinal ${ordinal}`,
      );
  }
  const sourcePins = grant.sourceManifest.files;
  const ddlPin = sourcePins.find((pin) => pin.path === ADDITIVE_DDL);
  const additive = scope.additiveDdl as Record<string, unknown>;
  if (
    !ddlPin ||
    additive.path !== ADDITIVE_DDL ||
    ddlPin.sha256 !== additive.sha256 ||
    ddlPin.bytes !== additive.bytes
  )
    throw new BootstrapHoldError(
      "Root additive DDL authority differs from the exact source bytes",
    );
  const commands = scope.commands as Array<Record<string, unknown>>;
  const required = [
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    TARGET_IDENTITY_SQL,
    OTHER_SESSION_SQL,
    OWNED_SESSION_SQL,
    PID_SQL,
    FINAL_EXTENSIONS_SQL,
    ...Object.values(CATALOG_QUERIES),
  ];
  const expectedHashes = new Set(required.map(sha256));
  const bootstrapCommands = commands.filter(
    (command) => Array.isArray(command.allowedPhases) && command.allowedPhases.includes("bootstrap"),
  );
  const allowedHashes = new Set(bootstrapCommands.map((command) => command.sqlSha256));
  if (allowedHashes.size !== bootstrapCommands.length ||
    allowedHashes.size !== expectedHashes.size ||
    [...expectedHashes].some((hash) => !allowedHashes.has(hash)))
    throw new BootstrapHoldError("Root SQL command manifest includes omissions, duplicates, or extras");
  for (const sql of required) {
    if (!allowedHashes.has(sha256(sql)))
      throw new BootstrapHoldError(
        "Root SQL command manifest omits a fixed bootstrap/control/catalog query",
      );
  }
  for (const command of bootstrapCommands) {
    const path = String(command.sourcePath);
    if (!grant.sourceManifest.files.some((pin) => pin.path === path))
      throw new BootstrapHoldError(
        "Root SQL command source is outside the fixed source manifest",
      );
  }
}

function hashBuffer(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readPinnedText(
  root: string,
  path: string,
  expectedHash: string,
) {
  const absolute = resolve(root, path);
  const bytes = await readFile(absolute);
  if (hashBuffer(bytes) !== expectedHash)
    throw new BootstrapHoldError(
      `source bytes differ before dispatch: ${path}`,
    );
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes))
    throw new BootstrapHoldError(`source is not round-trip UTF-8: ${path}`);
  return { path, text, bytes: bytes.byteLength, sha256: expectedHash };
}

async function verifyRuntime(root: string, grant: FixtureGrant) {
  await assertRunnerExecution(grant, process.env);
  const source = grant.authority.source as Record<string, unknown>;
  const toolset = source.tools as Record<string, unknown>;
  const node = toolset.node as Record<string, unknown>;
  const pnpm = toolset.pnpm as Record<string, unknown>;
  const host = grant.authority.host;
  if (!host || typeof host !== "object" || Array.isArray(host))
    throw new BootstrapHoldError("Root host provenance is absent");
  const postgresValue = (host as Record<string, unknown>).postgres;
  if (!postgresValue || typeof postgresValue !== "object" || Array.isArray(postgresValue))
    throw new BootstrapHoldError("Root PostgreSQL provenance is absent");
  const postgres = postgresValue as Record<string, unknown>;
  if (
    process.version.slice(1) !== node.version ||
    hashBuffer(await readFile(process.execPath)) !== node.sha256 ||
    (await realpath(process.execPath)) !== node.realPath
  ) {
    throw new BootstrapHoldError(
      "launcher Node bytes/path/version differ from the exact tool pin",
    );
  }
  const runner = grant.authority.runner as Record<string, unknown>;
  if ((await realpath(process.cwd())) !== runner.cwd)
    throw new BootstrapHoldError(
      "working directory differs from the phase-specific runner profile",
    );
  const workspacePackage = JSON.parse(
    await readFile(resolve(root, "package.json"), "utf8"),
  ) as { packageManager?: string };
  if (workspacePackage.packageManager !== `pnpm@${pnpm.version}`)
    throw new BootstrapHoldError(
      "pnpm tool manifest differs from the pinned version",
    );
  if (typeof postgres.version !== "string" || !postgres.version.length)
    throw new BootstrapHoldError(
      "Root PostgreSQL provenance version is absent",
    );
  const { stdout: commit } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    timeout: 5_000,
  });
  const { stdout: tree } = await execFileAsync(
    "git",
    ["rev-parse", "HEAD^{tree}"],
    { cwd: root, timeout: 5_000 },
  );
  if (commit.trim() !== grant.sourceCommit)
    throw new BootstrapHoldError(
      "source HEAD differs from the reviewed executable manifest",
    );
  if (tree.trim() !== String(source.gitTree))
    throw new BootstrapHoldError(
      "source Git tree differs from the Root-captured immutable tree",
    );
  await execFileAsync(
    "git",
    ["merge-base", "--is-ancestor", SOURCE_BASE_COMMIT, grant.sourceCommit],
    { cwd: root, timeout: 5_000 },
  );
  const { stdout: status } = await execFileAsync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: root, timeout: 5_000 },
  );
  if (status.trim())
    throw new BootstrapHoldError(
      "working tree is dirty; loaded bytes are not immutable",
    );
}

function connectionOptions(
  grant: FixtureGrant,
  applicationName: string,
  env: NodeJS.ProcessEnv,
) {
  const runner = grant.authority.runner;
  if (!runner || typeof runner !== "object" || Array.isArray(runner))
    throw new BootstrapHoldError("Root runner profile is absent");
  const connectionsValue = (runner as Record<string, unknown>).connections;
  if (!connectionsValue || typeof connectionsValue !== "object" || Array.isArray(connectionsValue))
    throw new BootstrapHoldError("Root runner connection profile is absent");
  const connections = connectionsValue as Record<string, unknown>;
  const prefix = String(connections.applicationNamePrefix);
  const allowedApplicationNames = [`${prefix}:mutator`, `${prefix}:observer`];
  if (
    prefix.length > 52 ||
    !/^[A-Za-z0-9:_-]+$/.test(prefix) ||
    !prefix.includes(grant.purpose) ||
    !prefix.includes(grant.runId)
  )
    throw new BootstrapHoldError(
      "application-name prefix is not the fixed purpose/run identity",
    );
  const observer = applicationName.endsWith(":observer");
  const options = {
    host: TARGET.host,
    port: TARGET.port,
    database: TARGET.database,
    username: TARGET.role,
    password: env.PGPASSWORD,
    ssl: false,
    prepare: false,
    max: 1,
    connect_timeout: 10,
    connection: {
      lock_timeout: BOOTSTRAP_BUDGETS.lockMs,
      statement_timeout: BOOTSTRAP_BUDGETS.statementMs,
      application_name: applicationName,
      ...(observer ? { default_transaction_read_only: "on" } : {}),
    },
  };
  if (
    grant.target.host !== TARGET.host ||
    grant.target.database !== TARGET.database
  )
    throw new BootstrapHoldError("target tuple changed");
  assertTargetConnectionOptions(options, allowedApplicationNames);
  return options;
}

function bootstrapApplicationName(
  grant: FixtureGrant,
  kind: "mutator" | "observer",
) {
  const runner = grant.authority.runner as Record<string, unknown>;
  const connections = runner.connections as Record<string, unknown>;
  const prefix = String(connections.applicationNamePrefix);
  if (
    prefix.length > 52 ||
    !/^[A-Za-z0-9:_-]+$/.test(prefix) ||
    !prefix.includes(grant.purpose) ||
    !prefix.includes(grant.runId)
  ) {
    throw new BootstrapHoldError(
      "application-name prefix is not the fixed purpose/run identity",
    );
  }
  return `${prefix}:${kind}`;
}

async function ensureNoSymlinkPath(
  root: string,
  path: string,
  deadline: Deadline,
) {
  const absolute = resolve(root, path);
  let cursor = root;
  for (const part of relative(root, absolute).split(sep)) {
    if (!part) continue;
    cursor = resolve(cursor, part);
    try {
      deadline.assertWindow?.();
      const info = await awaitUntil(
        lstat(cursor),
        Math.min(
          deadline.expiresAt,
          deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
        ),
        deadline.now,
        "artifact-lstat",
        deadline.beginCleanup,
        deadline.assertWindow,
      );
      if (info.isSymbolicLink())
        throw new BootstrapHoldError(
          `artifact path contains a symlink: ${cursor}`,
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      deadline.assertWindow?.();
      await awaitUntil(
        mkdir(cursor, { mode: 0o700 }),
        Math.min(
          deadline.expiresAt,
          deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
        ),
        deadline.now,
        "artifact-mkdir",
        deadline.beginCleanup,
        deadline.assertWindow,
      );
    }
  }
}

async function writeImmutable(
  root: string,
  runId: string,
  name: string,
  content: string,
  deadline: Deadline,
) {
  deadline.assertWindow?.();
  const artifactDeadline: Deadline = {
    expiresAt: Math.min(
      deadline.expiresAt,
      deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
    ),
    now: deadline.now,
    beginCleanup: deadline.beginCleanup,
    assertWindow: deadline.assertWindow,
  };
  remainingMs(artifactDeadline.expiresAt, artifactDeadline.now());
  if (!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(name))
    throw new BootstrapHoldError("unsafe artifact name");
  await assertArtifactPath(root, runId, false, artifactDeadline);
  const dir = resolve(root, OUTPUT_ROOT, runId);
  await ensureNoSymlinkPath(root, OUTPUT_ROOT, artifactDeadline);
  await ensureNoSymlinkPath(root, `${OUTPUT_ROOT}/${runId}`, artifactDeadline);
  const path = resolve(dir, name);
  const bytes = Buffer.from(content, "utf8");
  artifactDeadline.assertWindow?.();
  await awaitUntil(
    writeFile(path, bytes, { flag: "wx", mode: 0o600 }),
    artifactDeadline.expiresAt,
    artifactDeadline.now,
    `artifact:${name}`,
    artifactDeadline.beginCleanup,
    artifactDeadline.assertWindow,
  );
  artifactDeadline.assertWindow?.();
  const persisted = await awaitUntil(
    readFile(path),
    artifactDeadline.expiresAt,
    artifactDeadline.now,
    `artifact-readback:${name}`,
    artifactDeadline.beginCleanup,
    artifactDeadline.assertWindow,
  );
  if (!persisted.equals(bytes) || sha256(persisted) !== sha256(bytes))
    throw new BootstrapHoldError(
      `artifact bytes changed after immutable write: ${name}`,
    );
  try {
    JSON.parse(persisted.toString("utf8"));
  } catch {
    throw new BootstrapHoldError(`artifact is not valid JSON: ${name}`);
  }
  return {
    path: relative(root, path),
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
  };
}

async function assertArtifactPath(
  root: string,
  runId: string,
  requireAbsent = false,
  deadline?: Deadline,
) {
  deadline?.assertWindow?.();
  const ignoreOperation = execFileAsync(
    "git",
    ["check-ignore", "-q", `${OUTPUT_ROOT}/${runId}/receipt.json`],
    { cwd: root, timeout: 5_000 },
  );
  const ignored = await awaitUntil(
    ignoreOperation.then(
      () => true,
      () => false,
    ),
    deadline
      ? Math.min(
          deadline.expiresAt,
          deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
        )
      : Date.now() + BOOTSTRAP_BUDGETS.artifactMs,
    deadline?.now ?? Date.now,
    "artifact-ignore-check",
    deadline?.beginCleanup,
    deadline?.assertWindow,
  );
  if (!ignored)
    throw new BootstrapHoldError(
      "run-specific artifact directory is not ignored by Git",
    );
  if (!requireAbsent) return;
  const runDir = resolve(root, OUTPUT_ROOT, runId);
  try {
    deadline?.assertWindow?.();
    await awaitUntil(
      lstat(runDir),
      deadline
        ? Math.min(
            deadline.expiresAt,
            deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
          )
        : Date.now() + BOOTSTRAP_BUDGETS.artifactMs,
      deadline?.now ?? Date.now,
      "artifact-existing-run-check",
      deadline?.beginCleanup,
      deadline?.assertWindow,
    );
    throw new BootstrapHoldError(
      "run-specific output directory already exists; no reuse or resume is allowed",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!deadline)
    throw new BootstrapHoldError(
      "exclusive output creation requires a bounded deadline",
    );
  await ensureNoSymlinkPath(root, OUTPUT_ROOT, deadline);
  deadline.assertWindow?.();
  await awaitUntil(
    mkdir(runDir, { mode: 0o700 }),
    Math.min(deadline.expiresAt, deadline.now() + BOOTSTRAP_BUDGETS.artifactMs),
    deadline.now,
    "artifact-exclusive-run-create",
    deadline.beginCleanup,
    deadline.assertWindow,
  );
}

async function queryRows(
  client: SqlClient,
  deadline: Deadline,
  sql: string,
  stage: string,
  cap: number,
  values: readonly unknown[] = [],
) {
  const rows = await bounded(client.unsafe(sql, values), deadline, stage, cap);
  return rows as Record<string, unknown>[];
}

async function assertOwnedSessionSet(
  observer: SqlClient,
  grant: FixtureGrant,
  deadline: Deadline,
  bootstrapPid: number,
  expectedState: string,
  stage: string,
) {
  const sessions = await queryRows(
    observer,
    deadline,
    OWNED_SESSION_SQL,
    `session-inventory:${stage}`,
    BOOTSTRAP_BUDGETS.captureMs,
  );
  if (
    sessions.length !== 1 ||
    sessions[0].pid !== bootstrapPid ||
    sessions[0].application_name !==
      bootstrapApplicationName(grant, "mutator") ||
    sessions[0].usename !== TARGET.role ||
    sessions[0].state !== expectedState
  ) {
    throw new BootstrapHoldError(
      `target session inventory differs from the single owned bootstrap session at ${stage}`,
    );
  }
  return sessions[0];
}

async function checkTargetAndBaseline(
  observer: SqlClient,
  grant: FixtureGrant,
  deadline: Deadline,
  acceptedCatalogCapture: Record<string, unknown[]>,
) {
  const rows = await queryRows(
    observer,
    deadline,
    TARGET_IDENTITY_SQL,
    "target-identity",
    BOOTSTRAP_BUDGETS.connectMs,
  );
  if (rows.length !== 1)
    throw new BootstrapHoldError(
      "connected database identity query returned an unexpected result",
    );
  assertExactTargetIdentity(rows[0], grant);
  const otherSessions = await queryRows(
    observer,
    deadline,
    OTHER_SESSION_SQL,
    "initial-session-inventory",
    BOOTSTRAP_BUDGETS.captureMs,
  );
  if (otherSessions.length)
    throw new BootstrapHoldError(
      "unexpected preexisting target sessions are present",
    );
  const baseline = await captureCatalog(
    (sql) => observer.unsafe(sql, []),
    {
      expiresAt: Math.min(
        deadline.expiresAt,
        deadline.now() + BOOTSTRAP_BUDGETS.captureMs,
      ),
      now: deadline.now,
      assertWindow: deadline.assertWindow,
    },
    async (operation, maxMs, stage) =>
      bounded(
        operation,
        {
          expiresAt: Math.min(deadline.expiresAt, deadline.now() + maxMs),
          now: deadline.now,
          beginCleanup: deadline.beginCleanup,
          assertWindow: deadline.assertWindow,
        },
        stage,
        maxMs,
      ),
  );
  if (stableJson(baseline) !== stableJson(acceptedCatalogCapture))
    throw new BootstrapHoldError(
      "live pre-DDL catalog differs from the independently Root-accepted current capture",
    );
  assertExtensionMemberReceipts(
    baseline,
    grant.target.extensionsBefore,
    "baseline",
  );
  validateLiveRoleReview(
    baseline,
    (grant.authority.host as Record<string, unknown>).roleReview as Record<string, unknown>,
  );
  return {
    identity: rows[0],
    baseline: validateFreshBaseline(baseline, {
      version: grant.target.plpgsqlVersion,
      owner: grant.target.plpgsqlOwner,
      schema: grant.target.plpgsqlSchema,
    }),
    baselineCatalog: baseline,
  };
}

export type BootstrapOptions = {
  root: string;
  grantInput: unknown;
  grantPath?: string;
  environment?: NodeJS.ProcessEnv;
  now?: () => number;
  connect?: ClientFactory;
  progress?: (event: {
    phase: string;
    elapsedMs: number;
    remainingMs: number;
  }) => void;
};

/** Constructs a fresh TEST fixture only; it never creates, repairs, or resumes a target. */
export async function runBootstrap(options: BootstrapOptions) {
  const now = options.now ?? (() => performance.now());
  const grant = parseGrant(options.grantInput, Date.now());
  if (grant.purpose !== "mvp-pilot-test-bootstrap")
    throw new BootstrapHoldError("grant purpose does not authorize bootstrap");
  if (!options.grantPath)
    throw new BootstrapHoldError("bootstrap can only consume a Root grant file, never a caller-provided grant object");
  const grantPath = isAbsolute(options.grantPath)
    ? resolve(options.grantPath)
    : resolve(options.root, options.grantPath);
  const expectedGrantPath = String((grant.authority.artifacts as Record<string, unknown>).authorityPath).replace("<root>", await realpath(options.root));
  if (grantPath !== resolve(expectedGrantPath))
    throw new BootstrapHoldError("grant file path differs from the Root-captured private authority path");
  const grantFileInfo = await lstat(grantPath);
  if (!grantFileInfo.isFile() || grantFileInfo.isSymbolicLink() || (grantFileInfo.mode & 0o077) !== 0)
    throw new BootstrapHoldError("Root grant file must be a mode-0600 regular file");
  const grantBytes = await readFile(grantPath);
  const sourceToolsBinding = grant.authority.source as Record<string, unknown>;
  await verifyToolPins(options.root, sourceToolsBinding, grant.authority.host as Record<string, unknown>);
  const invocationReceipt = await readInvocationReceipt(options.root, grantPath, grantBytes, sourceToolsBinding);
  await verifyPrivateArtifactFile(options.root, grantPath, grantBytes, sourceToolsBinding);
  const persistedGrant = JSON.parse(grantBytes.toString("utf8")) as unknown;
  if (stableJson(persistedGrant) !== stableJson(grant.authority))
    throw new BootstrapHoldError("caller grant input does not match the immutable Root grant file");
  assertInvocationReceiptGrant(invocationReceipt, grant);
  const env = options.environment ?? process.env;
  await assertRunnerExecution(grant, env);
  if (sha256(await readFile(PLAN_FILE)) !== PLAN_SHA256)
    throw new BootstrapHoldError("ratified source plan bytes changed");
  await verifyRuntime(options.root, grant);
  const sourceState = await verifySourceFiles(options.root, grant.sourceManifest);
  if (sourceState.acceptedScope !== "fresh-empty")
    throw new BootstrapHoldError("bootstrap runner requires an accepted fresh-empty predecessor scope");
  assertBootstrapSqlCoverage(grant);

  const canonicalPins = new Map(
    grant.sourceManifest.files.map((pin) => [pin.path, pin.sha256]),
  );
  const dispatches = [] as Array<Record<string, unknown>>;
  for (const [filename, hash] of CANONICAL_SQL) {
    const path = `${CANONICAL_DIRECTORY}/${filename}`;
    if (canonicalPins.get(path) !== hash)
      throw new BootstrapHoldError(
        `manifest canonical hash differs for ${path}`,
      );
    dispatches.push(await readPinnedText(options.root, path, hash));
  }
  const pilotHash = canonicalPins.get(ADDITIVE_DDL);
  if (!pilotHash)
    throw new BootstrapHoldError("manifest lacks the additive pilot DDL pin");
  dispatches.push(await readPinnedText(options.root, ADDITIVE_DDL, pilotHash));

  const startedAt = now();
  const grantWorkRemaining = Math.max(0, Date.parse(grant.expiresAt) - Date.now());
  const workDeadline = Math.min(
    startedAt + BOOTSTRAP_BUDGETS.totalMs,
    startedAt + grantWorkRemaining,
  );
  let cleanupDeadline = startedAt + Math.max(0, Date.parse(grant.cleanupExpiresAt) - Date.now());
  let cleanupStarted = false;
  const beginCleanup = (at: number) => {
    if (!cleanupStarted) {
      cleanupStarted = true;
      const grantCleanupRemaining = Math.max(0, Date.parse(grant.cleanupExpiresAt) - Date.now());
      cleanupDeadline = Math.min(
        at + grantCleanupRemaining,
        at + BOOTSTRAP_BUDGETS.cleanupMs,
      );
    }
    return cleanupDeadline;
  };
  const assertWindow = () => {
    const wallExpiry = Date.parse(cleanupStarted ? grant.cleanupExpiresAt : grant.expiresAt);
    const monotonicExpiry = cleanupStarted ? cleanupDeadline : workDeadline;
    if (!Number.isFinite(wallExpiry) || Date.now() >= wallExpiry || now() >= monotonicExpiry)
      throw new DeadlineExceededError(cleanupStarted ? "shared-cleanup-budget" : "shared-work-budget", "still-pending");
  };
  const deadline: Deadline = { expiresAt: workDeadline, now, beginCleanup, assertWindow };
  const connect =
    options.connect ??
    ((config) => postgres(config as never) as unknown as SqlClient);
  let bootstrap: SqlClient | undefined;
  let observer: SqlClient | undefined;
  let failure: unknown;
  let transactionOpen = false;
  let activeReceipt: Record<string, unknown> | undefined;
  const receipts: Array<Record<string, unknown>> = [];
  let finalExtensions: Record<string, unknown>[] = [];
  let finalCatalog: Record<string, unknown[]> | undefined;
  let bootstrapPid: number | undefined;
  const closeAcks = { bootstrap: false, observer: false };
  let outputIndex: Array<{ path: string; bytes: number; sha256: string }> = [];
  let artifactDirectoryAuthorized = false;
  const runId = grant.runId;
  const emitProgress = (phase: string) =>
    options.progress?.({
      phase,
      elapsedMs: now() - startedAt,
      remainingMs: Math.max(0, deadline.expiresAt - now()),
    });
  let heartbeatPhase = "preflight";
  const heartbeat = setInterval(() => {
    process.stderr.write(
      `MVP pilot fixture heartbeat phase=${heartbeatPhase} elapsed_ms=${now() - startedAt} remaining_ms=${Math.max(0, deadline.expiresAt - now())}\n`,
    );
  }, 20_000);
  heartbeat.unref?.();
  const artifact = async (name: string, payload: unknown) => {
    const index = await writeImmutable(
      options.root,
      runId,
      name,
      serializeArtifact(payload),
      deadline,
    );
    outputIndex = [...outputIndex, index];
    return index;
  };

  try {
    await assertArtifactPath(options.root, runId, true, deadline);
    artifactDirectoryAuthorized = true;
    heartbeatPhase = "connect";
    await artifact("executable-manifest.json", grant.authority);
    emitProgress("connect");
    remainingMs(deadline.expiresAt, now(), BOOTSTRAP_BUDGETS.connectMs);
    bootstrap = guardedClient(
      connect(
        connectionOptions(
          grant,
          bootstrapApplicationName(grant, "mutator"),
          env,
        ),
      ),
      grant,
      "mutator",
      assertWindow,
    );
    observer = guardedClient(
      connect(
        connectionOptions(
          grant,
          bootstrapApplicationName(grant, "observer"),
          env,
        ),
      ),
      grant,
      "observer",
      assertWindow,
    );
    const identity = await checkTargetAndBaseline(
      observer,
      grant,
      deadline,
      sourceState.currentCatalogCapture,
    );
    await artifact("baseline-catalog.json", identity.baselineCatalog);
    await artifact("baseline.json", identity.baseline);

    for (let ordinal = 0; ordinal < dispatches.length; ordinal += 1) {
      const file = dispatches[ordinal] as {
        path: string;
        text: string;
        bytes: number;
        sha256: string;
      };
      if (file.path === ADDITIVE_DDL && ordinal !== CANONICAL_SQL.length)
        throw new BootstrapHoldError(
          "additive DDL is not immediately after canonical ordinal 0012",
        );
      remainingMs(deadline.expiresAt, now(), BOOTSTRAP_BUDGETS.statementMs);
      emitProgress(`dispatch:${file.path}`);
      heartbeatPhase = `dispatch:${file.path}`;
      const receipt: Record<string, unknown> = {
        ordinal,
        path: file.path,
        bytes: file.bytes,
        sha256: file.sha256,
        beginAcknowledged: false,
        wholeFileDispatchAcknowledged: false,
        transactionCatalogAcknowledged: false,
        commitAcknowledged: false,
        samePidIdleAcknowledged: false,
        independentPrefixCaptureAcknowledged: false,
      };
      activeReceipt = receipt;
      const pidRows = await queryRows(
        bootstrap,
        deadline,
        PID_SQL,
        `pid-before:${file.path}`,
        BOOTSTRAP_BUDGETS.captureMs,
      );
      if (
        pidRows.length !== 1 ||
        typeof pidRows[0].pid !== "number" ||
        (bootstrapPid !== undefined && pidRows[0].pid !== bootstrapPid)
      ) {
        throw new BootstrapHoldError(
          "bootstrap session PID changed across source dispatches",
        );
      }
      bootstrapPid = pidRows[0].pid;
      await assertOwnedSessionSet(
        observer,
        grant,
        deadline,
        bootstrapPid,
        "idle",
        `before:${file.path}`,
      );
      transactionOpen = true;
      await queryRows(
        bootstrap,
        deadline,
        "BEGIN",
        `begin:${file.path}`,
        BOOTSTRAP_BUDGETS.statementMs,
      );
      receipt.beginAcknowledged = true;
      const dispatch = bootstrap.unsafe(file.text, []);
      await bounded(
        dispatch,
        deadline,
        `whole-file:${file.path}`,
        BOOTSTRAP_BUDGETS.statementMs,
      );
      receipt.wholeFileDispatchAcknowledged = true;
      const bootstrapForCapture = bootstrap;
      if (!bootstrapForCapture)
        throw new BootstrapHoldError(
          "bootstrap session disappeared during catalog capture",
        );
      const transactionalCapture = await captureCatalog(
        (sql) => bootstrapForCapture.unsafe(sql, []),
        {
          expiresAt: Math.min(
            deadline.expiresAt,
            now() + BOOTSTRAP_BUDGETS.captureMs,
          ),
          now,
          assertWindow,
        },
        async (operation, maxMs, stage) =>
          bounded(
            operation,
            {
              expiresAt: Math.min(deadline.expiresAt, now() + maxMs),
              now,
              beginCleanup,
              assertWindow,
            },
            stage,
            maxMs,
          ),
      );
      receipt.transactionCatalogAcknowledged = true;
      await assertOwnedSessionSet(
        observer,
        grant,
        deadline,
        bootstrapPid,
        "idle in transaction",
        `before-commit:${file.path}`,
      );
      await queryRows(
        bootstrap,
        deadline,
        "COMMIT",
        `commit:${file.path}`,
        BOOTSTRAP_BUDGETS.statementMs,
      );
      receipt.commitAcknowledged = true;
      transactionOpen = false;

      const pids = await queryRows(
        bootstrap,
        deadline,
        PID_SQL,
        `pid:${file.path}`,
        BOOTSTRAP_BUDGETS.captureMs,
      );
      if (
        pids.length !== 1 ||
        typeof pids[0].pid !== "number" ||
        pids[0].pid !== bootstrapPid
      )
        throw new BootstrapHoldError(
          "bootstrap backend PID changed after COMMIT",
        );
      const idle = await assertOwnedSessionSet(
        observer,
        grant,
        deadline,
        pids[0].pid,
        "idle",
        `after:${file.path}`,
      );
      if (idle.xact_start !== null)
        throw new BootstrapHoldError(
          "bootstrap backend retains a transaction after COMMIT",
        );
      receipt.samePidIdleAcknowledged = true;
      const observerForCapture = observer;
      if (!observerForCapture)
        throw new BootstrapHoldError(
          "observer session disappeared during prefix capture",
        );
      const prefixCapture = await captureCatalog(
        (sql) => observerForCapture.unsafe(sql, []),
        {
          expiresAt: Math.min(
            deadline.expiresAt,
            now() + BOOTSTRAP_BUDGETS.captureMs,
          ),
          now,
          assertWindow,
        },
        async (operation, maxMs, stage) =>
          bounded(
            operation,
            {
              expiresAt: Math.min(deadline.expiresAt, now() + maxMs),
              now,
              beginCleanup,
              assertWindow,
            },
            stage,
            maxMs,
          ),
      );
      finalCatalog = prefixCapture;
      receipt.independentPrefixCaptureAcknowledged = true;
      receipts.push(receipt);
      activeReceipt = undefined;
      await artifact(
        `prefix-${String(ordinal).padStart(2, "0")}-transactional.json`,
        transactionalCapture,
      );
      await artifact(
        `prefix-${String(ordinal).padStart(2, "0")}-independent.json`,
        prefixCapture,
      );
      await artifact(
        `prefix-${String(ordinal).padStart(2, "0")}-ack.json`,
        receipt,
      );
    }

    finalExtensions = await queryRows(
      observer,
      deadline,
      FINAL_EXTENSIONS_SQL,
      "final-extension-profile",
      BOOTSTRAP_BUDGETS.captureMs,
    );
    const extensionMap = new Map(
      finalExtensions.map((entry) => [String(entry.name), entry]),
    );
    if (
      extensionMap.size !== 2 ||
      extensionMap.get("plpgsql")?.version !== grant.target.plpgsqlVersion ||
      extensionMap.get("plpgsql")?.owner !== grant.target.plpgsqlOwner ||
      extensionMap.get("plpgsql")?.schema !== grant.target.plpgsqlSchema ||
      extensionMap.get("pgcrypto")?.version !== grant.target.pgcryptoVersion ||
      extensionMap.get("pgcrypto")?.owner !== grant.target.pgcryptoOwner ||
      extensionMap.get("pgcrypto")?.schema !== grant.target.pgcryptoSchema
    ) {
      throw new BootstrapHoldError(
        "final extension set/version differs from the Root-reviewed profile",
      );
    }
    if (!finalCatalog)
      throw new BootstrapHoldError("final catalog capture is absent");
    const hostPostgres = grant.authority.host as Record<string, unknown>;
    const extensionFiles = (hostPostgres.postgres as Record<string, unknown>)
      .extensionFiles as Array<Record<string, unknown>>;
    assertExtensionDefinitionManifests(
      finalCatalog,
      finalExtensions as Array<Record<string, unknown>>,
      grant.target.extensionsAfter,
      extensionFiles,
    );
    await artifact("dispatch-acknowledgements.json", receipts);
    await artifact("final-extension-profile.json", finalExtensions);
    emitProgress("close");
  } catch (error) {
    failure = error;
    beginCleanup(now());
  } finally {
    clearInterval(heartbeat);
    heartbeatPhase = "cleanup";
    beginCleanup(now());
    if (failure && transactionOpen && bootstrap) {
      const cleanupLeft = cleanupDeadline - now();
      if (cleanupLeft > 0) {
        try {
          const rollback = bootstrap.unsafe("ROLLBACK", []);
          await awaitWithCancellation(
            rollback,
            cleanupLeft,
            "failure-rollback",
            () => rollback.cancel?.(),
            now,
            () => cleanupDeadline,
          );
          assertWindow();
          transactionOpen = false;
        } catch (rollbackError) {
          failure = new BootstrapHoldError(
            "original transaction rollback was not acknowledged",
            { originalFailure: failure, rollbackFailure: rollbackError },
          );
        }
      } else {
        failure = new BootstrapHoldError(
          "shared cleanup deadline expired before rollback",
          failure,
        );
      }
    }
    for (const [client, key] of [
      [bootstrap, "bootstrap"],
      [observer, "observer"],
    ] as const) {
      if (!client) continue;
      try {
        const cleanupLeft = Math.max(0, cleanupDeadline - now());
        if (cleanupLeft <= 0) {
          failure ??= new BootstrapHoldError(
            "shared cleanup deadline expired before connection close",
          );
        } else {
          assertWindow();
          await awaitUntil(
            client.end({
              timeout: Math.max(1, Math.ceil(cleanupLeft / 1_000)),
            }),
            cleanupDeadline,
            now,
            `${key}-close`,
            beginCleanup,
            assertWindow,
          );
          closeAcks[key] = true;
        }
      } catch (error) {
        failure ??= new BootstrapHoldError(
          `${key} client close was not acknowledged`,
          error,
        );
      }
    }
  }

  if (failure) {
    const error =
      failure instanceof BootstrapHoldError
        ? failure
        : new BootstrapHoldError(
            "bootstrap stopped and target must be held",
            failure,
          );
    try {
      if (!artifactDirectoryAuthorized)
        throw new BootstrapHoldError(
          "run directory was not authorized; preserving existing artifacts",
        );
      const hold = {
        version: 1,
        status: "HOLD",
        purpose: grant.purpose,
        runId,
        sourceCommit: grant.sourceCommit,
        target: {
          database: grant.target.database,
          oid: grant.target.expectedOid,
        },
        cause: error.message,
        operationOutcome: findDeadlineError(error)?.outcome,
        cancelAcknowledged:
          findDeadlineError(error)
            ? Boolean(
                (
                  findDeadlineError(error) as DeadlineExceededError & {
                    cancelAcknowledged?: boolean;
                  }
                ).cancelAcknowledged,
              )
            : undefined,
        lateError:
          findDeadlineError(error)?.lateError !== undefined
            ? String(findDeadlineError(error)?.lateError)
            : undefined,
        activeDispatch: activeReceipt,
        transactionOpen,
        closeAcknowledgements: closeAcks,
        artifacts: outputIndex,
      };
      const holdDeadline: Deadline = { expiresAt: cleanupDeadline, now, beginCleanup, assertWindow };
      const index = await writeImmutable(
        options.root,
        runId,
        "hold.json",
        serializeArtifact(hold),
        holdDeadline,
      );
      outputIndex.push(index);
    } catch {
      // The original error and missing artifact acknowledgement remain a HOLD.
    }
    throw error;
  }
  if (!closeAcks.bootstrap || !closeAcks.observer)
    throw new BootstrapHoldError(
      "owned database sessions did not both close with acknowledgement",
    );
  const receipt = {
    version: 1,
    status: "fixture-constructed-awaiting-independent-structural-review",
    purpose: grant.purpose,
    planSha256: grant.planSha256,
    sourceCommit: grant.sourceCommit,
    runId,
    target: {
      database: grant.target.database,
      oid: grant.target.expectedOid,
      serverAddress: grant.target.observedServerAddress,
      serverPort: grant.target.observedServerPort,
      role: grant.target.role,
    },
    canonicalDispatchCount: CANONICAL_SQL.length,
    additivePilotDispatchCount: 1,
    extensions: finalExtensions.map(({ name, version }) => ({ name, version })),
    noJournalOrMigrationMarkerCreated: true,
    connectionOwnership: [
      "bootstrap: one session",
      "observer: one read-only session",
    ],
    closeAcknowledgements: closeAcks,
    elapsedMs: now() - startedAt,
    artifacts: outputIndex,
  };
  const successDeadline: Deadline = {
    expiresAt: cleanupDeadline,
    now,
    beginCleanup,
    assertWindow,
  };
  await writeImmutable(
    options.root,
    runId,
    "receipt.json",
    serializeArtifact(receipt),
    successDeadline,
  ).then((index) => {
    outputIndex.push(index);
  });
  await writeImmutable(
    options.root,
    runId,
    "artifact-index.json",
    serializeArtifact({ runId, files: outputIndex }),
    successDeadline,
  ).then((index) => {
    outputIndex.push(index);
  });
  return {
    status: "fixture-constructed-awaiting-independent-structural-review",
    runId,
    artifacts: outputIndex,
  };
}

export async function runBootstrapFromGrantFile(
  grantPath: string,
  root: string,
) {
  const canonicalRoot = await realpath(root);
  const absolute = resolve(canonicalRoot, grantPath);
  const rel = relative(canonicalRoot, absolute);
  if (
    !rel.startsWith(`${OUTPUT_ROOT}/authority/`) ||
    rel.includes("..") ||
    isAbsolute(rel)
  ) {
    throw new BootstrapHoldError(
      "grant file must be below the run-specific ignored authority directory",
    );
  }
  const grantInfo = await lstat(absolute);
  if (
    !grantInfo.isFile() ||
    grantInfo.isSymbolicLink() ||
    grantInfo.mode & 0o077
  )
    throw new BootstrapHoldError("grant file must be a private regular file");
  const grantInput = JSON.parse(await readFile(absolute, "utf8")) as unknown;
  return runBootstrap({ root: canonicalRoot, grantInput, grantPath: absolute });
}

async function cli() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--grant-file")
    throw new BootstrapHoldError(
      "expected exactly --grant-file <private-grant-path>",
    );
  await runBootstrapFromGrantFile(
    args[1],
    resolve(dirname(new URL(import.meta.url).pathname), "../../../../"),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  void cli().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "unknown bootstrap failure";
    process.stderr.write(`MVP pilot test bootstrap HOLD: ${message}\n`);
    process.exitCode = 1;
  });
}
