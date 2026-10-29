import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import { lstat, mkdir, open, readFile, realpath } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import net from "node:net";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import type { AppDb } from "../../src/lib/db";
import {
  assertExactTargetIdentity,
  assertFixtureDatabaseUrl,
  assertNativeContextLive,
  assertNativeScope,
  assertVerifiedNativeContext,
  type FixtureGrant,
  fixtureDatabaseUrl,
  type NativeFacts,
  type VerifiedNativeContext,
  verifyPrivateArtifactFile,
} from "./mvp-pilot-test-authority";
import { CATALOG_QUERIES } from "./mvp-pilot-test-catalog";

const DRIVER_VERSION = "3.4.9";
const DRIVER_PINS = Object.freeze({
  index: "4e21f5733e70d79cffc10d10d4ef01031de4a9ac862210e43f8870029fd103ed",
  query: "67c45a5151032aa46b587abc15381fe4efd97c696e5c1b53082b8161309c4ee2",
  connection:
    "ee3a218d9aa6a6f2887c1a19da50009335fe84c11a5431d5cab72d6bc528632f",
  drizzleSession:
    "d118fa954432ca3c4554cca14f26a1049ef04939a7cc7a0b96eaee0738bf6980",
});
const WORK_MS = 300_000;
const CLEANUP_MS = 20_000;
const CAPTURE_MS = 30_000;
const MAX_POOL = 5;
const MAX_SQL_SESSIONS = 6;
const HOST = "127.0.0.1";
const PORT = 55432;
const GUARD_SOURCE_PATH =
  "apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts";
const CATALOG_SOURCE_PATH =
  "apps/web/scripts/recovery/mvp-pilot-test-catalog.ts";
const OUTPUT_ROOT = ".work/mvp-pilot-test";
const IDENTITY_SQL = `SELECT pg_backend_pid()::integer AS pid,
  to_char(backend_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS backend_start,
  datid::text AS datid, datname, usename, application_name,
  current_user AS current_role, session_user, current_database() AS database_name,
  (SELECT pg_get_userbyid(d.datdba) FROM pg_database d WHERE d.datname = current_database()) AS database_owner,
  (SELECT d.oid::text FROM pg_database d WHERE d.datname = current_database()) AS database_oid,
  inet_server_addr()::cidr::text AS server_address, inet_server_port() AS server_port,
  current_setting('server_version_num')::integer AS server_version_num,
  current_setting('server_version') AS server_version,
  to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS postmaster_start,
  (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier
  FROM pg_stat_activity WHERE pid = pg_backend_pid()`;
const OBSERVER_SESSIONS_SQL = `SELECT pid, backend_start, datid::text AS datid, datname,
  usename, application_name, state, xact_start
  FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
  ORDER BY pid`;

type Phase = "target" | "semantic" | "application" | "cleanup" | "closed";
type Outcome = "pending" | "resolved" | "rejected";
type OwnedQuery = {
  query: DriverQuery;
  originalHandler: (query: DriverQuery) => unknown;
  originalCanceller: ((query: DriverQuery) => unknown) | null;
  cancelAck?: Promise<unknown>;
  settlement: Promise<Outcome>;
  operationId?: string;
  probeId?: string;
  commandId?: string;
  sourcePath?: string;
  kind: "ordinary" | "contention" | "observer" | "probe" | "internal";
  createdAt: number;
  dispatchedAt?: number;
  settledAt?: number;
  phase: Phase;
  transaction?: object;
  cancelRequested: boolean;
  outcome?: Exclude<Outcome, "pending">;
  dispatchStarted?: boolean;
  settlementObserved?: boolean;
  reserveTask?: Promise<void>;
  reservedSql?: SqlClient;
  reservedHandler?: (query: DriverQuery) => unknown;
  backendWitness?: Record<string, unknown>;
  reservationRelease?: () => void;
};
type DriverQuery = Promise<unknown> & {
  handler: (query: DriverQuery) => unknown;
  canceller: ((query: DriverQuery) => unknown) | null;
  strings: unknown;
  args: unknown[];
  options: Record<string, unknown>;
  state: { pid?: number; secret?: number } | null;
  cancelled: unknown;
  active: boolean;
  executed: boolean;
  reject(error: unknown): void;
  cancel(): unknown;
  results?: unknown[];
  [key: string]: unknown;
};
type SqlClient = ((
  strings: TemplateStringsArray,
  ...values: unknown[]
) => DriverQuery) & {
  unsafe(
    text: string,
    values?: readonly unknown[],
    options?: object,
  ): DriverQuery;
  reserve(): Promise<SqlClient>;
  begin: (...args: unknown[]) => Promise<unknown>;
  end(options?: { timeout?: number | null }): Promise<void>;
  options: Record<string, unknown>;
  savepoint?: (...args: unknown[]) => Promise<unknown>;
  release?: () => void;
};
type Permit = {
  owner: symbol;
  purpose: string;
  kind: "client" | "cancel" | "observer";
};
type QueryOrigin = {
  client: SqlClient;
  role: "default" | "observer" | "reserved" | "transaction";
  transaction?: object;
};
type OperationToken = {
  kind: OwnedQuery["kind"];
  operationId?: string;
  probeId?: string;
  sourcePath?: string;
  transaction?: object;
  transactionRecord?: TransactionLedgerRecord;
};
type TransactionLedgerRecord = {
  operationId?: string;
  probeId?: string;
  startedAt: number;
  backendPid?: number;
  backendWitness?: Record<string, unknown>;
  outcome: Outcome;
  promise: Promise<unknown>;
};
export type NativeGuardReceipt = {
  status: "CLOSED_AWAITING_REVIEW" | "CLOSED_HOLD";
  purpose: string;
  runId: string;
  firstHold?: { stage: string; message: string; at: number };
  startedAt: number;
  cleanupDeadline?: number;
  queries: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  close: {
    defaultDb: Outcome;
    observer: Outcome;
    environmentRestored: boolean;
    networkRestored: boolean;
  };
  transports: {
    opened: { client: number; cancel: number; observer: number };
    live: { client: number; cancel: number; observer: number };
  };
  artifacts?: {
    receipt?: { path: string; bytes: number; sha256: string };
    index?: { path: string; bytes: number; sha256: string };
    catalogAfter?: { path: string; bytes: number; sha256: string };
    completeDataImagesAfter?: { path: string; bytes: number; sha256: string };
  };
  mutationDisposition: "preserve-predecessor-rows; root-review-afterimage";
  baselineDataChanged: boolean;
  catalogAfterRef?: Record<string, unknown>;
};

const ownership = new WeakMap<object, OwnedQuery>();
const queryOrigins = new WeakMap<object, QueryOrigin>();
const permitStorage = new AsyncLocalStorage<Permit>();
const operationStorage = new AsyncLocalStorage<OperationToken>();
let installedProcessGuard: NativeGuard | undefined;
let queryClassPromise:
  | Promise<{ Query: new (...args: unknown[]) => DriverQuery }>
  | undefined;

function monotonicNow(): number {
  return performance.now();
}

function digest(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

function byteRef(
  path: string,
  bytes: Buffer,
): { path: string; bytes: number; sha256: string } {
  return { path, bytes: bytes.byteLength, sha256: digest(bytes) };
}

function microsecondUtcNow(): string {
  return new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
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

function quoteIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]*$/.test(value))
    throw new NativeGuardError("catalog identifier is invalid");
  return `"${value}"`;
}

function queryText(query: DriverQuery): string | undefined {
  const strings = query.strings;
  if (
    !Array.isArray(strings) ||
    strings.length !== 1 ||
    typeof strings[0] !== "string"
  )
    return undefined;
  return strings[0];
}

function driverControlId(
  text: string,
  transaction: boolean,
): string | undefined {
  if (text === IDENTITY_SQL)
    return transaction
      ? "transaction-backend-identity"
      : "reserved-backend-identity";
  const command = text.trim().replace(/\s+/g, " ").toLowerCase();
  if (/^begin(?:\s+.*)?$/.test(command)) return "transaction-begin";
  if (command === "commit") return "transaction-commit";
  if (command === "rollback") return "transaction-rollback";
  return undefined;
}

function assertObject(
  value: unknown,
  name: string,
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new NativeGuardError(`${name} is not an object`);
}

function requiredToken(value: string | undefined, label: string): string {
  if (!value)
    throw new NativeGuardError(`native query owner is missing ${label}`);
  return value;
}

export class NativeGuardError extends Error {
  readonly hold = true;
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "NativeGuardError";
  }
}

/** Pure finite ledger primitive, exported for portable no-I/O control cases. */
export class NativeOperationLedger {
  readonly records = new Map<DriverQuery, OwnedQuery>();
  private closed = false;

  register(
    query: DriverQuery,
    originalHandler: (query: DriverQuery) => unknown,
    originalCanceller: ((query: DriverQuery) => unknown) | null,
    fields: Pick<
      OwnedQuery,
      | "kind"
      | "phase"
      | "operationId"
      | "probeId"
      | "sourcePath"
      | "transaction"
    >,
    now = monotonicNow(),
  ): OwnedQuery {
    if (this.closed)
      throw new NativeGuardError("query registration after ledger close");
    const existing = this.records.get(query);
    if (existing) return existing;
    let settle!: (outcome: Outcome) => void;
    const settlement = new Promise<Outcome>((resolve) => (settle = resolve));
    const record: OwnedQuery = {
      query,
      originalHandler,
      originalCanceller,
      settlement,
      createdAt: now,
      phase: fields.phase,
      kind: fields.kind,
      operationId: fields.operationId,
      probeId: fields.probeId,
      sourcePath: fields.sourcePath,
      transaction: fields.transaction,
      cancelRequested: false,
    };
    Object.defineProperty(record, "settle", {
      value: settle,
      enumerable: false,
    });
    this.records.set(query, record);
    ownership.set(query, record);
    return record;
  }

