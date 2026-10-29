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
  assertNativeControl,
  assertNativeScope,
  assertVerifiedNativeContext,
  type FixtureGrant,
  fixtureDatabaseUrl,
  type NativeFacts,
  type NativeProcessProfile,
  nativeSavepointCommandDescriptor,
  nativeTableImageCommandDescriptor,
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
  types: "1883bd4536eab1c94b9e708d325b13708b0f18ec80020e3a825f34a72f603b81",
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
const LEGACY_FINANCIAL_TABLES = Object.freeze([
  "billing_accounts",
  "billing_adjustments",
  "billing_allocations",
  "billing_catalog_versions",
  "billing_checkout_intents",
  "billing_credit_lots",
  "billing_feedback",
  "billing_ledger",
  "billing_media_quota_deletions",
  "billing_media_quota_reservations",
  "billing_occupancy",
  "billing_operations",
  "billing_provider_inbox",
  "billing_provider_outbox",
  "billing_provider_reconciliation_leases",
  "billing_purchase_effects",
  "billing_purchase_payments",
  "billing_quotes",
  "billing_referral_attributions",
  "billing_referral_codes",
  "billing_referral_commissions",
  "billing_resource_allocations",
  "billing_subscription_grant_schedules",
  "billing_subscriptions",
  "billing_usage_buckets",
  "billing_workspace_links",
]);

type Phase = "target" | "semantic" | "application" | "cleanup" | "closed";
type Outcome = "pending" | "resolved" | "rejected";
type OwnedQuery = {
  query: DriverQuery;
  originalHandler: (query: DriverQuery) => unknown;
  originalCanceller: ((query: DriverQuery) => unknown) | null;
  cancelAck?: Promise<unknown>;
  cancelOutcome?: Outcome;
  settlement: Promise<Outcome>;
  operationId?: string;
  probeId?: string;
  commandId?: string;
  authorizedSqlText?: string;
  sourcePath?: string;
  kind: "ordinary" | "contention" | "observer" | "probe" | "internal";
  createdAt: number;
  dispatchedAt?: number;
  settledAt?: number;
  phase: Phase;
  transaction?: object;
  caseLease?: NativeCaseLease;
  savepointOrdinal?: number;
  transactionRecord?: TransactionLedgerRecord;
  cancelRequested: boolean;
  outcome?: Exclude<Outcome, "pending">;
  dispatchStarted?: boolean;
  settlementObserved?: boolean;
  reserveTask?: Promise<void>;
  reservationReleaseTask?: Promise<void>;
  reservationReleaseOutcome?: "pending" | "resolved" | "rejected" | "skipped";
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
  caseLease?: NativeCaseLease;
  savepointOrdinal?: number;
};
type CaseState = "live" | "callback-complete" | "expired" | "closed";
type CaseTaskRecord = {
  lease: NativeCaseLease;
  promise: Promise<unknown>;
  outcome: Outcome;
  timedOut: boolean;
};
type StartedCaseTask<T> = { record: CaseTaskRecord; promise: Promise<T> };
/** Private per-invocation lease; ALS copies cannot keep a case alive past its boundary. */
export class NativeCaseLease {
  state: CaseState = "live";
  constructor(
    readonly id: string,
    readonly deadline: number,
  ) {
    if (!id || !Number.isFinite(deadline))
      throw new NativeGuardError("native case lease is malformed");
  }

  assert(
    now: number,
    terminalControl: false | "commit" | "rollback" = false,
  ): void {
    if (now >= this.deadline && this.state === "live") this.state = "expired";
    if (this.state === "live") return;
    if (this.state === "callback-complete" && terminalControl !== false) return;
    if (this.state === "expired" && terminalControl === "rollback") return;
    throw new NativeGuardError(
      `native case ${this.state} rejects detached work`,
    );
  }

  completeCallback(now: number): void {
    this.assert(now);
    this.state = "callback-complete";
  }

  close(): void {
    this.state = "closed";
  }

  expire(): void {
    if (this.state === "live") this.state = "expired";
  }
}
type TransactionLedgerRecord = {
  scopeKind?: "outer" | "savepoint-scope" | "savepoint-callback";
  caseLease?: NativeCaseLease;
  transaction?: object;
  rootClient?: SqlClient;
  operationId?: string;
  probeId?: string;
  startedAt: number;
  backendPid?: number;
  backendWitness?: Record<string, unknown>;
  outcome: Outcome;
  promise: Promise<unknown>;
};
type TransactionScopeState = {
  nextSavepoint: number;
  operationId?: string;
  sourcePath?: string;
  allowedOrdinals: ReadonlySet<number>;
};
export type NativeGuardReceipt = {
  status: "CLOSED_AWAITING_REVIEW" | "CLOSED_HOLD";
  purpose: string;
  runId: string;
  processProfile: NativeProcessProfile;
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
    terminalDataCapture?: { path: string; bytes: number; sha256: string };
  };
  mutationDisposition:
    | "validated-finite-table-dispositions; root-review-afterimage"
    | "not-accepted; retain-terminal-afterimage";
  baselineDataChanged: boolean;
  terminalFindings: string[];
  terminalCaptureComplete: boolean;
  catalogAfterRef?: Record<string, unknown>;
};

const ownership = new WeakMap<object, OwnedQuery>();
const queryOrigins = new WeakMap<object, QueryOrigin>();
const permitStorage = new AsyncLocalStorage<Permit>();
const operationStorage = new AsyncLocalStorage<OperationToken>();
let installedProcessGuard: NativeGuard | undefined;
let queryClassPromise:
  | Promise<{
      Query: new (...args: unknown[]) => DriverQuery;
      Identifier: new (...args: unknown[]) => { value: string };
    }>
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

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  name: string,
): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (stableJson(actual) !== stableJson(wanted))
    throw new NativeGuardError(`${name} has unknown or missing fields`);
}

export type TableDisposition = {
  schema: string;
  name: string;
  mode: "exact" | "preserve-predecessor" | "review-mutations";
  operations: Array<{
    role: "application" | "fixture-setup";
    operationId: string;
    sourcePath: string;
    export: string;
    fixtureIdsReceiptSha256: string;
    verbs: Array<"insert" | "update" | "delete">;
  }>;
};

