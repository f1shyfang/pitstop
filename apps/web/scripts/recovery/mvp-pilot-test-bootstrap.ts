import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import {
  assertAllowedEnvironment,
  assertExactTargetIdentity,
  assertTargetConnectionOptions,
  BOOTSTRAP_BUDGETS,
  CANONICAL_SQL,
  type FixtureGrant,
  PLAN_SHA256,
  parseGrant,
  SOURCE_BASE_COMMIT,
  type SourceManifest,
  sha256,
  TARGET,
  verifySourceFiles,
} from "./mvp-pilot-test-authority";
import {
  captureCatalog,
  validateFreshBaseline,
} from "./mvp-pilot-test-catalog";

const execFileAsync = promisify(execFile);
const PLAN_FILE =
  "/workspace/slowlane-mvp-pilot-policy-plan-20261029/docs/slowlane/recovery/mvp-fresh-pilot-schema-fixture-plan-20261029.md";
const ADDITIVE_DDL =
  "apps/web/src/modules/billing/infrastructure/pilot-schema.sql";
const CANONICAL_DIRECTORY = "apps/web/drizzle";
const OUTPUT_ROOT = ".work/mvp-pilot-test";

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
  constructor(
    readonly stage: string,
    readonly outcome: CancelledOperation["operationOutcome"],
    readonly lateError?: unknown,
  ) {
    super(`deadline exceeded during ${stage}; original operation ${outcome}`);
    this.name = "DeadlineExceededError";
  }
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
  const drainResult = drain.kind === "cleanup-timeout" ? undefined : drain;
  const outcome = !drainResult?.done ? "still-pending" : drainResult.value.kind;
  if (drainResult?.done && drainResult.value.kind === "rejected")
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
};