  settle(
    query: DriverQuery,
    outcome: Exclude<Outcome, "pending">,
    at = monotonicNow(),
  ): void {
    const record = this.records.get(query);
    if (!record || record.settledAt !== undefined) return;
    record.settledAt = at;
    record.outcome = outcome;
    (record as OwnedQuery & { settle: (outcome: Outcome) => void }).settle(
      outcome,
    );
  }

  snapshot(): Array<Record<string, unknown>> {
    return [...this.records.values()].map((record) => ({
      kind: record.kind,
      phase: record.phase,
      operationId: record.operationId,
      probeId: record.probeId,
      commandId: record.commandId,
      sourcePath: record.sourcePath,
      sqlSha256: (() => {
        const text = queryText(record.query);
        return text ? digest(text) : "unclassified";
      })(),
      createdAt: record.createdAt,
      dispatchedAt: record.dispatchedAt,
      settledAt: record.settledAt,
      outcome: record.outcome ?? "pending",
      backendPid: record.query.state?.pid ?? null,
      backendWitness: record.backendWitness,
      cancelRequested: record.cancelRequested,
      cancelAcknowledged: record.cancelAck !== undefined,
    }));
  }

  close(): void {
    this.closed = true;
  }
}

/** Pure clock primitive for portable no-I/O control cases. */
export class NativeDeadline {
  readonly deadline: number;
  constructor(start: number, durationMs: number, wallRemainingMs: number) {
    if (
      ![start, durationMs, wallRemainingMs].every(Number.isFinite) ||
      durationMs <= 0 ||
      wallRemainingMs <= 0
    )
      throw new NativeGuardError("invalid native work deadline");
    this.deadline = start + Math.min(durationMs, wallRemainingMs);
  }
  assert(now: number): void {
    if (!Number.isFinite(now) || now >= this.deadline)
      throw new NativeGuardError("native work deadline expired");
  }
  remaining(now: number): number {
    this.assert(now);
    return Math.max(1, this.deadline - now);
  }
}

/** Exact socket endpoint predicate, tested without opening a socket. */
export function isApprovedNativeEndpoint(
  host: unknown,
  port: unknown,
): boolean {
  return host === HOST && (port === PORT || port === String(PORT));
}

function factsRecord(facts: NativeFacts): Record<string, unknown> {
  assertObject(facts, "authority facts");
  return facts;
}

function targetFacts(facts: NativeFacts): Record<string, unknown> {
  const grant = factsRecord(facts).grant;
  assertObject(grant, "validated fixture grant");
  const value = grant.target;
  assertObject(value, "target facts");
  return value;
}

function databaseUrlFromFacts(facts: NativeFacts): string {
  const grant = factsRecord(facts).grant;
  assertObject(grant, "validated fixture grant");
  const value = fixtureDatabaseUrl(
    grant as unknown as FixtureGrant,
    process.env.PGPASSWORD,
  );
  assertFixtureDatabaseUrl(
    value,
    grant as unknown as FixtureGrant,
    process.env.PGPASSWORD,
  );
  return value;
}

function runIdFromFacts(facts: NativeFacts): string {
  const value = factsRecord(facts).runId;
  if (
    typeof value !== "string" ||
    !/^pilot-[a-z0-9][a-z0-9-]{0,47}$/.test(value)
  )
    throw new NativeGuardError("authority run ID is invalid");
  return value;
}

async function readAcceptedJson(
  facts: NativeFacts,
  capture: Record<string, unknown>,
  field: string,
): Promise<Record<string, unknown>> {
  const rawRef = capture[field];
  assertObject(rawRef, `accepted capture ${field} binding`);
  const ref = field === "catalog" ? rawRef.finalIndependentCapture : rawRef;
  assertObject(ref, `accepted capture ${field} ref`);
  if (
    typeof ref.path !== "string" ||
    !Number.isSafeInteger(ref.bytes) ||
    typeof ref.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(ref.sha256)
  )
    throw new NativeGuardError(`accepted capture ${field} ref is malformed`);
  const root = String(factsRecord(facts).canonicalRoot);
  const path = String(ref.path).replace("<root>", root);
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(root, absolute);
  const runId = String(capture.runId);
  const prefix = `.work/mvp-pilot-test/${runId}${sep}`;
  if (!rel.startsWith(prefix) || rel.split(sep).includes(".."))
    throw new NativeGuardError(
      `accepted capture ${field} is outside its immutable run directory`,
    );
  const bytes = await readFile(absolute);
  if (bytes.byteLength !== ref.bytes || digest(bytes) !== ref.sha256)
    throw new NativeGuardError(
      `accepted capture ${field} bytes differ from the Root pin`,
    );
  const verified = await verifyPrivateArtifactFile(root, absolute, bytes);
  if (verified !== absolute)
    throw new NativeGuardError(`accepted capture ${field} realpath changed`);
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new NativeGuardError(`accepted capture ${field} is invalid JSON`);
  }
  assertObject(value, `accepted capture ${field}`);
  return value;
}

async function loadPinnedQueryClass(): Promise<{
  Query: new (...args: unknown[]) => DriverQuery;
}> {
  if (!queryClassPromise) {
    queryClassPromise = (async () => {
      const require = createRequire(import.meta.url);
      const indexPath = require.resolve("postgres");
      const queryUrl = new URL("./query.js", pathToFileURL(indexPath));
      const base = dirname(indexPath);
      const drizzleIndex = require.resolve("drizzle-orm");
      const pins = [
        [indexPath, DRIVER_PINS.index],
        [resolve(base, "query.js"), DRIVER_PINS.query],
        [resolve(base, "connection.js"), DRIVER_PINS.connection],
        [
          resolve(dirname(drizzleIndex), "postgres-js/session.js"),
          DRIVER_PINS.drizzleSession,
        ],
      ] as const;
      for (const [path, expected] of pins) {
        if (digest(await readFile(path)) !== expected)
          throw new NativeGuardError(`pinned driver source changed: ${path}`);
      }
      const manifest = JSON.parse(
        await readFile(resolve(base, "../package.json"), "utf8"),
      ) as { version?: string };
      if (manifest.version !== DRIVER_VERSION)
        throw new NativeGuardError(
          "installed postgres version differs from pinned 3.4.9",
        );
      const module = (await import(queryUrl.href)) as {
        Query: new (...args: unknown[]) => DriverQuery;
      };
      if (typeof module.Query !== "function")
        throw new NativeGuardError(
          "pinned postgres Query class is unavailable",
        );
      return module;
    })();
  }
  return queryClassPromise;
}

type DescriptorSnapshot = {
  target: object;
  key: PropertyKey;
  descriptor: PropertyDescriptor;
};

function exactDescriptor(target: object, key: PropertyKey): PropertyDescriptor {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || typeof descriptor.value !== "function")
    throw new NativeGuardError(
      `unsupported native hook descriptor: ${String(key)}`,
    );
  return descriptor;
}

function socketEndpoint(args: unknown[]): { host?: unknown; port?: unknown } {
  const first = args[0];
  const scalar = (value: unknown) =>
    Array.isArray(value) && value.length === 1 ? value[0] : value;
  if (typeof first === "object" && first !== null) {
    const options = first as Record<string, unknown>;
    return {
      host: scalar(options.host ?? options.hostname),
      port: scalar(options.port),
    };
  }
  if (typeof first === "number")
    return { port: scalar(first), host: scalar(args[1]) };
  return { port: scalar(args[1]), host: scalar(first) };
}

function guardProcessNetwork(guard: NativeGuardImpl): DescriptorSnapshot[] {
  if (installedProcessGuard && installedProcessGuard !== guard)
    throw new NativeGuardError(
      "another native network guard is already installed",
    );
  if (installedProcessGuard === guard) return [];
  const snapshots: DescriptorSnapshot[] = [];
  const replace = (
    target: object,
    key: PropertyKey,
    wrapper: (
      original: (...args: unknown[]) => unknown,
    ) => (...args: unknown[]) => unknown,
  ) => {
    const descriptor = exactDescriptor(target, key);
    snapshots.push({ target, key, descriptor });
    Object.defineProperty(target, key, {
      ...descriptor,
      value: wrapper(descriptor.value as (...args: unknown[]) => unknown),
    });
  };
  replace(
    net.Socket.prototype,
    "connect",
    (original) =>
      function (this: net.Socket, ...args: unknown[]) {
        const permit = permitStorage.getStore();
        const endpoint = socketEndpoint(args);
        if (
          !permit ||
          permit.owner !== guard.owner ||
          !isApprovedNativeEndpoint(endpoint.host, endpoint.port)
        ) {
          guard.hold(
            "network",
            "unowned or nonliteral TCP socket connection denied",
          );
          throw new NativeGuardError(
            "network connection is outside the exact native endpoint",
          );
        }
        guard.noteSocket(permit.kind, this);
        return Reflect.apply(original, this, args);
      },
  );
  replace(
    net,
    "connect",
    (original) =>
      function (this: unknown, ...args: unknown[]) {
        return Reflect.apply(original, this, args);
      },
  );
  replace(
    net,
    "createConnection",
    (original) =>
      function (this: unknown, ...args: unknown[]) {
        return Reflect.apply(original, this, args);
      },
  );
  const dnsTargets: Array<[object, PropertyKey]> = [];
  for (const key of Object.keys(dns))
    if (
      /^(?:lookup|resolve)/.test(key) &&
      typeof (dns as Record<string, unknown>)[key] === "function"
    )
      dnsTargets.push([dns, key]);
  for (const key of Object.keys(dnsPromises))
    if (
      /^(?:lookup|resolve)/.test(key) &&
      typeof (dnsPromises as Record<string, unknown>)[key] === "function"
    )
      dnsTargets.push([dnsPromises, key]);
  const dnsResolver = dns.Resolver as unknown as { prototype: object };
  for (const key of Object.getOwnPropertyNames(dnsResolver.prototype))
    if (/^(?:lookup|resolve)/.test(String(key)))
      dnsTargets.push([dnsResolver.prototype, key]);
  const dnsPromiseResolver = dnsPromises.Resolver as unknown as {
    prototype: object;
  };
  for (const key of Object.getOwnPropertyNames(dnsPromiseResolver.prototype))
    if (/^(?:lookup|resolve)/.test(String(key)))
      dnsTargets.push([dnsPromiseResolver.prototype, key]);
  for (const [target, key] of [
    ...dnsTargets,
    [tls, "connect"],
    [http, "request"],
    [http, "get"],
    [https, "request"],
    [https, "get"],
  ] as Array<[object, PropertyKey]>) {
    replace(target, key, () => () => {
      guard.hold("network", `forbidden network API used: ${String(key)}`);
      throw new NativeGuardError(`forbidden network API: ${String(key)}`);
    });
  }
  const originalFetch = globalThis.fetch;
  if (typeof originalFetch !== "function")
    throw new NativeGuardError("global fetch descriptor is unavailable");
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  if (!fetchDescriptor)
    throw new NativeGuardError("global fetch descriptor is unavailable");
  snapshots.push({
    target: globalThis,
    key: "fetch",
    descriptor: fetchDescriptor,
  });
  Object.defineProperty(globalThis, "fetch", {
    ...fetchDescriptor,
    value: () => {
      guard.hold("network", "global fetch is forbidden during native guard");
      return Promise.reject(new NativeGuardError("global fetch is forbidden"));
    },
  });
  installedProcessGuard = guard;
  return snapshots;
}

