import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { CANONICAL_MIGRATIONS } from "./manifest";

export const CATALOG_V2_NATIVE_OPT_IN = "SLOWLANE_CATALOG_V2_NATIVE";
export const CATALOG_V2_NATIVE_GRANT_FILE = "SLOWLANE_CATALOG_V2_GRANT_FILE";
export const CATALOG_V2_NATIVE_DATABASE_URL = "TEST_DATABASE_URL_UNPOOLED";
export const NATIVE_FIXTURE_DATABASE =
  "slowlane_metadata_catalog_v2_native_20261026";
export const NATIVE_FIXTURE_ROLE = "slowlane_test";
export const NATIVE_FIXTURE_HOST = "127.0.0.1";
export const NATIVE_FIXTURE_PORT = 55432;
export const NATIVE_FIXTURE_SERVER_VERSION_NUM = 180006;
export const NATIVE_FIXTURE_COLLECTOR_COMMIT =
  "4a6c5f6d690f967f17295c635b9b20a250b76150";

export const NATIVE_BUDGETS = Object.freeze({
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 15_000,
  setupMs: 90_000,
  controlMs: 90_000,
  invocationMs: 240_000,
  cleanupMs: 20_000,
});

export const NATIVE_OPERATIONS = [
  "canonical-fixture-setup",
  "catalog-v2-fixture-controls",
  "owned-fixture-rollback",
  "unique-fixture-receipt",
] as const;

export type NativeOperation = (typeof NATIVE_OPERATIONS)[number];

export type CatalogV2NativeGrant = {
  version: 1;
  purpose: "catalog-v2-native-fixture";
  fixtureSourceCommit: string;
  collectorCommit: typeof NATIVE_FIXTURE_COLLECTOR_COMMIT;
  canonicalMigrations: Record<string, string>;
  runId: string;
  outputParent: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  target: {
    host: typeof NATIVE_FIXTURE_HOST;
    port: typeof NATIVE_FIXTURE_PORT;
    database: typeof NATIVE_FIXTURE_DATABASE;
    expectedOid: string;
    role: typeof NATIVE_FIXTURE_ROLE;
    owner: typeof NATIVE_FIXTURE_ROLE;
    serverVersionNum: typeof NATIVE_FIXTURE_SERVER_VERSION_NUM;
    observedServerAddress: string;
    observedServerPort: number;
    postmasterStart: string;
    pgcryptoVersion: string;
    plpgsqlVersion: string;
  };
  allowedOperations: NativeOperation[];
  budgets: typeof NATIVE_BUDGETS;
};

export type NativeConnection = {
  url: URL;
  rawUrl: string;
  password: string | null;
};

export type NativeEnvironment = Readonly<Record<string, string | undefined>>;

export class NativeLifecycle {
  private terminalReason: string | undefined;
  private cleaning = false;
  private closed = false;
  private cleanupDeadlineAt: number | undefined;

  assertWorkAllowed(): void {
    if (this.terminalReason || this.cleaning || this.closed)
      throw new Error(
        "Native lifecycle is terminal; no further work queries are allowed",
      );
  }

  enterTerminal(reason: string): void {
    this.terminalReason ??= reason;
  }

  beginCleanup(options: {
    startedAt: number;
    budgetMs: number;
    grantCleanupExpiresAt: number;
  }): void {
    if (this.closed) throw new Error("Native lifecycle is already closed");
    this.cleanupDeadlineAt = Math.min(
      options.startedAt + options.budgetMs,
      options.grantCleanupExpiresAt,
    );
    if (Date.now() >= this.cleanupDeadlineAt)
      throw new NativeDeadlineError("cleanup");
    this.cleaning = true;
  }

  assertCleanupAllowed(now = Date.now()): void {
    if (!this.cleaning || this.closed)
      throw new Error(
        "Native cleanup query is outside its explicit cleanup window",
      );
    if (this.cleanupDeadlineAt === undefined || now >= this.cleanupDeadlineAt)
      throw new NativeDeadlineError("cleanup");
  }

