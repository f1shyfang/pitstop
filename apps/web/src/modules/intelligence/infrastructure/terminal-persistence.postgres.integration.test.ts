import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appendAudit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import {
  assertServiceCapability,
  requireServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import { userId } from "@/modules/identity/domain/ids";
import type { ResearchType } from "../application/research";
import type { ResearchProviderPorts } from "../application/research-worker";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { researchProviderConfigRevision } from "./provider-config";
import type { ProviderResult } from "./providers/shared";
import {
  type ClaimedResearchExecution,
  commitResearchTerminal,
  expireResearchTerminal,
} from "./research-terminal";
import { runIntelligenceWorkerWithCapabilityForTests } from "./worker-runtime";
import "./runtime";

const testDbRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  return { ...original, getDb: () => testDbRef.current as AppDb };
});

const fixtureUrlEnv = "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_DATABASE_URL";
const optInEnv = "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_CONFIRMED";
const targetName = "slowlane_test_intelligence_terminal_20261026";
const targetRole = "slowlane_test";
const targetHost = "127.0.0.1";
const targetPort = 55432;
const requiredAuthorityEnv = [
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_DATABASE_OID",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_SERVER_CIDR",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_SERVER_PORT",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_POSTMASTER_START",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_DATABASE_OWNER",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_SESSION_USER",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_CURRENT_USER",
  "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_SERVER_VERSION_NUM",
];
const environmentNames = [
  fixtureUrlEnv,
  optInEnv,
  ...requiredAuthorityEnv,
  "INTERNAL_JOB_TOKEN",
  "INTERNAL_JOB_SCOPES",
  "APP_ORIGIN",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "TEST_DATABASE_URL",
  "TEST_DATABASE_URL_UNPOOLED",
  "META_AD_LIBRARY_API_VERSION",
  "META_AD_LIBRARY_COUNTRIES",
  "META_AD_LIBRARY_RIGHTS_CONFIRMED",
  "META_AD_LIBRARY_ACCESS_TOKEN",
  "TAVILY_API_KEY",
  "INTELLIGENCE_RUNNER_ENABLED",
];
const authorityWasSupplied = environmentNames.some(
  (name) =>
    [fixtureUrlEnv, optInEnv, ...requiredAuthorityEnv].includes(name) &&
    process.env[name] !== undefined,
);
const nativeEnabled = process.env[optInEnv] === "1";
const nativeSuite = describe.skipIf(!nativeEnabled && !authorityWasSupplied);

const canonicalMigrations = [
  [
    "0000_create_users.sql",
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  ],
  [
    "0001_sudden_salo.sql",
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  ],
  [
    "0002_identity_foundation.sql",
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  ],
  [
    "0003_brand.sql",
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  ],
  [
    "0004_intelligence.sql",
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  ],
  [
    "0005_planning.sql",
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  ],
  [
    "0006_creative.sql",
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  ],
  [
    "0007_publishing.sql",
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
  ],
  [
    "0008_advertising.sql",
    "2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4",
  ],
  [
    "0009_performance.sql",
    "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
  ],
  [
    "0010_billing.sql",
    "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
  ],
  [
    "0011_provisioning.sql",
    "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
  ],
  [
    "0012_billing_resource_allocation_workspace_id_unique.sql",
    "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de",
  ],
] as const;
const billingTableNames = [
  "billing_accounts",
  "billing_workspace_links",
  "billing_catalog_versions",
  "billing_subscriptions",
  "billing_subscription_grant_schedules",
  "billing_provider_reconciliation_leases",
  "billing_checkout_intents",
  "billing_credit_lots",
  "billing_quotes",
  "billing_operations",
  "billing_allocations",
  "billing_ledger",
  "billing_usage_buckets",
  "billing_occupancy",
  "billing_resource_allocations",
  "billing_provider_inbox",
  "billing_feedback",
  "billing_media_quota_reservations",
  "billing_media_quota_deletions",
  "billing_provider_outbox",
  "billing_purchase_payments",
  "billing_purchase_effects",
  "billing_adjustments",
  "billing_referral_codes",
  "billing_referral_attributions",
  "billing_referral_commissions",
] as const;

const workLimitMs = 360_000;
const perCaseLimitMs = 150_000;
const sharedCleanupLimitMs = 20_000;
const connectLimitSeconds = 10;
const lockLimitMs = 110_000;
const statementLimitMs = 120_000;
const startedAt = performance.now();
const suiteDeadline = startedAt + workLimitMs;
const cleanupDeadline = suiteDeadline + sharedCleanupLimitMs;
let caseDeadline = suiteDeadline;
let activeCaseName = "setup";
let dispatchStopped = false;
const ownedWork: Promise<unknown>[] = [];
let admin: ReturnType<typeof postgres> | undefined;
let observer: ReturnType<typeof postgres> | undefined;
let appClient: ReturnType<typeof postgres> | undefined;
let appDb: AppDb | undefined;
let repository: IntelligenceRepository | undefined;
let appApplicationName: string | undefined;
let connectionIdentity: Record<string, unknown> | undefined;
let outgoingAttempts = 0;
let restored = false;
const cleanupFailures: unknown[] = [];
const savedEnv = new Map<string, PropertyDescriptor | undefined>();
let savedFetch: PropertyDescriptor | undefined;
let savedSocketConnect: PropertyDescriptor | undefined;

type Outcome<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: unknown };

function settled<T>(promise: Promise<T>): Promise<Outcome<T>> {
  const observed = promise.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (reason: unknown) => ({ status: "rejected" as const, reason }),
  );
  ownedWork.push(observed);
  return observed;
}

function assertTime(label: string) {
  const now = performance.now();
  if (dispatchStopped)
    throw new Error(`intelligence_terminal_dispatch_stopped:${label}`);
  if (now >= Math.min(suiteDeadline, caseDeadline))
    throw new Error(`intelligence_terminal_deadline_exceeded:${label}`);
}