function restoreDescriptors(snapshots: DescriptorSnapshot[]): void {
  for (const { target, key, descriptor } of snapshots.reverse())
    Object.defineProperty(target, key, descriptor);
}

export type NativeGuard = {
  bindDefaultAppDb(db: AppDb, closeDb: () => Promise<void>): AppDb;
  verifyTargetAndPredecessor(): Promise<void>;
  runProbeCase<T>(probeId: string, task: () => Promise<T>): Promise<T>;
  completeSemanticPhase(): Promise<void>;
  runApplicationCase<T>(
    operationId: string,
    sourcePath: string,
    kind: "ordinary" | "contention",
    task: () => Promise<T>,
  ): Promise<T>;
  observer<T>(
    commandId: string,
    values: readonly unknown[],
  ): Promise<readonly T[]>;
  closeAndReport(): Promise<NativeGuardReceipt>;
};

class NativeGuardImpl implements NativeGuard {
  readonly owner = Symbol("native-guard-owner");
  readonly ledger = new NativeOperationLedger();
  readonly facts: NativeFacts;
  readonly purpose: string;
  readonly runId: string;
  readonly startedAt = monotonicNow();
  readonly workDeadline: NativeDeadline;
  phase: Phase = "target";
  holdCause?: NativeGuardReceipt["firstHold"];
  db?: AppDb;
  client?: SqlClient;
  closeDefault?: () => Promise<void>;
  observerClient?: SqlClient;
  observerEnd?: () => Promise<void>;
  ownedSessions: Array<Record<string, unknown>> = [];
  transactions: TransactionLedgerRecord[] = [];
  private queryClass?: { Query: new (...args: unknown[]) => DriverQuery };
  private networkDescriptors: DescriptorSnapshot[] = [];
  private clientDescriptors: DescriptorSnapshot[] = [];
  private queryDescriptor?: PropertyDescriptor;
  private handlerDescriptor?: PropertyDescriptor;
  private originalQueryHandle?: (...args: unknown[]) => unknown;
  private originalHandlers = new WeakMap<
    object,
    (query: DriverQuery) => unknown
  >();
  private originalReserve?: () => Promise<SqlClient>;
  private patchedUnsafe = new WeakSet<object>();
  private cleanupPromise?: Promise<NativeGuardReceipt>;
  private socketCounts = { client: 0, cancel: 0, observer: 0 };
  private socketOpened = { client: 0, cancel: 0, observer: 0 };
  private liveSockets = {
    client: new Set<net.Socket>(),
    cancel: new Set<net.Socket>(),
    observer: new Set<net.Socket>(),
  };
  private readonly allowedDataTables = new Map<string, string>();
  private outputDirectory?: string;
  private terminalDataImage?: Record<string, unknown>;
  private terminalCatalogRef?: Record<string, unknown>;
  private terminalCatalogObservation?: Record<string, unknown[]>;
  private terminalDataChanged = false;
  private environmentInstalled = false;
  private cancelInFlight = 0;
  private terminalCaptureStarted = false;
  private completedProbes = new Set<string>();
  private readonly grantCleanupUntil: number;
  private get context(): VerifiedNativeContext {
    if (!this.ctxHandle)
      throw new NativeGuardError("opaque native context is unavailable");
    return this.ctxHandle;
  }

  constructor(ctx: VerifiedNativeContext, facts: NativeFacts) {
    this.ctxHandle = ctx;
    this.facts = facts;
    const raw = factsRecord(facts);
    this.purpose = String(raw.purpose);
    this.runId = runIdFromFacts(facts);
    const grant = raw.grant;
    assertObject(grant, "validated grant facts");
    const workUntil = Date.parse(String(grant.expiresAt));
    const cleanupUntil = Date.parse(String(grant.cleanupExpiresAt));
    if (
      !Number.isFinite(workUntil) ||
      !Number.isFinite(cleanupUntil) ||
      cleanupUntil <= Date.now()
    )
      throw new NativeGuardError("authority work/cleanup expiry is invalid");
    this.grantCleanupUntil = cleanupUntil;
    this.workDeadline = new NativeDeadline(
      this.startedAt,
      WORK_MS,
      workUntil - Date.now(),
    );
  }

  async install(): Promise<void> {
    await this.initializeOutputDirectory();
    this.networkDescriptors = guardProcessNetwork(this);
    try {
      const module = await loadPinnedQueryClass();
      this.queryClass = module;
      const proto = module.Query.prototype as object;
      this.queryDescriptor = exactDescriptor(proto, "handle");
      this.handlerDescriptor = Object.getOwnPropertyDescriptor(
        proto,
        "handler",
      );
      if (this.handlerDescriptor)
        throw new NativeGuardError(
          "pinned Query prototype unexpectedly owns handler",
        );
      this.originalQueryHandle = this.queryDescriptor.value as (
        ...args: unknown[]
      ) => unknown;
      const guard = this;
      const original = this.originalQueryHandle;
      Object.defineProperty(proto, "handler", {
        configurable: true,
        enumerable: true,
        get: function (this: DriverQuery) {
          return Object.hasOwn(this, "_nativeGuardHandler")
            ? this._nativeGuardHandler
            : undefined;
        },
        set: function (
          this: DriverQuery,
          handler: (query: DriverQuery) => unknown,
        ) {
          if (typeof handler !== "function")
            throw new NativeGuardError(
              "Query constructor assigned a non-function handler",
            );
          guard.originalHandlers.set(this, handler);
          Object.defineProperty(this, "_nativeGuardHandler", {
            configurable: false,
            enumerable: false,
            writable: false,
            value: (sameQuery: DriverQuery) => {
              if (sameQuery !== this)
                throw new NativeGuardError("Query handler receiver mismatch");
              if (!this.executed) {
                guard.hold(
                  "direct-handler",
                  "Query handler was invoked outside original Query.handle",
                );
                throw new NativeGuardError(
                  "direct Query handler invocation is forbidden",
                );
              }
              guard.trackQuery(this);
              const record = guard.ledger.records.get(this);
              if (!record)
                throw new NativeGuardError(
                  "unowned Query reached handler gate",
                );
              if (record.dispatchStarted) {
                guard.hold(
                  "duplicate-handler",
                  "original Query handler was invoked more than once",
                );
                this.reject(
                  new NativeGuardError(
                    "duplicate Query handler invocation is forbidden",
                  ),
                );
                return;
              }
              const originalHandler = guard.originalHandlers.get(this);
              if (!originalHandler)
                throw new NativeGuardError(
                  "original Query handler is unregistered",
                );
              return guard.dispatchQuery(record, this, originalHandler);
            },
          });
          Object.defineProperty(this, "handler", {
            configurable: false,
            enumerable: true,
            get: () => this._nativeGuardHandler,
          });
        },
      });
      Object.defineProperty(proto, "handle", {
        ...this.queryDescriptor,
        value: function (this: DriverQuery, ...args: unknown[]) {
          try {
            guard.trackQuery(this);
          } catch (error) {
            guard.hold("query-registration", "query registration failed");
            this.reject(error);
            return Promise.resolve();
          }
          const record = guard.ledger.records.get(this);
          if (!record) {
            const error = new NativeGuardError(
              "unowned postgres Query reached handle",
            );
            guard.hold("unowned-query", error.message);
            this.reject(error);
            return Promise.resolve();
          }
          if (this.executed) return Reflect.apply(original, this, args);
          const result = Reflect.apply(original, this, args);
          if (record.settlementObserved) return result;
          record.settlementObserved = true;
          const settled = Promise.resolve(this).then(
            () => guard.ledger.settle(this, "resolved"),
            () => guard.ledger.settle(this, "rejected"),
          );
          void settled;
          return result;
        },
      });
      if (
        process.env.DATABASE_URL !== undefined ||
        process.env.DATABASE_URL_UNPOOLED !== undefined
      )
        throw new NativeGuardError(
          "inherited database URLs are forbidden before native derivation",
        );
      process.env.DATABASE_URL = databaseUrlFromFacts(this.facts);
      this.environmentInstalled = true;
      const globalDb = globalThis as typeof globalThis & {
        __slowlanePostgres?: unknown;
        __slowlaneDb?: unknown;
      };
      if (globalDb.__slowlanePostgres || globalDb.__slowlaneDb)
        throw new NativeGuardError(
          "default AppDb or postgres client existed before native guard installation",
        );
    } catch (error) {
      this.hold("guard-install", "native guard installation failed");
      if (this.queryClass && this.queryDescriptor)
        Object.defineProperty(
          this.queryClass.Query.prototype,
          "handle",
          this.queryDescriptor,
        );
      if (this.environmentInstalled) {
        delete process.env.DATABASE_URL;
        this.environmentInstalled = false;
      }
      restoreDescriptors(this.networkDescriptors);
      if (this.queryClass && !this.handlerDescriptor)
        delete (
          this.queryClass.Query.prototype as object & { handler?: unknown }
        ).handler;
      this.networkDescriptors = [];
      installedProcessGuard = undefined;
      if (this.outputDirectory) {
        try {
          const failure = {
            version: 1,
            kind: "mvp-pilot-native-guard-install-failure",
            purpose: this.purpose,
            runId: this.runId,
            stage: "guard-install",
            outcome: "HOLD",
          };
          const failureBytes = Buffer.from(
            `${JSON.stringify(failure, null, 2)}\n`,
            "utf8",
          );
          await this.writeArtifact("install-failure.json", failureBytes);
          const index = {
            version: 1,
            runId: this.runId,
            purpose: this.purpose,
            files: [byteRef("install-failure.json", failureBytes)],
          };
          await this.writeArtifact(
            "artifact-index.json",
            Buffer.from(`${JSON.stringify(index, null, 2)}\n`, "utf8"),
          );
        } catch {
          // Preserve the original installation failure and any partial prefix.
        }
      }
      throw error;
    }
  }