  get cleanupDeadline(): number {
    if (this.cleanupDeadlineAt === undefined)
      throw new Error("Native cleanup deadline has not started");
    return this.cleanupDeadlineAt;
  }

  markClosed(): void {
    this.closed = true;
  }

  get terminal(): boolean {
    return this.terminalReason !== undefined;
  }

  get reason(): string | undefined {
    return this.terminalReason;
  }
}

export class NativeDeadlineError extends Error {
  constructor(
    readonly stage: string,
    cause?: unknown,
    readonly sqlAcknowledged = false,
  ) {
    super(`Native ${stage} deadline expired`, { cause });
    this.name = "NativeDeadlineError";
  }
}

export class NativeQueryStageError extends Error {
  constructor(
    readonly queryStage: string,
    cause: unknown,
  ) {
    super(`Native query failed during ${queryStage}`, { cause });
    this.name = "NativeQueryStageError";
  }
}

export function nativeStatementFailureStatus(
  error: unknown,
  sqlAcknowledgedStage: string | undefined,
  expectedQueryStage: string,
): "completed" | "failed" | "uncertain" {
  if (sqlAcknowledgedStage)
    return sqlAcknowledgedStage === expectedQueryStage
      ? "completed"
      : "uncertain";
  let stageSource = error;
  let matchedStage = false;
  for (let depth = 0; depth < 4 && stageSource; depth += 1) {
    if (stageSource instanceof NativeQueryStageError) {
      matchedStage = stageSource.queryStage === expectedQueryStage;
      break;
    }
    if (stageSource instanceof NativeDeadlineError) {
      matchedStage = stageSource.stage === expectedQueryStage;
      break;
    }
    stageSource =
      stageSource && typeof stageSource === "object" && "cause" in stageSource
        ? stageSource.cause
        : undefined;
  }
  if (!matchedStage) return "uncertain";
  let cause = error;
  for (let depth = 0; depth < 4 && cause; depth += 1) {
    if (cause && typeof cause === "object") {
      const code =
        "code" in cause
          ? String(cause.code)
          : "sqlState" in cause
            ? String(cause.sqlState)
            : "";
      if (/^[0-9A-Z]{5}$/.test(code))
        return code.startsWith("08") || code === "40003"
          ? "uncertain"
          : "failed";
      cause = "cause" in cause ? cause.cause : undefined;
    } else {
      cause = undefined;
    }
  }
  return "uncertain";
}

export function nativeCanonicalQueryAcknowledged(
  error: unknown,
  expectedQueryStage: string,
): boolean {
  let current = error;
  let stageMatches = false;
  let stageWrapped = false;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof NativeQueryStageError) {
      stageWrapped = true;
      stageMatches = current.queryStage === expectedQueryStage;
      current = current.cause;
      continue;
    }
    if (current instanceof NativeDeadlineError)
      return (
        (!stageWrapped || stageMatches) &&
        current.stage === expectedQueryStage &&
        current.sqlAcknowledged
      );
    current =
      current && typeof current === "object" && "cause" in current
        ? current.cause
        : undefined;
  }
  return false;
}