async function within<T>(promise: Promise<T>, label: string): Promise<T> {
  assertTime(label);
  const remaining = Math.min(suiteDeadline, caseDeadline) - performance.now();
  if (remaining <= 0) throw new Error(`intelligence_terminal_timeout:${label}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`intelligence_terminal_timeout:${label}`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withinCleanup<T>(
  promise: Promise<T>,
  label: string,
): Promise<T> {
  const remaining = cleanupDeadline - performance.now();
  if (remaining <= 0)
    throw new Error(`intelligence_terminal_cleanup_timeout:${label}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`intelligence_terminal_cleanup_timeout:${label}`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function attemptCleanup<T>(
  promise: Promise<T>,
  label: string,
): Promise<T | undefined> {
  try {
    return await withinCleanup(promise, label);
  } catch (error) {
    cleanupFailures.push(error);
    return undefined;
  }
}

async function inCase<T>(name: string, work: () => Promise<T>): Promise<T> {
  assertTime(`case:${name}:start`);
  activeCaseName = name;
  const prior = caseDeadline;
  caseDeadline = Math.min(suiteDeadline, performance.now() + perCaseLimitMs);
  const promise = work();
  const outcome = settled(promise);
  try {
    const result = await within(outcome, `case:${name}`);
    if (result.status === "rejected") throw result.reason;
    return result.value;
  } catch (error) {
    dispatchStopped = true;
    throw error;
  } finally {
    caseDeadline = prior;
  }
}

function exactTargetUrl(): URL {
  const value = process.env[fixtureUrlEnv];
  if (!value) throw new Error("intelligence_terminal_target_url_required");
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== targetHost ||
    url.port !== String(targetPort) ||
    url.pathname !== `/${targetName}` ||
    decodeURIComponent(url.username) !== targetRole ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    [
      "DATABASE_URL",
      "DATABASE_URL_UNPOOLED",
      "TEST_DATABASE_URL",
      "TEST_DATABASE_URL_UNPOOLED",
    ].some((name) => value === process.env[name])
  )
    throw new Error("intelligence_terminal_target_url_invalid");
  return url;
}

function validateAuthorityEnvironment(): {
  expectedOid: number;
  expectedCidr: string;
  expectedPort: number;
  expectedPostmasterStart: string;
  expectedOwner: string;
  expectedSessionUser: string;
  expectedCurrentUser: string;
  expectedVersion: number;
} {
  if (process.env[optInEnv] !== "1")
    throw new Error("intelligence_terminal_opt_in_required");
  exactTargetUrl();
  for (const name of requiredAuthorityEnv)
    if (!process.env[name])
      throw new Error(`intelligence_terminal_authority_missing:${name}`);
  const expectedOid = Number(process.env[requiredAuthorityEnv[0]]);
  const expectedCidr = process.env[requiredAuthorityEnv[1]] ?? "";
  const expectedPort = Number(process.env[requiredAuthorityEnv[2]]);
  const expectedPostmasterStart = process.env[requiredAuthorityEnv[3]] ?? "";
  const expectedOwner = process.env[requiredAuthorityEnv[4]] ?? "";
  const expectedSessionUser = process.env[requiredAuthorityEnv[5]] ?? "";
  const expectedCurrentUser = process.env[requiredAuthorityEnv[6]] ?? "";
  const expectedVersion = Number(process.env[requiredAuthorityEnv[7]]);
  if (
    !Number.isSafeInteger(expectedOid) ||
    expectedOid <= 0 ||
    !/^127\.0\.0\.1\/(?:32)$/u.test(expectedCidr) ||
    !Number.isSafeInteger(expectedPort) ||
    expectedPort !== targetPort ||
    !expectedPostmasterStart ||
    expectedOwner !== targetRole ||
    expectedSessionUser !== targetRole ||
    expectedCurrentUser !== targetRole ||
    expectedVersion !== 180006
  )
    throw new Error("intelligence_terminal_authority_malformed");
  return {
    expectedOid,
    expectedCidr,
    expectedPort,
    expectedPostmasterStart,
    expectedOwner,
    expectedSessionUser,
    expectedCurrentUser,
    expectedVersion,
  };
}

function installExternalIoRestrictions() {
  savedFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  globalThis.fetch = async () => {
    outgoingAttempts += 1;
    throw new Error("intelligence_terminal_external_fetch_blocked");
  };
  savedSocketConnect = Object.getOwnPropertyDescriptor(
    net.Socket.prototype,
    "connect",
  );
  const originalConnect = net.Socket.prototype.connect;
  Object.defineProperty(net.Socket.prototype, "connect", {
    configurable: true,
    writable: true,
    value: function guardedConnect(this: net.Socket, ...args: unknown[]) {
      const first = args[0];
      const options =
        typeof first === "object" && first !== null
          ? (first as { host?: string; port?: number })
          : { port: first as number, host: args[1] as string | undefined };
      if (options.host !== targetHost || Number(options.port) !== targetPort) {
        outgoingAttempts += 1;
        throw new Error("intelligence_terminal_external_socket_blocked");
      }
      return Reflect.apply(originalConnect, this, args as never[]);
    },
  });
}

function restoreProcessState() {
  if (restored) return;
  restored = true;
  for (const [name, descriptor] of savedEnv) {
    if (descriptor) Object.defineProperty(process.env, name, descriptor);
    else delete process.env[name];
  }
  savedEnv.clear();
  if (savedFetch) Object.defineProperty(globalThis, "fetch", savedFetch);
  if (savedSocketConnect)
    Object.defineProperty(net.Socket.prototype, "connect", savedSocketConnect);
}

function saveEnvironment() {
  for (const name of environmentNames)
    savedEnv.set(name, Object.getOwnPropertyDescriptor(process.env, name));
}

function appName(purpose: string) {
  return `slowlane-int-terminal-${purpose}-${randomUUID().slice(0, 8)}`;
}

function makeNativeClient(applicationName: string) {
  assertTime(`connect:${applicationName}`);
  const url = exactTargetUrl();
  const remainingMs = Math.max(
    1,
    Math.min(suiteDeadline, caseDeadline) - performance.now(),
  );
  return postgres(url.toString(), {
    max: 1,
    prepare: false,
    connect_timeout: Math.max(
      1,
      Math.ceil(Math.min(connectLimitSeconds * 1000, remainingMs) / 1000),
    ),
    onnotice: () => {},
    connection: {
      application_name: applicationName,
      statement_timeout: Math.max(1, Math.min(statementLimitMs, remainingMs)),
      lock_timeout: Math.max(1, Math.min(lockLimitMs, remainingMs)),
    },
  });
}

function guardTx(tx: AppTx): AppTx {
  return new Proxy(tx, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "execute")
        return (...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:execute`);
          return Reflect.apply(
            value as (...values: unknown[]) => unknown,
            target,
            args,
          );
        };
      return typeof value === "function"
        ? (...args: unknown[]) => guardQuery(Reflect.apply(value, target, args))
        : value;
    },
  });
}

function guardQuery<T>(query: T): T {
  if (
    (typeof query !== "object" || query === null) &&
    typeof query !== "function"
  )
    return query;
  return new Proxy(query as object, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "then" && typeof value === "function")
        return (...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:lazy-query`);
          return Reflect.apply(value, target, args);
        };
      if (property === "execute" && typeof value === "function")
        return (...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:query-execute`);
          return Reflect.apply(value, target, args);
        };
      if (typeof value === "function")
        return (...args: unknown[]) =>
          guardQuery(Reflect.apply(value, target, args));
      return value;
    },
  }) as T;
}

function guardDb(db: AppDb): AppDb {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "transaction")
        return (callback: (tx: AppTx) => unknown, ...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:transaction`);
          return Reflect.apply(
            value as (...values: unknown[]) => unknown,
            target,
            [(tx: AppTx) => callback(guardTx(tx)), ...args],
          );
        };
      return typeof value === "function"
        ? (...args: unknown[]) => guardQuery(Reflect.apply(value, target, args))
        : value;
    },
  }) as AppDb;
}

function currentDb(): AppDb {
  if (!appDb) throw new Error("intelligence_terminal_db_not_ready");
  return appDb;
}

function currentClient() {
  if (!appClient) throw new Error("intelligence_terminal_client_not_ready");
  return appClient;
}

function currentRepository() {
  if (!repository)
    throw new Error("intelligence_terminal_repository_not_ready");
  return repository;
}

function issueCapability() {
  const token = "slowlane-int-terminal-fixture-service-token-0123456789";
  process.env.INTERNAL_JOB_TOKEN = token;
  process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
  return requireServiceCapability(
    new Request("http://127.0.0.1:3200/api/internal/intelligence", {
      headers: { authorization: `Bearer ${token}` },
    }),
    "intelligence.jobs.run",
  );
}

function billingSentinels() {
  const forbidden = async () => {
    throw new Error("fixture_forbidden_financial_port_call");
  };
  return {
    reserve: vi.fn(forbidden),
    capture: vi.fn(forbidden),
    release: vi.fn(forbidden),
    reconcile: vi.fn(forbidden),
  };
}

function providerResult(
  input: {
    outcome?: "succeeded" | "partial";
    externalId?: string;
    requestId?: string;
  } = {},
): ProviderResult {
  return {
    provider: "meta_ad_library",
    version: "v1.0",
    requestId: input.requestId ?? "fixture-correlation-is-not-metering",
    outcome: input.outcome ?? "succeeded",
    observations: input.externalId
      ? [
          {
            title: "Synthetic fixture observation",
            url: `https://www.facebook.com/ads/library/?id=${input.externalId}`,
            excerpt: "Synthetic test input; not a vendor or settlement record.",
            externalId: input.externalId,
            observedAt: null,
          },
        ]
      : [],
  };
}