export function evaluateTableDisposition(
  disposition: TableDisposition,
  predecessorRows: readonly string[],
  afterRows: readonly string[],
  invokedOperations: ReadonlySet<string>,
): { accepted: boolean; findings: string[] } {
  const findings: string[] = [];
  const equalMultisets = (
    left: readonly string[],
    right: readonly string[],
  ) => {
    if (left.length !== right.length) return false;
    const counts = new Map<string, number>();
    for (const row of left) counts.set(row, (counts.get(row) ?? 0) + 1);
    for (const row of right) {
      const count = counts.get(row) ?? 0;
      if (count === 0) return false;
      counts.set(row, count - 1);
    }
    return true;
  };
  const preservesPredecessor = () => {
    const remaining = new Map<string, number>();
    for (const row of afterRows)
      remaining.set(row, (remaining.get(row) ?? 0) + 1);
    for (const row of predecessorRows) {
      const count = remaining.get(row) ?? 0;
      if (count === 0) return false;
      remaining.set(row, count - 1);
    }
    return true;
  };
  const unchanged = equalMultisets(predecessorRows, afterRows);
  if (disposition.mode === "exact") {
    if (disposition.operations.length !== 0)
      findings.push("exact table disposition must not declare operations");
    if (!unchanged) findings.push("exact table row multiset changed");
  } else if (disposition.mode === "preserve-predecessor") {
    if (!preservesPredecessor())
      findings.push("predecessor row multiplicity was not preserved");
    if (
      disposition.operations.some((operation) =>
        operation.verbs.some((verb) => verb !== "insert"),
      )
    )
      findings.push("preserve-predecessor permits insert bindings only");
    if (
      !unchanged &&
      !disposition.operations.some((operation) =>
        invokedOperations.has(
          `${operation.operationId}\u0000${operation.sourcePath}`,
        ),
      )
    )
      findings.push("changed table has no invoked source-pinned operation");
  } else if (disposition.mode === "review-mutations") {
    if (
      !unchanged &&
      !disposition.operations.some((operation) =>
        invokedOperations.has(
          `${operation.operationId}\u0000${operation.sourcePath}`,
        ),
      )
    )
      findings.push("changed table has no invoked source-pinned operation");
  } else {
    findings.push("table disposition mode is unknown");
  }
  if (
    disposition.operations.some((operation) => operation.role !== "application")
  )
    findings.push(
      "fixture-setup disposition requires a separately approved boundary",
    );
  return { accepted: findings.length === 0, findings };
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
  if (text === "begin ") return "transaction-begin";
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

function readTableDispositions(
  facts: NativeFacts,
  expectedImages: Record<string, unknown>,
  expectedTables: readonly Record<string, unknown>[],
): Map<string, TableDisposition> {
  const grant = factsRecord(facts).grant;
  assertObject(grant, "validated native grant");
  const authority = grant.authority;
  assertObject(authority, "validated grant authority");
  const sqlScope = authority.sqlScope;
  assertObject(sqlScope, "validated SQL scope");
  const rawProfile = sqlScope.tableDispositions;
  assertObject(rawProfile, "validated table disposition profile");
  assertExactKeys(
    rawProfile,
    ["version", "tableUniverseSha256", "profileSha256", "tables"],
    "table disposition profile",
  );
  if (
    rawProfile.version !== 1 ||
    typeof rawProfile.tableUniverseSha256 !== "string" ||
    typeof rawProfile.profileSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(rawProfile.tableUniverseSha256) ||
    !/^[a-f0-9]{64}$/.test(rawProfile.profileSha256) ||
    rawProfile.tableUniverseSha256 !== expectedImages.tableUniverseSha256 ||
    !Array.isArray(rawProfile.tables)
  )
    throw new NativeGuardError("table disposition profile binding is invalid");
  const { profileSha256, ...profileWithoutDigest } = rawProfile;
  if (digest(stableJson(profileWithoutDigest)) !== profileSha256)
    throw new NativeGuardError("table disposition profile digest differs");
  const tables = rawProfile.tables as Array<Record<string, unknown>>;
  if (tables.length !== expectedTables.length)
    throw new NativeGuardError(
      "table disposition profile does not enumerate the complete universe",
    );
  const expectedIdentities = new Set(
    expectedTables.map(
      (table) => `${String(table.schema)}\u0000${String(table.name)}`,
    ),
  );
  const entrypoints = sqlScope.applicationEntrypoints;
  if (!Array.isArray(entrypoints))
    throw new NativeGuardError("application entrypoint pins are unavailable");
  const result = new Map<string, TableDisposition>();
  let priorTableKey = "";
  for (const rawTable of tables) {
    assertObject(rawTable, "table disposition");
    assertExactKeys(
      rawTable,
      ["schema", "name", "mode", "operations"],
      "table disposition",
    );
    const schema = rawTable.schema;
    const name = rawTable.name;
    if (
      typeof schema !== "string" ||
      typeof name !== "string" ||
      !Array.isArray(rawTable.operations) ||
      !["exact", "preserve-predecessor", "review-mutations"].includes(
        String(rawTable.mode),
      )
    )
      throw new NativeGuardError("table disposition fields are invalid");
    const identity = `${schema}\u0000${name}`;
    const key = `${schema}\u0000${name}`;
    if (
      !expectedIdentities.has(identity) ||
      result.has(identity) ||
      (priorTableKey !== "" && priorTableKey >= key)
    )
      throw new NativeGuardError(
        "table disposition identities are duplicate, unknown, or unsorted",
      );
    priorTableKey = key;
    const operations = rawTable.operations as Array<Record<string, unknown>>;
    let priorOperationKey = "";
    for (const operation of operations) {
      assertObject(operation, "table operation disposition");
      assertExactKeys(
        operation,
        [
          "role",
          "operationId",
          "sourcePath",
          "export",
          "fixtureIdsReceiptSha256",
          "verbs",
        ],
        "table operation disposition",
      );
      if (
        !["application", "fixture-setup"].includes(String(operation.role)) ||
        [operation.operationId, operation.sourcePath, operation.export].some(
          (value) => typeof value !== "string" || value.length === 0,
        ) ||
        typeof operation.fixtureIdsReceiptSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(operation.fixtureIdsReceiptSha256) ||
        !Array.isArray(operation.verbs) ||
        operation.verbs.length === 0 ||
        operation.verbs.some(
          (verb) => !["insert", "update", "delete"].includes(String(verb)),
        )
      )
        throw new NativeGuardError("table operation disposition is invalid");
      const operationId = String(operation.operationId);
      const sourcePath = String(operation.sourcePath);
      const exportName = String(operation.export);
      const fixtureIdsReceiptSha256 = String(operation.fixtureIdsReceiptSha256);
      const operationKey = [
        operation.role,
        operationId,
        sourcePath,
        exportName,
        fixtureIdsReceiptSha256,
      ].join("\u0000");
      if (operationKey <= priorOperationKey)
        throw new NativeGuardError(
          "table operation dispositions are duplicate or unsorted",
        );
      priorOperationKey = operationKey;
      const entrypoint = entrypoints.find((candidate) => {
        if (!candidate || typeof candidate !== "object") return false;
        const item = candidate as Record<string, unknown>;
        return (
          item.sourcePath === sourcePath &&
          item.export === exportName &&
          item.fixtureIdsReceiptSha256 === fixtureIdsReceiptSha256 &&
          Array.isArray(item.allowedOperationIds) &&
          item.allowedOperationIds.includes(operationId)
        );
      });
      if (!entrypoint)
        throw new NativeGuardError(
          "table operation disposition is not bound to an accepted application entrypoint",
        );
      if (operation.role === "fixture-setup")
        throw new NativeGuardError(
          "fixture-setup disposition has no separately ratified execution boundary",
        );
      const verbs = operation.verbs as string[];
      const sortedVerbs = [...verbs].sort();
      if (
        new Set(verbs).size !== verbs.length ||
        stableJson(verbs) !== stableJson(sortedVerbs)
      )
        throw new NativeGuardError(
          "table operation verbs are duplicate or unsorted",
        );
    }
    const typed = rawTable as unknown as TableDisposition;
    if (typed.mode === "exact" && typed.operations.length !== 0)
      throw new NativeGuardError(
        "exact table disposition declares mutating operations",
      );
    if (
      typed.mode === "preserve-predecessor" &&
      typed.operations.some((operation) =>
        operation.verbs.some((verb) => verb !== "insert"),
      )
    )
      throw new NativeGuardError(
        "preserve-predecessor has a non-insert operation binding",
      );
    if (
      LEGACY_FINANCIAL_TABLES.includes(
        name as (typeof LEGACY_FINANCIAL_TABLES)[number],
      ) &&
      (schema !== "public" ||
        typed.mode !== "exact" ||
        typed.operations.length !== 0)
    )
      throw new NativeGuardError(
        `legacy financial table must remain exact: ${name}`,
      );
    result.set(identity, typed);
  }
  for (const table of expectedTables) {
    const identity = `${String(table.schema)}\u0000${String(table.name)}`;
    if (!result.has(identity))
      throw new NativeGuardError(
        "table disposition profile omits an accepted table",
      );
  }
  for (const name of LEGACY_FINANCIAL_TABLES) {
    if (!result.has(`public\u0000${name}`))
      throw new NativeGuardError(
        `accepted table universe omits legacy financial table ${name}`,
      );
  }
  return result;
}

function assertCommandParameterContract(
  facts: NativeFacts,
  commandId: string,
  expectedSha256: string,
): void {
  const grant = factsRecord(facts).grant;
  assertObject(grant, "validated native grant");
  const authority = grant.authority;
  assertObject(authority, "validated grant authority");
  const sqlScope = authority.sqlScope;
  assertObject(sqlScope, "validated SQL scope");
  const commands = sqlScope.commands;
  if (!Array.isArray(commands))
    throw new NativeGuardError("fixed command registry is unavailable");
  const matches = commands.filter((command) => {
    if (!command || typeof command !== "object") return false;
    return (command as Record<string, unknown>).id === commandId;
  });
  if (
    matches.length !== 1 ||
    (matches[0] as Record<string, unknown>).parameterContractSha256 !==
      expectedSha256
  )
    throw new NativeGuardError(
      `command parameter contract differs from its exact descriptor: ${commandId}`,
    );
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
      | "caseLease"
      | "savepointOrdinal"
      | "transactionRecord"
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
      caseLease: fields.caseLease,
      savepointOrdinal: fields.savepointOrdinal,
      transactionRecord: fields.transactionRecord,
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

  snapshot(
    reservationReleaseDisposition?: (
      record: OwnedQuery,
    ) => "resolved" | "rejected" | "skipped" | "pending" | null,
  ): Array<Record<string, unknown>> {
    return [...this.records.values()].map((record) => ({
      kind: record.kind,
      phase: record.phase,
      operationId: record.operationId,
      probeId: record.probeId,
      commandId: record.commandId,
      sourcePath: record.sourcePath,
      sqlSha256: (() => {
        const text = record.authorizedSqlText ?? queryText(record.query);
        return text ? digest(text) : "unclassified";
      })(),
      createdAt: record.createdAt,
      dispatchedAt: record.dispatchedAt,
      settledAt: record.settledAt,
      outcome: record.outcome ?? "pending",
      backendPid: record.query.state?.pid ?? null,
      cancelRequested: record.cancelRequested,
      cancelAcknowledged: record.cancelOutcome === "resolved",
      cancelOutcome: record.cancelOutcome ?? "pending",
      caseId: record.caseLease?.id,
      caseState: record.caseLease?.state,
      savepointOrdinal: record.savepointOrdinal,
      transactionBackendPid: record.transactionRecord?.backendPid,
      reservationRelease: reservationReleaseDisposition
        ? reservationReleaseDisposition(record)
        : (record.reservationReleaseOutcome ?? "pending"),
      backendWitness:
        record.backendWitness ?? record.transactionRecord?.backendWitness,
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

function sourceFromFacts(facts: NativeFacts): Record<string, unknown> {
  const grant = factsRecord(facts).grant;
  assertObject(grant, "validated fixture grant");
  const authority = grant.authority;
  assertObject(authority, "validated grant authority");
  const source = authority.source;
  assertObject(source, "validated grant source manifest");
  return source;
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
  const verified = await verifyPrivateArtifactFile(
    root,
    absolute,
    bytes,
    sourceFromFacts(facts),
  );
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
  Identifier: new (...args: unknown[]) => { value: string };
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
        [resolve(base, "types.js"), DRIVER_PINS.types],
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
      const typesUrl = pathToFileURL(resolve(base, "types.js"));
      const types = (await import(typesUrl.href)) as {
        Identifier: new (...args: unknown[]) => { value: string };
      };
      if (typeof module.Query !== "function")
        throw new NativeGuardError(
          "pinned postgres Query class is unavailable",
        );
      return { ...module, Identifier: types.Identifier };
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
  private queryClass?: {
    Query: new (...args: unknown[]) => DriverQuery;
    Identifier: new (...args: unknown[]) => { value: string };
  };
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
  private patchedSavepoints = new WeakSet<object>();
  private transactionScopeStates = new WeakMap<object, TransactionScopeState>();
  private transactionParents = new WeakMap<object, SqlClient>();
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
  private terminalFindings: string[] = [];
  private terminalCaptureComplete = false;
  private terminalEvidenceCapture = false;
  private terminalStartedFromApplication = false;
  private latchedCleanupDeadline?: number;
  private environmentInstalled = false;
  private cancelInFlight = 0;
  private terminalCaptureStarted = false;
  private completedProbes = new Set<string>();
  private nextCaseId = 0;
  private activeCaseLeases = new Set<NativeCaseLease>();
  private readonly grantCleanupUntil: number;
  private readonly caseTasks = new Set<CaseTaskRecord>();
  private observerBackendWitness?: Record<string, unknown>;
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
    if (
      this.terminalCaptureStarted &&
      this.latchedCleanupDeadline === undefined
    )
      this.latchedCleanupDeadline = Math.min(
        this.holdCause.at + CLEANUP_MS,
        monotonicNow() + Math.max(0, this.grantCleanupUntil - Date.now()),
      );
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
      else {
        if (Date.now() >= this.grantCleanupUntil)
          throw new NativeGuardError("authority cleanup window expired");
        if (
          this.latchedCleanupDeadline !== undefined &&
          monotonicNow() >= this.latchedCleanupDeadline
        )
          throw new NativeGuardError(
            "latched native cleanup allowance expired",
          );
      }
      if (
        mode === "work" &&
        (this.phase === "cleanup" || this.phase === "closed")
      )
        throw new NativeGuardError("native application work is closed");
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

  private newCaseLease(kind: string, durationMs: number): NativeCaseLease {
    const lease = new NativeCaseLease(
      `${this.runId}:${kind}:${++this.nextCaseId}`,
      monotonicNow() + durationMs,
    );
    this.activeCaseLeases.add(lease);
    return lease;
  }

  private closeCaseLease(lease: NativeCaseLease): void {
    lease.close();
    this.activeCaseLeases.delete(lease);
  }

  private transactionRoot(client: object): SqlClient | undefined {
    let current = client as SqlClient;
    const seen = new Set<object>();
    while (this.transactionParents.has(current)) {
      if (seen.has(current)) return undefined;
      seen.add(current);
      const parent = this.transactionParents.get(current);
      if (!parent) return undefined;
      current = parent;
    }
    return current;
  }

  private driverCommandFor(
    query: DriverQuery,
    transaction: boolean,
    expectedOrdinal?: number,
  ): { id: string; sqlText: string; ordinal?: number } | undefined {
    const text = queryText(query);
    if (text) {
      const id = driverControlId(text, transaction);
      return id ? { id, sqlText: text } : undefined;
    }
    if (!transaction || !this.queryClass) return undefined;
    const strings = query.strings as
      | (string[] & { raw?: readonly string[] })
      | undefined;
    const args = query.args;
    if (
      !Array.isArray(strings) ||
      !Array.isArray(strings.raw) ||
      strings.length !== 2 ||
      strings.raw.length !== 2 ||
      args.length !== 1 ||
      strings[1] !== "" ||
      strings.raw[0] !== strings[0] ||
      strings.raw[1] !== strings[1]
    )
      return undefined;
    const [prefix] = strings;
    const identifier = args[0];
    if (
      typeof prefix !== "string" ||
      !["savepoint ", "rollback to "].includes(prefix) ||
      !identifier ||
      typeof identifier !== "object" ||
      Object.getPrototypeOf(identifier) !== this.queryClass.Identifier.prototype
    )
      return undefined;
    const value = (identifier as { value?: unknown }).value;
    if (typeof value !== "string") return undefined;
    const match = /^"s(0|[1-9][0-9]*)"$/.exec(value);
    if (!match) return undefined;
    const ordinal = Number(match[1]);
    if (!Number.isSafeInteger(ordinal)) return undefined;
    if (expectedOrdinal !== undefined && ordinal !== expectedOrdinal)
      return undefined;
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated native grant");
    const authority = grant.authority;
    assertObject(authority, "validated grant authority");
    const descriptor = nativeSavepointCommandDescriptor(
      authority,
      prefix === "savepoint " ? "savepoint" : "rollback-to-savepoint",
      ordinal,
    );
    const sqlText = `${prefix}${value}`;
    const expectedId =
      prefix === "savepoint "
        ? `transaction-savepoint:${ordinal}`
        : `transaction-rollback-to-savepoint:${ordinal}`;
    if (descriptor.id !== expectedId || descriptor.sql !== sqlText)
      return undefined;
    return {
      id: descriptor.id,
      sqlText: descriptor.sql,
      ordinal,
    };
  }

  private reservationReleaseDisposition(
    record: OwnedQuery,
  ): "resolved" | "rejected" | "skipped" | "pending" | null {
    if (record.reservationReleaseOutcome)
      return record.reservationReleaseOutcome;
    if (
      record.reserveTask ||
      record.reservedSql ||
      record.reservationReleaseTask ||
      record.reservationRelease
    )
      return "pending";
    const origin = queryOrigins.get(record.query);
    if (!origin || !record.dispatchStarted || record.dispatchedAt === undefined)
      return "pending";
    if (
      (record.kind === "ordinary" || record.kind === "contention") &&
      !record.transaction
    )
      return "pending";
    if (record.kind === "observer") {
      const witness = record.backendWitness;
      return origin.role === "observer" &&
        record.commandId !== undefined &&
        record.sourcePath !== undefined &&
        record.authorizedSqlText !== undefined &&
        record.authorizedSqlText === queryText(record.query) &&
        witness !== undefined &&
        record.query.state?.pid === witness.pid
        ? null
        : "pending";
    }
    const transactionWitnessMatches = (): boolean => {
      const transactionRecord = record.transactionRecord;
      const witness =
        record.backendWitness ?? transactionRecord?.backendWitness;
      const scopeMatches = Boolean(
        transactionRecord &&
          transactionRecord.operationId === record.operationId &&
          transactionRecord.probeId === record.probeId &&
          (record.operationId !== undefined || record.probeId !== undefined),
      );
      return Boolean(
        transactionRecord &&
          scopeMatches &&
          transactionRecord.outcome === "resolved" &&
          transactionRecord.backendPid !== undefined &&
          witness &&
          Number(witness.pid) === transactionRecord.backendPid &&
          record.query.state?.pid === transactionRecord.backendPid,
      );
    };
    if (
      (record.kind === "ordinary" ||
        record.kind === "contention" ||
        record.kind === "probe") &&
      record.transaction
    )
      return origin.role === "transaction" &&
        origin.client === record.transaction &&
        origin.transaction === record.transaction &&
        transactionWitnessMatches()
        ? null
        : "pending";
    if (record.kind !== "internal") return "pending";
    let driverControl:
      | { id: string; sqlText: string; ordinal?: number }
      | undefined;
    try {
      driverControl = this.driverCommandFor(
        record.query,
        Boolean(record.transaction),
        record.savepointOrdinal,
      );
    } catch {
      return "pending";
    }
    if (
      !driverControl ||
      driverControl.id !== record.commandId ||
      driverControl.sqlText !== record.authorizedSqlText ||
      record.sourcePath === undefined
    )
      return "pending";
    const expectedRole =
      driverControl.id === "reserved-backend-identity"
        ? "reserved"
        : driverControl.id === "transaction-begin"
          ? "default"
          : "transaction";
    if (origin.role !== expectedRole) return "pending";
    if (expectedRole === "reserved") {
      const witness = record.backendWitness;
      return witness && record.query.state?.pid === witness.pid
        ? null
        : "pending";
    }
    return transactionWitnessMatches() ? null : "pending";
  }

  private assertCaseLive(
    lease: NativeCaseLease | undefined,
    terminalControl: false | "commit" | "rollback" = false,
  ): void {
    if (!lease)
      throw new NativeGuardError("operation has no private case lease");
    lease.assert(monotonicNow(), terminalControl);
  }

  private async drainCaseChildren(
    lease: NativeCaseLease,
    txClient?: SqlClient,
  ): Promise<void> {
    lease.assert(monotonicNow(), "commit");
    const children = [...this.ledger.records.values()].filter((record) => {
      if (record.caseLease !== lease) return false;
      if (txClient && record.transaction !== txClient) return false;
      const control =
        record.kind === "internal"
          ? this.driverCommandFor(
              record.query,
              Boolean(record.transaction),
              record.savepointOrdinal,
            )
          : undefined;
      const commandId = control?.id;
      return (
        commandId !== "transaction-commit" &&
        commandId !== "transaction-rollback"
      );
    });
    const pending = children.filter((record) => record.outcome === undefined);
    if (pending.length > 0) {
      const remaining = lease.deadline - monotonicNow();
      if (remaining <= 0)
        throw new NativeGuardError(
          "case deadline expired while draining child queries",
        );
      const drained = await Promise.race([
        Promise.all(pending.map((record) => record.settlement)).then(
          () => true,
        ),
        new Promise<false>((resolve) =>
          setTimeout(() => resolve(false), remaining),
        ),
      ]);
      if (!drained)
        throw new NativeGuardError(
          "case child queries did not settle before its deadline",
        );
    }
    const releaseTasks = [...this.ledger.records.values()]
      .filter(
        (record) =>
          record.caseLease === lease &&
          (!txClient || record.transaction === txClient) &&
          record.reservationReleaseTask,
      )
      .map((record) => record.reservationReleaseTask as Promise<void>);
    if (releaseTasks.length > 0) {
      const remainingAfterQueries = lease.deadline - monotonicNow();
      const releasesFinished = await Promise.race([
        Promise.all(releaseTasks).then(() => true),
        new Promise<false>((resolve) =>
          setTimeout(() => resolve(false), Math.max(1, remainingAfterQueries)),
        ),
      ]);
      if (!releasesFinished)
        throw new NativeGuardError(
          "reserved backend idle proof did not finish before its case boundary",
        );
    }
    const savepointScopes = this.transactions.filter(
      (transaction) =>
        transaction.caseLease === lease &&
        transaction.scopeKind === "savepoint-scope" &&
        (!txClient || transaction.transaction === txClient) &&
        transaction.outcome === "pending",
    );
    if (savepointScopes.length > 0) {
      const remaining = lease.deadline - monotonicNow();
      if (remaining <= 0)
        throw new NativeGuardError(
          "savepoint scope remained open at its case boundary",
        );
      const scopesFinished = await Promise.race([
        Promise.all(savepointScopes.map((scope) => scope.promise)).then(
          () => true,
        ),
        new Promise<false>((resolve) =>
          setTimeout(() => resolve(false), remaining),
        ),
      ]);
      if (!scopesFinished)
        throw new NativeGuardError(
          "original savepoint promise did not settle before case close",
        );
    }
    lease.assert(monotonicNow(), "commit");
  }

  private startCaseTask<T>(
    lease: NativeCaseLease,
    token: OperationToken,
    task: () => Promise<T>,
  ): StartedCaseTask<T> {
    const record: CaseTaskRecord = {
      lease,
      promise: Promise.resolve(),
      outcome: "pending",
      timedOut: false,
    };
    this.caseTasks.add(record);
    let original: Promise<T>;
    try {
      original = Promise.resolve(operationStorage.run(token, task));
    } catch (error) {
      original = Promise.reject(error);
    }
    record.promise = original;
    void original.then(
      () => {
        record.outcome = "resolved";
      },
      () => {
        record.outcome = "rejected";
      },
    );
    return { record, promise: original };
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

  private patchSavepoint(
    client: SqlClient,
    scopeState: TransactionScopeState,
  ): void {
    if (this.patchedSavepoints.has(client)) return;
    const descriptor = Object.getOwnPropertyDescriptor(client, "savepoint");
    if (!descriptor || typeof descriptor.value !== "function")
      throw new NativeGuardError(
        "pinned postgres transaction savepoint method is unavailable",
      );
    const original = descriptor.value as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const guard = this;
    this.transactionScopeStates.set(client, scopeState);
    Object.defineProperty(client, "savepoint", {
      ...descriptor,
      value: function (this: SqlClient, ...args: unknown[]) {
        const parentToken = operationStorage.getStore();
        if (
          this !== client ||
          !parentToken ||
          !parentToken.caseLease ||
          parentToken.transaction !== client ||
          args.length !== 1 ||
          typeof args[0] !== "function"
        ) {
          guard.hold(
            "unsupported-savepoint",
            "savepoint receiver, owner, or callback shape is unsupported",
          );
          throw new NativeGuardError(
            "savepoint receiver, owner, or callback shape is unsupported",
          );
        }
        guard.assertCaseLive(parentToken.caseLease);
        const ordinal = scopeState.nextSavepoint;
        if (!scopeState.allowedOrdinals.has(ordinal)) {
          guard.hold(
            "savepoint-roster",
            `savepoint ordinal ${ordinal} is not in the exact operation roster`,
          );
          throw new NativeGuardError(
            `savepoint ordinal ${ordinal} is not in the exact operation roster`,
          );
        }
        scopeState.nextSavepoint += 1;
        const childLease = new NativeCaseLease(
          `${parentToken.caseLease.id}:savepoint:${ordinal}`,
          parentToken.caseLease.deadline,
        );
        guard.activeCaseLeases.add(childLease);
        const callback = args[0] as (child: SqlClient) => unknown;
        const forwarded = [
          async (child: SqlClient) => {
            guard.assertCaseLive(childLease);
            guard.markSqlClient(child, "transaction", child);
            guard.transactionParents.set(child, client);
            guard.patchSavepoint(child, scopeState);
            const childToken: OperationToken = {
              ...parentToken,
              transaction: child,
              caseLease: childLease,
            };
            const callbackPromise = operationStorage.run(
              childToken,
              async () => {
                const result = await Reflect.apply(callback, undefined, [
                  child,
                ]);
                await guard.drainCaseChildren(childLease, child);
                childLease.completeCallback(monotonicNow());
                return result;
              },
            );
            guard.trackTransactionPromise(
              childToken,
              callbackPromise,
              "savepoint-callback",
            );
            return callbackPromise;
          },
        ];
        const controlToken: OperationToken = {
          ...parentToken,
          kind: "internal",
          transaction: client,
          savepointOrdinal: ordinal,
        };
        const originalPromise = operationStorage.run(controlToken, () =>
          Reflect.apply(original, client, forwarded),
        );
        guard.trackTransactionPromise(
          controlToken,
          originalPromise,
          "savepoint-scope",
        );
        return originalPromise.finally(() => guard.closeCaseLease(childLease));
      },
    });
    this.patchedSavepoints.add(client);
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
        const caseLease = applicationToken.caseLease;
        if (!caseLease)
          throw new NativeGuardError("transaction has no private case lease");
        guard.assertCaseLive(caseLease);
        const driverToken: OperationToken = {
          kind: "internal",
          operationId: applicationToken.operationId,
          probeId: applicationToken.probeId,
          sourcePath: applicationToken.sourcePath,
          caseLease,
        };
        let transactionRecord: TransactionLedgerRecord | undefined;
        forwarded[callbackIndex] = async (txClient: SqlClient) => {
          guard.assertCaseLive(caseLease);
          await guard.assertLive("work");
          guard.markSqlClient(txClient, "transaction", txClient);
          guard.patchSavepoint(txClient, {
            nextSavepoint: 0,
            operationId: applicationToken.operationId,
            sourcePath: applicationToken.sourcePath,
            allowedOrdinals: guard.acceptedSavepointOrdinals(
              applicationToken.operationId,
              applicationToken.sourcePath,
            ),
          });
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
            if (transactionRecord) {
              transactionRecord.backendPid = Number(
                (identityRows[0] as Record<string, unknown>).pid,
              );
              transactionRecord.rootClient = txClient;
              transactionRecord.backendWitness = guard.registerBackendWitness(
                identityRows[0] as Record<string, unknown>,
                identityQuery,
              );
              const identityRecord = guard.ledger.records.get(identityQuery);
              if (!identityRecord)
                throw new NativeGuardError(
                  "transaction identity Query has no original ledger owner",
                );
              identityRecord.backendWitness = transactionRecord.backendWitness;
            }
            const token: OperationToken = {
              kind: applicationToken.kind,
              operationId: applicationToken.operationId,
              probeId: applicationToken.probeId,
              sourcePath: applicationToken.sourcePath,
              transaction: txClient,
              transactionRecord,
              caseLease: applicationToken.caseLease,
            };
            const result = await operationStorage.run(token, async () => {
              const callbackResult = await Reflect.apply(
                originalCallback,
                undefined,
                [txClient],
              );
              await guard.drainCaseChildren(caseLease, txClient);
              caseLease.completeCallback(monotonicNow());
              return callbackResult;
            });
            await guard.assertLive("work");
            return result;
          } catch (error) {
            if (caseLease.state === "live")
              caseLease.completeCallback(monotonicNow());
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
    const control = this.driverCommandFor(
      query,
      Boolean(token?.transaction),
      token?.savepointOrdinal,
    );
    let origin = queryOrigins.get(query);
    if (
      !origin &&
      token?.kind === "internal" &&
      token.transaction &&
      ["commit", "rollback"].includes(
        queryText(query)?.trim().toLowerCase() ?? "",
      )
    ) {
      origin = {
        client: token.transaction as SqlClient,
        role: "transaction",
        transaction: token.transaction,
      };
      queryOrigins.set(query, origin);
    }
    if (
      !origin &&
      token?.transaction &&
      control &&
      (control.id.startsWith("transaction-savepoint:") ||
        control.id.startsWith("transaction-rollback-to-savepoint:"))
    ) {
      origin = {
        client: token.transaction as SqlClient,
        role: "transaction",
        transaction: token.transaction,
      };
      queryOrigins.set(query, origin);
    }
    if (!origin) {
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
      | "caseLease"
      | "savepointOrdinal"
      | "transactionRecord"
    >;
    if (token) {
      if (token.kind !== "observer")
        this.assertCaseLive(
          token.caseLease,
          control?.id === "transaction-commit"
            ? "commit"
            : control?.id === "transaction-rollback"
              ? "rollback"
              : false,
        );
      classification = { ...token, phase: this.phase };
    } else if (this.phase === "target" && this.observerClient)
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
          record.cancelOutcome = "rejected";
          record.cancelAck = Promise.reject(error);
          void record.cancelAck.catch(() => undefined);
          throw error;
        }
        if (ack && typeof (ack as Promise<unknown>).then === "function") {
          record.cancelAck = Promise.resolve(ack).then(
            (value) => {
              record.cancelOutcome = "resolved";
              return value;
            },
            (error) => {
              record.cancelOutcome = "rejected";
              throw error;
            },
          );
          void record.cancelAck.catch(() => undefined);
        } else {
          record.cancelOutcome = "resolved";
        }
        return ack;
      };
    }
  }

  private trackTransactionPromise(
    token: OperationToken,
    original: Promise<unknown>,
    scopeKind: TransactionLedgerRecord["scopeKind"] = "outer",
  ): TransactionLedgerRecord {
    const record: TransactionLedgerRecord = {
      operationId: token.operationId,
      probeId: token.probeId,
      caseLease: token.caseLease,
      transaction: token.transaction,
      scopeKind,
      startedAt: monotonicNow(),
      outcome: "pending",
      promise: original,
    };
    this.transactions.push(record);
    if (scopeKind === "outer" && token.caseLease) {
      const matchingBeginQueries = [...this.ledger.records.values()].filter(
        (queryRecord) =>
          queryRecord.kind === "internal" &&
          queryRecord.caseLease === token.caseLease &&
          queryRecord.operationId === token.operationId &&
          queryRecord.probeId === token.probeId &&
          queryText(queryRecord.query) === "begin " &&
          queryRecord.transactionRecord === undefined,
      );
      if (matchingBeginQueries.length === 1) {
        const beginRecord = matchingBeginQueries[0];
        if (beginRecord) beginRecord.transactionRecord = record;
      } else if (matchingBeginQueries.length > 1) {
        this.hold(
          "transaction-begin-ledger",
          "begin Query cannot be bound to exactly one original transaction ledger record",
        );
      }
    }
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

  private acceptedSavepointOrdinals(
    operationId: string | undefined,
    sourcePath: string | undefined,
  ): ReadonlySet<number> {
    if (!operationId || !sourcePath) return new Set();
    const grant = factsRecord(this.facts).grant;
    assertObject(grant, "validated native grant");
    const authority = grant.authority;
    assertObject(authority, "validated grant authority");
    const sqlScope = authority.sqlScope;
    assertObject(sqlScope, "validated SQL scope");
    const entrypoints = sqlScope.applicationEntrypoints;
    const roster = sqlScope.savepointRoster;
    if (!Array.isArray(entrypoints) || !Array.isArray(roster))
      throw new NativeGuardError("exact savepoint roster is unavailable");
    const matchingEntrypoints = entrypoints.filter((candidate) => {
      if (!candidate || typeof candidate !== "object") return false;
      const entrypoint = candidate as Record<string, unknown>;
      return (
        entrypoint.sourcePath === sourcePath &&
        Array.isArray(entrypoint.allowedOperationIds) &&
        entrypoint.allowedOperationIds.includes(operationId)
      );
    });
    if (matchingEntrypoints.length !== 1)
      throw new NativeGuardError(
        "savepoint operation does not bind to exactly one accepted application entrypoint",
      );
    const entrypoint = matchingEntrypoints[0] as Record<string, unknown>;
    const bindings = roster.filter((candidate) => {
      if (!candidate || typeof candidate !== "object") return false;
      const binding = candidate as Record<string, unknown>;
      return (
        binding.operationId === operationId &&
        binding.sourcePath === sourcePath &&
        binding.export === entrypoint.export
      );
    });
    if (bindings.length > 1)
      throw new NativeGuardError(
        "savepoint roster has duplicate operation bindings",
      );
    if (bindings.length === 0) return new Set();
    const rawOrdinals = (bindings[0] as Record<string, unknown>).ordinals;
    if (!Array.isArray(rawOrdinals))
      throw new NativeGuardError("savepoint roster ordinals are missing");
    const ordinals = rawOrdinals as number[];
    if (
      ordinals.some(
        (ordinal) => !Number.isSafeInteger(ordinal) || ordinal < 0,
      ) ||
      ordinals.some(
        (ordinal, index) => index > 0 && ordinal <= (ordinals[index - 1] ?? -1),
      )
    )
      throw new NativeGuardError(
        "savepoint roster ordinals are invalid or unsorted",
      );
    return new Set(ordinals);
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
      if (
        query.cursorFn !== undefined ||
        query.forEachFn !== undefined ||
        query.streaming === true ||
        query.onlyDescribe === true ||
        query.describeFirst === true
      )
        throw new NativeGuardError(
          "postgres cursor, readable/writable, forEach, and describe query surfaces are unsupported",
        );
      const control =
        record.kind === "internal"
          ? this.driverCommandFor(
              query,
              Boolean(record.transaction),
              record.savepointOrdinal,
            )
          : undefined;
      const controlId = control?.id;
      if (
        query.options.onexecute !== undefined &&
        controlId !== "transaction-begin"
      )
        throw new NativeGuardError(
          "caller-supplied postgres onexecute callbacks are unsupported",
        );
      if (record.kind !== "observer")
        this.assertCaseLive(
          record.caseLease,
          controlId === "transaction-commit"
            ? "commit"
            : controlId === "transaction-rollback"
              ? "rollback"
              : false,
        );
      await this.assertLive(
        record.kind === "observer" && this.terminalCaptureStarted
          ? "cleanup"
          : controlId === "transaction-rollback" ||
              controlId?.startsWith("transaction-rollback-to-savepoint:")
            ? "cleanup"
            : "work",
      );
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
              ? "owned-sessions"
              : ([...this.allowedDataTables].find(
                  ([, text]) => text === sqlText,
                )?.[0] ?? catalogEntry?.[0]);
        const sourcePath = catalogEntry
          ? CATALOG_SOURCE_PATH
          : GUARD_SOURCE_PATH;
        if (!commandId)
          throw new NativeGuardError(
            "observer SQL is outside the fixed command catalog",
          );
        record.commandId = commandId;
        record.sourcePath = sourcePath;
        record.authorizedSqlText = sqlText;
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
        const driverControl = this.driverCommandFor(
          query,
          Boolean(record.transaction),
          record.savepointOrdinal,
        );
        if (!driverControl)
          throw new NativeGuardError(
            "driver control query does not match an exact pinned original representation",
          );
        const commandId = driverControl.id;
        if (
          driverControl.ordinal !== undefined &&
          !this.acceptedSavepointOrdinals(
            record.operationId,
            record.sourcePath,
          ).has(driverControl.ordinal)
        )
          throw new NativeGuardError(
            "original savepoint ordinal is outside the source-bound operation roster",
          );
        const expectedRole =
          commandId === "reserved-backend-identity"
            ? "reserved"
            : commandId === "transaction-backend-identity" ||
                commandId === "transaction-commit" ||
                commandId === "transaction-rollback" ||
                commandId.startsWith("transaction-savepoint:") ||
                commandId.startsWith("transaction-rollback-to-savepoint:")
              ? "transaction"
              : "default";
        if (
          origin.role !== expectedRole ||
          (expectedRole === "default" && origin.client !== this.client) ||
          (expectedRole === "reserved" &&
            origin.client !== record.reservedSql) ||
          (expectedRole === "transaction" &&
            (origin.transaction !== record.transaction ||
              origin.client !== record.transaction))
        )
          throw new NativeGuardError(
            "transaction control Query came from an unowned client",
          );
        const transactionRecord = record.transactionRecord;
        if (
          expectedRole === "transaction" &&
          commandId !== "transaction-backend-identity" &&
          (!transactionRecord?.backendWitness ||
            transactionRecord.rootClient === undefined ||
            !record.transaction ||
            this.transactionRoot(record.transaction) !==
              transactionRecord.rootClient)
        )
          throw new NativeGuardError(
            "transaction control is outside its registered original parent/child backend",
          );
        const verifiedOrigin = origin;
        this.assertCaseLive(
          record.caseLease,
          commandId === "transaction-commit"
            ? "commit"
            : commandId === "transaction-rollback" ||
                commandId.startsWith("transaction-rollback-to-savepoint:")
              ? "rollback"
              : false,
        );
        assertNativeControl(
          this.context,
          commandId,
          GUARD_SOURCE_PATH,
          driverControl.sqlText,
        );
        const currentOrigin = queryOrigins.get(query);
        if (
          currentOrigin !== verifiedOrigin ||
          currentOrigin.client !== origin.client ||
          currentOrigin.role !== expectedRole ||
          currentOrigin.transaction !== origin.transaction ||
          (expectedRole === "transaction" &&
            commandId !== "transaction-backend-identity" &&
            (!transactionRecord?.rootClient ||
              !record.transaction ||
              this.transactionRoot(record.transaction) !==
                transactionRecord.rootClient)) ||
          ownership.get(query) !== record ||
          query !== record.query
        )
          throw new NativeGuardError(
            "private client or original Query identity changed during control authorization",
          );
        this.assertCaseLive(
          record.caseLease,
          commandId === "transaction-commit"
            ? "commit"
            : commandId === "transaction-rollback" ||
                commandId.startsWith("transaction-rollback-to-savepoint:")
              ? "rollback"
              : false,
        );
        record.commandId = commandId;
        record.authorizedSqlText = driverControl.sqlText;
        if (expectedRole === "transaction" && transactionRecord?.backendWitness)
          record.backendWitness = transactionRecord.backendWitness;
        const permit: Permit = {
          owner: this.owner,
          purpose: this.purpose,
          kind: "client",
        };
        return await permitStorage.run(permit, async () => {
          await originalHandler(query);
          const expectedPid = record.transactionRecord?.backendPid;
          if (
            expectedRole === "transaction" &&
            expectedPid !== undefined &&
            query.state?.pid !== expectedPid
          )
            throw new NativeGuardError(
              "original transaction control left its registered backend",
            );
          const currentOriginAfterDispatch = queryOrigins.get(query);
          if (
            currentOriginAfterDispatch !== verifiedOrigin ||
            currentOriginAfterDispatch.transaction !== origin.transaction ||
            query !== record.query ||
            ownership.get(query) !== record
          )
            throw new NativeGuardError(
              "original transaction control changed private client or Query identity during dispatch",
            );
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
          caseLease: record.caseLease,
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
      const identityRecord = this.ledger.records.get(identity);
      if (!identityRecord)
        throw new NativeGuardError(
          "reserved identity Query has no original ledger owner",
        );
      identityRecord.backendWitness = record.backendWitness;
      record.dispatchedAt = monotonicNow();
      await this.assertLive("work");
      if (query.cancelled) return;
      const result = await permitStorage.run(workPermit, () =>
        Reflect.apply(identityHandler, undefined, [query]),
      );
      const queryPid = query.state?.pid;
      if (queryPid !== pid)
        throw new NativeGuardError(
          "reserved handler dispatched on an unexpected backend",
        );
      void result;
    } finally {
      record.reservationReleaseTask = (async () => {
        const settled = await record.settlement;
        if (
          settled === "pending" ||
          this.phase === "cleanup" ||
          this.phase === "closed"
        ) {
          record.reservationReleaseOutcome = "skipped";
          return;
        }
        try {
          if (
            !record.backendWitness ||
            record.query.state?.pid !== record.backendWitness.pid
          )
            throw new NativeGuardError(
              "settled business Query lost its same-reserved-backend PID witness",
            );
          await this.assertOwnedSessionInventory();
          this.assertLive("work");
          reserved.release?.();
          record.reservationRelease = () => reserved.release?.();
          record.reservationReleaseOutcome = "resolved";
        } catch (error) {
          record.reservationReleaseOutcome = "rejected";
          this.hold(
            "reserved-release-idle-check",
            error instanceof Error
              ? error.message
              : "reserved backend did not prove idle before release",
          );
        }
      })();
      void record.reservationReleaseTask.catch(() => undefined);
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
    const witness = this.backendWitnessFromIdentity(row, query);
    const identity = stableJson(witness);
    if (!this.ownedSessions.some((entry) => stableJson(entry) === identity))
      this.ownedSessions.push(witness);
    return witness;
  }

  private backendWitnessFromIdentity(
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
    findings: string[];
    complete: boolean;
  }> {
    const findings: string[] = [];
    let complete = true;
    const facts = factsRecord(this.facts);
    const acceptance = facts.acceptedPredecessor;
    assertObject(acceptance, "Root acceptance bundle");
    const current = acceptance.currentCapture;
    assertObject(current, "Root acceptance current capture");
    let expectedCatalog: Record<string, unknown[]> | undefined;
    try {
      expectedCatalog = (await readAcceptedJson(
        this.facts,
        current,
        "catalog",
      )) as Record<string, unknown[]>;
    } catch (error) {
      if (mode === "startup") throw error;
      complete = false;
      findings.push(
        `accepted catalog evidence unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const started = monotonicNow();
    const liveCatalog: Record<string, unknown[]> = {};
    for (const category of Object.keys(CATALOG_QUERIES)) {
      if (monotonicNow() - started >= CAPTURE_MS) {
        if (mode === "startup")
          throw new NativeGuardError(
            "live catalog capture exceeded the 30 second cap",
          );
        complete = false;
        findings.push("live catalog capture exceeded the 30 second cap");
        break;
      }
      try {
        liveCatalog[category] = [
          ...(await this.observer(category, [])),
        ] as unknown[];
      } catch (error) {
        if (mode === "startup") throw error;
        complete = false;
        findings.push(
          `catalog capture failed for ${category}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (
      expectedCatalog &&
      stableJson(liveCatalog) !== stableJson(expectedCatalog)
    ) {
      if (mode === "startup")
        throw new NativeGuardError(
          "live target catalog differs from the Root-accepted current capture",
        );
      findings.push(
        "live target catalog differs from the Root-accepted current capture",
      );
    }

    let expectedImages: Record<string, unknown> | undefined;
    try {
      expectedImages = await readAcceptedJson(
        this.facts,
        current,
        "completeDataImages",
      );
    } catch (error) {
      if (mode === "startup") throw error;
      complete = false;
      findings.push(
        `accepted complete data image unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const expectedTables = expectedImages?.tables;
    if (!Array.isArray(expectedTables)) {
      if (mode === "startup")
        throw new NativeGuardError(
          "accepted complete data image has no table set",
        );
      complete = false;
      findings.push("accepted complete data image has no table universe");
    }
    if (mode === "terminal" && Array.isArray(expectedTables)) {
      const relationRows = liveCatalog.relations_and_columns;
      if (!Array.isArray(relationRows)) {
        complete = false;
        findings.push(
          "terminal catalog has no complete relation inventory for data-image coverage",
        );
      } else {
        const observedTables = new Map<
          string,
          {
            schema: string;
            name: string;
            columns: Array<{ ordinal: number; name: string }>;
          }
        >();
        for (const rawRelation of relationRows) {
          assertObject(rawRelation, "terminal catalog relation");
          if (!["r", "p", "f"].includes(String(rawRelation.kind))) continue;
          if (
            typeof rawRelation.schema !== "string" ||
            typeof rawRelation.name !== "string"
          ) {
            complete = false;
            findings.push(
              "terminal catalog relation has no stable table identity",
            );
            continue;
          }
          const identity = `${rawRelation.schema}\u0000${rawRelation.name}`;
          let table = observedTables.get(identity);
          if (!table) {
            table = {
              schema: rawRelation.schema,
              name: rawRelation.name,
              columns: [],
            };
            observedTables.set(identity, table);
          }
          if (
            typeof rawRelation.column_name === "string" &&
            Number.isSafeInteger(rawRelation.ordinal)
          )
            table.columns.push({
              ordinal: Number(rawRelation.ordinal),
              name: rawRelation.column_name,
            });
        }
        const observedUniverse = [...observedTables.values()]
          .map((table) => ({
            schema: table.schema,
            name: table.name,
            columns: table.columns
              .sort((left, right) => left.ordinal - right.ordinal)
              .map((column) => column.name),
          }))
          .sort((left, right) =>
            left.schema < right.schema
              ? -1
              : left.schema > right.schema
                ? 1
                : left.name < right.name
                  ? -1
                  : left.name > right.name
                    ? 1
                    : 0,
          );
        const acceptedUniverse = expectedTables.map((table) => ({
          schema: table.schema,
          name: table.name,
          columns: table.columns,
        }));
        if (stableJson(observedUniverse) !== stableJson(acceptedUniverse)) {
          complete = false;
          findings.push(
            "terminal catalog table or column universe differs from the accepted data-image universe; uncaptured relations or columns remain HOLD",
          );
        }
      }
    }
    let dispositionMap: Map<string, TableDisposition> | undefined;
    if (Array.isArray(expectedTables) && expectedImages) {
      try {
        dispositionMap = readTableDispositions(
          this.facts,
          expectedImages,
          expectedTables as Array<Record<string, unknown>>,
        );
      } catch (error) {
        if (mode === "startup") throw error;
        findings.push(
          `table disposition profile is unavailable or invalid: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const invokedOperations = new Set(
      [...this.ledger.records.values()]
        .filter(
          (record) =>
            (record.kind === "ordinary" || record.kind === "contention") &&
            record.operationId &&
            record.sourcePath,
        )
        .map((record) => `${record.operationId}\u0000${record.sourcePath}`),
    );
    const afterTables: Array<Record<string, unknown>> = [];
    for (const item of Array.isArray(expectedTables) ? expectedTables : []) {
      assertObject(item, "accepted table image");
      if (monotonicNow() - started >= CAPTURE_MS) {
        if (mode === "startup")
          throw new NativeGuardError(
            "live data image capture exceeded the 30 second cap",
          );
        complete = false;
        findings.push("live data image capture exceeded the 30 second cap");
        break;
      }
      const schema = item.schema;
      const name = item.name;
      if (schema !== "public") {
        if (mode === "startup")
          throw new NativeGuardError(
            "accepted data image contains an unsupported nonpublic schema",
          );
        complete = false;
        findings.push(
          `unsupported nonpublic table omitted from terminal capture: ${String(schema)}.${String(name)}`,
        );
        afterTables.push({ schema, name, capture: "unsupported-schema" });
        continue;
      }
      let sqlText: string;
      try {
        sqlText = `SELECT to_jsonb(t)::text AS row FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)} AS t ORDER BY to_jsonb(t)::text COLLATE "C"`;
      } catch (error) {
        if (mode === "startup") throw error;
        complete = false;
        findings.push(
          `invalid terminal table identifier: ${String(schema)}.${String(name)}`,
        );
        afterTables.push({ schema, name, capture: "invalid-identifier" });
        continue;
      }
      const commandId = `data-image:${String(schema)}.${String(name)}`;
      let rows: readonly { row: unknown }[];
      try {
        const descriptor = nativeTableImageCommandDescriptor(
          String(schema),
          String(name),
        );
        if (
          descriptor.id !== commandId ||
          descriptor.sql !== sqlText ||
          digest(descriptor.sql) !== descriptor.sqlSha256 ||
          !Array.isArray(descriptor.parameterContract.parameters) ||
          descriptor.parameterContract.parameters.length !== 0
        )
          throw new NativeGuardError(
            "data-image command differs from the exact Root descriptor",
          );
        assertCommandParameterContract(
          this.facts,
          commandId,
          descriptor.parameterContractSha256,
        );
        this.allowedDataTables.set(commandId, sqlText);
        rows = await this.observer<{ row: unknown }>(commandId, []);
      } catch (error) {
        if (mode === "startup") throw error;
        complete = false;
        findings.push(
          `data image capture failed for ${commandId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        afterTables.push({ schema, name, capture: "failed" });
        continue;
      }
      const rawRows = rows.map((row) => row.row);
      if (rawRows.some((value) => typeof value !== "string")) {
        if (mode === "startup")
          throw new NativeGuardError(
            "live data image row is not canonical JSON text",
          );
        complete = false;
        findings.push(
          `live data image contains noncanonical row values for ${String(schema)}.${String(name)}`,
        );
        afterTables.push({
          schema,
          name,
          rowCount: rawRows.length,
          rows: rawRows,
          capture: "noncanonical-rows",
        });
        continue;
      }
      const actualRows = rawRows as string[];
      let ordered = true;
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
        ) {
          ordered = false;
          break;
        }
      }
      if (!ordered) {
        if (mode === "startup")
          throw new NativeGuardError(
            "live data image rows are not ordered by PostgreSQL C collation",
          );
        findings.push(
          `live data image rows are not ordered by PostgreSQL C collation for ${String(schema)}.${String(name)}`,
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
        const disposition = dispositionMap?.get(
          `${String(schema)}\u0000${String(name)}`,
        );
        if (!disposition) {
          findings.push(
            `terminal table has no validated disposition: ${String(schema)}.${String(name)}`,
          );
        } else {
          const evaluation = evaluateTableDisposition(
            disposition,
            item.rows as string[],
            actualRows,
            invokedOperations,
          );
          findings.push(
            ...evaluation.findings.map(
              (finding) => `${String(schema)}.${String(name)}: ${finding}`,
            ),
          );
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
            acceptedCatalogCapture: catalogRef,
            tableUniverseSha256: expectedImages?.tableUniverseSha256,
            tables: afterTables,
            captureComplete: complete,
            findings,
          }
        : undefined;
    const baselineDataChanged =
      !Array.isArray(expectedTables) ||
      stableJson(afterTables) !== stableJson(expectedTables);
    return {
      catalog: liveCatalog,
      catalogRef,
      dataImage: afterImage,
      baselineDataChanged,
      findings,
      complete,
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
    if (kind === "observer") {
      const record = this.ledger.records.get(query);
      if (!record)
        throw new NativeGuardError(
          "completed observer Query has no original ledger owner",
        );
      if (queryText(query) === IDENTITY_SQL) {
        assertObject(result[0], "observer identity result");
        this.observerBackendWitness = this.backendWitnessFromIdentity(
          result[0] as Record<string, unknown>,
          query,
        );
      }
      if (
        !this.observerBackendWitness ||
        query.state?.pid !== this.observerBackendWitness.pid
      )
        throw new NativeGuardError(
          "observer Query has no same-backend identity witness",
        );
      record.backendWitness = this.observerBackendWitness;
    }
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
    const caseLease = this.newCaseLease("probe", 15_000);
    const token: OperationToken = {
      kind: "probe",
      probeId,
      sourcePath: probe.sourcePath,
      caseLease,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let callbackRecord: CaseTaskRecord | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (callbackRecord) callbackRecord.timedOut = true;
        this.hold(
          "probe-deadline",
          `semantic probe exceeded 15 seconds: ${probeId}`,
        );
        caseLease.state = "expired";
        reject(new NativeGuardError("semantic probe case deadline expired"));
      }, 15_000);
    });
    try {
      const callbackTask = this.startCaseTask(caseLease, token, task);
      callbackRecord = callbackTask.record;
      const result = await Promise.race([callbackTask.promise, timeout]);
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
      this.closeCaseLease(caseLease);
      return result;
    } catch (error) {
      this.hold("semantic-probe", `semantic probe failed: ${probeId}`);
      throw error;
    } finally {
      this.closeCaseLease(caseLease);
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
    const caseLease = this.newCaseLease(
      kind,
      kind === "ordinary" ? 15_000 : 45_000,
    );
    const token: OperationToken = { kind, operationId, sourcePath, caseLease };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const caseMs = kind === "ordinary" ? 15_000 : 45_000;
    let callbackRecord: CaseTaskRecord | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (callbackRecord) callbackRecord.timedOut = true;
        this.hold(
          "application-deadline",
          `${kind} application case deadline expired`,
        );
        caseLease.state = "expired";
        reject(new NativeGuardError("application case deadline expired"));
      }, caseMs);
    });
    try {
      const callbackTask = this.startCaseTask(caseLease, token, task);
      callbackRecord = callbackTask.record;
      const result = await Promise.race([callbackTask.promise, timeout]);
      caseLease.assert(monotonicNow(), "commit");
      await this.drainCaseChildren(caseLease);
      if (caseLease.state === "live")
        caseLease.completeCallback(monotonicNow());
      await this.assertLive("work");
      await this.assertOwnedSessionInventory();
      this.closeCaseLease(caseLease);
      return result;
    } catch (error) {
      this.hold(
        "application-case",
        error instanceof Error ? error.message : "application case failed",
      );
      throw error;
    } finally {
      caseLease.close();
      if (timer) clearTimeout(timer);
    }
  }

  async observer<T>(
    commandId: string,
    values: readonly unknown[],
  ): Promise<readonly T[]> {
    if (
      (this.phase === "cleanup" && !this.terminalEvidenceCapture) ||
      this.phase === "closed"
    )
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
    await this.assertLive(this.terminalEvidenceCapture ? "cleanup" : "work");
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
    this.terminalStartedFromApplication = this.phase === "application";
    this.phase = "cleanup";
    if (!this.terminalStartedFromApplication && !this.holdCause)
      this.hold(
        "phase-close",
        "native guard closed before successful application phase",
      );
    if (this.holdCause)
      this.latchedCleanupDeadline = Math.min(
        this.holdCause.at + CLEANUP_MS,
        monotonicNow() + Math.max(0, this.grantCleanupUntil - Date.now()),
      );
    for (const lease of this.activeCaseLeases) lease.expire();
    this.cleanupPromise = this.finishPhaseAndCleanup();
    return this.cleanupPromise;
  }

  private async finishPhaseAndCleanup(): Promise<NativeGuardReceipt> {
    if (this.phase !== "closed") {
      this.terminalEvidenceCapture = true;
      try {
        const terminal = await this.verifyAcceptedCurrentCapture("terminal");
        this.terminalDataImage = terminal.dataImage;
        this.terminalCatalogRef = terminal.catalogRef;
        this.terminalCatalogObservation = terminal.catalog;
        this.terminalDataChanged = terminal.baselineDataChanged;
        this.terminalFindings = terminal.findings;
        this.terminalCaptureComplete = terminal.complete;
        if (!this.holdCause && !this.terminalStartedFromApplication)
          this.hold(
            "terminal-phase",
            "terminal capture occurred after the application phase had already closed",
          );
        if (terminal.findings.length > 0 && !this.holdCause)
          this.hold(
            "terminal-capture-findings",
            terminal.findings[0] ?? "terminal capture has findings",
          );
        if (!terminal.complete && !this.holdCause)
          this.hold(
            "terminal-capture-incomplete",
            "terminal live capture is incomplete",
          );
      } catch (error) {
        this.terminalFindings.push(
          error instanceof Error
            ? error.message
            : "terminal live capture failed",
        );
        this.terminalCaptureComplete = false;
        if (!this.holdCause)
          this.hold(
            "terminal-live-capture",
            error instanceof Error
              ? error.message
              : "terminal live capture failed",
          );
      } finally {
        this.terminalEvidenceCapture = false;
      }
    }
    this.holdCause ??= this.terminalStartedFromApplication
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
      if (!record.cancelRequested) {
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
      }
      if (!record.cancelAck) {
        this.hold(
          "cancel-unacknowledged",
          "original Query.cancel exposed no captured transport acknowledgement",
        );
        continue;
      }
      const cancelAck = record.cancelAck;
      if (!cancelAck) continue;
      const cancelAckOutcome = await outcome(() => cancelAck);
      if (cancelAckOutcome !== "resolved" || this.liveSockets.cancel.size !== 0)
        this.hold(
          "cancel-transport-close",
          "original CancelRequest did not resolve after its owned transport closed",
        );
      record.cancelOutcome = cancelAckOutcome;
    }
    const drainTasks: Promise<unknown>[] = [];
    for (const record of this.ledger.records.values())
      if (record.cancelAck) drainTasks.push(record.cancelAck);
    for (const record of pendingRecords) {
      drainTasks.push(record.settlement);
    }
    for (const record of this.ledger.records.values())
      if (record.reserveTask) drainTasks.push(record.reserveTask);
    for (const record of this.ledger.records.values())
      if (record.reservationReleaseTask)
        drainTasks.push(record.reservationReleaseTask);
    for (const transaction of this.transactions)
      if (transaction.outcome === "pending")
        drainTasks.push(transaction.promise);
    for (const callback of this.caseTasks) drainTasks.push(callback.promise);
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
      .snapshot((record) => this.reservationReleaseDisposition(record))
      .some((record) => record.outcome === "pending");
    const pendingTransaction = this.transactions.some(
      (transaction) => transaction.outcome === "pending",
    );
    const unsafeCaseTask = [...this.caseTasks].some(
      (callback) => callback.outcome === "pending" || callback.timedOut,
    );
    const querySnapshots = this.ledger.snapshot((record) =>
      this.reservationReleaseDisposition(record),
    );
    const unclassifiedReservation = querySnapshots.some(
      (record) => record.reservationRelease === "pending",
    );
    const unacknowledgedApplicationRelease = [
      ...this.ledger.records.values(),
    ].some(
      (record) =>
        (record.kind === "ordinary" || record.kind === "contention") &&
        !record.transaction &&
        record.reservationReleaseOutcome !== "resolved",
    );
    const reservationUnacknowledged =
      unclassifiedReservation || unacknowledgedApplicationRelease;
    const cancellationFailed = this.ledger
      .snapshot((record) => this.reservationReleaseDisposition(record))
      .some((record) => record.cancelOutcome === "rejected");
    const cancellationUnacknowledged = [...this.ledger.records.values()].some(
      (record) => record.cancelRequested && record.cancelOutcome !== "resolved",
    );
    const transportsClosed =
      this.liveSockets.client.size === 0 &&
      this.liveSockets.cancel.size === 0 &&
      this.liveSockets.observer.size === 0;
    if (!transportsClosed)
      this.hold(
        "transport-close",
        "owned native transport remains open after pool close",
      );
    if (
      pending ||
      pendingTransaction ||
      unsafeCaseTask ||
      reservationUnacknowledged ||
      cancellationFailed ||
      cancellationUnacknowledged ||
      !transportsClosed ||
      defaultDb !== "resolved" ||
      observer !== "resolved"
    )
      this.hold(
        "cleanup-unacknowledged",
        "original query, callback, transaction, or close acknowledgement is unresolved",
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
      !unsafeCaseTask &&
      !reservationUnacknowledged &&
      !cancellationFailed &&
      !cancellationUnacknowledged &&
      transportsClosed &&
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
    for (const lease of [...this.activeCaseLeases]) this.closeCaseLease(lease);
    this.phase = "closed";
    const receipt: NativeGuardReceipt = {
      status: this.holdCause ? "CLOSED_HOLD" : "CLOSED_AWAITING_REVIEW",
      purpose: this.purpose,
      runId: this.runId,
      processProfile: this.facts.processProfile,
      firstHold: this.holdCause,
      startedAt: this.startedAt,
      cleanupDeadline,
      queries: this.ledger.snapshot((record) =>
        this.reservationReleaseDisposition(record),
      ),
      transactions: this.transactions.map(
        ({
          scopeKind,
          operationId,
          probeId,
          startedAt,
          backendPid,
          outcome,
          backendWitness,
        }) => ({
          scopeKind,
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
      mutationDisposition:
        this.terminalCaptureComplete && this.terminalFindings.length === 0
          ? "validated-finite-table-dispositions; root-review-afterimage"
          : "not-accepted; retain-terminal-afterimage",
      baselineDataChanged: this.terminalDataChanged,
      terminalFindings: [...this.terminalFindings],
      terminalCaptureComplete: this.terminalCaptureComplete,
      catalogAfterRef: undefined,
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
        receipt.catalogAfterRef = catalogAfterRef;
        if (this.terminalDataImage)
          this.terminalDataImage.catalogCapture = catalogAfterRef;
        artifactRefs.push(catalogAfterRef);
      }
      if (this.terminalDataImage) {
        const dataName = this.terminalCaptureComplete
          ? "complete-data-images-after.json"
          : "terminal-data-capture.json";
        const dataBytes = Buffer.from(
          `${JSON.stringify(this.terminalDataImage, null, 2)}\n`,
          "utf8",
        );
        await this.writeArtifact(dataName, dataBytes);
        const dataRef = byteRef(dataName, dataBytes);
        if (this.terminalCaptureComplete) completeDataImagesAfterRef = dataRef;
        else
          receipt.artifacts = {
            ...receipt.artifacts,
            terminalDataCapture: dataRef,
          };
        artifactRefs.push(dataRef);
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
        ...receipt.artifacts,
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