  hold(stage: string, message: string): void {
    if (!this.holdCause)
      this.holdCause = {
        stage,
        message: "native guard latched fail-closed cleanup",
        at: monotonicNow(),
      };
    this.phase = "cleanup";
    void message;
  }

  noteSocket(kind: Permit["kind"], socket: net.Socket): void {
    if (!this.liveSockets[kind].has(socket)) {
      this.liveSockets[kind].add(socket);
      this.socketCounts[kind] += 1;
      this.socketOpened[kind] += 1;
      socket.once("close", () => {
        this.liveSockets[kind].delete(socket);
        this.socketCounts[kind] = Math.max(0, this.socketCounts[kind] - 1);
        if (kind === "cancel")
          this.cancelInFlight = Math.max(0, this.cancelInFlight - 1);
      });
    }
    const sqlSockets =
      this.liveSockets.client.size + this.liveSockets.observer.size;
    if (
      sqlSockets > MAX_SQL_SESSIONS ||
      (kind === "cancel" && this.liveSockets.cancel.size > 1)
    ) {
      this.hold("socket-cap", "native transport cap exceeded");
      throw new NativeGuardError("native transport cap exceeded");
    }
    if (kind === "cancel") this.cancelInFlight = this.liveSockets.cancel.size;
  }

  private async assertLive(mode: "work" | "cleanup"): Promise<void> {
    try {
      await assertNativeContextLive(this.context, mode, Date.now());
      if (mode === "work") this.workDeadline.assert(monotonicNow());
      else if (Date.now() >= this.grantCleanupUntil)
        throw new NativeGuardError("authority cleanup window expired");
      if (this.holdCause && mode === "work")
        throw new NativeGuardError("native guard is latched HOLD");
    } catch (error) {
      if (mode === "work")
        this.hold(
          "deadline-or-authority",
          error instanceof Error
            ? error.message
            : "native work authority expired",
        );
      throw error;
    }
  }
  private ctxHandle?: VerifiedNativeContext;

  private async initializeOutputDirectory(): Promise<void> {
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated grant facts");
    const artifactPolicy = grant.artifacts;
    assertObject(artifactPolicy, "validated artifact policy");
    if (
      artifactPolicy.formatVersion !== 1 ||
      artifactPolicy.parentMode !== "0700" ||
      artifactPolicy.fileMode !== "0600" ||
      artifactPolicy.createExclusive !== true ||
      artifactPolicy.noSymlinkComponents !== true ||
      artifactPolicy.existingRunAction !==
        "HOLD-without-writing-existing-directory"
    )
      throw new NativeGuardError(
        "Root artifact policy is not the pinned exclusive profile",
      );
    const root = String(factsRecord(this.facts).canonicalRoot);
    if (!isAbsolute(root) || (await realpath(root)) !== root)
      throw new NativeGuardError(
        "canonical source root is not a real absolute path",
      );
    const expectedRelative = `${OUTPUT_ROOT}/${this.runId}`;
    if (artifactPolicy.runDirectory !== `<root>/${expectedRelative}`)
      throw new NativeGuardError(
        "Root run directory differs from the fixed private path",
      );
    const parent = resolve(root, OUTPUT_ROOT);
    const parentRelative = relative(root, parent);
    if (parentRelative !== OUTPUT_ROOT)
      throw new NativeGuardError(
        "private artifact parent escaped the canonical root",
      );
    let current = root;
    for (const component of OUTPUT_ROOT.split(sep)) {
      current = resolve(current, component);
      try {
        const stat = await lstat(current);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          (await realpath(current)) !== current
        )
          throw new NativeGuardError(
            "private artifact parent has a symlink or non-directory component",
          );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await mkdir(current, { mode: 0o700 });
      }
    }
    const parentStat = await lstat(parent);
    if ((parentStat.mode & 0o777) !== 0o700)
      throw new NativeGuardError("private artifact parent mode is not 0700");
    const output = resolve(parent, this.runId);
    try {
      await mkdir(output, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new NativeGuardError(
          "Root run directory already exists; preserving it without writes",
        );
      throw error;
    }
    const outputStat = await lstat(output);
    if (
      !outputStat.isDirectory() ||
      outputStat.isSymbolicLink() ||
      (outputStat.mode & 0o777) !== 0o700 ||
      (await realpath(output)) !== output
    )
      throw new NativeGuardError(
        "exclusive run directory failed private-mode validation",
      );
    this.outputDirectory = output;
  }