async function fixture(input: { competitor?: boolean } = {}) {
  const db = currentDb();
  const repo = currentRepository();
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const nextOwnerId = randomUUID();
  const competitorId = randomUUID();
  const jobId = randomUUID();
  const configRevision = researchProviderConfigRevision("competitor_ads");
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into users(id,email,clerk_user_id)
      values (${ownerId},${`${jobId}.owner@fixture.invalid`},${`terminal-owner-${jobId}`}),
             (${nextOwnerId},${`${jobId}.next@fixture.invalid`},${`terminal-next-${jobId}`})
    `);
    await tx.execute(sql`
      insert into identity_workspaces(id,name,owner_user_id)
      values (${workspaceId},'Terminal persistence fixture',${ownerId})
    `);
    await tx.execute(sql`
      insert into identity_memberships(workspace_id,user_id)
      values (${workspaceId},${ownerId}),(${workspaceId},${nextOwnerId})
    `);
    if (input.competitor !== false)
      await tx.execute(sql`
        insert into intelligence_competitors(workspace_id,id,name,meta_page_id)
        values (${workspaceId},${competitorId},'Fixture competitor','123456789')
      `);
    await repo.queueResearchJob(tx as unknown as AppTxExecutor, {
      id: jobId,
      workspaceId,
      requestedBy: ownerId,
      type: "competitor_ads",
      provider: "meta_ad_library",
      configRevision,
      scopeHash: `terminal-${jobId}`,
      snapshots:
        input.competitor === false ? [] : [{ id: competitorId, version: 1 }],
      generation: 1,
      reservationId: `synthetic-reservation-marker-${jobId}`,
    });
  });
  return {
    workspaceId,
    ownerId,
    nextOwnerId,
    competitorId,
    jobId,
    configRevision,
  };
}

async function claim(input: {
  workspaceId: string;
  jobId: string;
  ownerId: string;
  configRevision?: string;
}) {
  const capability = issueCapability();
  return withServiceWorkspaceMutation(
    capability,
    { workspaceId: input.workspaceId, initiatorUserId: input.ownerId },
    "owner",
    (tx) =>
      currentRepository().claimResearchJob(
        tx as unknown as AppTxExecutor,
        input.workspaceId,
        input.jobId,
        input.configRevision,
      ),
  );
}

function executionFor(
  fixtureValue: Awaited<ReturnType<typeof fixture>>,
  claimed: NonNullable<Awaited<ReturnType<typeof claim>>>,
): ClaimedResearchExecution {
  if (!claimed.reservationId)
    throw new Error("fixture_claim_missing_reservation");
  return {
    workspaceId: fixtureValue.workspaceId,
    jobId: claimed.id,
    requestedBy: claimed.requested_by,
    provider: claimed.provider,
    type: claimed.type as ResearchType,
    reservationId: claimed.reservationId,
    attempt: claimed.attempt,
    fencingToken: claimed.fencingToken,
  };
}

async function terminalAudit(
  tx: AppTxExecutor,
  workspaceId: string,
  jobId: string,
  outcome: "succeeded" | "partial" | "failed" | "cancelled",
) {
  return appendAudit(tx as AppTx, {
    workspaceId: workspaceId as never,
    actorUserId: null,
    actorKind: "system",
    action: `intelligence.research.${outcome}`,
    targetType: "research_job",
    targetId: jobId,
    metadata: { outcome },
  });
}

async function terminal(
  fixtureValue: Awaited<ReturnType<typeof fixture>>,
  claimed: NonNullable<Awaited<ReturnType<typeof claim>>>,
  results?: Array<{
    result: ProviderResult;
    target?: { id: string; version: number };
  }>,
) {
  const capability = issueCapability();
  const execution = executionFor(fixtureValue, claimed);
  return currentDb().transaction((tx) =>
    commitResearchTerminal({
      capability,
      tx: tx as unknown as AppTxExecutor,
      repository: currentRepository(),
      execution,
      currentConfigRevision: () => fixtureValue.configRevision,
      results,
      digestSecret: "terminal-persistence-test-digest-key-32-bytes",
      audit: terminalAudit,
    }),
  );
}

async function raw<T>(text: string, values: unknown[] = []): Promise<T[]> {
  assertTime(`query:${activeCaseName}`);
  const client = currentClient();
  const result = await client.unsafe(text, values as never[]);
  return result as unknown as T[];
}

async function rawCleanup(text: string, values: unknown[] = []) {
  const client = currentClient();
  return client.unsafe(text, values as never[]);
}

async function snapshot(workspaceId: string, jobId: string) {
  const [job] = await raw<Record<string, unknown>>(
    `select workspace_id,id,requested_by,type,scope_hash,input_refs,provider,config_revision,state,attempt,fencing_token,lease_until,started_at,finished_at,safe_reason,provider_request_id,generation,billing_state,billing_reference from intelligence_research_jobs where workspace_id=$1 and id=$2`,
    [workspaceId, jobId],
  );
  const batches = await raw<Record<string, unknown>>(
    `select workspace_id,id,job_id,outcome,received_at,returned_count,inserted_count,incomplete_reason from intelligence_research_batches where workspace_id=$1 and job_id=$2 order by id`,
    [workspaceId, jobId],
  );
  const evidence = await raw<Record<string, unknown>>(
    `select e.workspace_id,e.id,e.kind,e.origin,e.provider,e.provider_version,e.external_id,e.identity_digest,e.current_revision,e.version,e.redacted_at,r.revision,r.excerpt,r.payload,r.reference_url,r.observed_at,r.captured_at,r.origin as revision_origin,r.provider as revision_provider,r.provider_version as revision_provider_version,r.external_id as revision_external_id,r.dedupe_digest from intelligence_evidence e left join intelligence_evidence_revisions r on r.workspace_id=e.workspace_id and r.evidence_id=e.id where e.workspace_id=$1 order by e.id,r.revision`,
    [workspaceId],
  );
  const observations = await raw<Record<string, unknown>>(
    `select o.workspace_id,o.batch_id,o.evidence_id,o.revision,o.target_type,o.target_id,o.competitor_id,o.target_version,o.captured_at from intelligence_batch_observations o join intelligence_research_batches b on b.workspace_id=o.workspace_id and b.id=o.batch_id where o.workspace_id=$1 and b.job_id=$2 order by o.batch_id,o.evidence_id,o.revision,o.target_id`,
    [workspaceId, jobId],
  );
  const receiptSources = await raw<Record<string, unknown>>(
    `select workspace_id,actor_id,operation,key,evidence_id,insight_id from intelligence_receipt_sources where workspace_id=$1 order by actor_id,operation,key,evidence_id`,
    [workspaceId],
  );
  const receipts = await raw<Record<string, unknown>>(
    `select workspace_id,actor_id,operation,key,input_digest,state,result,expires_at,created_at from intelligence_mutation_receipts where workspace_id=$1 order by actor_id,operation,key`,
    [workspaceId],
  );
  const insights = await raw<Record<string, unknown>>(
    `select workspace_id,id,kind,title,body,derivation,status,provider_metadata,version,created_at,updated_at from intelligence_insights where workspace_id=$1 order by id`,
    [workspaceId],
  );
  const insightSources = await raw<Record<string, unknown>>(
    `select workspace_id,insight_id,evidence_id,revision from intelligence_insight_sources where workspace_id=$1 order by insight_id,evidence_id,revision`,
    [workspaceId],
  );
  const generation = await raw<Record<string, unknown>>(
    `select workspace_id,generation,audience_set_version,updated_at from intelligence_workspace_state where workspace_id=$1 order by workspace_id`,
    [workspaceId],
  );
  const outbox = await raw<Record<string, unknown>>(
    `select id,workspace_id,generation,event_type,evidence_id,insight_id,destination,acknowledged_at,consumer_receipt_id,consumer_generation,attempts,safe_error,created_at from intelligence_invalidation_outbox where workspace_id=$1 order by id`,
    [workspaceId],
  );
  const audit = await raw<Record<string, unknown>>(
    `select id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata,created_at from identity_audit_events where workspace_id=$1 and target_id=$2 order by created_at,id`,
    [workspaceId, jobId],
  );
  const billingTables = await raw<Record<string, unknown>>(
    `${billingTableNames.map((name) => `select '${name}' as table_name,count(*)::int as count from ${name}`).join(" union all ")} order by table_name`,
  );
  if (
    billingTables.length !== billingTableNames.length ||
    billingTables.some((row) => Number(row.count) !== 0)
  )
    throw new Error("intelligence_terminal_billing_rows_present");
  return {
    job,
    batches,
    evidence,
    observations,
    receipts,
    receiptSources,
    insights,
    insightSources,
    generation,
    outbox,
    audit,
    billingTables,
  };
}

async function waitForBlocked(applicationName: string) {
  assertTime(`block-observation:${applicationName}`);
  if (!observer) throw new Error("intelligence_terminal_observer_missing");
  const deadline = Math.min(
    suiteDeadline,
    caseDeadline,
    performance.now() + lockLimitMs,
  );
  while (performance.now() < deadline) {
    assertTime(`block-observation:${applicationName}:poll`);
    const [row] = await observer`
      select pid,backend_start,application_name,wait_event_type,wait_event,state,query
      from pg_stat_activity
      where application_name=${applicationName}
    `;
    if (row?.wait_event_type === "Lock" && row.state === "active") return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `intelligence_terminal_lock_wait_unobserved:${applicationName}`,
  );
}

async function dbClock() {
  assertTime("database-clock-observation");
  if (!observer) throw new Error("intelligence_terminal_observer_missing");
  const [row] = await observer`select clock_timestamp() as now`;
  if (!row) throw new Error("intelligence_terminal_clock_missing");
  return new Date(row.now).getTime();
}

async function waitPastLease(execution: ClaimedResearchExecution) {
  assertTime("lease-expiry-observation");
  if (!observer) throw new Error("intelligence_terminal_observer_missing");
  const [lease] = await observer`
    select lease_until from intelligence_research_jobs
    where workspace_id=${execution.workspaceId} and id=${execution.jobId}
  `;
  if (!lease?.lease_until)
    throw new Error("intelligence_terminal_lease_missing");
  const leaseMs = new Date(lease.lease_until).getTime();
  const clockAtWait = await dbClock();
  if (clockAtWait >= leaseMs)
    throw new Error("intelligence_terminal_lease_not_live_at_wait_entry");
  const deadline = Math.min(suiteDeadline, caseDeadline);
  while (performance.now() < deadline) {
    assertTime("lease-clock-poll");
    const clock = await dbClock();
    if (clock > leaseMs) return { leaseMs, clockAtWait, clockAfter: clock };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("intelligence_terminal_database_clock_did_not_pass_lease");
}

function noFinancialCalls(billing: ReturnType<typeof billingSentinels>) {
  expect(billing.reserve).not.toHaveBeenCalled();
  expect(billing.capture).not.toHaveBeenCalled();
  expect(billing.release).not.toHaveBeenCalled();
  expect(billing.reconcile).not.toHaveBeenCalled();
}

async function checkCanonicalMigrationBytes() {
  const root = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../../",
  );
  for (const [name, expectedHash] of canonicalMigrations) {
    assertTime(`migration-read:${name}`);
    const bytes = await readFile(resolve(root, "apps/web/drizzle", name));
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== expectedHash)
      throw new Error(
        `intelligence_terminal_canonical_migration_hash_mismatch:${name}`,
      );
  }
}

async function applyCanonicalMigrations() {
  const root = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../../",
  );
  if (!admin) throw new Error("intelligence_terminal_migration_client_missing");
  for (const [name] of canonicalMigrations) {
    assertTime(`migration-apply:${name}`);
    const body = await readFile(
      resolve(root, "apps/web/drizzle", name),
      "utf8",
    );
    const statements = body
      .split(/-->\s*statement-breakpoint/u)
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) {
      assertTime(`migration-dispatch:${name}`);
      await admin.unsafe(statement);
    }
  }
}

describe("Intelligence terminal PostgreSQL fixture offline controls", () => {
  it("verifies literal canonical migration bytes before native setup", async () => {
    await checkCanonicalMigrationBytes();
  });

  it("pins all thirteen canonical migration filenames and hashes", () => {
    expect(canonicalMigrations).toHaveLength(13);
    expect(billingTableNames).toHaveLength(26);
    expect(canonicalMigrations.map(([name]) => name)).toEqual([
      "0000_create_users.sql",
      "0001_sudden_salo.sql",
      "0002_identity_foundation.sql",
      "0003_brand.sql",
      "0004_intelligence.sql",
      "0005_planning.sql",
      "0006_creative.sql",
      "0007_publishing.sql",
      "0008_advertising.sql",
      "0009_performance.sql",
      "0010_billing.sql",
      "0011_provisioning.sql",
      "0012_billing_resource_allocation_workspace_id_unique.sql",
    ]);
    for (const [, hash] of canonicalMigrations)
      expect(hash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("rejects absent, partial, malformed, override and password-bearing authority", () => {
    const prior = new Map(
      environmentNames.map((name) => [name, process.env[name]]),
    );
    try {
      for (const name of environmentNames) delete process.env[name];
      expect(() => validateAuthorityEnvironment()).toThrow(/opt_in_required/u);
      process.env[optInEnv] = "1";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /target_url_required/u,
      );
      process.env[fixtureUrlEnv] =
        `postgres://slowlane_test:secret@127.0.0.1:55432/${targetName}`;
      expect(() => validateAuthorityEnvironment()).toThrow(/url_invalid/u);
      process.env[fixtureUrlEnv] =
        `postgres://slowlane_test@127.0.0.1:55432/${targetName}?sslmode=disable`;
      expect(() => validateAuthorityEnvironment()).toThrow(/url_invalid/u);
      process.env[fixtureUrlEnv] =
        `postgres://slowlane_test@127.0.0.1:55432/${targetName}`;
      const [
        oidEnv,
        cidrEnv,
        portEnv,
        startEnv,
        ownerEnv,
        sessionEnv,
        currentEnv,
        versionEnv,
      ] = requiredAuthorityEnv;
      process.env[oidEnv] = "12345";
      process.env[cidrEnv] = "127.0.0.1/32";
      process.env[portEnv] = "55432";
      process.env[startEnv] = "2026-10-26 00:00:00+00";
      process.env[ownerEnv] = targetRole;
      process.env[sessionEnv] = targetRole;
      process.env[currentEnv] = targetRole;
      process.env[versionEnv] = "180006";
      expect(validateAuthorityEnvironment()).toMatchObject({
        expectedOid: 12345,
        expectedCidr: "127.0.0.1/32",
        expectedPort: targetPort,
        expectedOwner: targetRole,
        expectedSessionUser: targetRole,
        expectedCurrentUser: targetRole,
        expectedVersion: 180006,
      });
      process.env[cidrEnv] = "127.0.0.0/24";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /authority_malformed/u,
      );
      process.env[cidrEnv] = "127.0.0.1/32";
      process.env[portEnv] = "55433";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /authority_malformed/u,
      );
      process.env[portEnv] = "55432";
      process.env[versionEnv] = "170006";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /authority_malformed/u,
      );
      process.env[versionEnv] = "180006";
      process.env.DATABASE_URL = `postgres://slowlane_test@127.0.0.1:55432/${targetName}`;
      expect(() => validateAuthorityEnvironment()).toThrow(/url_invalid/u);
    } finally {
      for (const [name, value] of prior) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

nativeSuite(
  "Intelligence terminal persistence on guarded canonical PostgreSQL",
  () => {
    const token = "slowlane-int-terminal-fixture-service-token-0123456789";

    beforeAll(async () => {
      saveEnvironment();
      installExternalIoRestrictions();
      const authority = validateAuthorityEnvironment();
      const preflight = makeNativeClient(appName("preflight"));
      try {
        assertTime("target-identity-preflight");
        const [identity] = await within(
          preflight`
        select current_database() as database_name,
               session_user as session_user,
               current_user as current_user,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version_num,
               inet_server_addr()::text as server_address,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start,
               (inet_server_addr() <<= ${authority.expectedCidr}::cidr) as address_in_supplied_cidr
        from pg_database d where d.datname=current_database()
      `,
          "source and target preflight",
        );
        if (
          identity?.database_name !== targetName ||
          identity.session_user !== authority.expectedSessionUser ||
          identity.current_user !== authority.expectedCurrentUser ||
          Number(identity.database_oid) !== authority.expectedOid ||
          identity.database_owner !== authority.expectedOwner ||
          identity.version_num !== authority.expectedVersion ||
          Number(identity.server_port) !== authority.expectedPort ||
          identity.postmaster_start !== authority.expectedPostmasterStart ||
          identity.address_in_supplied_cidr !== true ||
          `${identity.server_address}/32` !== authority.expectedCidr
        )
          throw new Error("intelligence_terminal_target_identity_mismatch");
        connectionIdentity = identity as Record<string, unknown>;
        assertTime("fresh-inventory-preflight");
        const inventory = await within(
          preflight`
        select n.nspname,c.relname,c.relkind from pg_class c
        join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p','S','v','m','f')
          and c.relname not like 'pg_%' and c.relname <> 'sql_features'
        order by c.relname
      `,
          "fresh target inventory",
        );
        if (inventory.length)
          throw new Error("intelligence_terminal_target_not_fresh");
      } finally {
        await preflight.end({ timeout: 5 });
      }

      await checkCanonicalMigrationBytes();
      admin = makeNativeClient(appName("migrations"));
      await applyCanonicalMigrations();

      appApplicationName = appName("app");
      appClient = makeNativeClient(appApplicationName);
      appDb = guardDb(
        drizzle(appClient, { schema: dbSchema }) as unknown as AppDb,
      );
      testDbRef.current = appDb;
      observer = makeNativeClient(appName("observer"));
      repository = new IntelligenceRepository(async () => {
        throw new Error("intelligence_terminal_accidental_nested_transaction");
      });
      process.env.INTERNAL_JOB_TOKEN = token;
      process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
      process.env.APP_ORIGIN = "http://127.0.0.1:3200";
      process.env.META_AD_LIBRARY_API_VERSION = "v20.0";
      process.env.META_AD_LIBRARY_COUNTRIES = "US";
      process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED = "true";
      if (process.env.INTERNAL_JOB_TOKEN !== token)
        throw new Error("intelligence_terminal_service_binding_failed");
      expect(
        assertServiceCapability(issueCapability(), "intelligence.jobs.run"),
      ).toBeUndefined();
    }, 15_000);

    afterAll(async () => {
      caseDeadline = cleanupDeadline;
      for (const promise of ownedWork) {
        try {
          await withinCleanup(
            promise.then(
              () => undefined,
              () => undefined,
            ),
            "owned-work-drain",
          );
        } catch {
          break;
        }
      }
      let closeFailure: unknown;
      for (const client of [observer, appClient, admin]) {
        if (!client) continue;
        try {
          const remaining = Math.max(
            1,
            Math.min(5_000, cleanupDeadline - performance.now()),
          );
          await client.end({ timeout: Math.ceil(remaining / 1000) });
        } catch (error) {
          closeFailure ??= error;
        }
      }
      testDbRef.current = null;
      restoreProcessState();
      if (closeFailure)
        throw new Error("intelligence_terminal_cleanup_uncertain", {
          cause: closeFailure,
        });
      if (cleanupFailures.length)
        throw new Error("intelligence_terminal_owned_cleanup_uncertain", {
          cause: cleanupFailures[0],
        });
      if (outgoingAttempts !== 0)
        throw new Error(
          `intelligence_terminal_external_attempts:${outgoingAttempts}`,
        );
      if (performance.now() > cleanupDeadline)
        throw new Error("intelligence_terminal_cleanup_deadline_exceeded");
      if (connectionIdentity && connectionIdentity.database_name !== targetName)
        throw new Error("intelligence_terminal_target_identity_changed");
    }, 25_000);

    it("commits one synthetic discovery atomically with unknown settlement and no financial calls", async () => {
      await inCase("actual-worker-positive", async () => {
        const f = await fixture();
        let discoveries = 0;
        const billing = billingSentinels();
        const providerPorts: ResearchProviderPorts = {
          async discover(input) {
            discoveries += 1;
            const competitor = input.competitors[0];
            if (!competitor) throw new Error("fixture_competitor_unavailable");
            return {
              results: [
                {
                  target: {
                    id: competitor.id,
                    version: competitor.version,
                  },
                  result: providerResult({
                    externalId: `synthetic-${f.jobId}`,
                    requestId: `request-${f.jobId}`,
                  }),
                },
              ],
              verifiedUsageReferences: [],
            };
          },
        };
        const before = await snapshot(f.workspaceId, f.jobId);
        const result = await runIntelligenceWorkerWithCapabilityForTests(
          issueCapability(),
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
          { billing, schedulerEnabled: true, providerPorts },
        );
        expect(result).toMatchObject({ claimed: 1, completed: 1 });
        expect(discoveries).toBe(1);
        noFinancialCalls(billing);
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job).toMatchObject({
          state: "succeeded",
          attempt: 1,
          fencing_token: null,
          lease_until: null,
          billing_state: "unknown",
          billing_reference: `synthetic-reservation-marker-${f.jobId}`,
          provider_request_id: `request-${f.jobId}`,
        });
        expect(after.batches).toHaveLength(1);
        expect(after.batches[0]).toMatchObject({
          outcome: "succeeded",
          returned_count: 1,
          inserted_count: 1,
        });
        expect(after.evidence).toHaveLength(1);
        expect(after.observations).toHaveLength(1);
        expect(after.audit.map((row) => row.action)).toEqual([
          "intelligence.research.succeeded",
        ]);
        expect(after.billingTables).toEqual(before.billingTables);
        const rerun = await runIntelligenceWorkerWithCapabilityForTests(
          issueCapability(),
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
          { billing, schedulerEnabled: true, providerPorts },
        );
        expect(rerun.claimed).toBe(0);
        expect(discoveries).toBe(1);
        noFinancialCalls(billing);
        expect(await snapshot(f.workspaceId, f.jobId)).toEqual(after);
      });
    }, 160_000);

    it("persists partial and empty output truthfully without duplicating on repeat", async () => {
      await inCase("partial-and-empty", async () => {
        for (const [outcome, externalId, expectedInserted] of [
          ["partial", `partial-${randomUUID()}`, 1],
          ["succeeded", undefined, 0],
        ] as const) {
          const f = await fixture();
          const billing = billingSentinels();
          let discoveries = 0;
          const providerPorts: ResearchProviderPorts = {
            async discover(input) {
              discoveries += 1;
              return {
                results: [
                  {
                    target: input.competitors[0]
                      ? {
                          id: input.competitors[0].id,
                          version: input.competitors[0].version,
                        }
                      : undefined,
                    result: providerResult({ outcome, externalId }),
                  },
                ],
                verifiedUsageReferences: [],
              };
            },
          };
          const result = await runIntelligenceWorkerWithCapabilityForTests(
            issueCapability(),
            { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
            { billing, schedulerEnabled: true, providerPorts },
          );
          expect(result).toMatchObject({ claimed: 1, completed: 1 });
          const after = await snapshot(f.workspaceId, f.jobId);
          expect(after.job?.state).toBe(outcome);
          expect(after.job?.billing_state).toBe("unknown");
          expect(after.batches).toHaveLength(1);
          expect(after.batches[0]?.inserted_count).toBe(expectedInserted);
          expect(after.observations).toHaveLength(expectedInserted);
          expect(after.evidence).toHaveLength(expectedInserted);
          expect(after.audit).toHaveLength(1);
          expect(discoveries).toBe(1);
          noFinancialCalls(billing);
          await expect(
            terminal(
              f,
              {
                id: f.jobId,
                requested_by: f.ownerId,
                provider: "meta_ad_library",
                type: "competitor_ads",
                reservationId: `synthetic-reservation-marker-${f.jobId}`,
                attempt: 1,
                fencingToken: randomUUID(),
              } as never,
              [],
            ),
          ).resolves.toMatchObject({ committed: false });
          expect(await snapshot(f.workspaceId, f.jobId)).toEqual(after);
        }
      });
    }, 160_000);

    it("rejects every claimed tuple mismatch and wrong purpose before terminal writes", async () => {
      await inCase("claimed-tuple-negatives", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const execution = executionFor(f, claimed);
        const baseline = await snapshot(f.workspaceId, f.jobId);
        process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
        const wrongPurpose = serviceCapabilityForCli("identity.jobs.run");
        process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
        await expect(
          currentDb().transaction((tx) =>
            commitResearchTerminal({
              capability: wrongPurpose,
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution,
              currentConfigRevision: () => f.configRevision,
              results: [],
              digestSecret: "terminal-persistence-test-digest-key-32-bytes",
              audit: terminalAudit,
            }),
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        const initiallyDisabled = issueCapability();
        process.env.INTERNAL_JOB_SCOPES = "";
        try {
          await expect(
            currentDb().transaction((tx) =>
              commitResearchTerminal({
                capability: initiallyDisabled,
                tx: tx as unknown as AppTxExecutor,
                repository: currentRepository(),
                execution,
                currentConfigRevision: () => f.configRevision,
                results: [],
                digestSecret: "terminal-persistence-test-digest-key-32-bytes",
                audit: terminalAudit,
              }),
            ),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
        } finally {
          process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
        }
        expect(await snapshot(f.workspaceId, f.jobId)).toEqual(baseline);
        const mutate = [
          { ...execution, workspaceId: randomUUID() },
          { ...execution, jobId: randomUUID() },
          { ...execution, requestedBy: randomUUID() },
          { ...execution, provider: "wrong_provider" },
          { ...execution, type: "trends" as ResearchType },
          { ...execution, reservationId: "wrong-reservation" },
          { ...execution, attempt: 0 },
          { ...execution, fencingToken: randomUUID() },
        ];
        const foreign = await fixture();
        const foreignClaim = await claim({
          ...foreign,
          configRevision: foreign.configRevision,
        });
        if (!foreignClaim) throw new Error("foreign_fixture_claim_failed");
        const foreignBefore = await snapshot(
          foreign.workspaceId,
          foreign.jobId,
        );
        mutate.push({
          ...execution,
          workspaceId: foreign.workspaceId,
          jobId: foreign.jobId,
        });
        for (const badExecution of mutate) {
          const result = await currentDb().transaction((tx) =>
            commitResearchTerminal({
              capability: issueCapability(),
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution: badExecution,
              currentConfigRevision: () => f.configRevision,
              results: [],
              digestSecret: "terminal-persistence-test-digest-key-32-bytes",
              audit: terminalAudit,
            }),
          );
          expect(result).toMatchObject({ committed: false });
          expect(await snapshot(f.workspaceId, f.jobId)).toEqual(baseline);
          expect(await snapshot(foreign.workspaceId, foreign.jobId)).toEqual(
            foreignBefore,
          );
        }
      });
    }, 160_000);

    it("commits one exact terminal tuple once and ignores its repeat", async () => {
      await inCase("terminal-repeat-idempotency", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const result = [
          {
            target: { id: f.competitorId, version: 1 },
            result: providerResult({ externalId: `repeat-${f.jobId}` }),
          },
        ];
        expect(await terminal(f, claimed, result)).toMatchObject({
          committed: true,
          outcome: "succeeded",
        });
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(await terminal(f, claimed, result)).toMatchObject({
          committed: false,
        });
        expect(await snapshot(f.workspaceId, f.jobId)).toEqual(after);
        const billing = billingSentinels();
        let discoveries = 0;
        const secondPass = await runIntelligenceWorkerWithCapabilityForTests(
          issueCapability(),
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
          {
            billing,
            schedulerEnabled: true,
            providerPorts: {
              async discover() {
                discoveries += 1;
                return { results: [], verifiedUsageReferences: [] };
              },
            },
          },
        );
        expect(secondPass.claimed).toBe(0);
        expect(discoveries).toBe(0);
        noFinancialCalls(billing);
        expect(await snapshot(f.workspaceId, f.jobId)).toEqual(after);
      });
    }, 160_000);

    it("preserves the existing joined and truncated request correlation", async () => {
      await inCase("request-correlation-bookkeeping", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const firstRequest = "first-".repeat(60);
        const secondRequest = "second-request-id";
        const result = await terminal(f, claimed, [
          {
            result: providerResult({ requestId: firstRequest }),
            target: { id: f.competitorId, version: 1 },
          },
          {
            result: providerResult({ requestId: secondRequest }),
            target: { id: f.competitorId, version: 1 },
          },
        ]);
        expect(result).toMatchObject({ committed: true, outcome: "succeeded" });
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job?.provider_request_id).toBe(
          `${firstRequest},${secondRequest}`.slice(0, 256),
        );
        expect(after.job?.billing_state).toBe("unknown");
        expect(after.batches).toMatchObject([
          { returned_count: 0, inserted_count: 0 },
        ]);
        expect(after.observations).toEqual([]);
        expect(after.audit).toHaveLength(1);
      });
    }, 160_000);

    it("cancels after competitor input or current configuration changes", async () => {
      await inCase("input-and-config-invalidation", async () => {
        const inputFixture = await fixture();
        const inputClaim = await claim({
          ...inputFixture,
          configRevision: inputFixture.configRevision,
        });
        if (!inputClaim) throw new Error("input_fixture_claim_failed");
        // This direct version bump is fixture corruption used to exercise the
        // production terminal guard, not Identity authorization evidence.
        await raw(
          `update intelligence_competitors set version=version+1 where workspace_id=$1 and id=$2`,
          [inputFixture.workspaceId, inputFixture.competitorId],
        );
        const inputResult = await terminal(inputFixture, inputClaim, [
          {
            target: { id: inputFixture.competitorId, version: 1 },
            result: providerResult({
              externalId: `input-change-${inputFixture.jobId}`,
            }),
          },
        ]);
        expect(inputResult).toMatchObject({
          committed: true,
          outcome: "cancelled",
        });
        const inputAfter = await snapshot(
          inputFixture.workspaceId,
          inputFixture.jobId,
        );
        expect(inputAfter.job).toMatchObject({
          state: "cancelled",
          safe_reason: "inputs_changed",
          billing_state: "unknown",
        });
        expect(inputAfter.batches).toEqual([]);
        expect(inputAfter.evidence).toEqual([]);
        expect(inputAfter.observations).toEqual([]);
        expect(inputAfter.audit).toHaveLength(1);

        const configFixture = await fixture();
        const configClaim = await claim({
          ...configFixture,
          configRevision: configFixture.configRevision,
        });
        if (!configClaim) throw new Error("config_fixture_claim_failed");
        const configResult = await currentDb().transaction((tx) =>
          commitResearchTerminal({
            capability: issueCapability(),
            tx: tx as unknown as AppTxExecutor,
            repository: currentRepository(),
            execution: executionFor(configFixture, configClaim),
            currentConfigRevision: () =>
              `${configFixture.configRevision}-changed`,
            results: [
              {
                target: { id: configFixture.competitorId, version: 1 },
                result: providerResult({
                  externalId: `config-change-${configFixture.jobId}`,
                }),
              },
            ],
            digestSecret: "terminal-persistence-test-digest-key-32-bytes",
            audit: terminalAudit,
          }),
        );
        expect(configResult).toMatchObject({
          committed: true,
          outcome: "cancelled",
        });
        const configAfter = await snapshot(
          configFixture.workspaceId,
          configFixture.jobId,
        );
        expect(configAfter.job).toMatchObject({
          state: "cancelled",
          safe_reason: "config_changed",
          billing_state: "unknown",
        });
        expect(configAfter.batches).toEqual([]);
        expect(configAfter.evidence).toEqual([]);
        expect(configAfter.observations).toEqual([]);
        expect(configAfter.audit).toHaveLength(1);
      });
    }, 160_000);

    it("records a provider failure as unknown bookkeeping once", async () => {
      await inCase("failure-reason-terminal", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const execution = executionFor(f, claimed);
        const finish = () =>
          currentDb().transaction((tx) =>
            commitResearchTerminal({
              capability: issueCapability(),
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution,
              currentConfigRevision: () => f.configRevision,
              failureReason: "synthetic_provider_failure",
              digestSecret: "terminal-persistence-test-digest-key-32-bytes",
              audit: terminalAudit,
            }),
          );
        expect(await finish()).toMatchObject({
          committed: true,
          outcome: "failed",
        });
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job).toMatchObject({
          state: "failed",
          safe_reason: "synthetic_provider_failure",
          billing_state: "unknown",
          fencing_token: null,
          lease_until: null,
        });
        expect(after.batches).toEqual([]);
        expect(after.evidence).toEqual([]);
        expect(after.observations).toEqual([]);
        expect(after.audit).toHaveLength(1);
        expect(await finish()).toMatchObject({ committed: false });
        expect(await snapshot(f.workspaceId, f.jobId)).toEqual(after);
      });
    }, 160_000);

    it("rechecks disabled service scope after the genuine workspace lock wait", async () => {
      await inCase("capability-recheck-after-lock", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const execution = executionFor(f, claimed);
        const blocker = makeNativeClient(appName("scope-blocker"));
        const appNameWaiting = appName("scope-waiter");
        let release!: () => void;
        let locked!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const ready = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const blockerOutcome = settled(
          blocker.begin(async (tx) => {
            assertTime("workspace-blocker-dispatch");
            await tx`select id from identity_workspaces where id=${f.workspaceId} for update`;
            locked();
            await gate;
          }),
        );
        let terminalOutcome: Promise<Outcome<unknown>> | undefined;
        let waitingClient: ReturnType<typeof postgres> | undefined;
        try {
          await within(ready, "workspace blocker ready");
          waitingClient = makeNativeClient(appNameWaiting);
          const waitingDb = guardDb(
            drizzle(waitingClient, { schema: dbSchema }) as unknown as AppDb,
          );
          terminalOutcome = settled(
            waitingDb.transaction((tx) =>
              commitResearchTerminal({
                capability: issueCapability(),
                tx: tx as unknown as AppTxExecutor,
                repository: currentRepository(),
                execution,
                currentConfigRevision: () => f.configRevision,
                results: [],
                digestSecret: "terminal-persistence-test-digest-key-32-bytes",
                audit: terminalAudit,
              }),
            ),
          );
          const blocked = await within(
            waitForBlocked(appNameWaiting),
            "terminal lock wait",
          );
          expect(blocked.application_name).toBe(appNameWaiting);
          expect(Number(blocked.pid)).toBeGreaterThan(0);
          expect(blocked.backend_start).toBeTruthy();
          expect(blocked.query).toMatch(/identity_workspaces.*for update/iu);
          process.env.INTERNAL_JOB_SCOPES = "";
          release();
          expect(
            await within(terminalOutcome, "capability recheck drain"),
          ).toMatchObject({
            status: "rejected",
            reason: { code: "FORBIDDEN" },
          });
        } finally {
          release();
          await attemptCleanup(blockerOutcome, "blocker drain");
          if (terminalOutcome)
            await attemptCleanup(terminalOutcome, "terminal wait cleanup");
          if (waitingClient)
            await attemptCleanup(
              waitingClient.end({ timeout: 5 }),
              "scope waiter close",
            );
          await attemptCleanup(
            blocker.end({ timeout: 5 }),
            "scope blocker close",
          );
          process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
        }
        expect(await snapshot(f.workspaceId, f.jobId)).toMatchObject({
          job: { state: "running" },
          batches: [],
          observations: [],
          audit: [],
        });
      });
    }, 160_000);

    it("cancels an in-flight execution after real Identity ownership transfer", async () => {
      await inCase("identity-transfer-in-flight", async () => {
        const f = await fixture();
        let releaseDiscovery!: () => void;
        let discoveryStarted!: () => void;
        const discoveryGate = new Promise<void>((resolve) => {
          releaseDiscovery = resolve;
        });
        const started = new Promise<void>((resolve) => {
          discoveryStarted = resolve;
        });
        const billing = billingSentinels();
        let discoveries = 0;
        const providerPorts: ResearchProviderPorts = {
          async discover() {
            discoveries += 1;
            discoveryStarted();
            await discoveryGate;
            return {
              results: [
                {
                  target: { id: f.competitorId, version: 1 },
                  result: providerResult({ externalId: `transfer-${f.jobId}` }),
                },
              ],
              verifiedUsageReferences: [],
            };
          },
        };
        const workerOutcome = settled(
          runIntelligenceWorkerWithCapabilityForTests(
            issueCapability(),
            { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
            { billing, schedulerEnabled: true, providerPorts },
          ),
        );
        try {
          await within(started, "provider in-flight");
          const actor = {
            userId: userId(f.ownerId),
            clerkUserId: `terminal-owner-${f.jobId}`,
            sessionId: `terminal-transfer-${f.jobId}`,
          } as Actor;
          const transfer = await transferOwnershipWithDb(
            currentDb(),
            actor,
            f.workspaceId,
            f.nextOwnerId,
            1,
          );
          expect(transfer).toMatchObject({
            workspaceId: f.workspaceId,
            ownerUserId: f.nextOwnerId,
            version: 2,
          });
          releaseDiscovery();
          const result = await within(
            workerOutcome,
            "post-transfer worker drain",
          );
          expect(result.status).toBe("fulfilled");
          expect(discoveries).toBe(1);
          expect(await snapshot(f.workspaceId, f.jobId)).toMatchObject({
            job: {
              state: "cancelled",
              safe_reason: "initiator_revoked",
              billing_state: "unknown",
              fencing_token: null,
              lease_until: null,
            },
            batches: [],
            evidence: [],
            observations: [],
          });
          expect(
            (await snapshot(f.workspaceId, f.jobId)).audit.map(
              (row) => row.action,
            ),
          ).toContain("intelligence.research.cancelled");
          const transferAudits = await raw<Record<string, unknown>>(
            `select action,target_type,target_id,metadata from identity_audit_events where workspace_id=$1 and action='identity.ownership.transferred' order by created_at,id`,
            [f.workspaceId],
          );
          expect(transferAudits).toMatchObject([
            {
              action: "identity.ownership.transferred",
              target_type: "workspace",
              target_id: f.workspaceId,
            },
          ]);
          noFinancialCalls(billing);
          await expect(
            claim({ ...f, configRevision: f.configRevision }),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          const secondPass = await runIntelligenceWorkerWithCapabilityForTests(
            issueCapability(),
            { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
            { billing, schedulerEnabled: true, providerPorts },
          );
          expect(secondPass.claimed).toBe(0);
          expect(discoveries).toBe(1);
          noFinancialCalls(billing);
        } finally {
          releaseDiscovery();
          await attemptCleanup(workerOutcome, "provider worker cleanup");
        }
      });
    }, 160_000);

    it("waits past the exact real lease before expiry bookkeeping", async () => {
      await inCase("post-wait-lease-expiry", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const execution = executionFor(f, claimed);
        const blocker = makeNativeClient(appName("expiry-blocker"));
        const waiterName = appName("expiry-waiter");
        let release!: () => void;
        let locked!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const ready = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const blockerOutcome = settled(
          blocker.begin(async (tx) => {
            assertTime("expiry-blocker-dispatch");
            await tx`select id from identity_workspaces where id=${f.workspaceId} for update`;
            locked();
            await gate;
          }),
        );
        let commitOutcome: Promise<Outcome<unknown>> | undefined;
        let waiter: ReturnType<typeof postgres> | undefined;
        try {
          await within(ready, "expiry blocker ready");
          waiter = makeNativeClient(waiterName);
          const waiterDb = guardDb(
            drizzle(waiter, { schema: dbSchema }) as unknown as AppDb,
          );
          commitOutcome = settled(
            waiterDb.transaction((tx) =>
              commitResearchTerminal({
                capability: issueCapability(),
                tx: tx as unknown as AppTxExecutor,
                repository: currentRepository(),
                execution,
                currentConfigRevision: () => f.configRevision,
                results: [
                  {
                    result: providerResult({
                      externalId: `expired-${f.jobId}`,
                    }),
                  },
                ],
                digestSecret: "terminal-persistence-test-digest-key-32-bytes",
                audit: terminalAudit,
              }),
            ),
          );
          const blocked = await within(
            waitForBlocked(waiterName),
            "expiry terminal waits",
          );
          expect(blocked.application_name).toBe(waiterName);
          expect(blocked.wait_event_type).toBe("Lock");
          expect(Number(blocked.pid)).toBeGreaterThan(0);
          expect(blocked.backend_start).toBeTruthy();
          expect(blocked.query).toMatch(/identity_workspaces.*for update/iu);
          const leaseWait = await waitPastLease(execution);
          release();
          expect(
            await within(commitOutcome, "expired terminal drain"),
          ).toMatchObject({ status: "fulfilled", value: { committed: false } });
          expect(leaseWait.clockAfter).toBeGreaterThan(leaseWait.leaseMs);
        } finally {
          release();
          await attemptCleanup(blockerOutcome, "expiry blocker drain");
          if (commitOutcome)
            await attemptCleanup(commitOutcome, "expiry terminal cleanup");
          if (waiter)
            await attemptCleanup(
              waiter.end({ timeout: 5 }),
              "expiry waiter close",
            );
          await attemptCleanup(
            blocker.end({ timeout: 5 }),
            "expiry blocker close",
          );
        }
        const beforeExpire = await snapshot(f.workspaceId, f.jobId);
        expect(beforeExpire.job).toMatchObject({
          state: "running",
          billing_state: "reserved",
        });
        expect(beforeExpire.batches).toHaveLength(0);
        const expired = await currentDb().transaction((tx) =>
          expireResearchTerminal({
            capability: issueCapability(),
            tx: tx as unknown as AppTxExecutor,
            repository: currentRepository(),
            execution,
            audit: terminalAudit,
          }),
        );
        expect(expired).toBe(true);
        expect(
          await currentDb().transaction((tx) =>
            expireResearchTerminal({
              capability: issueCapability(),
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution,
              audit: terminalAudit,
            }),
          ),
        ).toBe(false);
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job).toMatchObject({
          state: "failed",
          safe_reason: "interrupted",
          billing_state: "unknown",
          fencing_token: null,
          lease_until: null,
        });
        expect(after.audit).toHaveLength(1);
      });
    }, 160_000);

    it("rolls the whole correction family back when the actual final lease CAS loses", async () => {
      await inCase("final-fence-rollback", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const execution = executionFor(f, claimed);
        const evidenceId = randomUUID();
        const insightId = randomUUID();
        const externalId = `correction-${f.jobId}`;
        const requestKey = `receipt-${f.jobId}`;
        const firstReturned = await raw<{ current_revision: number }>(
          `insert into intelligence_evidence(workspace_id,id,kind,origin,provider,provider_version,external_id) values ($1,$2,'competitor_ad','provider','meta_ad_library','v1.0',$3) returning current_revision`,
          [f.workspaceId, evidenceId, externalId],
        );
        expect(firstReturned).toHaveLength(1);
        await raw(
          `insert into intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,origin,provider,provider_version,external_id) values ($1,$2,1,'prior accepted excerpt','https://fixture.invalid/prior','provider','meta_ad_library','v1.0',$3)`,
          [f.workspaceId, evidenceId, externalId],
        );
        await raw(
          `insert into intelligence_insights(workspace_id,id,kind,title,body,derivation,status,version) values ($1,$2,'customer','Accepted correction input','Prior body','provider','accepted',1)`,
          [f.workspaceId, insightId],
        );
        await raw(
          `insert into intelligence_insight_sources(workspace_id,insight_id,evidence_id,revision) values ($1,$2,$3,1)`,
          [f.workspaceId, insightId, evidenceId],
        );
        await raw(
          `insert into intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at) values ($1,$2,'research.create',$3,'fixture-digest','committed',jsonb_build_object('id',$4::text),now()+interval '1 day')`,
          [f.workspaceId, f.ownerId, requestKey, f.jobId],
        );

        const lockKey = randomUUID().replaceAll("-", "");
        const firstKey = Number.parseInt(lockKey.slice(0, 7), 16) & 0x7fffffff;
        const secondKey =
          Number.parseInt(lockKey.slice(7, 14), 16) & 0x7fffffff;
        const suffix = lockKey.slice(14, 24);
        const triggerName = `fixture_terminal_gate_${suffix}`;
        const functionName = `fixture_terminal_gate_fn_${suffix}`;
        await raw(
          `create function ${functionName}() returns trigger language plpgsql as $fixture$ begin if new.workspace_id='${f.workspaceId}'::uuid and new.job_id='${f.jobId}'::uuid then perform pg_advisory_xact_lock(${firstKey},${secondKey}); end if; return new; end $fixture$`,
        );
        await raw(
          `create trigger ${triggerName} before update of inserted_count on intelligence_research_batches for each row execute function ${functionName}()`,
        );
        const gateClient = makeNativeClient(appName("fence-gate"));
        let gateLocked = false;
        let terminalOutcome: Promise<Outcome<unknown>> | undefined;
        let before: Awaited<ReturnType<typeof snapshot>> | undefined;
        try {
          assertTime("final-fence-gate-acquire");
          await gateClient`select pg_advisory_lock(${firstKey},${secondKey})`;
          gateLocked = true;
          before = await snapshot(f.workspaceId, f.jobId);
          const dispatchClock = await dbClock();
          const dispatchLease = new Date(
            String(before.job?.lease_until),
          ).getTime();
          if (!Number.isFinite(dispatchLease) || dispatchClock >= dispatchLease)
            throw new Error(
              "intelligence_terminal_lease_not_live_at_final_cas_entry",
            );
          const call = currentDb().transaction((tx) =>
            commitResearchTerminal({
              capability: issueCapability(),
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution,
              currentConfigRevision: () => f.configRevision,
              results: [
                {
                  result: {
                    ...providerResult({ externalId }),
                    observations: [
                      {
                        title: "Changed accepted source",
                        url: "https://fixture.invalid/corrected",
                        excerpt: "New provider observation must roll back.",
                        externalId,
                        observedAt: null,
                      },
                    ],
                  },
                  target: { id: f.competitorId, version: 1 },
                },
              ],
              digestSecret: "terminal-persistence-test-digest-key-32-bytes",
              audit: terminalAudit,
            }),
          );
          terminalOutcome = settled(call);
          if (!appApplicationName)
            throw new Error("intelligence_terminal_app_name_missing");
          const blocked = await within(
            waitForBlocked(appApplicationName),
            "final fence gate wait",
          );
          expect(blocked.wait_event).toMatch(/advisory/u);
          expect(blocked.application_name).toBe(appApplicationName);
          expect(Number(blocked.pid)).toBeGreaterThan(0);
          expect(blocked.backend_start).toBeTruthy();
          expect(blocked.query).toMatch(
            /update\s+intelligence_research_batches\s+set\s+inserted_count/iu,
          );
          const leaseWait = await waitPastLease(execution);
          expect(leaseWait.leaseMs).toBe(dispatchLease);
          expect(leaseWait.clockAtWait).toBeLessThan(leaseWait.leaseMs);
          expect(before.job).toMatchObject({
            state: "running",
            billing_state: "reserved",
          });
          expect(before.evidence).toHaveLength(1);
          expect(before.insights).toMatchObject([
            { status: "accepted", version: 1 },
          ]);
          await gateClient`select pg_advisory_unlock(${firstKey},${secondKey})`;
          gateLocked = false;
          expect(
            await within(terminalOutcome, "final fence CAS drain"),
          ).toMatchObject({
            status: "rejected",
            reason: { message: "research_terminal_fence_lost" },
          });
        } finally {
          if (gateLocked)
            await attemptCleanup(
              gateClient`select pg_advisory_unlock(${firstKey},${secondKey})`,
              "final fence gate release",
            );
          let terminalSettled = !terminalOutcome;
          if (terminalOutcome)
            terminalSettled =
              (await attemptCleanup(
                terminalOutcome,
                "final fence terminal settlement",
              )) !== undefined;
          if (terminalSettled) {
            await attemptCleanup(
              rawCleanup(
                `drop trigger if exists ${triggerName} on intelligence_research_batches`,
              ),
              "drop final fence trigger",
            );
            await attemptCleanup(
              rawCleanup(`drop function if exists ${functionName}()`),
              "drop final fence function",
            );
          }
          await attemptCleanup(
            gateClient.end({ timeout: 5 }),
            "final fence gate close",
          );
        }
        if (!before)
          throw new Error("intelligence_terminal_final_fence_snapshot_missing");
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job).toMatchObject({
          state: "running",
          billing_state: "reserved",
          fencing_token: execution.fencingToken,
        });
        expect(after.batches).toEqual([]);
        expect(after.evidence).toEqual(before.evidence);
        expect(after.observations).toEqual([]);
        expect(after.receiptSources).toEqual([]);
        expect(after.receipts).toEqual(before.receipts);
        expect(after.insights).toMatchObject([
          { id: insightId, status: "accepted", version: 1 },
        ]);
        expect(after.insightSources).toEqual(before.insightSources);
        expect(after.generation).toEqual(before.generation);
        expect(after.outbox).toEqual(before.outbox);
        expect(after.audit).toEqual([]);
        expect(after.billingTables).toEqual(before.billingTables);
      });
    }, 160_000);

    it("rolls every terminal family back when the caller AppTx throws after terminal writes", async () => {
      await inCase("caller-app-tx-rollback", async () => {
        const f = await fixture();
        const claimed = await claim({ ...f, configRevision: f.configRevision });
        if (!claimed) throw new Error("fixture_claim_failed");
        const before = await snapshot(f.workspaceId, f.jobId);
        await expect(
          currentDb().transaction(async (tx) => {
            const result = await commitResearchTerminal({
              capability: issueCapability(),
              tx: tx as unknown as AppTxExecutor,
              repository: currentRepository(),
              execution: executionFor(f, claimed),
              currentConfigRevision: () => f.configRevision,
              results: [
                {
                  result: providerResult({ externalId: `rollback-${f.jobId}` }),
                },
              ],
              digestSecret: "terminal-persistence-test-digest-key-32-bytes",
              audit: terminalAudit,
            });
            expect(result).toMatchObject({
              committed: true,
              outcome: "succeeded",
            });
            throw new Error("fixture_after_terminal_sentinel");
          }),
        ).rejects.toThrow("fixture_after_terminal_sentinel");
        const after = await snapshot(f.workspaceId, f.jobId);
        expect(after.job).toMatchObject({
          state: "running",
          billing_state: "reserved",
          fencing_token: claimed.fencingToken,
        });
        expect(after.batches).toEqual([]);
        expect(after.evidence).toEqual([]);
        expect(after.observations).toEqual([]);
        expect(after.receipts).toEqual(before.receipts);
        expect(after.receiptSources).toEqual(before.receiptSources);
        expect(after.insights).toEqual(before.insights);
        expect(after.generation).toEqual(before.generation);
        expect(after.outbox).toEqual(before.outbox);
        expect(after.audit).toEqual([]);
        expect(after.billingTables).toEqual(before.billingTables);
      });
    }, 160_000);
  },
);