async function bounded<T>(
  operation: OperationHandle<T>,
  deadline: Deadline,
  stage: string,
  capMs: number,
): Promise<T> {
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
): Promise<T> {
  const left = deadline - now();
  if (left <= 0) throw new BootstrapHoldError(`${stage} deadline expired`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    Promise.resolve(operation).then((value) => ({ ok: true as const, value })),
    new Promise<{ ok: false }>((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout({ ok: false }), left);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (!result.ok)
    throw new BootstrapHoldError(`${stage} acknowledgement deadline expired`);
  return result.value;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function serializeArtifact(payload: unknown): string {
  return `${stableJson(payload)}\n`;
}

type SqlClient = {
  unsafe(text: string, values?: readonly unknown[]): OperationHandle<unknown[]>;
  end(options?: { timeout?: number }): Promise<void>;
};
type ClientFactory = (options: Record<string, unknown>) => SqlClient;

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

async function verifyRuntime(root: string, manifest: SourceManifest) {
  const nodeVersion = process.version.slice(1);
  if (
    nodeVersion !== manifest.runtime.nodeVersion ||
    hashBuffer(await readFile(process.execPath)) !==
      manifest.runtime.nodeBinarySha256
  ) {
    throw new BootstrapHoldError(
      "Node runtime differs from the executable manifest",
    );
  }
  const cwd = await realpath(process.cwd());
  if (cwd !== resolve(root, manifest.runtime.cwd))
    throw new BootstrapHoldError(
      "working directory differs from the executable manifest",
    );
  if (stableJson(process.argv.slice(1)) !== stableJson(manifest.runtime.argv))
    throw new BootstrapHoldError("argv differs from the executable manifest");
  const require = createRequire(resolve(root, "apps/web/package.json"));
  let driverDirectory = dirname(require.resolve("postgres"));
  let driverVersion: string | undefined;
  while (driverDirectory !== dirname(driverDirectory)) {
    try {
      const packageJson = JSON.parse(
        await readFile(resolve(driverDirectory, "package.json"), "utf8"),
      ) as { name?: string; version?: string };
      if (packageJson.name === "postgres") {
        driverVersion = packageJson.version;
        break;
      }
    } catch {
      // Keep searching package parents until the installed driver manifest is found.
    }
    driverDirectory = dirname(driverDirectory);
  }
  if (driverVersion !== manifest.runtime.postgresVersion)
    throw new BootstrapHoldError(
      "installed postgres driver differs from the executable manifest",
    );
  const { stdout: commit } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    timeout: 5_000,
  });
  if (commit.trim() !== manifest.sourceCommit)
    throw new BootstrapHoldError(
      "source HEAD differs from the reviewed executable manifest",
    );
  await execFileAsync(
    "git",
    ["merge-base", "--is-ancestor", SOURCE_BASE_COMMIT, manifest.sourceCommit],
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
    },
  };
  if (
    grant.target.host !== TARGET.host ||
    grant.target.database !== TARGET.database
  )
    throw new BootstrapHoldError("target tuple changed");
  assertTargetConnectionOptions(options);
  return options;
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
      const info = await awaitUntil(
        lstat(cursor),
        Math.min(
          deadline.expiresAt,
          deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
        ),
        deadline.now,
        "artifact-lstat",
      );
      if (info.isSymbolicLink())
        throw new BootstrapHoldError(
          `artifact path contains a symlink: ${cursor}`,
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await awaitUntil(
        mkdir(cursor, { mode: 0o700 }),
        Math.min(
          deadline.expiresAt,
          deadline.now() + BOOTSTRAP_BUDGETS.artifactMs,
        ),
        deadline.now,
        "artifact-mkdir",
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
  remainingMs(deadline.expiresAt, deadline.now(), BOOTSTRAP_BUDGETS.artifactMs);
  if (!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(name))
    throw new BootstrapHoldError("unsafe artifact name");
  await assertArtifactPath(root, runId, false, deadline);
  const dir = resolve(root, OUTPUT_ROOT, runId);
  await ensureNoSymlinkPath(root, OUTPUT_ROOT, deadline);
  await ensureNoSymlinkPath(root, `${OUTPUT_ROOT}/${runId}`, deadline);
  const path = resolve(dir, name);
  const bytes = Buffer.from(content, "utf8");
  await awaitUntil(
    writeFile(path, bytes, { flag: "wx", mode: 0o600 }),
    Math.min(deadline.expiresAt, deadline.now() + BOOTSTRAP_BUDGETS.artifactMs),
    deadline.now,
    `artifact:${name}`,
  );
  const persisted = await awaitUntil(
    readFile(path),
    Math.min(deadline.expiresAt, deadline.now() + BOOTSTRAP_BUDGETS.artifactMs),
    deadline.now,
    `artifact-readback:${name}`,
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
  );
  if (!ignored)
    throw new BootstrapHoldError(
      "run-specific artifact directory is not ignored by Git",
    );
  if (!requireAbsent) return;
  const runDir = resolve(root, OUTPUT_ROOT, runId);
  try {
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
  await awaitUntil(
    mkdir(runDir, { mode: 0o700 }),
    Math.min(deadline.expiresAt, deadline.now() + BOOTSTRAP_BUDGETS.artifactMs),
    deadline.now,
    "artifact-exclusive-run-create",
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
  deadline: Deadline,
  bootstrapPid: number,
  expectedState: string,
  stage: string,
) {
  const sessions = await queryRows(
    observer,
    deadline,
    `SELECT pid, application_name, usename, state, xact_start FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
      ORDER BY pid`,
    `session-inventory:${stage}`,
    BOOTSTRAP_BUDGETS.captureMs,
  );
  if (
    sessions.length !== 1 ||
    sessions[0].pid !== bootstrapPid ||
    sessions[0].application_name !== "mvp-pilot-test-bootstrap" ||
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
) {
  const identitySql = `SELECT d.oid::text AS database_oid, current_database() AS database_name,
    pg_get_userbyid(d.datdba) AS database_owner, current_user AS current_role,
    inet_server_addr()::text AS server_address, inet_server_port() AS server_port,
    current_setting('server_version_num')::integer AS server_version_num,
    to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS postmaster_start
    FROM pg_database d WHERE d.datname = current_database()`;
  const rows = await queryRows(
    observer,
    deadline,
    identitySql,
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
    `SELECT pid, application_name, usename, state FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
      ORDER BY pid`,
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
    },
    async (operation, maxMs, stage) =>
      bounded(
        operation as OperationHandle<unknown[]>,
        {
          expiresAt: Math.min(deadline.expiresAt, deadline.now() + maxMs),
          now: deadline.now,
          beginCleanup: deadline.beginCleanup,
        },
        stage,
        maxMs,
      ) as Promise<unknown[]>,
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
  const now = options.now ?? Date.now;
  const grant = parseGrant(options.grantInput, now());
  if (grant.purpose !== "mvp-pilot-test-bootstrap")
    throw new BootstrapHoldError("grant purpose does not authorize bootstrap");
  const env = options.environment ?? process.env;
  const allowedNames = grant.sourceManifest.runtime.environmentNames;
  assertAllowedEnvironment(env, allowedNames);
  if (env.HOME !== process.env.HOME)
    throw new BootstrapHoldError("HOME must remain the actual process value");
  if (sha256(await readFile(PLAN_FILE)) !== PLAN_SHA256)
    throw new BootstrapHoldError("ratified source plan bytes changed");
  await verifyRuntime(options.root, grant.sourceManifest);
  await verifySourceFiles(options.root, grant.sourceManifest);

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
  const workDeadline = Math.min(
    startedAt + BOOTSTRAP_BUDGETS.totalMs,
    Date.parse(grant.expiresAt),
  );
  let cleanupDeadline = Date.parse(grant.cleanupExpiresAt);
  let cleanupStarted = false;
  const beginCleanup = (at: number) => {
    if (!cleanupStarted) {
      cleanupStarted = true;
      cleanupDeadline = Math.min(
        Date.parse(grant.cleanupExpiresAt),
        at + BOOTSTRAP_BUDGETS.cleanupMs,
      );
    }
    return cleanupDeadline;
  };
  const deadline: Deadline = { expiresAt: workDeadline, now, beginCleanup };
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
    await artifact("executable-manifest.json", grant.sourceManifest);
    emitProgress("connect");
    remainingMs(deadline.expiresAt, now(), BOOTSTRAP_BUDGETS.connectMs);
    bootstrap = connect(
      connectionOptions(grant, "mvp-pilot-test-bootstrap", env),
    );
    observer = connect(
      connectionOptions(grant, "mvp-pilot-test-bootstrap-observer", env),
    );
    const identity = await checkTargetAndBaseline(observer, grant, deadline);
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
        "SELECT pg_backend_pid()::integer AS pid",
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
        },
        async (operation, maxMs, stage) =>
          bounded(
            operation as OperationHandle<unknown[]>,
            {
              expiresAt: Math.min(deadline.expiresAt, now() + maxMs),
              now,
              beginCleanup,
            },
            stage,
            maxMs,
          ) as Promise<unknown[]>,
      );
      receipt.transactionCatalogAcknowledged = true;
      await assertOwnedSessionSet(
        observer,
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
        "SELECT pg_backend_pid()::integer AS pid",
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
        },
        async (operation, maxMs, stage) =>
          bounded(
            operation as OperationHandle<unknown[]>,
            {
              expiresAt: Math.min(deadline.expiresAt, now() + maxMs),
              now,
              beginCleanup,
            },
            stage,
            maxMs,
          ) as Promise<unknown[]>,
      );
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
      `SELECT e.extname AS name, e.extversion AS version,
        pg_get_userbyid(e.extowner) AS owner, n.nspname AS schema
         FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        ORDER BY e.extname`,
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
        const rollback = bootstrap.unsafe("ROLLBACK", []);
        try {
          await awaitWithCancellation(
            rollback,
            cleanupLeft,
            "failure-rollback",
            () => rollback.cancel?.(),
            now,
            () => cleanupDeadline,
          );
          transactionOpen = false;
        } catch (rollbackError) {
          failure = new BootstrapHoldError(
            "original transaction rollback was not acknowledged",
            rollbackError,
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
          await awaitUntil(
            client.end({
              timeout: Math.max(1, Math.ceil(cleanupLeft / 1_000)),
            }),
            cleanupDeadline,
            now,
            `${key}-close`,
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
        operationOutcome:
          error.cause instanceof DeadlineExceededError
            ? error.cause.outcome
            : undefined,
        cancelAcknowledged:
          error.cause instanceof DeadlineExceededError
            ? Boolean(
                (
                  error.cause as DeadlineExceededError & {
                    cancelAcknowledged?: boolean;
                  }
                ).cancelAcknowledged,
              )
            : undefined,
        lateError:
          error.cause instanceof DeadlineExceededError &&
          error.cause.lateError !== undefined
            ? String(error.cause.lateError)
            : undefined,
        activeDispatch: activeReceipt,
        transactionOpen,
        closeAcknowledgements: closeAcks,
        artifacts: outputIndex,
      };
      const holdDeadline: Deadline = { expiresAt: cleanupDeadline, now };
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
    expiresAt: Date.parse(grant.cleanupExpiresAt),
    now,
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
  return runBootstrap({ root: canonicalRoot, grantInput });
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