  private async writeArtifact(name: string, bytes: Buffer): Promise<void> {
    const directory = this.outputDirectory;
    if (!directory || !/^[a-z0-9][a-z0-9.-]{0,63}\.json$/.test(name))
      throw new NativeGuardError(
        "artifact destination is unavailable or invalid",
      );
    const path = resolve(directory, name);
    if (dirname(path) !== directory)
      throw new NativeGuardError(
        "artifact path escaped its exclusive run directory",
      );
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const stat = await lstat(path);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o777) !== 0o600
    )
      throw new NativeGuardError(
        "artifact file failed private-mode validation",
      );
  }

  private markSqlClient(
    client: SqlClient,
    role: QueryOrigin["role"],
    transaction?: object,
    restoreOnClose = false,
  ): void {
    if (this.patchedUnsafe.has(client)) return;
    const descriptor = Object.getOwnPropertyDescriptor(client, "unsafe");
    if (!descriptor || typeof descriptor.value !== "function")
      throw new NativeGuardError("pinned Sql.unsafe descriptor is unavailable");
    if (restoreOnClose)
      this.clientDescriptors.push({
        target: client,
        key: "unsafe",
        descriptor,
      });
    const original = descriptor.value as (...args: unknown[]) => DriverQuery;
    Object.defineProperty(client, "unsafe", {
      ...descriptor,
      value: function (this: SqlClient, ...args: unknown[]) {
        const query = Reflect.apply(original, this, args);
        if (!query || typeof query !== "object")
          throw new NativeGuardError(
            "Sql.unsafe did not return the original Query object",
          );
        queryOrigins.set(query, { client, role, transaction });
        return query;
      },
    });
    this.patchedUnsafe.add(client);
  }

  private assertClientEndpoint(client: SqlClient): void {
    const options = client.options;
    const target = targetFacts(this.facts);
    const host = options.host;
    const port = options.port;
    if (
      !Array.isArray(host) ||
      host.length !== 1 ||
      host[0] !== HOST ||
      !Array.isArray(port) ||
      port.length !== 1 ||
      Number(port[0]) !== PORT ||
      options.path !== undefined ||
      options.database !== target.database ||
      options.user !== target.role ||
      options.ssl !== false ||
      options.socket !== undefined ||
      options.target_session_attrs !== null ||
      options.pass !== (process.env.PGPASSWORD ?? "")
    )
      throw new NativeGuardError(
        "postgres client endpoint or authentication differs from the exact Root tuple",
      );
  }

  bindDefaultAppDb(db: AppDb, closeDb: () => Promise<void>): AppDb {
    if (this.db || this.phase !== "target")
      throw new NativeGuardError("default AppDb may be bound exactly once");
    const candidate = db as unknown as { $client?: SqlClient };
    const client = candidate.$client;
    if (
      !client ||
      typeof client !== "function" ||
      typeof client.reserve !== "function" ||
      typeof client.begin !== "function"
    )
      throw new NativeGuardError(
        "actual default AppDb does not expose its pinned postgres client",
      );
    const options = client.options;
    this.assertClientEndpoint(client);
    const connectionOptions = options.connection as
      | Record<string, unknown>
      | undefined;
    if (
      options.max !== MAX_POOL ||
      options.prepare !== false ||
      options.connect_timeout !== 10 ||
      options.idle_timeout !== 20 ||
      connectionOptions?.statement_timeout !== 10_000 ||
      connectionOptions?.lock_timeout !== 5_000
    )
      throw new NativeGuardError(
        "actual default postgres pool options differ from pinned profile",
      );
    this.db = db;
    this.client = client;
    this.closeDefault = closeDb;
    this.originalReserve = client.reserve.bind(client);
    this.patchClient(client);
    this.markSqlClient(client, "default", undefined, true);
    return db;
  }

  private patchClient(client: SqlClient): void {
    const guard = this;
    const reserveDescriptor = Object.getOwnPropertyDescriptor(
      client,
      "reserve",
    );
    const beginDescriptor = Object.getOwnPropertyDescriptor(client, "begin");
    if (
      !reserveDescriptor ||
      typeof reserveDescriptor.value !== "function" ||
      !beginDescriptor ||
      typeof beginDescriptor.value !== "function"
    )
      throw new NativeGuardError(
        "pinned postgres client method descriptors changed",
      );
    this.clientDescriptors = [
      { target: client, key: "reserve", descriptor: reserveDescriptor },
      { target: client, key: "begin", descriptor: beginDescriptor },
    ];
    const originalReserve = reserveDescriptor.value as () => Promise<SqlClient>;
    Object.defineProperty(client, "reserve", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: () => {
        const permit = permitStorage.getStore();
        if (!permit || permit.owner !== guard.owner) {
          guard.hold(
            "unsupported-reserve",
            "application-visible postgres.reserve is forbidden",
          );
          throw new NativeGuardError(
            "application-visible postgres.reserve is forbidden",
          );
        }
        return Reflect.apply(originalReserve, client, []);
      },
    });
    const originalBegin = beginDescriptor.value as SqlClient["begin"];
    Object.defineProperty(client, "begin", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function (this: SqlClient, ...args: unknown[]) {
        const callbackIndex = args.length === 1 ? 0 : 1;
        const originalCallback = args[callbackIndex];
        if (typeof originalCallback !== "function") {
          guard.hold(
            "unsupported-begin",
            "transaction callback shape is unsupported",
          );
          throw new NativeGuardError(
            "transaction callback shape is unsupported",
          );
        }
        const forwarded = [...args];
        const applicationToken = operationStorage.getStore();
        if (
          !applicationToken ||
          !["ordinary", "contention", "probe"].includes(applicationToken.kind)
        )
          throw new NativeGuardError(
            "default transaction was started outside an application case",
          );
        const driverToken: OperationToken = {
          kind: "internal",
          operationId: applicationToken.operationId,
          probeId: applicationToken.probeId,
          sourcePath: applicationToken.sourcePath,
        };
        let transactionRecord: TransactionLedgerRecord | undefined;
        forwarded[callbackIndex] = async (txClient: SqlClient) => {
          await guard.assertLive("work");
          guard.markSqlClient(txClient, "transaction", txClient);
          driverToken.transaction = txClient;
          try {
            const identityQuery = txClient.unsafe(IDENTITY_SQL, [], {
              prepare: false,
              simple: false,
            });
            const identityRowsValue = await operationStorage.run(
              driverToken,
              () => identityQuery,
            );
            if (!Array.isArray(identityRowsValue))
              throw new NativeGuardError(
                "transaction identity query returned a non-array result",
              );
            const identityRows = identityRowsValue as unknown[];
            assertObject(identityRows[0], "transaction backend identity");
            guard.assertTargetRow(identityRows[0] as Record<string, unknown>);
            if (
              Number(identityQuery.state?.pid) !==
              Number((identityRows[0] as Record<string, unknown>).pid)
            )
              throw new NativeGuardError(
                "transaction identity query PID differs from Query state",
              );
            if (transactionRecord)
              transactionRecord.backendPid = Number(
                (identityRows[0] as Record<string, unknown>).pid,
              );
            if (transactionRecord)
              transactionRecord.backendWitness = guard.registerBackendWitness(
                identityRows[0] as Record<string, unknown>,
                identityQuery,
              );
            const token: OperationToken = {
              kind: applicationToken.kind,
              operationId: applicationToken.operationId,
              probeId: applicationToken.probeId,
              sourcePath: applicationToken.sourcePath,
              transaction: txClient,
              transactionRecord,
            };
            const result = await operationStorage.run(token, () =>
              Reflect.apply(originalCallback, undefined, [txClient]),
            );
            await guard.assertLive("work");
            return result;
          } catch (error) {
            guard.hold(
              "transaction",
              error instanceof Error
                ? error.message
                : "transaction callback failed",
            );
            throw error;
          }
        };
        const originalPromise = operationStorage.run(driverToken, () =>
          Reflect.apply(originalBegin, this, forwarded),
        ) as Promise<unknown>;
        transactionRecord = guard.trackTransactionPromise(
          applicationToken,
          originalPromise,
        );
        driverToken.transactionRecord = transactionRecord;
        return originalPromise;
      },
    });
  }

  private trackQuery(query: DriverQuery): void {
    if (this.ledger.records.has(query)) return;
    if (this.phase === "closed")
      throw new NativeGuardError("late query created after guard close");
    const handler = this.originalHandlers.get(query);
    if (typeof handler !== "function")
      throw new NativeGuardError("query has unknown original handler");
    const canceller = query.canceller;
    if (typeof canceller !== "function" && canceller !== null)
      throw new NativeGuardError("query has unsupported canceller");
    const token = operationStorage.getStore();
    if (!queryOrigins.has(query)) {
      this.hold(
        "unknown-query-client",
        "Query was created by an unregistered postgres Sql client",
      );
      query.reject(new NativeGuardError("Query client ownership is unknown"));
      return;
    }
    let classification: Pick<
      OwnedQuery,
      | "kind"
      | "phase"
      | "operationId"
      | "probeId"
      | "sourcePath"
      | "transaction"
    >;
    if (token) classification = { ...token, phase: this.phase };
    else if (this.phase === "target" && this.observerClient)
      classification = { kind: "observer", phase: this.phase };
    else {
      this.hold(
        "unscoped-query",
        "postgres Query created without a guard case token",
      );
      classification = { kind: "internal", phase: this.phase };
    }
    const record = this.ledger.register(
      query,
      handler,
      canceller,
      classification,
    );
    if (canceller) {
      query.canceller = (sameQuery: DriverQuery) => {
        if (sameQuery !== query)
          throw new NativeGuardError("query canceller receiver mismatch");
        if (record.cancelRequested) return record.cancelAck;
        record.cancelRequested = true;
        let ack: unknown;
        try {
          const permit: Permit = {
            owner: this.owner,
            purpose: this.purpose,
            kind: "cancel",
          };
          ack = permitStorage.run(permit, () =>
            Reflect.apply(canceller, query, [sameQuery]),
          );
        } catch (error) {
          record.cancelAck = Promise.reject(error);
          void record.cancelAck.catch(() => undefined);
          throw error;
        }
        if (ack && typeof (ack as Promise<unknown>).then === "function") {
          record.cancelAck = Promise.resolve(ack);
          void record.cancelAck.catch(() => undefined);
        }
        return ack;
      };
    }
  }

  private trackTransactionPromise(
    token: OperationToken,
    original: Promise<unknown>,
  ): TransactionLedgerRecord {
    const record: TransactionLedgerRecord = {
      operationId: token.operationId,
      probeId: token.probeId,
      startedAt: monotonicNow(),
      outcome: "pending",
      promise: original,
    };
    this.transactions.push(record);
    void original.then(
      () => {
        record.outcome = "resolved";
      },
      () => {
        record.outcome = "rejected";
      },
    );
    return record;
  }

  private async dispatchQuery(
    record: OwnedQuery,
    query: DriverQuery,
    originalHandler: (query: DriverQuery) => unknown,
  ): Promise<void> {
    if (record.dispatchStarted) {
      this.hold(
        "duplicate-dispatch",
        "Query dispatch was entered more than once",
      );
      query.reject?.(new NativeGuardError("duplicate Query dispatch"));
      return;
    }
    record.dispatchStarted = true;
    if (
      ownership.get(query) !== record ||
      query !== record.query ||
      query.handler === originalHandler
    ) {
      this.hold(
        "query-identity",
        "original Query object or handler identity changed",
      );
      query.reject?.(new NativeGuardError("original Query identity changed"));
      return;
    }
    try {
      await this.assertLive("work");
      if (query.cancelled) return;
      record.dispatchedAt = monotonicNow();
      const origin = queryOrigins.get(query);
      if (!origin) throw new NativeGuardError("Query client origin is missing");
      if (record.kind === "observer") {
        if (origin.role !== "observer" || origin.client !== this.observerClient)
          throw new NativeGuardError(
            "observer Query came from an unowned client",
          );
        const sqlText = queryText(query);
        if (!sqlText)
          throw new NativeGuardError(
            "observer query is not one exact SQL statement",
          );
        const catalogEntry = Object.entries(CATALOG_QUERIES).find(
          ([, text]) => text === sqlText,
        );
        const commandId =
          sqlText === IDENTITY_SQL
            ? "observer-target-identity"
            : sqlText === OBSERVER_SESSIONS_SQL
              ? "owned-session-snapshot"
              : catalogEntry?.[0];
        const sourcePath = catalogEntry
          ? CATALOG_SOURCE_PATH
          : GUARD_SOURCE_PATH;
        if (!commandId)
          throw new NativeGuardError(
            "observer SQL is outside the fixed command catalog",
          );
        assertNativeScope(
          this.context,
          "observer",
          commandId,
          sourcePath,
          sqlText,
        );
        const permit: Permit = {
          owner: this.owner,
          purpose: this.purpose,
          kind: "observer",
        };
        return await permitStorage.run(permit, async () => {
          await originalHandler(query);
        });
      }
      if (record.kind === "internal") {
        const sqlText = queryText(query);
        if (!sqlText)
          throw new NativeGuardError(
            "driver control query is not one exact SQL statement",
          );
        const commandId = driverControlId(sqlText, Boolean(record.transaction));
        if (!commandId)
          throw new NativeGuardError("unsupported driver control command");
        const expectedRole =
          commandId === "reserved-backend-identity"
            ? "reserved"
            : commandId === "transaction-backend-identity" ||
                commandId === "transaction-commit" ||
                commandId === "transaction-rollback"
              ? "transaction"
              : "default";
        if (
          origin.role !== expectedRole ||
          (expectedRole === "transaction" &&
            origin.transaction !== record.transaction)
        )
          throw new NativeGuardError(
            "transaction control Query came from an unowned client",
          );
        assertNativeScope(
          this.context,
          "observer",
          commandId,
          GUARD_SOURCE_PATH,
          sqlText,
        );
        record.commandId = commandId;
        const permit: Permit = {
          owner: this.owner,
          purpose: this.purpose,
          kind: "client",
        };
        return await permitStorage.run(permit, async () => {
          await originalHandler(query);
        });
      }
      if (record.transaction) {
        if (
          origin.role !== "transaction" ||
          origin.transaction !== record.transaction
        )
          throw new NativeGuardError(
            "transaction Query came from another Sql client",
          );
        const sqlText = queryText(query);
        if (!sqlText)
          throw new NativeGuardError(
            "transaction application query is not one exact SQL statement",
          );
        if (record.kind === "probe") {
          const probeId = requiredToken(record.probeId, "probe ID");
          const sourcePath = requiredToken(
            record.sourcePath,
            "probe source path",
          );
          assertNativeScope(
            this.context,
            "probe",
            probeId,
            sourcePath,
            sqlText,
          );
        } else {
          const operationId = requiredToken(record.operationId, "operation ID");
          const sourcePath = requiredToken(record.sourcePath, "source path");
          assertNativeScope(
            this.context,
            "application",
            operationId,
            sourcePath,
          );
        }
        const permit: Permit = {
          owner: this.owner,
          purpose: this.purpose,
          kind: "client",
        };
        return await permitStorage.run(permit, async () => {
          await originalHandler(query);
        });
      }
      if (record.kind === "probe") {
        throw new NativeGuardError(
          "semantic probe SQL must run inside the authentic default transaction",
        );
      }
      if (record.kind === "ordinary" || record.kind === "contention") {
        if (origin.role !== "default" || origin.client !== this.client)
          throw new NativeGuardError(
            "application Query came from an unowned Sql client",
          );
        const routing = this.routeOriginalOutsideTransaction(record);
        record.reserveTask = routing;
        await routing;
        return;
      }
      throw new NativeGuardError("unknown query class");
    } catch (error) {
      this.hold(
        "query-dispatch",
        error instanceof Error ? error.message : "query dispatch failed",
      );
      query.reject?.(error);
      return;
    }
  }

  private async routeOriginalOutsideTransaction(
    record: OwnedQuery,
  ): Promise<void> {
    const reserve = this.originalReserve;
    if (!this.client || !reserve)
      throw new NativeGuardError("default pool is not bound");
    const query = record.query;
    const sqlText = queryText(query);
    if (!sqlText)
      throw new NativeGuardError(
        "application Query must have one finite SQL text template",
      );
    assertNativeScope(
      this.context,
      "application",
      requiredToken(record.operationId, "operation ID"),
      requiredToken(record.sourcePath, "source path"),
    );
    if (query.cancelled) return;
    const workPermit: Permit = {
      owner: this.owner,
      purpose: this.purpose,
      kind: "client",
    };
    const reserved = await permitStorage.run(workPermit, () => reserve());
    record.reservedSql = reserved;
    try {
      this.markSqlClient(reserved, "reserved");
      await this.assertLive("work");
      if (query.cancelled) return;
      const identity = reserved.unsafe(IDENTITY_SQL, [], {
        prepare: false,
        simple: false,
      });
      const identityHandler = this.originalHandlers.get(identity);
      if (typeof identityHandler !== "function")
        throw new NativeGuardError(
          "reserved identity query has no original handler",
        );
      const identityResult = await operationStorage.run(
        {
          kind: "internal",
          operationId: record.operationId,
          sourcePath: record.sourcePath,
        },
        () => permitStorage.run(workPermit, () => identity),
      );
      const row = Array.isArray(identityResult) ? identityResult[0] : undefined;
      assertObject(row, "reserved backend identity");
      this.assertTargetRow(row);
      const pid = Number(row.pid);
      if (!Number.isSafeInteger(pid) || query.cancelled) return;
      record.backendWitness = this.registerBackendWitness(row, identity);
      record.reservedHandler = identityHandler;
      record.dispatchedAt = monotonicNow();
      await this.assertLive("work");
      if (query.cancelled) return;
      const result = await permitStorage.run(workPermit, () =>
        Reflect.apply(identityHandler, undefined, [query]),
      );
      const queryPid = query.state?.pid;
      if (queryPid !== undefined && queryPid !== pid)
        throw new NativeGuardError(
          "reserved handler dispatched on an unexpected backend",
        );
      void result;
    } finally {
      const settled = await Promise.race([
        record.settlement,
        new Promise<Outcome>((resolve) =>
          setTimeout(() => resolve("pending"), 0),
        ),
      ]);
      if (settled !== "pending") {
        reserved.release?.();
        record.reservationRelease = () => reserved.release?.();
      } else {
        const originalSettlement = record.settlement;
        void originalSettlement.then(() => reserved.release?.());
      }
    }
  }

  private assertTargetRow(row: Record<string, unknown>): void {
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated grant facts");
    assertExactTargetIdentity(row, grant as unknown as FixtureGrant);
    const target = (grant as unknown as FixtureGrant).target;
    if (
      String(row.datid) !== target.expectedOid ||
      row.datname !== target.database ||
      row.usename !== target.role
    )
      throw new NativeGuardError(
        "backend database OID, database name, or login role differs from the exact Root target",
      );
  }

  private registerBackendWitness(
    row: Record<string, unknown>,
    query: DriverQuery,
  ): Record<string, unknown> {
    const pid = Number(row.pid);
    if (!Number.isSafeInteger(pid) || query.state?.pid !== pid)
      throw new NativeGuardError(
        "Query state PID differs from its same-connection identity row",
      );
    const witness = {
      pid,
      backend_start: row.backend_start,
      datid: String(row.datid),
      datname: row.datname,
      usename: row.usename,
      application_name: row.application_name,
    };
    for (const key of [
      "backend_start",
      "datname",
      "usename",
      "application_name",
    ]) {
      const value = witness[key as keyof typeof witness];
      if (typeof value !== "string" || !value)
        throw new NativeGuardError(`backend witness is missing ${key}`);
    }
    const identity = stableJson(witness);
    if (!this.ownedSessions.some((entry) => stableJson(entry) === identity))
      this.ownedSessions.push(witness);
    return witness;
  }

  private async assertOwnedSessionInventory(): Promise<void> {
    const rows = await this.observer<Record<string, unknown>>(
      "owned-sessions",
      [],
    );
    if (rows.length > MAX_POOL)
      throw new NativeGuardError(
        "more than five authenticated application backends are open",
      );
    const known = new Set(
      this.ownedSessions.map((witness) => stableJson(witness)),
    );
    for (const row of rows) {
      const observed = {
        pid: Number(row.pid),
        backend_start: row.backend_start,
        datid: String(row.datid),
        datname: row.datname,
        usename: row.usename,
        application_name: row.application_name,
      };
      if (!known.has(stableJson(observed)))
        throw new NativeGuardError(
          "unknown or reused PostgreSQL backend is present",
        );
      if (row.state !== "idle" || row.xact_start !== null)
        throw new NativeGuardError(
          "application backend is not idle at the case boundary",
        );
    }
  }

  private async verifyAcceptedCurrentCapture(
    mode: "startup" | "terminal",
  ): Promise<{
    catalog: Record<string, unknown[]>;
    catalogRef: Record<string, unknown>;
    dataImage?: Record<string, unknown>;
    baselineDataChanged: boolean;
  }> {
    const facts = factsRecord(this.facts);
    const acceptance = facts.acceptedPredecessor;
    assertObject(acceptance, "Root acceptance bundle");
    const current = acceptance.currentCapture;
    assertObject(current, "Root acceptance current capture");
    const expectedCatalog = await readAcceptedJson(
      this.facts,
      current,
      "catalog",
    );
    const started = monotonicNow();
    const liveCatalog: Record<string, unknown[]> = {};
    for (const category of Object.keys(CATALOG_QUERIES)) {
      if (monotonicNow() - started >= CAPTURE_MS)
        throw new NativeGuardError(
          "live catalog capture exceeded the 30 second cap",
        );
      liveCatalog[category] = [
        ...(await this.observer(category, [])),
      ] as unknown[];
    }
    if (stableJson(liveCatalog) !== stableJson(expectedCatalog))
      throw new NativeGuardError(
        "live target catalog differs from the Root-accepted current capture",
      );

    const expectedImages = await readAcceptedJson(
      this.facts,
      current,
      "completeDataImages",
    );
    const expectedTables = expectedImages.tables;
    if (!Array.isArray(expectedTables))
      throw new NativeGuardError(
        "accepted complete data image has no table set",
      );
    const afterTables: Array<Record<string, unknown>> = [];
    for (const item of expectedTables) {
      assertObject(item, "accepted table image");
      if (monotonicNow() - started >= CAPTURE_MS)
        throw new NativeGuardError(
          "live data image capture exceeded the 30 second cap",
        );
      const schema = item.schema;
      const name = item.name;
      if (schema !== "public")
        throw new NativeGuardError(
          "accepted data image contains an unsupported nonpublic schema",
        );
      const sqlText = `SELECT to_jsonb(t)::text AS row FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)} AS t ORDER BY to_jsonb(t)::text COLLATE "C"`;
      const commandId = `data-image:${String(schema)}.${String(name)}`;
      this.allowedDataTables.set(commandId, sqlText);
      const rows = await this.observer<{ row: unknown }>(commandId, []);
      const actualRows = rows.map((row) => {
        const value = row.row;
        if (typeof value !== "string")
          throw new NativeGuardError(
            "live data image row is not canonical JSON text",
          );
        return value;
      });
      for (let index = 1; index < actualRows.length; index += 1) {
        const prior = actualRows[index - 1];
        const currentRow = actualRows[index];
        if (
          prior !== undefined &&
          currentRow !== undefined &&
          Buffer.compare(
            Buffer.from(prior, "utf8"),
            Buffer.from(currentRow, "utf8"),
          ) > 0
        )
          throw new NativeGuardError(
            "live data image rows are not ordered by PostgreSQL C collation",
          );
      }
      if (
        !Array.isArray(item.rows) ||
        !Number.isSafeInteger(item.rowCount) ||
        typeof item.rowsSha256 !== "string"
      )
        throw new NativeGuardError("accepted table row image is malformed");
      if (mode === "startup") {
        if (
          item.rowCount !== actualRows.length ||
          stableJson(actualRows) !== stableJson(item.rows) ||
          digest(stableJson(actualRows)) !== item.rowsSha256
        )
          throw new NativeGuardError(
            `startup table data differs from the Root-accepted predecessor: ${String(schema)}.${String(name)}`,
          );
      } else {
        const remaining = new Map<string, number>();
        for (const row of actualRows)
          remaining.set(row, (remaining.get(row) ?? 0) + 1);
        for (const row of item.rows as string[]) {
          const count = remaining.get(row) ?? 0;
          if (count === 0)
            throw new NativeGuardError(
              `terminal capture removed or changed a predecessor row: ${String(schema)}.${String(name)}`,
            );
          remaining.set(row, count - 1);
        }
      }
      afterTables.push({
        schema,
        name,
        columns: item.columns,
        rowCount: actualRows.length,
        rows: actualRows,
        rowsSha256: digest(stableJson(actualRows)),
      });
    }
    const rawCatalogRef = current.catalog;
    assertObject(rawCatalogRef, "accepted catalog binding");
    const catalogRef = rawCatalogRef.finalIndependentCapture;
    assertObject(catalogRef, "accepted final independent catalog capture ref");
    const afterImage =
      mode === "terminal"
        ? {
            version: 1,
            kind: "mvp-pilot-complete-data-images",
            runId: this.runId,
            source: current.source,
            target: current.target,
            capturedAt: microsecondUtcNow(),
            catalogCapture: catalogRef,
            tableUniverseSha256: expectedImages.tableUniverseSha256,
            tables: afterTables,
          }
        : undefined;
    return {
      catalog: liveCatalog,
      catalogRef,
      dataImage: afterImage,
      baselineDataChanged:
        stableJson(afterTables) !== stableJson(expectedTables),
    };
  }

  async verifyTargetAndPredecessor(): Promise<void> {
    if (!this.client || this.phase !== "target")
      throw this.fail(
        "target-setup",
        "default AppDb must be bound before target verification",
      );
    try {
      await this.assertLive("work");
      const url = databaseUrlFromFacts(this.facts);
      this.observerClient = postgres(url, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        idle_timeout: 20,
        connection: { statement_timeout: 10_000, lock_timeout: 5_000 },
      }) as unknown as SqlClient;
      this.markSqlClient(this.observerClient, "observer");
      this.assertClientEndpoint(this.observerClient);
      if (this.observerClient.options.max !== 1)
        throw new NativeGuardError(
          "observer is not a single-connection client",
        );
      this.observerEnd = this.observerClient.end.bind(this.observerClient);
      const identity = this.observerClient.unsafe(IDENTITY_SQL, [], {
        prepare: false,
        simple: false,
      });
      const identityRows = await this.runRealQuery(identity, "observer");
      assertObject(identityRows[0], "observer identity");
      this.assertTargetRow(identityRows[0] as Record<string, unknown>);
      if (
        Number(identity.state?.pid) !==
        Number((identityRows[0] as Record<string, unknown>).pid)
      )
        throw new NativeGuardError(
          "observer identity row PID differs from its original Query state",
        );
      const sessions = await this.observer("owned-sessions", []);
      if (sessions.length > MAX_POOL)
        throw new NativeGuardError(
          "more than five default-pool sessions are already open",
        );
      this.ownedSessions = sessions.map((row) => ({
        ...(row as Record<string, unknown>),
      }));
      if (sessions.length !== 0)
        throw new NativeGuardError(
          "unexpected SQL sessions exist before native application work",
        );
      const facts = factsRecord(this.facts);
      if (
        !facts.acceptedPredecessor ||
        typeof facts.acceptedPredecessor !== "object"
      )
        throw new NativeGuardError(
          "native predecessor capture facts are missing",
        );
      await this.verifyAcceptedCurrentCapture("startup");
      this.phase =
        this.purpose === "mvp-pilot-native-b1" ? "semantic" : "application";
    } catch (error) {
      this.hold(
        "target-verification",
        error instanceof Error ? error.message : "target verification failed",
      );
      throw error;
    }
  }

  private fail(stage: string, message: string): NativeGuardError {
    this.hold(stage, message);
    return new NativeGuardError(message);
  }

  private async runRealQuery(
    query: DriverQuery,
    kind: "observer" | "probe",
  ): Promise<unknown[]> {
    const result = await operationStorage.run({ kind }, () => query);
    if (!Array.isArray(result))
      throw new NativeGuardError("driver query returned a non-array result");
    return result;
  }

  async runProbeCase<T>(probeId: string, task: () => Promise<T>): Promise<T> {
    if (this.terminalCaptureStarted)
      throw this.fail(
        "probe-after-phase-close",
        "semantic work is forbidden after phase close starts",
      );
    if (this.purpose !== "mvp-pilot-native-b1" || this.phase !== "semantic")
      throw this.fail("probe-phase", "semantic probe phase is unavailable");
    await this.assertLive("work");
    await assertVerifiedNativeContext(this.context, "before-case");
    await this.assertOwnedSessionInventory();
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated grant facts");
    const authority = grant.authority;
    assertObject(authority, "validated grant authority");
    const scope = authority.sqlScope;
    assertObject(scope, "SQL scope");
    const probes = scope.semanticProbes;
    if (
      !Array.isArray(probes) ||
      !probes.some((probe) => (probe as Record<string, unknown>).id === probeId)
    )
      throw this.fail("probe-scope", `unknown semantic probe ${probeId}`);
    const probe = probes.find(
      (entry) => (entry as Record<string, unknown>).id === probeId,
    ) as Record<string, unknown>;
    if (typeof probe.sourcePath !== "string")
      throw this.fail("probe-scope", "semantic probe source path is missing");
    const token: OperationToken = {
      kind: "probe",
      probeId,
      sourcePath: probe.sourcePath,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.hold(
          "probe-deadline",
          `semantic probe exceeded 15 seconds: ${probeId}`,
        );
        reject(new NativeGuardError("semantic probe case deadline expired"));
      }, 15_000);
    });
    try {
      const result = await operationStorage.run(token, () =>
        Promise.race([task(), timeout]),
      );
      const probeQueries = [...this.ledger.records.values()].filter(
        (record) => record.kind === "probe" && record.probeId === probeId,
      );
      const acknowledgedRollback = [...this.ledger.records.values()].some(
        (record) =>
          record.kind === "internal" &&
          record.probeId === probeId &&
          record.commandId === "transaction-rollback" &&
          record.outcome === "resolved",
      );
      if (
        !probeQueries.length ||
        probeQueries.some((record) => !record.transaction)
      )
        throw new NativeGuardError(
          "semantic probe did not use the authentic default transaction",
        );
      if (!acknowledgedRollback)
        throw new NativeGuardError(
          "semantic probe has no acknowledged original rollback",
        );
      await this.assertOwnedSessionInventory();
      return result;
    } catch (error) {
      this.hold("semantic-probe", `semantic probe failed: ${probeId}`);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      this.completedProbes.add(probeId);
    }
  }

  async completeSemanticPhase(): Promise<void> {
    if (this.purpose !== "mvp-pilot-native-b1" || this.phase !== "semantic")
      throw this.fail("semantic-phase", "B1 semantic phase is unavailable");
    await this.assertLive("work");
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated grant facts");
    const authority = grant.authority;
    assertObject(authority, "validated grant authority");
    const sqlScope = authority.sqlScope;
    assertObject(sqlScope, "SQL scope");
    const probes = sqlScope.semanticProbes;
    if (!Array.isArray(probes))
      throw this.fail(
        "semantic-coverage",
        "semantic probe declarations are missing",
      );
    const required = probes.map((probe) =>
      String((probe as Record<string, unknown>).id),
    );
    const missing = required.filter((id) => !this.completedProbes.has(id));
    if (missing.length)
      throw this.fail(
        "semantic-coverage",
        `semantic phase has unacknowledged probes: ${missing.join(", ")}`,
      );
    this.phase = "application";
  }

  async runApplicationCase<T>(
    operationId: string,
    sourcePath: string,
    kind: "ordinary" | "contention",
    task: () => Promise<T>,
  ): Promise<T> {
    if (this.terminalCaptureStarted)
      throw this.fail(
        "application-after-phase-close",
        "application work is forbidden after phase close starts",
      );
    if (this.phase !== "application")
      throw this.fail("application-phase", "application phase is unavailable");
    await this.assertLive("work");
    await assertVerifiedNativeContext(this.context, "before-case");
    await this.assertOwnedSessionInventory();
    try {
      assertNativeScope(this.context, "application", operationId, sourcePath);
    } catch (error) {
      this.hold(
        "application-scope",
        error instanceof Error ? error.message : "application scope denied",
      );
      throw error;
    }
    const token: OperationToken = { kind, operationId, sourcePath };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const caseMs = kind === "ordinary" ? 15_000 : 45_000;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.hold(
          "application-deadline",
          `${kind} application case deadline expired`,
        );
        reject(new NativeGuardError("application case deadline expired"));
      }, caseMs);
    });
    try {
      const result = await operationStorage.run(token, () =>
        Promise.race([task(), timeout]),
      );
      await this.assertLive("work");
      await this.assertOwnedSessionInventory();
      return result;
    } catch (error) {
      this.hold(
        "application-case",
        error instanceof Error ? error.message : "application case failed",
      );
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async observer<T>(
    commandId: string,
    values: readonly unknown[],
  ): Promise<readonly T[]> {
    if (this.phase === "cleanup" || this.phase === "closed")
      throw this.fail(
        "observer-after-cleanup",
        "observer work is forbidden after cleanup is latched",
      );
    if (!this.observerClient || !this.client)
      throw this.fail("observer-state", "observer is not ready");
    if (values.length !== 0)
      throw this.fail(
        "observer-parameters",
        "fixed observer commands do not accept caller parameters",
      );
    await this.assertLive(this.phase === "cleanup" ? "cleanup" : "work");
    const commandMap = CATALOG_QUERIES as unknown as Record<string, string>;
    const sqlText =
      commandId === "owned-sessions"
        ? OBSERVER_SESSIONS_SQL
        : (this.allowedDataTables.get(commandId) ?? commandMap[commandId]);
    if (!sqlText)
      throw this.fail(
        "observer-command",
        `unknown observer command ${commandId}`,
      );
    const hash = digest(sqlText);
    assertNativeScope(
      this.context,
      "observer",
      commandId,
      commandId === "owned-sessions" || commandId.startsWith("data-image:")
        ? GUARD_SOURCE_PATH
        : CATALOG_SOURCE_PATH,
      sqlText,
    );
    const query = this.observerClient.unsafe(sqlText, values, {
      prepare: false,
      simple: false,
    });
    const rows = await this.runRealQuery(query, "observer");
    void hash;
    return rows as T[];
  }

  closeAndReport(): Promise<NativeGuardReceipt> {
    if (this.cleanupPromise) return this.cleanupPromise;
    this.terminalCaptureStarted = true;
    this.cleanupPromise = this.finishPhaseAndCleanup();
    return this.cleanupPromise;
  }

  private async finishPhaseAndCleanup(): Promise<NativeGuardReceipt> {
    if (!this.holdCause && this.phase === "application") {
      try {
        await this.assertLive("work");
        await this.assertOwnedSessionInventory();
        const terminal = await this.verifyAcceptedCurrentCapture("terminal");
        this.terminalDataImage = terminal.dataImage;
        this.terminalCatalogRef = terminal.catalogRef;
        this.terminalCatalogObservation = terminal.catalog;
        this.terminalDataChanged = terminal.baselineDataChanged;
      } catch (error) {
        this.hold(
          "terminal-live-capture",
          error instanceof Error
            ? error.message
            : "terminal live capture failed",
        );
      }
    }
    this.holdCause ??=
      this.phase === "application"
        ? undefined
        : {
            stage: "phase-close",
            message: "native guard closed before successful application phase",
            at: monotonicNow(),
          };
    this.phase = "cleanup";
    this.ledger.close();
    const cleanupStart = this.holdCause?.at ?? monotonicNow();
    const cleanupDeadline = Math.min(
      cleanupStart + CLEANUP_MS,
      monotonicNow() + Math.max(0, this.grantCleanupUntil - Date.now()),
    );
    return this.cleanup(cleanupDeadline);
  }

  private async cleanup(cleanupDeadline: number): Promise<NativeGuardReceipt> {
    const outcome = async (task?: () => Promise<unknown>): Promise<Outcome> => {
      if (!task) return "resolved";
      const remaining = cleanupDeadline - monotonicNow();
      if (remaining <= 0) return "pending";
      try {
        const winner = await Promise.race([
          task().then(
            () => "resolved" as const,
            () => "rejected" as const,
          ),
          new Promise<"pending">((resolve) =>
            setTimeout(() => resolve("pending"), remaining),
          ),
        ]);
        return winner;
      } catch {
        return "rejected";
      }
    };
    const pendingRecords = [...this.ledger.records.values()].filter(
      (record) => record.outcome === undefined,
    );
    for (const record of pendingRecords) {
      if (record.cancelRequested) continue;
      try {
        record.query.cancel();
      } catch (error) {
        this.hold(
          "cancel-request",
          error instanceof Error
            ? error.message
            : "original Query.cancel failed",
        );
      }
      if (!record.cancelAck)
        this.hold(
          "cancel-unacknowledged",
          "original Query.cancel exposed no captured transport acknowledgement",
        );
    }
    const drainTasks: Promise<unknown>[] = [];
    for (const record of pendingRecords) {
      if (record.cancelAck) drainTasks.push(record.cancelAck);
      drainTasks.push(record.settlement);
    }
    for (const record of this.ledger.records.values())
      if (record.reserveTask) drainTasks.push(record.reserveTask);
    for (const transaction of this.transactions)
      if (transaction.outcome === "pending")
        drainTasks.push(transaction.promise);
    if (drainTasks.length > 0) {
      const remaining = cleanupDeadline - monotonicNow();
      if (remaining > 0) {
        const drained = await Promise.race([
          Promise.allSettled(drainTasks).then(() => true),
          new Promise<false>((resolve) =>
            setTimeout(() => resolve(false), remaining),
          ),
        ]);
        if (!drained)
          this.hold(
            "query-drain-timeout",
            "original Query or cancellation acknowledgement remained pending",
          );
      } else {
        this.hold(
          "query-drain-timeout",
          "cleanup budget expired before query drain",
        );
      }
    }
    const defaultDb = await outcome(this.closeDefault);
    const observer = await outcome(this.observerEnd);
    const pending = this.ledger
      .snapshot()
      .some((record) => record.outcome === "pending");
    const pendingTransaction = this.transactions.some(
      (transaction) => transaction.outcome === "pending",
    );
    if (
      pending ||
      pendingTransaction ||
      defaultDb !== "resolved" ||
      observer !== "resolved"
    )
      this.hold(
        "cleanup-unacknowledged",
        "original query, transaction, or close acknowledgement is unresolved",
      );
    try {
      await assertVerifiedNativeContext(this.context, "terminal");
    } catch (error) {
      this.hold(
        "terminal-context",
        error instanceof Error
          ? error.message
          : "terminal authority verification failed",
      );
    }
    const safeToRestore =
      !pending &&
      !pendingTransaction &&
      defaultDb === "resolved" &&
      observer === "resolved";
    if (safeToRestore) {
      restoreDescriptors(this.clientDescriptors);
      this.clientDescriptors = [];
      if (this.queryClass && this.queryDescriptor) {
        Object.defineProperty(
          this.queryClass.Query.prototype,
          "handle",
          this.queryDescriptor,
        );
        if (!this.handlerDescriptor)
          delete (
            this.queryClass.Query.prototype as object & { handler?: unknown }
          ).handler;
      }
      restoreDescriptors(this.networkDescriptors);
      this.networkDescriptors = [];
      installedProcessGuard = undefined;
      if (this.environmentInstalled) {
        delete process.env.DATABASE_URL;
        this.environmentInstalled = false;
      }
    }
    this.phase = "closed";
    const receipt: NativeGuardReceipt = {
      status: this.holdCause ? "CLOSED_HOLD" : "CLOSED_AWAITING_REVIEW",
      purpose: this.purpose,
      runId: this.runId,
      firstHold: this.holdCause,
      startedAt: this.startedAt,
      cleanupDeadline,
      queries: this.ledger.snapshot(),
      transactions: this.transactions.map(
        ({
          operationId,
          probeId,
          startedAt,
          backendPid,
          outcome,
          backendWitness,
        }) => ({
          operationId,
          probeId,
          startedAt,
          backendPid,
          outcome,
          backendWitness,
        }),
      ),
      sessions: [...this.ownedSessions],
      close: {
        defaultDb,
        observer,
        environmentRestored: !this.environmentInstalled,
        networkRestored: safeToRestore,
      },
      transports: {
        opened: { ...this.socketOpened },
        live: {
          client: this.liveSockets.client.size,
          cancel: this.liveSockets.cancel.size,
          observer: this.liveSockets.observer.size,
        },
      },
      mutationDisposition: "preserve-predecessor-rows; root-review-afterimage",
      baselineDataChanged: this.terminalDataChanged,
      catalogAfterRef: this.terminalCatalogRef,
    };
    try {
      const artifactRefs: Array<{
        path: string;
        bytes: number;
        sha256: string;
      }> = [];
      let catalogAfterRef:
        | { path: string; bytes: number; sha256: string }
        | undefined;
      let completeDataImagesAfterRef:
        | { path: string; bytes: number; sha256: string }
        | undefined;
      if (this.terminalCatalogObservation && this.terminalCatalogRef) {
        const catalogBytes = Buffer.from(
          `${JSON.stringify(
            {
              version: 1,
              kind: "mvp-pilot-terminal-catalog-observation",
              runId: this.runId,
              catalogCapture: this.terminalCatalogRef,
              categories: this.terminalCatalogObservation,
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
        await this.writeArtifact(
          "catalog-after-observation.json",
          catalogBytes,
        );
        catalogAfterRef = byteRef(
          "catalog-after-observation.json",
          catalogBytes,
        );
        artifactRefs.push(catalogAfterRef);
      }
      if (this.terminalDataImage) {
        const dataBytes = Buffer.from(
          `${JSON.stringify(this.terminalDataImage, null, 2)}\n`,
          "utf8",
        );
        await this.writeArtifact("complete-data-images-after.json", dataBytes);
        completeDataImagesAfterRef = byteRef(
          "complete-data-images-after.json",
          dataBytes,
        );
        artifactRefs.push(completeDataImagesAfterRef);
      }
      const receiptBytes = Buffer.from(
        `${JSON.stringify(receipt, null, 2)}\n`,
        "utf8",
      );
      await this.writeArtifact("receipt.json", receiptBytes);
      const receiptRef = byteRef("receipt.json", receiptBytes);
      artifactRefs.push(receiptRef);
      const index = {
        version: 1,
        runId: this.runId,
        purpose: this.purpose,
        files: artifactRefs,
      };
      const indexBytes = Buffer.from(
        `${JSON.stringify(index, null, 2)}\n`,
        "utf8",
      );
      await this.writeArtifact("artifact-index.json", indexBytes);
      receipt.artifacts = {
        receipt: receiptRef,
        index: byteRef("artifact-index.json", indexBytes),
        catalogAfter: catalogAfterRef,
        completeDataImagesAfter: completeDataImagesAfterRef,
      };
    } catch {
      this.hold("artifact-write", "private terminal artifact write failed");
      receipt.status = "CLOSED_HOLD";
      receipt.firstHold = this.holdCause;
    }
    return receipt;
  }
}

export async function installNativeGuard(
  ctx: VerifiedNativeContext,
): Promise<NativeGuard> {
  const facts = await assertVerifiedNativeContext(ctx, "install");
  const guard = new NativeGuardImpl(ctx, facts);
  await guard.install();
  return Object.freeze({
    bindDefaultAppDb: guard.bindDefaultAppDb.bind(guard),
    verifyTargetAndPredecessor: guard.verifyTargetAndPredecessor.bind(guard),
    runProbeCase: guard.runProbeCase.bind(guard),
    completeSemanticPhase: guard.completeSemanticPhase.bind(guard),
    runApplicationCase: guard.runApplicationCase.bind(guard),
    observer: guard.observer.bind(guard),
    closeAndReport: guard.closeAndReport.bind(guard),
  });
}