export function triggerDefinitionHasQualifiedReferences(
  definition: string,
  expectedReferences: readonly string[],
): boolean {
  const actual = Array.from(
    definition.matchAll(
      /\b(OLD|NEW)\s*\.\s*("(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*)/gi,
    ),
    (match) => {
      const column = match[2].startsWith('"')
        ? match[2].slice(1, -1).replaceAll('""', '"')
        : match[2];
      return `${match[1].toUpperCase()}.${column.toLowerCase()}`;
    },
  ).sort();
  const expected = expectedReferences
    .map((reference) => {
      const match = /^(OLD|NEW)\.([A-Za-z_][A-Za-z0-9_$]*)$/i.exec(reference);
      if (!match)
        throw new Error(`Invalid expected trigger reference: ${reference}`);
      return `${match[1].toUpperCase()}.${match[2].toLowerCase()}`;
    })
    .sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export async function awaitWithCancellation<T>(options: {
  operation: Promise<T>;
  deadlineAt: number;
  stage: string;
  cancel: () => void;
  onDeadline: () => void;
  cancellationGraceMs: number;
  onUnsettled: () => Promise<void>;
}): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const deadline = new Promise<never>((_, reject) => {
    const remaining = Math.max(0, options.deadlineAt - Date.now());
    timer = setTimeout(() => {
      expired = true;
      options.onDeadline();
      try {
        options.cancel();
      } catch {
        // The caller closes the transport if cancellation cannot settle the query.
      }
      reject(new NativeDeadlineError(options.stage));
    }, remaining);
  });
  try {
    return await Promise.race([options.operation, deadline]);
  } catch (error) {
    if (!expired) throw error;
    const settled = options.operation.then(
      (value) => ({ status: "resolved" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<undefined>((resolve) => {
      graceTimer = setTimeout(
        () => resolve(undefined),
        options.cancellationGraceMs,
      );
    });
    const outcome = await Promise.race([settled, grace]);
    if (graceTimer) clearTimeout(graceTimer);
    if (!outcome) await options.onUnsettled();
    throw new NativeDeadlineError(
      options.stage,
      outcome?.status === "rejected" ? outcome.reason : error,
      outcome?.status === "resolved",
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function nativeFixtureSchemaPrefix(runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error("Native fixture run ID is invalid");
  const digest = createHash("sha256").update(runId).digest("hex").slice(0, 24);
  const prefix = `native_${digest}`;
  if (Buffer.byteLength(`${prefix}_quoted_schema`, "utf8") > 63)
    throw new Error(
      "Native fixture schema prefix exceeds PostgreSQL's identifier limit",
    );
  return prefix;
}

const execFileAsync = promisify(execFile);
const CANONICAL_HASHES = Object.fromEntries(CANONICAL_MIGRATIONS);
const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const RUN_ID = /^[a-zA-Z0-9][a-zA-Z0-9-]{7,63}$/;

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${label} has unknown or missing fields`);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function assertCanonicalHashes(
  value: unknown,
): asserts value is Record<string, string> {
  const hashes = object(value, "Canonical migration hash inventory");
  exactKeys(
    hashes,
    Object.keys(CANONICAL_HASHES),
    "Canonical migration hash inventory",
  );
  for (const [path, expected] of Object.entries(CANONICAL_HASHES)) {
    if (
      hashes[path] !== expected ||
      typeof hashes[path] !== "string" ||
      !HASH.test(hashes[path])
    )
      throw new Error(`Canonical migration hash inventory mismatch at ${path}`);
  }
}

export function validateNativeGrant(
  value: unknown,
  expectedFixtureCommit: string,
  now = Date.now(),
): CatalogV2NativeGrant {
  const grant = object(value, "Native fixture grant");
  exactKeys(
    grant,
    [
      "version",
      "purpose",
      "fixtureSourceCommit",
      "collectorCommit",
      "canonicalMigrations",
      "runId",
      "outputParent",
      "issuedAt",
      "expiresAt",
      "cleanupExpiresAt",
      "target",
      "allowedOperations",
      "budgets",
    ],
    "Native fixture grant",
  );
  if (grant.version !== 1 || grant.purpose !== "catalog-v2-native-fixture")
    throw new Error("Native grant purpose or version is invalid");
  if (
    !COMMIT.test(expectedFixtureCommit) ||
    grant.fixtureSourceCommit !== expectedFixtureCommit
  )
    throw new Error(
      "Native grant is not bound to this reviewed fixture source commit",
    );
  if (grant.collectorCommit !== NATIVE_FIXTURE_COLLECTOR_COMMIT)
    throw new Error("Native grant collector source pin is stale or mismatched");
  assertCanonicalHashes(grant.canonicalMigrations);
  if (typeof grant.runId !== "string" || !RUN_ID.test(grant.runId))
    throw new Error("Native grant run ID is invalid");
  const expectedParent = `.work/catalog-v2-native-${grant.runId}`;
  if (grant.outputParent !== expectedParent)
    throw new Error(
      "Native grant output parent is not the unique run directory",
    );
  if (!isIsoDate(grant.issuedAt) || !isIsoDate(grant.expiresAt))
    throw new Error("Native grant time window is invalid");
  if (!isIsoDate(grant.cleanupExpiresAt))
    throw new Error("Native grant cleanup time window is invalid");
  const issued = Date.parse(grant.issuedAt);
  const expires = Date.parse(grant.expiresAt);
  const cleanupExpires = Date.parse(grant.cleanupExpiresAt);
  if (
    issued > now ||
    expires <= now ||
    expires <= issued ||
    cleanupExpires <= expires ||
    cleanupExpires - expires > NATIVE_BUDGETS.cleanupMs ||
    expires - issued > 15 * 60_000
  )
    throw new Error("Native grant is outside its bounded time window");

  const target = object(grant.target, "Native grant target");
  exactKeys(
    target,
    [
      "host",
      "port",
      "database",
      "expectedOid",
      "role",
      "owner",
      "serverVersionNum",
      "observedServerAddress",
      "observedServerPort",
      "postmasterStart",
      "pgcryptoVersion",
      "plpgsqlVersion",
    ],
    "Native grant target",
  );
  if (
    target.host !== NATIVE_FIXTURE_HOST ||
    target.port !== NATIVE_FIXTURE_PORT ||
    target.database !== NATIVE_FIXTURE_DATABASE ||
    target.role !== NATIVE_FIXTURE_ROLE ||
    target.owner !== NATIVE_FIXTURE_ROLE ||
    target.serverVersionNum !== NATIVE_FIXTURE_SERVER_VERSION_NUM
  )
    throw new Error(
      "Native grant target differs from the reserved fixture target",
    );
  if (
    typeof target.expectedOid !== "string" ||
    !/^[1-9][0-9]*$/.test(target.expectedOid) ||
    target.expectedOid === "50821"
  )
    throw new Error("Native grant database OID is invalid");
  if (
    typeof target.observedServerAddress !== "string" ||
    target.observedServerAddress.length === 0
  )
    throw new Error("Root server address attestation is missing");
  if (
    !Number.isInteger(target.observedServerPort) ||
    Number(target.observedServerPort) < 1 ||
    Number(target.observedServerPort) > 65535
  )
    throw new Error("Root server port attestation is invalid");
  if (!isIsoDate(target.postmasterStart))
    throw new Error("Root postmaster-start attestation is invalid");
  for (const key of ["pgcryptoVersion", "plpgsqlVersion"] as const) {
    if (typeof target[key] !== "string" || target[key].length === 0)
      throw new Error(`Root ${key} extension attestation is missing`);
  }

  if (
    !Array.isArray(grant.allowedOperations) ||
    JSON.stringify([...grant.allowedOperations].sort()) !==
      JSON.stringify([...NATIVE_OPERATIONS].sort())
  )
    throw new Error(
      "Native grant must allow exactly the bounded fixture operations",
    );
  const budgets = object(grant.budgets, "Native grant budgets");
  exactKeys(budgets, Object.keys(NATIVE_BUDGETS), "Native grant budgets");
  for (const [key, maximum] of Object.entries(NATIVE_BUDGETS)) {
    const supplied = budgets[key];
    if (
      !Number.isInteger(supplied) ||
      Number(supplied) < 1 ||
      Number(supplied) > maximum
    )
      throw new Error(`Native grant ${key} exceeds the enforced maximum`);
  }
  if (cleanupExpires - expires > Number(budgets.cleanupMs))
    throw new Error(
      "Native grant cleanup time window exceeds its cleanup budget",
    );
  return grant as unknown as CatalogV2NativeGrant;
}

/** Strictly validates the raw URL before any driver is constructed. */
export function validateNativeDatabaseUrl(rawUrl: string): NativeConnection {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 2048)
    throw new Error("Native test database URL is missing or invalid");
  if (
    rawUrl.includes("?") ||
    rawUrl.includes("#") ||
    Array.from(rawUrl).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x20 || code === 0x7f;
    })
  )
    throw new Error(
      "Native test database URL cannot contain options, fragments, or whitespace",
    );
  const match =
    /^(postgres|postgresql):\/\/([^:@/?#%]+)(?::([^@/?#]*))?@127\.0\.0\.1:55432\/slowlane_metadata_catalog_v2_native_20261026$/.exec(
      rawUrl,
    );
  if (!match)
    throw new Error(
      "Native test database URL does not match the exact reserved fixture target",
    );
  const [, protocol, username, passwordToken] = match;
  if (username !== NATIVE_FIXTURE_ROLE)
    throw new Error(
      "Native test database URL role does not match the fixture grant",
    );
  if (passwordToken !== undefined) {
    if (
      /%(?![a-fA-F0-9]{2})/.test(passwordToken) ||
      /%(?:2f|3a|3f|23|40|5c)/i.test(passwordToken)
    )
      throw new Error(
        "Native test database URL credential has ambiguous encoding",
      );
    try {
      decodeURIComponent(passwordToken);
    } catch {
      throw new Error(
        "Native test database URL credential encoding is malformed",
      );
    }
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Native test database URL is malformed");
  }
  if (
    url.protocol !== `${protocol}:` ||
    url.hostname !== NATIVE_FIXTURE_HOST ||
    url.port !== String(NATIVE_FIXTURE_PORT) ||
    url.username !== NATIVE_FIXTURE_ROLE ||
    url.pathname !== `/${NATIVE_FIXTURE_DATABASE}` ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error(
      "Parsed native test database URL differs from its exact raw target",
    );
  return {
    url,
    rawUrl,
    password:
      passwordToken === undefined ? null : decodeURIComponent(passwordToken),
  };
}

export function assertNativeOptIn(environment: NativeEnvironment): boolean {
  if (environment[CATALOG_V2_NATIVE_OPT_IN] === undefined) return false;
  if (environment[CATALOG_V2_NATIVE_OPT_IN] !== "1")
    throw new Error("Native opt-in must be exactly '1'");
  for (const key of [
    CATALOG_V2_NATIVE_GRANT_FILE,
    CATALOG_V2_NATIVE_DATABASE_URL,
  ]) {
    if (typeof environment[key] !== "string" || environment[key]?.length === 0)
      throw new Error(`Native opt-in requires ${key}`);
  }
  return true;
}

function isInside(parent: string, child: string): boolean {
  const root = resolve(parent);
  const path = resolve(child);
  return path.startsWith(`${root}/`);
}

export function validateGrantPath(webRoot: string, grantPath: string): string {
  const absolute = resolve(grantPath);
  const workRoot = resolve(webRoot, "scripts/recovery/.work");
  const match =
    /^catalog-v2-native-grant-([a-zA-Z0-9][a-zA-Z0-9-]{7,63})\.json$/.exec(
      basename(absolute),
    );
  if (!isInside(workRoot, absolute) || dirname(absolute) !== workRoot || !match)
    throw new Error(
      "Native grant file must be uniquely named under recovery .work",
    );
  return absolute;
}

/** Source/input/output checks which must all finish before opening a socket. */
export async function preflightNativeAttempt(options: {
  webRoot: string;
  environment: NativeEnvironment;
  expectedFixtureCommit: string;
  now?: number;
}): Promise<{
  grant: CatalogV2NativeGrant;
  connection: NativeConnection;
  outputDirectory: string;
}> {
  if (!assertNativeOptIn(options.environment))
    throw new Error("Native preflight called without explicit native opt-in");
  const grantPath = validateGrantPath(
    options.webRoot,
    options.environment[CATALOG_V2_NATIVE_GRANT_FILE] as string,
  );
  const connection = validateNativeDatabaseUrl(
    options.environment[CATALOG_V2_NATIVE_DATABASE_URL] as string,
  );
  const grantInfo = await lstat(grantPath);
  const grantRealPath = await realpath(grantPath);
  const workRealPath = await realpath(
    resolve(options.webRoot, "scripts/recovery/.work"),
  );
  if (
    grantInfo.isSymbolicLink() ||
    !grantInfo.isFile() ||
    (grantInfo.mode & 0o777) !== 0o600 ||
    !isInside(workRealPath, grantRealPath)
  )
    throw new Error(
      "Native fixture grant must be a private regular file with mode 0600",
    );
  const grant = validateNativeGrant(
    JSON.parse(await readFile(grantPath, "utf8")),
    options.expectedFixtureCommit,
    options.now,
  );
  if (basename(grantPath) !== `catalog-v2-native-grant-${grant.runId}.json`)
    throw new Error(
      "Native grant path run ID does not match its signed contents",
    );
  if (grant.outputParent !== `.work/catalog-v2-native-${grant.runId}`)
    throw new Error("Native output path is not bound to its run ID");
  const outputDirectory = resolve(
    options.webRoot,
    "scripts/recovery",
    grant.outputParent,
  );
  if (
    !isInside(
      resolve(options.webRoot, "scripts/recovery/.work"),
      outputDirectory,
    )
  )
    throw new Error("Native receipt directory escapes recovery .work");
  try {
    await stat(outputDirectory);
    throw new Error(
      "Native receipt directory already exists; run IDs cannot be reused",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await assertReviewedCheckout(options.webRoot, grant.fixtureSourceCommit);
  await assertCanonicalInputs(options.webRoot, grant.canonicalMigrations);
  await assertPinnedRuntime(options.webRoot);
  return { grant, connection, outputDirectory };
}

export async function assertReviewedCheckout(
  webRoot: string,
  expectedCommit: string,
): Promise<void> {
  const root = resolve(webRoot, "../..");
  const [{ stdout: head }, { stdout: status }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root }),
    execFileAsync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: root,
    }),
  ]);
  if (head.trim() !== expectedCommit || status.trim() !== "")
    throw new Error(
      "Native fixture source checkout must be the exact reviewed clean commit",
    );
}

export async function assertCanonicalInputs(
  webRoot: string,
  grantedHashes: Record<string, string>,
): Promise<void> {
  assertCanonicalHashes(grantedHashes);
  for (const [file, expected] of CANONICAL_MIGRATIONS) {
    const bytes = await readFile(resolve(webRoot, "drizzle", file));
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected || actual !== grantedHashes[file])
      throw new Error(`Native fixture canonical input mismatch at ${file}`);
  }
}

export async function assertPinnedRuntime(webRoot: string): Promise<void> {
  if (process.version !== "v24.22.1")
    throw new Error(
      `Native fixture requires Node 24.22.1; found ${process.version}`,
    );
  if (!process.env.npm_config_user_agent?.startsWith("pnpm/12.14.0 "))
    throw new Error("Native fixture must run under pnpm 12.14.0");
  const require = createRequire(resolve(webRoot, "package.json"));
  const driverEntryPath = require.resolve("postgres");
  const driverVersion = await postgresPackageVersionFromEntry(driverEntryPath);
  assertPinnedPostgresVersion(driverVersion);
}

export function assertPinnedPostgresVersion(
  driverVersion: string | undefined,
): void {
  if (driverVersion !== "3.4.9")
    throw new Error(
      `Native fixture requires postgres 3.4.9; found ${driverVersion ?? "unknown"}`,
    );
}

export async function postgresPackageVersionFromEntry(
  driverEntryPath: string,
): Promise<string | undefined> {
  let directory = dirname(await realpath(driverEntryPath));
  while (true) {
    try {
      const manifest = JSON.parse(
        await readFile(resolve(directory, "package.json"), "utf8"),
      ) as { name?: string; version?: string };
      if (manifest.name === "postgres") return manifest.version;
      if (manifest.name !== undefined) return undefined;
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export function assertGrantStillActive(
  grant: CatalogV2NativeGrant,
  now = Date.now(),
): void {
  if (now < Date.parse(grant.issuedAt) || now >= Date.parse(grant.expiresAt))
    throw new Error("Native fixture grant expired or is not yet active");
}

export function assertWithinBudget(
  startedAt: number,
  budgetMs: number,
  now = Date.now(),
): void {
  if (now - startedAt >= budgetMs)
    throw new Error("Native fixture phase exceeded its enforced deadline");
}

export function safeReceiptParent(outputDirectory: string): string {
  return dirname(outputDirectory);
}
