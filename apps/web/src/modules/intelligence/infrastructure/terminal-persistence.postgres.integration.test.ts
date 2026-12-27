import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import dgram from "node:dgram";
import dns from "node:dns";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import { createRequire } from "node:module";
import * as net from "node:net";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  afterAll,
  beforeAll,
  describe,
  it,
  vi,
  expect as vitestExpect,
} from "vitest";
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
import { assertCreativeDeletionTestTarget } from "@/test/creative-deletion-native-target";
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
const rootPreflightEnv = "SLOWLANE_TEST_INTELLIGENCE_TERMINAL_ROOT_PREFLIGHT";
const targetName = "slowlane_test_intelligence_terminal_20261026";
const targetRole = "slowlane_test";
const targetHost = "127.0.0.1";
const targetPort = 55432;
const literalTargetUrl = `postgres://${targetRole}@${targetHost}:${targetPort}/${targetName}`;
const checkoutRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../",
);
const webRoot = resolve(checkoutRoot, "apps/web");
const pinnedPnpmExecutable =
  "/workspace/slowlane-toolchain/node_modules/pnpm/pnpm";
const pinnedPnpmRoot = dirname(pinnedPnpmExecutable);
const pinnedGitExecutable = "/usr/local/bin/git";
const fixtureSourcePath =
  "apps/web/src/modules/intelligence/infrastructure/terminal-persistence.postgres.integration.test.ts";
const sourceCoverageMode =
  "conservative-tracked-repository-and-installed-resolution-byte-superset-v1";
const maximumTrackedFiles = 5_000;
const maximumTrackedBytes = 256 * 1024 * 1024;
const maximumFilesystemEntries = 60_000;
const maximumFilesystemBytes = 2 * 1024 * 1024 * 1024;
const maximumSingleFileBytes = 256 * 1024 * 1024;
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
  rootPreflightEnv,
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
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "PGOPTIONS",
  "PGSERVICE",
  "PGSERVICEFILE",
  "PGSSLMODE",
  "PGSSLROOTCERT",
  "PGSSLCERT",
  "PGSSLKEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];
const authorityWasSupplied = environmentNames.some(
  (name) =>
    [
      fixtureUrlEnv,
      optInEnv,
      rootPreflightEnv,
      ...requiredAuthorityEnv,
    ].includes(name) && process.env[name] !== undefined,
);
const nativeEnabled =
  process.env[optInEnv] === "root-approved-local-only" &&
  Boolean(process.env[rootPreflightEnv]);
// Modern CI owns one migrated schema. Keep the original dedicated database
// grant and its conditional database teardown strictly separate.
const schemaUrl = process.env.INTELLIGENCE_TERMINAL_SCHEMA_TEST_DATABASE_URL;
if (
  schemaUrl !== undefined &&
  (authorityWasSupplied ||
    !schemaUrl ||
    process.env.TEST_DATABASE_URL !== undefined ||
    process.env.TEST_DATABASE_URL_UNPOOLED !== undefined)
)
  throw new Error("intelligence_terminal_ambiguous_authority");
if (schemaUrl) assertCreativeDeletionTestTarget(schemaUrl);
let isolated:
  | {
      url: string;
      namespace: string;
      database: string;
      role: string;
      oid: string;
    }
  | undefined;
let schemaFixture:
  | import("./pilot-research-protocol.test-fixture").ResearchFixture
  | undefined;
const nativeSuite = describe.skipIf(
  !nativeEnabled && !authorityWasSupplied && !schemaUrl,
);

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
const forceCloseReserveMs = 5_000;
const connectLimitSeconds = 10;
const lockLimitMs = 110_000;
const statementLimitMs = 120_000;
const pinnedNodePath = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const suiteStartedAt = performance.now();
let suiteDeadline = suiteStartedAt + workLimitMs;
let cleanupDeadline = suiteDeadline + sharedCleanupLimitMs;
let cleanupPhaseDeadline: number | undefined;
let caseDeadline = suiteDeadline;
let activeCaseName = "setup";
let dispatchStopped = false;
let holdLatched = false;
let cleanupMode = false;
let rootPreflight: RootPreflight | undefined;
let rootWorkDeadlineEpoch = Number.POSITIVE_INFINITY;
let rootCleanupDeadlineEpoch = Number.POSITIVE_INFINITY;
let nativeCaseSuccesses = 0;
let nativeCaseFailures = 0;
let nativeCaseActive = false;
const ownedWork: Promise<unknown>[] = [];
const observedDispatches = new WeakSet<Promise<unknown>>();
let admin: ReturnType<typeof postgres> | undefined;
let observer: ReturnType<typeof postgres> | undefined;
let appClient: ReturnType<typeof postgres> | undefined;
let appDb: AppDb | undefined;
let repository: IntelligenceRepository | undefined;
let invariantWorkspace: Awaited<ReturnType<typeof fixture>> | undefined;
let invariantWorkspaceSnapshot:
  | Awaited<ReturnType<typeof snapshot>>
  | undefined;
let appApplicationName: string | undefined;
let observerApplicationName: string | undefined;
let connectionIdentity: Record<string, unknown> | undefined;
let outgoingAttempts = 0;
let blockedNetworkAttempts = 0;
let blockedCountAtNativeStart = 0;
let outgoingCountAtNativeStart = 0;
let restored = false;
const cleanupFailures: unknown[] = [];
let savedDbBinding: unknown;
const savedEnv = new Map<string, PropertyDescriptor | undefined>();
const savedIoDescriptors = new Map<
  { target: object; key: PropertyKey },
  PropertyDescriptor | undefined
>();
let restoreIo: (() => void) | undefined;
const ownedConnections = new Set<ReturnType<typeof postgres>>();
const rawClientByProxy = new WeakMap<object, ReturnType<typeof postgres>>();
const ownedBackendPids = new Map<
  string,
  {
    pid: number;
    backendStart: string;
    applicationName: string;
    databaseOid: string;
  }
>();
const barrierReleases = new Set<() => void>();

function guardMatchers<T>(matchers: T): T {
  if (!matchers || typeof matchers !== "object") return matchers;
  return new Proxy(matchers as object, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (
        property === "not" ||
        property === "resolves" ||
        property === "rejects"
      )
        return guardMatchers(value);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        try {
          const result = Reflect.apply(value, target, args);
          if (
            result &&
            typeof (result as { then?: unknown }).then === "function"
          )
            return Promise.resolve(result).catch((error) => {
              if (nativeCaseActive) {
                holdLatched = true;
                dispatchStopped = true;
              }
              throw error;
            });
          return result;
        } catch (error) {
          if (nativeCaseActive) {
            holdLatched = true;
            dispatchStopped = true;
          }
          throw error;
        }
      };
    },
  }) as T;
}

const expect = new Proxy(vitestExpect, {
  apply(target, thisArg, args) {
    return guardMatchers(Reflect.apply(target, thisArg, args));
  },
});

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertPreflightBudget(
  label: string,
  nowMono = performance.now(),
  nowEpoch = Date.now(),
): void {
  if (holdLatched || dispatchStopped)
    throw new Error(`intelligence_terminal_preflight_stopped:${label}`);
  if (nowMono >= suiteDeadline || nowEpoch >= rootWorkDeadlineEpoch)
    throw new Error(`intelligence_terminal_preflight_deadline:${label}`);
}

function dispatchPreflight<T>(label: string, dispatch: () => T): T {
  assertPreflightBudget(`${label}:dispatch`);
  return dispatch();
}

async function awaitPreflightStep<T>(
  label: string,
  step: () => Promise<T>,
): Promise<T> {
  assertPreflightBudget(`${label}:start`);
  const result = await step();
  assertPreflightBudget(`${label}:complete`);
  return result;
}

function toolChildEnvironment(
  path: string,
  home = process.env.HOME,
): NodeJS.ProcessEnv {
  if (!home || !isAbsolute(home))
    throw new Error("intelligence_terminal_actual_home_required");
  return { PATH: path, HOME: home, NODE_ENV: "test" };
}

function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function assertCoveredResolution(
  path: string,
  filesystemRoots: readonly string[],
  trackedPaths: ReadonlySet<string>,
  trackedRoot = checkoutRoot,
): void {
  if (filesystemRoots.some((root) => isWithin(path, root))) return;
  if (
    isWithin(path, trackedRoot) &&
    trackedPaths.has(relative(trackedRoot, path))
  )
    return;
  if (!isWithin(path, trackedRoot))
    throw new Error(
      "intelligence_terminal_runtime_resolution_outside_coverage",
    );
  throw new Error("intelligence_terminal_runtime_resolution_untracked_source");
}

function assertCoveredSymlinkTarget(
  path: string,
  filesystemRoots: readonly string[],
  trackedPaths: ReadonlySet<string>,
  trackedRoot = checkoutRoot,
): void {
  if (filesystemRoots.some((root) => isWithin(path, root))) return;
  if (isWithin(path, trackedRoot)) {
    const relativePath = relative(trackedRoot, path);
    if (
      !relativePath ||
      relativePath === "." ||
      trackedPaths.has(relativePath) ||
      [...trackedPaths].some((tracked) =>
        tracked.startsWith(`${relativePath}/`),
      )
    )
      return;
  }
  if (!isWithin(path, trackedRoot))
    throw new Error("intelligence_terminal_coverage_symlink_escape");
  throw new Error("intelligence_terminal_coverage_symlink_untracked_source");
}

function filesystemCoverageRoots(pnpmStorePath: string): string[] {
  return [
    resolve(checkoutRoot, "node_modules"),
    resolve(webRoot, "node_modules"),
    resolve(checkoutRoot, "packages/env/node_modules"),
    pnpmStorePath,
    pinnedPnpmRoot,
  ];
}

type FilesystemTreeSummary = {
  path: string;
  entryCount: number;
  fileCount: number;
  byteCount: number;
  symlinkCount: number;
  treeSha256: string;
};

async function filesystemTreeSummary(
  root: string,
  allowedRoots: readonly string[],
  trackedPaths: ReadonlySet<string>,
  label: string,
  requireContainedSymlinkTargets: boolean,
): Promise<FilesystemTreeSummary> {
  assertPreflightBudget(`${label}:start`);
  const canonicalRoot = await realpath(root);
  assertPreflightBudget(`${label}:canonical-root`);
  if (canonicalRoot !== root)
    throw new Error(
      `intelligence_terminal_coverage_root_not_canonical:${label}`,
    );
  const rootDetails = await lstat(root);
  assertPreflightBudget(`${label}:root-stat`);
  if (!rootDetails.isDirectory() || rootDetails.isSymbolicLink())
    throw new Error(`intelligence_terminal_coverage_root_type:${label}`);
  const digest = createHash("sha256");
  let entryCount = 0;
  let fileCount = 0;
  let byteCount = 0;
  let symlinkCount = 0;
  const add = (record: string) => digest.update(record, "utf8");
  add(`D\0\0${(rootDetails.mode & 0o777).toString(8)}\n`);

  async function visit(directory: string): Promise<void> {
    assertPreflightBudget(`${label}:directory`);
    const entries = await readdir(directory, { withFileTypes: true });
    assertPreflightBudget(`${label}:directory-read`);
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      assertPreflightBudget(`${label}:entry`);
      entryCount += 1;
      if (entryCount > maximumFilesystemEntries)
        throw new Error(`intelligence_terminal_coverage_entry_cap:${label}`);
      const path = resolve(directory, entry.name);
      const relativePath = relative(root, path).replaceAll("\\", "/");
      const details = await lstat(path);
      assertPreflightBudget(`${label}:entry-stat`);
      const mode = (details.mode & 0o777).toString(8);
      if (details.isSymbolicLink()) {
        symlinkCount += 1;
        assertPreflightBudget(`${label}:symlink-read`);
        const target = await readlink(path);
        if (requireContainedSymlinkTargets) {
          assertPreflightBudget(`${label}:symlink-resolve`);
          const resolvedTarget = await realpath(path);
          assertPreflightBudget(`${label}:symlink-resolved`);
          try {
            assertCoveredSymlinkTarget(
              resolvedTarget,
              allowedRoots,
              trackedPaths,
            );
          } catch {
            throw new Error(
              `intelligence_terminal_coverage_symlink_escape:${label}:${relativePath}`,
            );
          }
        }
        add(`L\0${relativePath}\0${mode}\0${target}\n`);
      } else if (details.isDirectory()) {
        add(`D\0${relativePath}\0${mode}\n`);
        await visit(path);
      } else if (details.isFile()) {
        if (details.size > maximumSingleFileBytes)
          throw new Error(`intelligence_terminal_coverage_file_cap:${label}`);
        byteCount += details.size;
        if (byteCount > maximumFilesystemBytes)
          throw new Error(`intelligence_terminal_coverage_byte_cap:${label}`);
        assertPreflightBudget(`${label}:file-read-start`);
        const bytes = await readFile(path);
        assertPreflightBudget(`${label}:file-read`);
        fileCount += 1;
        add(
          `F\0${relativePath}\0${mode}\0${bytes.byteLength}\0${sha256(bytes)}\n`,
        );
      } else {
        throw new Error(`intelligence_terminal_coverage_file_type:${label}`);
      }
    }
  }

  await visit(root);
  return {
    path: root,
    entryCount,
    fileCount,
    byteCount,
    symlinkCount,
    treeSha256: digest.digest("hex"),
  };
}

async function trackedRepositorySummary(): Promise<{
  fileCount: number;
  byteCount: number;
  treeSha256: string;
  trackedPaths: Set<string>;
}> {
  assertPreflightBudget("tracked-source-manifest");
  const manifest = execFileSync(
    pinnedGitExecutable,
    ["ls-files", "--stage", "-z"],
    {
      cwd: checkoutRoot,
      encoding: "buffer",
      env: gitChildEnvironment(),
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assertPreflightBudget("tracked-source-manifest-read");
  const tracked: Array<{ path: string; mode: string; objectId: string }> = [];
  for (const record of manifest.toString("utf8").split("\0")) {
    if (!record) continue;
    const separator = record.indexOf("\t");
    if (separator < 0)
      throw new Error("intelligence_terminal_tracked_manifest_invalid");
    const [mode, objectId, stage] = record.slice(0, separator).split(" ");
    const path = record.slice(separator + 1);
    if (
      !mode ||
      !/^(100644|100755|120000)$/u.test(mode) ||
      !objectId ||
      !/^[a-f0-9]{40,64}$/u.test(objectId) ||
      stage !== "0" ||
      !path ||
      path.startsWith("/") ||
      path.split("/").includes("..")
    )
      throw new Error("intelligence_terminal_tracked_manifest_entry_invalid");
    tracked.push({ path, mode, objectId });
    if (tracked.length > maximumTrackedFiles)
      throw new Error("intelligence_terminal_tracked_file_cap");
  }
  tracked.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  if (!tracked.some((entry) => entry.path === fixtureSourcePath))
    throw new Error("intelligence_terminal_fixture_not_tracked");
  const digest = createHash("sha256");
  let fileCount = 0;
  let byteCount = 0;
  for (const entry of tracked) {
    assertPreflightBudget(`tracked-source:${entry.path}`);
    if (entry.path === fixtureSourcePath) continue;
    const path = resolve(checkoutRoot, entry.path);
    if (!isWithin(path, checkoutRoot))
      throw new Error("intelligence_terminal_tracked_path_escape");
    const details = await lstat(path);
    assertPreflightBudget(`tracked-source-stat:${entry.path}`);
    let bytes: Buffer;
    if (entry.mode === "120000") {
      if (!details.isSymbolicLink())
        throw new Error("intelligence_terminal_tracked_symlink_changed");
      assertPreflightBudget(`tracked-source-link-read:${entry.path}`);
      bytes = Buffer.from(await readlink(path));
      assertPreflightBudget(`tracked-source-link-resolve:${entry.path}`);
      const resolvedTarget = await realpath(path);
      if (!isWithin(resolvedTarget, checkoutRoot))
        throw new Error("intelligence_terminal_tracked_symlink_escape");
    } else {
      if (!details.isFile() || details.isSymbolicLink())
        throw new Error("intelligence_terminal_tracked_file_changed");
      if (details.size > maximumSingleFileBytes)
        throw new Error("intelligence_terminal_tracked_file_cap");
      assertPreflightBudget(`tracked-source-file-read:${entry.path}`);
      bytes = await readFile(path);
    }
    assertPreflightBudget(`tracked-source-read:${entry.path}`);
    const objectHash = createHash(
      entry.objectId.length === 64 ? "sha256" : "sha1",
    )
      .update(`blob ${bytes.byteLength}\0`, "utf8")
      .update(bytes)
      .digest("hex");
    if (objectHash !== entry.objectId)
      throw new Error(
        `intelligence_terminal_tracked_head_bytes_mismatch:${entry.path}`,
      );
    byteCount += bytes.byteLength;
    fileCount += 1;
    if (byteCount > maximumTrackedBytes)
      throw new Error("intelligence_terminal_tracked_byte_cap");
    digest.update(
      `${entry.path}\0${entry.mode}\0${bytes.byteLength}\0${sha256(bytes)}\n`,
      "utf8",
    );
  }
  return {
    fileCount,
    byteCount,
    treeSha256: digest.digest("hex"),
    trackedPaths: new Set(tracked.map((entry) => entry.path)),
  };
}

function gitChildEnvironment(home = process.env.HOME): NodeJS.ProcessEnv {
  return {
    ...toolChildEnvironment("/usr/bin:/bin", home),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0",
  };
}

async function verifyRuntimeResolutions(
  pins: RootPreflight,
  filesystemRoots: readonly string[],
  trackedPaths: ReadonlySet<string>,
): Promise<void> {
  const appRequire = createRequire(resolve(webRoot, "package.json"));
  const rootRequire = createRequire(resolve(checkoutRoot, "package.json"));
  const envRequire = createRequire(
    resolve(checkoutRoot, "packages/env/package.json"),
  );
  const packageScopes = [
    { path: resolve(webRoot, "package.json"), resolver: appRequire },
    { path: resolve(checkoutRoot, "package.json"), resolver: rootRequire },
    {
      path: resolve(checkoutRoot, "packages/env/package.json"),
      resolver: envRequire,
    },
  ];
  const packageNames = new Map<
    string,
    { resolver: NodeRequire; scopePath: string; name: string }
  >();
  for (const { path, resolver } of packageScopes) {
    assertPreflightBudget(`runtime-package-manifest:${path}`);
    const manifest = JSON.parse(await readFile(path, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const values of [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
    ])
      for (const name of Object.keys(values ?? {}))
        packageNames.set(`${path}\0${name}`, {
          resolver,
          scopePath: path,
          name,
        });
  }
  packageNames.set("required-postgres", {
    resolver: appRequire,
    scopePath: resolve(webRoot, "package.json"),
    name: "postgres",
  });
  packageNames.set("required-drizzle", {
    resolver: appRequire,
    scopePath: resolve(webRoot, "package.json"),
    name: "drizzle-orm",
  });
  packageNames.set("required-vitest", {
    resolver: appRequire,
    scopePath: resolve(webRoot, "package.json"),
    name: "vitest",
  });
  packageNames.set("required-workspace-env", {
    resolver: appRequire,
    scopePath: resolve(webRoot, "package.json"),
    name: "@repo/env/server-env",
  });
  for (const { name, resolver, scopePath } of packageNames.values()) {
    assertPreflightBudget(`runtime-resolution:${name}`);
    let resolvedEntry: string;
    try {
      resolvedEntry = await realpath(resolver.resolve(name));
    } catch {
      const rootPackageName = name.startsWith("@")
        ? name.split("/").slice(0, 2).join("/")
        : name.split("/")[0];
      if (!rootPackageName)
        throw new Error(
          `intelligence_terminal_runtime_package_unresolved:${name}`,
        );
      let directory = dirname(scopePath);
      let found: string | undefined;
      while (isWithin(directory, checkoutRoot)) {
        assertPreflightBudget(`runtime-resolution-fallback:${name}`);
        const candidate = resolve(
          directory,
          "node_modules",
          ...rootPackageName.split("/"),
        );
        try {
          found = await realpath(candidate);
          break;
        } catch {
          const parent = dirname(directory);
          if (parent === directory) break;
          directory = parent;
        }
      }
      if (!found)
        throw new Error(
          `intelligence_terminal_runtime_package_unresolved:${name}`,
        );
      resolvedEntry = found;
    }
    assertCoveredResolution(resolvedEntry, filesystemRoots, trackedPaths);
  }
  for (const name of ["postgres", "drizzle-orm", "vitest"]) {
    const resolvedEntry = await realpath(appRequire.resolve(name));
    let directory = dirname(resolvedEntry);
    let version: string | undefined;
    while (isWithin(directory, checkoutRoot)) {
      assertPreflightBudget(`runtime-version:${name}`);
      try {
        const manifest = JSON.parse(
          await readFile(resolve(directory, "package.json"), "utf8"),
        ) as { name?: string; version?: string };
        if (manifest.name === name) {
          version = manifest.version;
          break;
        }
      } catch {}
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    const expectedVersions: Record<string, string> = {
      postgres: pins.packageVersions.postgres,
      "drizzle-orm": pins.packageVersions.drizzle,
      vitest: pins.packageVersions.vitest,
    };
    const expected = expectedVersions[name];
    if (version !== expected)
      throw new Error(`intelligence_terminal_runtime_version_mismatch:${name}`);
  }
  assertPreflightBudget("runtime-resolution-complete");
}

async function verifyRootPreflight(pins: RootPreflight): Promise<void> {
  assertPreflightBudget("source-and-dependency-preflight-start");
  if (
    process.version !== `v${pins.nodeVersion}` ||
    (await realpath(process.execPath)) !==
      (await realpath(pins.nodeExecutablePath))
  )
    throw new Error("intelligence_terminal_runtime_pin_mismatch");
  assertPreflightBudget("node-binary-hash");
  const nodeBytes = await readFile(pins.nodeExecutablePath);
  if (sha256(nodeBytes) !== pins.nodeExecutableSha256)
    throw new Error("intelligence_terminal_node_hash_mismatch");
  const packagePins = [
    [resolve(webRoot, "package.json"), pins.appPackageSha256],
    [resolve(checkoutRoot, "package.json"), pins.rootPackageSha256],
    [resolve(checkoutRoot, "pnpm-lock.yaml"), pins.lockSha256],
  ] as const;
  for (const [path, expected] of packagePins) {
    assertPreflightBudget(`package-pin:${path}`);
    if (sha256(await readFile(path)) !== expected)
      throw new Error(
        `intelligence_terminal_package_pin_mismatch:${relative(checkoutRoot, path)}`,
      );
  }
  assertPreflightBudget("root-package-manager-manifest");
  const rootPackage = JSON.parse(
    await readFile(resolve(checkoutRoot, "package.json"), "utf8"),
  ) as { packageManager?: string };
  if (rootPackage.packageManager !== `pnpm@${pins.pnpmVersion}`)
    throw new Error("intelligence_terminal_package_manager_pin_mismatch");
  const pnpmEnvironment = {
    ...toolChildEnvironment(
      "/workspace/slowlane-toolchain/node_modules/node/bin:/usr/bin:/bin",
    ),
    CI: "1",
  };
  assertPreflightBudget("pnpm-version-dispatch");
  const pnpmVersion = execFileSync(pinnedPnpmExecutable, ["--version"], {
    cwd: checkoutRoot,
    encoding: "utf8",
    env: pnpmEnvironment,
    timeout: 5_000,
  }).trim();
  if (pnpmVersion !== pins.pnpmVersion)
    throw new Error("intelligence_terminal_pnpm_version_mismatch");
  assertPreflightBudget("pnpm-implementation-hash");
  if (
    sha256(await readFile(pinnedPnpmExecutable)) !== pins.pnpmExecutableSha256
  )
    throw new Error("intelligence_terminal_pnpm_hash_mismatch");
  assertPreflightBudget("pnpm-store-path-dispatch");
  const actualPnpmStorePath = execFileSync(
    pinnedPnpmExecutable,
    ["store", "path"],
    {
      cwd: checkoutRoot,
      encoding: "utf8",
      env: pnpmEnvironment,
      timeout: 10_000,
    },
  ).trim();
  if (actualPnpmStorePath !== pins.sourceCoverage.pnpmStorePath)
    throw new Error("intelligence_terminal_pnpm_store_path_mismatch");
  assertPreflightBudget("git-implementation-hash");
  if (
    pins.gitExecutablePath !== pinnedGitExecutable ||
    sha256(await readFile(pinnedGitExecutable)) !== pins.gitExecutableSha256
  )
    throw new Error("intelligence_terminal_git_executable_pin_mismatch");
  const gitEnvironment = gitChildEnvironment();
  assertPreflightBudget("git-version-dispatch");
  const gitVersionOutput = execFileSync(pinnedGitExecutable, ["--version"], {
    cwd: checkoutRoot,
    encoding: "utf8",
    env: gitEnvironment,
    timeout: 5_000,
  }).trim();
  const gitVersion = /^git version ([0-9]+\.[0-9]+\.[0-9]+)$/u.exec(
    gitVersionOutput,
  )?.[1];
  if (gitVersion !== pins.gitVersion)
    throw new Error("intelligence_terminal_git_version_mismatch");
  assertPreflightBudget("reviewed-head-dispatch");
  const head = execFileSync(pinnedGitExecutable, ["rev-parse", "HEAD"], {
    cwd: checkoutRoot,
    encoding: "utf8",
    env: gitEnvironment,
    timeout: 5_000,
  }).trim();
  if (head !== pins.reviewedHead)
    throw new Error("intelligence_terminal_reviewed_head_mismatch");
  assertPreflightBudget("clean-worktree-dispatch");
  const status = execFileSync(
    pinnedGitExecutable,
    ["status", "--porcelain", "--untracked-files=all"],
    {
      cwd: checkoutRoot,
      encoding: "utf8",
      env: gitEnvironment,
      timeout: 5_000,
    },
  ).trim();
  if (status.length > 0)
    throw new Error("intelligence_terminal_worktree_not_clean");
  assertPreflightBudget("fixture-source-pin");
  const fixturePin = pins.sourceClosure[0];
  if (!fixturePin || fixturePin.path !== fixtureSourcePath)
    throw new Error("intelligence_terminal_fixture_pin_missing");
  const fixturePath = resolve(checkoutRoot, fixtureSourcePath);
  const fixtureDetails = await lstat(fixturePath);
  if (
    !fixtureDetails.isFile() ||
    fixtureDetails.isSymbolicLink() ||
    fixtureDetails.size > maximumSingleFileBytes
  )
    throw new Error("intelligence_terminal_fixture_file_rejected");
  assertPreflightBudget("fixture-source-read");
  const fixtureBytes = await readFile(fixturePath);
  const committedFixture = execFileSync(
    pinnedGitExecutable,
    ["show", `HEAD:${fixtureSourcePath}`],
    {
      cwd: checkoutRoot,
      encoding: "buffer",
      env: gitEnvironment,
      timeout: 5_000,
      maxBuffer: maximumSingleFileBytes,
    },
  );
  if (
    sha256(fixtureBytes) !== fixturePin.sha256 ||
    sha256(committedFixture) !== fixturePin.sha256
  )
    throw new Error("intelligence_terminal_fixture_pin_mismatch");

  const sourceSummary = await trackedRepositorySummary();
  if (
    sourceSummary.fileCount !== pins.sourceCoverage.trackedFileCount ||
    sourceSummary.byteCount !== pins.sourceCoverage.trackedByteCount ||
    sourceSummary.treeSha256 !== pins.sourceCoverage.trackedTreeSha256
  )
    throw new Error("intelligence_terminal_tracked_source_coverage_mismatch");

  const filesystemRoots = filesystemCoverageRoots(actualPnpmStorePath);
  if (
    pins.sourceCoverage.filesystemTrees.length !== filesystemRoots.length ||
    pins.sourceCoverage.filesystemTrees.some(
      (pin, index) => pin.path !== filesystemRoots[index],
    )
  )
    throw new Error("intelligence_terminal_filesystem_coverage_paths_mismatch");
  for (let index = 0; index < filesystemRoots.length; index += 1) {
    assertPreflightBudget(`filesystem-coverage:${index}`);
    const actual = await awaitPreflightStep(
      `filesystem-coverage:${index}`,
      () =>
        filesystemTreeSummary(
          filesystemRoots[index] as string,
          filesystemRoots,
          sourceSummary.trackedPaths,
          `filesystem-${index}`,
          index < 3,
        ),
    );
    const expected = pins.sourceCoverage.filesystemTrees[index];
    if (
      !expected ||
      actual.path !== expected.path ||
      actual.entryCount !== expected.entryCount ||
      actual.fileCount !== expected.fileCount ||
      actual.byteCount !== expected.byteCount ||
      actual.symlinkCount !== expected.symlinkCount ||
      actual.treeSha256 !== expected.treeSha256
    )
      throw new Error(
        `intelligence_terminal_filesystem_tree_mismatch:${index}`,
      );
  }
  await verifyRuntimeResolutions(
    pins,
    filesystemRoots,
    sourceSummary.trackedPaths,
  );
  assertPreflightBudget("source-and-dependency-preflight-complete");
}

type Outcome<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: unknown };

type RootPreflight = {
  reviewedHead: string;
  sourceCoverage: {
    mode: typeof sourceCoverageMode;
    scope: "all-tracked-repository-files-except-fixture-pin-plus-installed-trees";
    excludedFixturePath: typeof fixtureSourcePath;
    trackedFileCount: number;
    trackedByteCount: number;
    trackedTreeSha256: string;
    pnpmStorePath: string;
    filesystemTrees: FilesystemTreeSummary[];
  };
  sourceClosure: Array<{ path: string; sha256: string }>;
  appPackageSha256: string;
  rootPackageSha256: string;
  lockSha256: string;
  nodeExecutablePath: string;
  nodeExecutableSha256: string;
  nodeVersion: "24.22.1";
  pnpmExecutablePath: string;
  pnpmExecutableSha256: string;
  pnpmVersion: "12.14.0";
  gitExecutablePath: string;
  gitExecutableSha256: string;
  gitVersion: string;
  packageVersions: { postgres: string; drizzle: string; vitest: string };
  issuedAtEpochMs: number;
  expiresAtEpochMs: number;
  hardWorkDeadlineEpochMs: number;
  cleanupDeadlineEpochMs: number;
  conditionalSuccessTeardown: true;
  successTeardownGranted: true;
};

function parseRootPreflight(
  raw: string | undefined,
  now = Date.now(),
): RootPreflight {
  if (!raw) throw new Error("intelligence_terminal_root_preflight_required");
  let parsed: Partial<RootPreflight>;
  try {
    parsed = JSON.parse(raw) as Partial<RootPreflight>;
  } catch {
    throw new Error("intelligence_terminal_root_preflight_invalid_json");
  }
  const sourceClosure = parsed.sourceClosure;
  const sourceCoverage = parsed.sourceCoverage;
  const packageVersions = parsed.packageVersions;
  const validHash = (value: unknown) =>
    typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
  if (
    !parsed.reviewedHead ||
    !/^[a-f0-9]{40}$/u.test(parsed.reviewedHead) ||
    !sourceCoverage ||
    sourceCoverage.mode !== sourceCoverageMode ||
    sourceCoverage.scope !==
      "all-tracked-repository-files-except-fixture-pin-plus-installed-trees" ||
    sourceCoverage.excludedFixturePath !== fixtureSourcePath ||
    !Number.isSafeInteger(sourceCoverage.trackedFileCount) ||
    Number(sourceCoverage.trackedFileCount) < 1 ||
    Number(sourceCoverage.trackedFileCount) > maximumTrackedFiles ||
    !Number.isSafeInteger(sourceCoverage.trackedByteCount) ||
    Number(sourceCoverage.trackedByteCount) < 1 ||
    Number(sourceCoverage.trackedByteCount) > maximumTrackedBytes ||
    !validHash(sourceCoverage.trackedTreeSha256) ||
    typeof sourceCoverage.pnpmStorePath !== "string" ||
    !sourceCoverage.pnpmStorePath.startsWith("/") ||
    resolve(sourceCoverage.pnpmStorePath) !== sourceCoverage.pnpmStorePath ||
    sourceCoverage.pnpmStorePath.split("/").includes("..") ||
    !Array.isArray(sourceCoverage.filesystemTrees) ||
    sourceCoverage.filesystemTrees.length !== 5 ||
    sourceCoverage.filesystemTrees.some(
      (pin) =>
        !pin ||
        typeof pin.path !== "string" ||
        !Number.isSafeInteger(pin.entryCount) ||
        Number(pin.entryCount) < 1 ||
        Number(pin.entryCount) > maximumFilesystemEntries ||
        !Number.isSafeInteger(pin.fileCount) ||
        Number(pin.fileCount) < 1 ||
        Number(pin.fileCount) > maximumFilesystemEntries ||
        !Number.isSafeInteger(pin.byteCount) ||
        Number(pin.byteCount) < 1 ||
        Number(pin.byteCount) > maximumFilesystemBytes ||
        !Number.isSafeInteger(pin.symlinkCount) ||
        Number(pin.symlinkCount) < 0 ||
        Number(pin.symlinkCount) > Number(pin.entryCount) ||
        !validHash(pin.treeSha256),
    ) ||
    new Set(sourceCoverage.filesystemTrees.map((pin) => pin.path)).size !== 5 ||
    sourceCoverage.filesystemTrees.some(
      (pin, index) =>
        pin.path !==
        filesystemCoverageRoots(sourceCoverage.pnpmStorePath)[index],
    ) ||
    !Array.isArray(sourceClosure) ||
    sourceClosure.length !== 1 ||
    sourceClosure.some(
      (pin) => !pin || typeof pin.path !== "string" || !validHash(pin.sha256),
    ) ||
    sourceClosure[0]?.path !== fixtureSourcePath ||
    !validHash(parsed.appPackageSha256) ||
    !validHash(parsed.rootPackageSha256) ||
    !validHash(parsed.lockSha256) ||
    parsed.nodeExecutablePath !== pinnedNodePath ||
    !validHash(parsed.nodeExecutableSha256) ||
    parsed.nodeVersion !== "24.22.1" ||
    parsed.pnpmExecutablePath !== pinnedPnpmExecutable ||
    !validHash(parsed.pnpmExecutableSha256) ||
    parsed.pnpmVersion !== "12.14.0" ||
    parsed.gitExecutablePath !== pinnedGitExecutable ||
    !validHash(parsed.gitExecutableSha256) ||
    typeof parsed.gitVersion !== "string" ||
    !/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(parsed.gitVersion) ||
    !packageVersions ||
    typeof packageVersions.postgres !== "string" ||
    typeof packageVersions.drizzle !== "string" ||
    typeof packageVersions.vitest !== "string" ||
    !Number.isSafeInteger(parsed.issuedAtEpochMs) ||
    !Number.isSafeInteger(parsed.expiresAtEpochMs) ||
    !Number.isSafeInteger(parsed.hardWorkDeadlineEpochMs) ||
    !Number.isSafeInteger(parsed.cleanupDeadlineEpochMs) ||
    parsed.conditionalSuccessTeardown !== true ||
    parsed.successTeardownGranted !== true ||
    Number(parsed.issuedAtEpochMs) > now ||
    Number(parsed.expiresAtEpochMs) <= now ||
    Number(parsed.hardWorkDeadlineEpochMs) <= now ||
    Number(parsed.hardWorkDeadlineEpochMs) > now + workLimitMs ||
    Number(parsed.hardWorkDeadlineEpochMs) >
      Number(parsed.issuedAtEpochMs) + workLimitMs ||
    Number(parsed.hardWorkDeadlineEpochMs) > Number(parsed.expiresAtEpochMs) ||
    Number(parsed.cleanupDeadlineEpochMs) <
      Number(parsed.hardWorkDeadlineEpochMs) ||
    Number(parsed.cleanupDeadlineEpochMs) >
      Number(parsed.hardWorkDeadlineEpochMs) + sharedCleanupLimitMs ||
    Number(parsed.cleanupDeadlineEpochMs) >
      Number(parsed.issuedAtEpochMs) + workLimitMs + sharedCleanupLimitMs ||
    Number(parsed.cleanupDeadlineEpochMs) > Number(parsed.expiresAtEpochMs)
  )
    throw new Error("intelligence_terminal_root_preflight_rejected");
  return parsed as RootPreflight;
}

function configureRootDeadlines(
  pins: RootPreflight,
  nowEpoch = Date.now(),
  nowMono = performance.now(),
) {
  const workRemaining = Math.min(
    workLimitMs,
    pins.hardWorkDeadlineEpochMs - nowEpoch,
  );
  const cleanupRemaining = pins.cleanupDeadlineEpochMs - nowEpoch;
  if (workRemaining <= 0 || cleanupRemaining <= 0)
    throw new Error("intelligence_terminal_root_authority_expired");
  rootWorkDeadlineEpoch = pins.hardWorkDeadlineEpochMs;
  rootCleanupDeadlineEpoch = pins.cleanupDeadlineEpochMs;
  suiteDeadline = nowMono + workRemaining;
  cleanupDeadline =
    nowMono + Math.min(cleanupRemaining, workRemaining + sharedCleanupLimitMs);
  caseDeadline = suiteDeadline;
}

function startCleanupWindow(
  nowMono = performance.now(),
  nowEpoch = Date.now(),
) {
  cleanupMode = true;
  cleanupPhaseDeadline = undefined;
  dispatchStopped = true;
  holdLatched = true;
  cleanupDeadline =
    nowMono +
    Math.max(
      0,
      Math.min(sharedCleanupLimitMs, rootCleanupDeadlineEpoch - nowEpoch),
    );
  caseDeadline = cleanupDeadline;
  return cleanupDeadline;
}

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
  if (dispatchStopped || holdLatched)
    throw new Error(`intelligence_terminal_dispatch_stopped:${label}`);
  if (
    now >= Math.min(suiteDeadline, caseDeadline) ||
    Date.now() >= rootWorkDeadlineEpoch
  )
    throw new Error(`intelligence_terminal_deadline_exceeded:${label}`);
}

function assertCleanupTime(label: string) {
  if (
    performance.now() >=
      Math.min(cleanupDeadline, cleanupPhaseDeadline ?? cleanupDeadline) ||
    Date.now() >= rootCleanupDeadlineEpoch
  )
    throw new Error(`intelligence_terminal_cleanup_deadline_exceeded:${label}`);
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
  requestedDeadline = cleanupMode
    ? cleanupDeadline
    : Math.min(suiteDeadline, caseDeadline),
): Promise<T> {
  const deadline = Math.min(
    cleanupDeadline,
    cleanupPhaseDeadline ?? cleanupDeadline,
    requestedDeadline,
  );
  const remaining = deadline - performance.now();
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
  action: Promise<T> | (() => Promise<T>),
  label: string,
): Promise<T | undefined> {
  try {
    const deadline = Math.min(
      cleanupMode ? cleanupDeadline : Math.min(suiteDeadline, caseDeadline),
      cleanupPhaseDeadline ?? cleanupDeadline,
    );
    if (
      performance.now() >= deadline ||
      (cleanupMode && Date.now() >= rootCleanupDeadlineEpoch)
    )
      throw new Error(
        `intelligence_terminal_cleanup_deadline_exceeded:${label}`,
      );
    const promise = typeof action === "function" ? action() : action;
    return await withinCleanup(promise, label);
  } catch (error) {
    cleanupFailures.push(error);
    if (nativeCaseActive) latchUnexpectedCaseFailure(error);
    return undefined;
  }
}

function latchUnexpectedCaseFailure(_error: unknown): void {
  if (!nativeCaseActive) return;
  dispatchStopped = true;
  holdLatched = true;
}

async function inCase<T>(name: string, work: () => Promise<T>): Promise<T> {
  assertTime(`case:${name}:start`);
  activeCaseName = name;
  const prior = caseDeadline;
  caseDeadline = Math.min(suiteDeadline, performance.now() + perCaseLimitMs);
  nativeCaseActive = true;
  try {
    const outcome = settled(work());
    const result = await within(outcome, `case:${name}`);
    if (result.status === "rejected") throw result.reason;
    if (
      invariantWorkspace &&
      invariantWorkspaceSnapshot &&
      name !== "suite-invariant-baseline"
    )
      expect(
        await snapshot(
          invariantWorkspace.workspaceId,
          invariantWorkspace.jobId,
        ),
      ).toEqual(invariantWorkspaceSnapshot);
    return result.value;
  } catch (error) {
    latchUnexpectedCaseFailure(error);
    nativeCaseFailures += 1;
    throw error;
  } finally {
    if (!holdLatched) nativeCaseSuccesses += 1;
    nativeCaseActive = false;
    caseDeadline = prior;
  }
}

function exactTargetUrl(): URL {
  const value = process.env[fixtureUrlEnv];
  if (!value) throw new Error("intelligence_terminal_target_url_required");
  const url = new URL(value);
  if (
    value !== literalTargetUrl ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== targetHost ||
    url.port !== String(targetPort) ||
    url.pathname !== `/${targetName}` ||
    decodeURIComponent(url.username) !== targetRole ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    [
      "PGHOST",
      "PGPORT",
      "PGDATABASE",
      "PGUSER",
      "PGPASSWORD",
      "PGOPTIONS",
      "PGSERVICE",
      "PGSERVICEFILE",
      "PGSSLMODE",
      "PGSSLROOTCERT",
      "PGSSLCERT",
      "PGSSLKEY",
    ].some((name) => process.env[name] !== undefined) ||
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
  if (process.env[optInEnv] !== "root-approved-local-only")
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
    String(expectedOid) !== process.env[requiredAuthorityEnv[0]] ||
    !(
      /^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\/32$/u.test(
        expectedCidr,
      ) || /^[0-9a-fA-F:]+\/128$/u.test(expectedCidr)
    ) ||
    !Number.isSafeInteger(expectedPort) ||
    expectedPort < 1 ||
    expectedPort > 65_535 ||
    String(expectedPort) !== process.env[requiredAuthorityEnv[2]] ||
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

function installExternalIoRestrictions(allowedPort = targetPort) {
  const restrictions: Array<{
    target: object;
    key: PropertyKey;
    value: (...args: unknown[]) => never;
  }> = [];
  const deny = (target: object, key: PropertyKey, error: string) => {
    restrictions.push({
      target,
      key,
      value: (..._args: unknown[]) => {
        outgoingAttempts += 1;
        blockedNetworkAttempts += 1;
        throw new Error(error);
      },
    });
  };
  deny(globalThis, "fetch", "intelligence_terminal_external_fetch_blocked");
  deny(dns, "lookup", "intelligence_terminal_external_dns_blocked");
  deny(dns, "lookupService", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolve", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolve4", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolve6", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveAny", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveCname", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveMx", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveNaptr", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveNs", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolvePtr", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveSoa", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveSrv", "intelligence_terminal_external_dns_blocked");
  deny(dns, "resolveTxt", "intelligence_terminal_external_dns_blocked");
  deny(dns, "reverse", "intelligence_terminal_external_dns_blocked");
  for (const method of [
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTxt",
    "reverse",
  ])
    deny(
      dns.Resolver.prototype,
      method,
      "intelligence_terminal_external_dns_blocked",
    );
  for (const method of [
    "lookup",
    "lookupService",
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTxt",
    "reverse",
  ])
    deny(dns.promises, method, "intelligence_terminal_external_dns_blocked");
  deny(http, "request", "intelligence_terminal_external_http_blocked");
  deny(http, "get", "intelligence_terminal_external_http_blocked");
  deny(https, "request", "intelligence_terminal_https_blocked");
  deny(https, "get", "intelligence_terminal_https_blocked");
  deny(http2, "connect", "intelligence_terminal_external_http2_blocked");
  deny(tls, "connect", "intelligence_terminal_external_tls_blocked");
  deny(
    dgram.Socket.prototype,
    "send",
    "intelligence_terminal_external_datagram_blocked",
  );
  for (const restriction of restrictions) {
    savedIoDescriptors.set(
      { target: restriction.target, key: restriction.key },
      Object.getOwnPropertyDescriptor(restriction.target, restriction.key),
    );
    Object.defineProperty(restriction.target, restriction.key, {
      configurable: true,
      writable: true,
      value: restriction.value,
    });
  }
  const socketKey = { target: net.Socket.prototype, key: "connect" };
  savedIoDescriptors.set(
    socketKey,
    Object.getOwnPropertyDescriptor(socketKey.target, socketKey.key),
  );
  const originalConnect = net.Socket.prototype.connect;
  Object.defineProperty(net.Socket.prototype, "connect", {
    configurable: true,
    writable: true,
    value: function guardedConnect(this: net.Socket, ...args: unknown[]) {
      const first = args[0];
      const options =
        typeof first === "object" && first !== null
          ? (first as {
              host?: string;
              hostname?: string;
              port?: number;
              path?: string;
              socketPath?: string;
              lookup?: unknown;
            })
          : { port: first as number, host: args[1] as string | undefined };
      if (
        (options.host ?? options.hostname) !== targetHost ||
        Number(options.port) !== allowedPort ||
        options.path !== undefined ||
        options.socketPath !== undefined ||
        options.lookup !== undefined
      ) {
        outgoingAttempts += 1;
        blockedNetworkAttempts += 1;
        throw new Error("intelligence_terminal_external_socket_blocked");
      }
      return Reflect.apply(originalConnect, this, args as never[]);
    },
  });
  return () => restoreIoDescriptors();
}

function restoreIoDescriptors() {
  for (const [reference, descriptor] of savedIoDescriptors) {
    if (descriptor)
      Object.defineProperty(reference.target, reference.key, descriptor);
    else Reflect.deleteProperty(reference.target, reference.key);
  }
  savedIoDescriptors.clear();
}

function restoreProcessState() {
  if (restored) return;
  restored = true;
  for (const [name, descriptor] of savedEnv) {
    if (descriptor) Object.defineProperty(process.env, name, descriptor);
    else delete process.env[name];
  }
  savedEnv.clear();
  testDbRef.current = savedDbBinding;
  restoreIoDescriptors();
}

function saveEnvironment() {
  savedDbBinding = testDbRef.current;
  for (const name of environmentNames)
    savedEnv.set(name, Object.getOwnPropertyDescriptor(process.env, name));
}

function appName(purpose: string) {
  return `slowlane-int-terminal-${purpose}-${randomUUID().slice(0, 8)}`;
}

function makeNativeClient(applicationName: string, databaseName = targetName) {
  assertTime(`connect:${applicationName}`);
  const url = isolated ? new URL(isolated.url) : exactTargetUrl();
  if (databaseName !== targetName && databaseName !== "postgres")
    throw new Error("intelligence_terminal_maintenance_database_rejected");
  if (isolated) {
    if (databaseName !== targetName)
      throw new Error("intelligence_terminal_schema_maintenance_rejected");
  } else url.pathname = `/${databaseName}`;
  const dispatchDeadline = cleanupMode
    ? cleanupDeadline
    : Math.min(suiteDeadline, caseDeadline);
  const remainingMs = Math.max(1, dispatchDeadline - performance.now());
  const rawClient = postgres(url.toString(), {
    max: 1,
    prepare: false,
    connect_timeout: Math.max(
      1,
      Math.ceil(Math.min(connectLimitSeconds * 1000, remainingMs) / 1000),
    ),
    onnotice: () => {},
    connection: {
      application_name: applicationName,
      ...(isolated ? { search_path: isolated.namespace } : {}),
      statement_timeout: Math.max(1, Math.min(statementLimitMs, remainingMs)),
      lock_timeout: Math.max(1, Math.min(lockLimitMs, remainingMs)),
    },
  });
  ownedConnections.add(rawClient);
  const guardedClient = new Proxy(rawClient, {
    apply(target, thisArg, args) {
      assertTime(`dispatch:${applicationName}:query`);
      return guardQuery(Reflect.apply(target, thisArg, args));
    },
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertTime(`dispatch:${applicationName}:${String(property)}`);
        if (property === "end") {
          const remaining = Math.max(
            1,
            Math.floor(
              (cleanupMode
                ? cleanupDeadline
                : Math.min(suiteDeadline, caseDeadline)) - performance.now(),
            ),
          );
          const boundedArgs = [
            { timeout: Math.max(1, Math.min(5, Math.ceil(remaining / 1000))) },
          ];
          const result = Reflect.apply(value, target, boundedArgs);
          return observeDispatchResult(
            Promise.resolve(result).then(() => {
              ownedConnections.delete(target as ReturnType<typeof postgres>);
            }),
          );
        }
        const result = Reflect.apply(value, target, args);
        return observeDispatchResult(result);
      };
    },
  });
  rawClientByProxy.set(guardedClient, rawClient);
  return guardedClient;
}

async function teardownOwnedTarget(): Promise<void> {
  if (
    !rootPreflight?.conditionalSuccessTeardown ||
    !rootPreflight.successTeardownGranted ||
    nativeCaseFailures !== 0 ||
    nativeCaseSuccesses !== 12 ||
    ownedConnections.size !== 0
  )
    throw new Error("intelligence_terminal_success_teardown_not_authorized");
  const remaining = Math.max(
    0,
    Math.min(sharedCleanupLimitMs, rootCleanupDeadlineEpoch - Date.now()),
  );
  cleanupDeadline = Math.min(cleanupDeadline, performance.now() + remaining);
  cleanupMode = true;
  if (performance.now() >= cleanupDeadline)
    throw new Error(
      "intelligence_terminal_cleanup_deadline_exceeded:teardown-entry",
    );
  const maintenance = makeCleanupMaintenanceClient();
  try {
    const [identity] = await runOwnedCleanupSql<Record<string, unknown>>(
      maintenance,
      "attestTarget",
      [targetName],
    );
    if (
      identity?.database_name !== "postgres" ||
      identity.session_user !== targetRole ||
      identity.current_user !== targetRole ||
      identity.server_cidr !== process.env[requiredAuthorityEnv[1]] ||
      Number(identity.server_port) !==
        Number(process.env[requiredAuthorityEnv[2]]) ||
      Number(identity.version_num) !==
        Number(process.env[requiredAuthorityEnv[7]]) ||
      identity.postmaster_start !== process.env[requiredAuthorityEnv[3]] ||
      String(identity.target_oid) !== process.env[requiredAuthorityEnv[0]] ||
      identity.target_owner !== targetRole ||
      Number(identity.target_sessions) !== 0
    )
      throw new Error(
        "intelligence_terminal_success_teardown_identity_mismatch",
      );
    await runOwnedCleanupSql(maintenance, "dropTarget", []);
    const [remainingTarget] = await runOwnedCleanupSql<Record<string, unknown>>(
      maintenance,
      "verifyTargetDropped",
      [targetName, Number(process.env[requiredAuthorityEnv[0]])],
    );
    if (remainingTarget)
      throw new Error(
        "intelligence_terminal_success_teardown_postcheck_failed",
      );
  } finally {
    await closeOwnedConnection(maintenance, "success-teardown-maintenance", 2);
  }
}

async function trackOwnedBackend(
  client: ReturnType<typeof postgres>,
  applicationName: string,
) {
  assertTime(`backend-attestation:${applicationName}`);
  const [session] = await client`
    select pg_backend_pid()::int as pid,
           a.backend_start::text as backend_start,
           a.datid::text as database_oid,
           a.application_name,
           a.datname, current_schema() AS namespace, current_user AS role
    from pg_stat_activity a where a.pid=pg_backend_pid()
  `;
  if (
    !session ||
    !Number.isSafeInteger(Number(session.pid)) ||
    session.application_name !== applicationName ||
    session.datname !== (isolated?.database ?? targetName) ||
    (isolated &&
      (session.namespace !== isolated.namespace ||
        session.role !== isolated.role)) ||
    String(session.database_oid) !==
      (isolated?.oid ?? process.env[requiredAuthorityEnv[0]]) ||
    !session.backend_start
  )
    throw new Error(
      `intelligence_terminal_backend_identity_mismatch:${applicationName}`,
    );
  ownedBackendPids.set(applicationName, {
    pid: Number(session.pid),
    backendStart: String(session.backend_start),
    applicationName,
    databaseOid: String(session.database_oid),
  });
}

function guardTx(tx: AppTx): AppTx {
  return new Proxy(tx, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "execute")
        return (...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:execute`);
          return guardQuery(
            Reflect.apply(
              value as (...values: unknown[]) => unknown,
              target,
              args,
            ),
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
  const target =
    typeof query === "function"
      ? function guardedCallable() {}
      : Object.create(Object.getPrototypeOf(query));
  return new Proxy(target, {
    apply(_target, _thisArg, args) {
      assertTime(`dispatch:${activeCaseName}:query-call`);
      return guardQuery(
        Reflect.apply(query as (...args: unknown[]) => unknown, query, args),
      );
    },
    get(_target, property) {
      const value = Reflect.get(query as object, property, query);
      if (typeof value === "function")
        return (...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:${String(property)}`);
          const lazyPostgresQuery = isPostgresLazyQuery(query);
          const alreadyExecuted =
            lazyPostgresQuery &&
            Boolean(Reflect.get(query as object, "executed", query));
          const result = Reflect.apply(value, query, args);
          if (lazyPostgresQuery && property === "execute" && !alreadyExecuted)
            trackAlreadyDispatchedQuery(query as object);
          return observeDispatchResult(result);
        };
      return value;
    },
  }) as T;
}

function isPostgresLazyQuery(value: unknown): value is object {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    value instanceof Promise &&
    typeof Reflect.get(value as object, "values") === "function" &&
    typeof Reflect.get(value as object, "cancel") === "function"
  );
}

function trackAlreadyDispatchedQuery(query: object): void {
  assertTime(`dispatch:${activeCaseName}:track-execute-outcome`);
  const then = Reflect.get(query, "then", query);
  const outcome = Reflect.apply(then, query, [
    () => undefined,
    () => undefined,
  ]) as Promise<unknown>;
  trackDispatchOutcome(outcome);
}

function observeDispatchResult<T>(result: T): T {
  if (isPostgresLazyQuery(result)) return guardQuery(result);
  if (result instanceof Promise) return trackDispatchOutcome(result) as T;
  return guardQuery(result);
}

function trackDispatchOutcome<T extends Promise<unknown>>(promise: T): T {
  if (!observedDispatches.has(promise)) {
    observedDispatches.add(promise);
    ownedWork.push(
      promise.then(
        () => undefined,
        () => undefined,
      ),
    );
  }
  return promise;
}

const cleanupSql = {
  inspectBackend: `select a.pid,a.backend_start::text as backend_start,a.application_name,a.datid::text as database_oid,a.datname,a.usename,a.state,a.query,a.query_start::text as query_start from pg_stat_activity a where a.pid=$1 and a.backend_start::text=$2 and a.application_name=$3 and a.datid::text=$4 and a.datname=$5 and a.usename=$6 and a.state='active'`,
  cancelBackend: `select pg_cancel_backend(a.pid) as cancelled from pg_stat_activity a where a.pid=$1 and a.backend_start::text=$2 and a.application_name=$3 and a.datid::text=$4 and a.datname=$5 and a.usename=$6 and a.state='active' and a.query=$7 and a.query_start::text=$8`,
  attestTarget: `select current_database() as database_name,session_user,current_user,inet_server_addr()::cidr::text as server_cidr,inet_server_port() as server_port,current_setting('server_version_num')::int as version_num,pg_postmaster_start_time()::text as postmaster_start,d.oid::text as target_oid,pg_get_userbyid(d.datdba) as target_owner,(select count(*)::int from pg_stat_activity a where a.datid=d.oid) as target_sessions from pg_database d where d.datname=$1`,
  dropTarget: `drop database ${targetName}`,
  verifyTargetDropped: `select oid::text as oid from pg_database where datname=$1 or oid=$2`,
} as const;

type CleanupSqlKind = keyof typeof cleanupSql;
function ownedRawClient(client: object): ReturnType<typeof postgres> {
  const raw = rawClientByProxy.get(client);
  if (raw) return raw;
  if (ownedConnections.has(client as ReturnType<typeof postgres>))
    return client as ReturnType<typeof postgres>;
  throw new Error("intelligence_terminal_cleanup_client_not_owned");
}

async function runOwnedCleanupSql<T>(
  client: object,
  kind: CleanupSqlKind,
  values: unknown[],
): Promise<T[]> {
  assertCleanupTime(`cleanup-query-create:${kind}`);
  const rawClient = ownedRawClient(client);
  if (!ownedConnections.has(rawClient))
    throw new Error("intelligence_terminal_cleanup_connection_not_owned");
  if (kind === "dropTarget" && values.length !== 0)
    throw new Error("intelligence_terminal_cleanup_command_rejected");
  const pending = rawClient.unsafe(cleanupSql[kind], values as never[]);
  assertCleanupTime(`cleanup-query-dispatch:${kind}`);
  const dispatched = new Promise<T[]>((resolve, reject) => {
    pending.then((rows) => resolve(rows as unknown as T[]), reject);
  });
  trackDispatchOutcome(dispatched);
  return await withinCleanup(dispatched, `cleanup-query:${kind}`);
}

async function closeOwnedConnection(
  client: ReturnType<typeof postgres>,
  label: string,
  timeoutSeconds = 5,
): Promise<void> {
  assertCleanupTime(`cleanup-close:${label}`);
  if (!ownedConnections.has(client))
    throw new Error(`intelligence_terminal_cleanup_close_unowned:${label}`);
  const pending = client.end({ timeout: timeoutSeconds });
  trackDispatchOutcome(pending);
  await withinCleanup(pending, `cleanup-close:${label}`);
  ownedConnections.delete(client);
}

function forceCloseStartDeadline(now: number, deadline: number): number {
  const remaining = Math.max(0, deadline - now);
  const reserve = Math.min(forceCloseReserveMs, remaining / 2);
  return deadline - reserve;
}

function startOwnedShutdowns<T>(
  clients: readonly T[],
  options: {
    now: () => number;
    closeStartDeadline: number;
    cleanupDeadline: number;
    close: (client: T, timeoutSeconds: number) => Promise<unknown>;
    onClosed: (client: T) => void;
    onFailure: (error: unknown) => void;
  },
): { attempted: T[]; tasks: Promise<void>[] } {
  const attempted: T[] = [];
  const tasks: Promise<void>[] = [];
  for (const client of clients) {
    const now = options.now();
    if (now >= options.closeStartDeadline || now >= options.cleanupDeadline) {
      options.onFailure(
        new Error("intelligence_terminal_force_close_start_deadline_exceeded"),
      );
      break;
    }
    const remaining = Math.max(1, options.cleanupDeadline - now);
    try {
      const pending = options.close(
        client,
        Math.max(1, Math.min(5, Math.ceil(remaining / 1000))),
      );
      attempted.push(client);
      tasks.push(
        pending.then(
          () => options.onClosed(client),
          (error: unknown) => options.onFailure(error),
        ),
      );
    } catch (error) {
      options.onFailure(error);
    }
  }
  return { attempted, tasks };
}

async function drainWithinCleanup(
  promises: readonly Promise<unknown>[],
  label: string,
): Promise<void> {
  assertCleanupTime(`cleanup-drain-start:${label}`);
  const remaining = cleanupDeadline - performance.now();
  if (remaining <= 0)
    throw new Error(`intelligence_terminal_cleanup_deadline_exceeded:${label}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const settled = Promise.allSettled(promises);
    const finished = await Promise.race([
      settled.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), remaining);
      }),
    ]);
    if (!finished)
      throw new Error(`intelligence_terminal_owned_work_unresolved:${label}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function makeCleanupMaintenanceClient(): ReturnType<typeof postgres> {
  assertCleanupTime("cleanup-maintenance-connect");
  const url = exactTargetUrl();
  url.pathname = "/postgres";
  const remainingMs = Math.max(1, cleanupDeadline - performance.now());
  const client = postgres(url.toString(), {
    max: 1,
    prepare: false,
    connect_timeout: Math.max(
      1,
      Math.ceil(Math.min(connectLimitSeconds * 1000, remainingMs) / 1000),
    ),
    onnotice: () => {},
    connection: {
      application_name: appName("success-teardown"),
      statement_timeout: Math.max(1, Math.min(statementLimitMs, remainingMs)),
      lock_timeout: Math.max(1, Math.min(lockLimitMs, remainingMs)),
    },
  });
  ownedConnections.add(client);
  return client;
}

function guardDb(db: AppDb): AppDb {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "transaction")
        return (callback: (tx: AppTx) => unknown, ...args: unknown[]) => {
          assertTime(`dispatch:${activeCaseName}:transaction`);
          return observeDispatchResult(
            Reflect.apply(value as (...values: unknown[]) => unknown, target, [
              (tx: AppTx) => callback(guardTx(tx)),
              ...args,
            ]),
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
    await tx.execute(sql`
      insert into intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
      values (${workspaceId},${ownerId},'research.create',${`fixture-receipt-${jobId}`},'synthetic-fixture-digest','committed',${JSON.stringify({ id: jobId })}::jsonb,now()+interval '1 day')
    `);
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
    `select workspace_id,id,requested_by,type,scope_hash,input_refs,provider,config_revision,state,attempt,fencing_token,lease_until::text as lease_until,((extract(epoch from lease_until)*1000000)::numeric(30,0))::text as lease_until_epoch_us,started_at::text as started_at,finished_at::text as finished_at,safe_reason,provider_request_id,generation,billing_state,billing_reference from intelligence_research_jobs where workspace_id=$1 and id=$2`,
    [workspaceId, jobId],
  );
  const batches = await raw<Record<string, unknown>>(
    `select workspace_id,id,job_id,outcome,received_at::text as received_at,returned_count,inserted_count,incomplete_reason from intelligence_research_batches where workspace_id=$1 and job_id=$2 order by id`,
    [workspaceId, jobId],
  );
  const evidence = await raw<Record<string, unknown>>(
    `select e.workspace_id,e.id,e.kind,e.origin,e.provider,e.provider_version,e.external_id,e.identity_digest,e.current_revision,e.version,e.redacted_at::text as redacted_at,r.revision,r.excerpt,r.payload,r.reference_url,r.observed_at::text as observed_at,r.captured_at::text as captured_at,r.origin as revision_origin,r.provider as revision_provider,r.provider_version as revision_provider_version,r.external_id as revision_external_id,r.dedupe_digest from intelligence_evidence e left join intelligence_evidence_revisions r on r.workspace_id=e.workspace_id and r.evidence_id=e.id where e.workspace_id=$1 order by e.id,r.revision`,
    [workspaceId],
  );
  const observations = await raw<Record<string, unknown>>(
    `select o.workspace_id,o.batch_id,o.evidence_id,o.revision,o.target_type,o.target_id,o.competitor_id,o.target_version,o.captured_at::text as captured_at from intelligence_batch_observations o join intelligence_research_batches b on b.workspace_id=o.workspace_id and b.id=o.batch_id where o.workspace_id=$1 and b.job_id=$2 order by o.batch_id,o.evidence_id,o.revision,o.target_id`,
    [workspaceId, jobId],
  );
  const receiptSources = await raw<Record<string, unknown>>(
    `select workspace_id,actor_id,operation,key,evidence_id,insight_id from intelligence_receipt_sources where workspace_id=$1 order by actor_id,operation,key,evidence_id`,
    [workspaceId],
  );
  const receipts = await raw<Record<string, unknown>>(
    `select workspace_id,actor_id,operation,key,input_digest,state,result,expires_at::text as expires_at,created_at::text as created_at from intelligence_mutation_receipts where workspace_id=$1 order by actor_id,operation,key`,
    [workspaceId],
  );
  const insights = await raw<Record<string, unknown>>(
    `select workspace_id,id,kind,title,body,derivation,status,provider_metadata,version,created_at::text as created_at,updated_at::text as updated_at from intelligence_insights where workspace_id=$1 order by id`,
    [workspaceId],
  );
  const insightSources = await raw<Record<string, unknown>>(
    `select workspace_id,insight_id,evidence_id,revision from intelligence_insight_sources where workspace_id=$1 order by insight_id,evidence_id,revision`,
    [workspaceId],
  );
  const generation = await raw<Record<string, unknown>>(
    `select workspace_id,generation,audience_set_version,updated_at::text as updated_at from intelligence_workspace_state where workspace_id=$1 order by workspace_id`,
    [workspaceId],
  );
  const outbox = await raw<Record<string, unknown>>(
    `select id,workspace_id,generation,event_type,evidence_id,insight_id,destination,acknowledged_at::text as acknowledged_at,consumer_receipt_id,consumer_generation,attempts,safe_error,created_at::text as created_at from intelligence_invalidation_outbox where workspace_id=$1 order by id`,
    [workspaceId],
  );
  const audit = await raw<Record<string, unknown>>(
    `select id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata,created_at::text as created_at from identity_audit_events where workspace_id=$1 and target_id=$2 order by created_at,id`,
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
  const [row] =
    await observer`select floor(extract(epoch from clock_timestamp())*1000000)::numeric(30,0)::text as epoch_microseconds`;
  if (!row) throw new Error("intelligence_terminal_clock_missing");
  if (!/^\d+$/u.test(String(row.epoch_microseconds)))
    throw new Error("intelligence_terminal_clock_precision_missing");
  return BigInt(row.epoch_microseconds);
}

async function waitPastLease(execution: ClaimedResearchExecution) {
  assertTime("lease-expiry-observation");
  if (!observer) throw new Error("intelligence_terminal_observer_missing");
  const [lease] = await observer`
    select lease_until::text as lease_text,
           (extract(epoch from lease_until)*1000000)::numeric(30,0)::text as lease_epoch_microseconds
    from intelligence_research_jobs
    where workspace_id=${execution.workspaceId} and id=${execution.jobId}
  `;
  if (
    !lease?.lease_text ||
    !/^\d+$/u.test(String(lease.lease_epoch_microseconds))
  )
    throw new Error("intelligence_terminal_lease_missing");
  const leaseUs = BigInt(lease.lease_epoch_microseconds);
  const clockAtWait = await dbClock();
  if (clockAtWait >= leaseUs)
    throw new Error("intelligence_terminal_lease_not_live_at_wait_entry");
  const deadline = Math.min(suiteDeadline, caseDeadline);
  while (performance.now() < deadline) {
    assertTime("lease-clock-poll");
    const clock = await dbClock();
    if (clock > leaseUs)
      return { leaseUs, clockAtWaitUs: clockAtWait, clockAfterUs: clock };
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
    assertPreflightBudget(`migration-apply:${name}`);
    const body = await readFile(
      resolve(root, "apps/web/drizzle", name),
      "utf8",
    );
    const statements = body
      .split(/-->\s*statement-breakpoint/u)
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) {
      assertPreflightBudget(`migration-dispatch:${name}`);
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

  it("requires a complete root-issued source, dependency, executable, and teardown grant", () => {
    const now = Date.now();
    const pnpmStorePath = "/home/agent/.local/share/pnpm/store/v11";
    const filesystemTrees = filesystemCoverageRoots(pnpmStorePath).map(
      (path) => ({
        path,
        entryCount: 100,
        fileCount: 50,
        byteCount: 10_000,
        symlinkCount: 5,
        treeSha256: "b".repeat(64),
      }),
    );
    const sourceClosure = [{ path: fixtureSourcePath, sha256: "a".repeat(64) }];
    const valid = {
      reviewedHead: "c".repeat(40),
      sourceCoverage: {
        mode: sourceCoverageMode,
        scope:
          "all-tracked-repository-files-except-fixture-pin-plus-installed-trees",
        excludedFixturePath: fixtureSourcePath,
        trackedFileCount: 1_119,
        trackedByteCount: 20_000_000,
        trackedTreeSha256: "4".repeat(64),
        pnpmStorePath,
        filesystemTrees,
      },
      sourceClosure,
      appPackageSha256: "d".repeat(64),
      rootPackageSha256: "e".repeat(64),
      lockSha256: "f".repeat(64),
      nodeExecutablePath: pinnedNodePath,
      nodeExecutableSha256: "1".repeat(64),
      nodeVersion: "24.22.1",
      pnpmExecutablePath: pinnedPnpmExecutable,
      pnpmExecutableSha256: "2".repeat(64),
      pnpmVersion: "12.14.0",
      gitExecutablePath: pinnedGitExecutable,
      gitExecutableSha256: "3".repeat(64),
      gitVersion: "2.52.0",
      packageVersions: { postgres: "1.0.0", drizzle: "1.0.0", vitest: "1.0.0" },
      issuedAtEpochMs: now - 1,
      expiresAtEpochMs: now + 320_000,
      hardWorkDeadlineEpochMs: now + 300_000,
      cleanupDeadlineEpochMs: now + 310_000,
      conditionalSuccessTeardown: true,
      successTeardownGranted: true,
    };
    expect(parseRootPreflight(JSON.stringify(valid), now)).toMatchObject({
      reviewedHead: valid.reviewedHead,
    });
    expect(() => parseRootPreflight(undefined, now)).toThrow(
      /root_preflight_required/u,
    );
    expect(() => parseRootPreflight("{", now)).toThrow(
      /root_preflight_invalid_json/u,
    );
    expect(() =>
      parseRootPreflight(
        JSON.stringify({ ...valid, expiresAtEpochMs: now }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
    expect(() =>
      parseRootPreflight(
        JSON.stringify({ ...valid, sourceCoverage: undefined }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
    expect(() =>
      parseRootPreflight(
        JSON.stringify({
          ...valid,
          sourceClosure: [
            { path: "apps/web/package.json", sha256: "a".repeat(64) },
          ],
        }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
    expect(() =>
      parseRootPreflight(
        JSON.stringify({
          ...valid,
          sourceCoverage: {
            ...valid.sourceCoverage,
            filesystemTrees: filesystemTrees.slice(1),
          },
        }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
    expect(() =>
      parseRootPreflight(
        JSON.stringify({
          ...valid,
          sourceCoverage: {
            ...valid.sourceCoverage,
            filesystemTrees: [
              filesystemTrees[0],
              { ...filesystemTrees[1], path: filesystemTrees[0]?.path },
              filesystemTrees[2],
              filesystemTrees[3],
            ],
          },
        }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
    expect(() =>
      parseRootPreflight(
        JSON.stringify({ ...valid, successTeardownGranted: false }),
        now,
      ),
    ).toThrow(/preflight_rejected/u);
  });

  it("preserves HOME and rejects uncovered dependency paths and expired hashing", async () => {
    const previousSuiteDeadline = suiteDeadline;
    const previousRootDeadline = rootWorkDeadlineEpoch;
    const previousHold = holdLatched;
    const previousDispatchStopped = dispatchStopped;
    const home = process.env.HOME;
    try {
      expect(
        toolChildEnvironment(
          "/pinned/bin",
          "/tmp/intelligence-terminal-home-control",
        ),
      ).toMatchObject({
        HOME: "/tmp/intelligence-terminal-home-control",
      });
      expect(
        gitChildEnvironment("/tmp/intelligence-terminal-home-control"),
      ).toMatchObject({
        HOME: "/tmp/intelligence-terminal-home-control",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      });
      expect(process.env.HOME).toBe(home);
      const roots = ["/checkout/node_modules", "/toolchain/pnpm"];
      const trackedPaths = new Set([
        "packages/env/package.json",
        "packages/env/src/server-env.ts",
      ]);
      expect(() =>
        assertCoveredResolution(
          "/checkout/node_modules/.pnpm/pkg-a/node_modules/pkg-a/index.js",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).not.toThrow();
      expect(() =>
        assertCoveredResolution(
          "/checkout/node_modules/.pnpm/pkg-b/node_modules/pkg-b/index.js",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).not.toThrow();
      expect(() =>
        assertCoveredResolution(
          "/checkout/packages/env/src/server-env.ts",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).not.toThrow();
      expect(() =>
        assertCoveredResolution(
          "/checkout/.next/server/untracked.js",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).toThrow(/untracked_source/u);
      expect(() =>
        assertCoveredResolution(
          "/uncovered/master-checkout/packages/env/index.ts",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).toThrow(/outside_coverage/u);
      expect(() =>
        assertCoveredResolution(
          "/outside-store/pkg/index.js",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).toThrow(/outside_coverage/u);
      expect(() =>
        assertCoveredSymlinkTarget(
          "/checkout/node_modules/.pnpm/shared/pkg",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).not.toThrow();
      expect(() =>
        assertCoveredSymlinkTarget(
          "/outside-home/pkg",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).toThrow(/symlink_escape/u);
      expect(() =>
        assertCoveredSymlinkTarget(
          "/checkout/.next/server",
          roots,
          trackedPaths,
          "/checkout",
        ),
      ).toThrow(/untracked_source/u);

      suiteDeadline = 100;
      rootWorkDeadlineEpoch = 200;
      expect(() => assertPreflightBudget("expired-monotonic", 100, 1)).toThrow(
        /preflight_deadline/u,
      );
      expect(() => assertPreflightBudget("expired-root-wall", 99, 200)).toThrow(
        /preflight_deadline/u,
      );
      let lateConnectOrDdlDispatches = 0;
      expect(() =>
        dispatchPreflight("late-connect", () => lateConnectOrDdlDispatches++),
      ).toThrow(/preflight_deadline/u);
      suiteDeadline = 1_000;
      holdLatched = true;
      expect(() => assertPreflightBudget("held-preflight", 10, 10)).toThrow(
        /preflight_stopped/u,
      );
      expect(() =>
        dispatchPreflight("held-ddl", () => lateConnectOrDdlDispatches++),
      ).toThrow(/preflight_stopped/u);
      expect(lateConnectOrDdlDispatches).toBe(0);
      holdLatched = false;
      suiteDeadline = performance.now() + 1_000;
      rootWorkDeadlineEpoch = Date.now() + 5_000;
      await expect(
        awaitPreflightStep("delayed-tree", async () => {
          suiteDeadline = 100;
          return "hashed";
        }),
      ).rejects.toThrow(/preflight_deadline/u);
      expect(() =>
        dispatchPreflight(
          "after-delayed-tree-connect",
          () => lateConnectOrDdlDispatches++,
        ),
      ).toThrow(/preflight_deadline/u);
      expect(lateConnectOrDdlDispatches).toBe(0);
    } finally {
      suiteDeadline = previousSuiteDeadline;
      rootWorkDeadlineEpoch = previousRootDeadline;
      holdLatched = previousHold;
      dispatchStopped = previousDispatchStopped;
    }
  });

  it("starts cleanup only at cleanup entry and clamps it to the root deadline", () => {
    const prior = {
      rootCleanupDeadlineEpoch,
      cleanupDeadline,
      cleanupPhaseDeadline,
      caseDeadline,
      cleanupMode,
      holdLatched,
      dispatchStopped,
    };
    try {
      const nowEpoch = Date.now();
      rootCleanupDeadlineEpoch = nowEpoch + 7_000;
      const start = performance.now();
      const deadline = startCleanupWindow(start, nowEpoch);
      expect(deadline).toBe(start + 7_000);
      expect(holdLatched).toBe(true);
      expect(dispatchStopped).toBe(true);
      rootCleanupDeadlineEpoch = nowEpoch + 100_000;
      expect(startCleanupWindow(start + 2_000, nowEpoch + 2_000)).toBe(
        start + 2_000 + sharedCleanupLimitMs,
      );
    } finally {
      rootCleanupDeadlineEpoch = prior.rootCleanupDeadlineEpoch;
      cleanupDeadline = prior.cleanupDeadline;
      cleanupPhaseDeadline = prior.cleanupPhaseDeadline;
      caseDeadline = prior.caseDeadline;
      cleanupMode = prior.cleanupMode;
      holdLatched = prior.holdLatched;
      dispatchStopped = prior.dispatchStopped;
    }
  });

  it("reserves force-close time when observer cancellation remains unresolved", async () => {
    const prior = { cleanupDeadline, cleanupPhaseDeadline };
    const start = performance.now();
    cleanupDeadline = start + 120;
    const closeStartBy = forceCloseStartDeadline(start, cleanupDeadline);
    cleanupPhaseDeadline = closeStartBy;
    const cancellation = new Promise<never>(() => {});
    try {
      await expect(
        withinCleanup(cancellation, "offline observer cancellation"),
      ).rejects.toThrow(/cleanup_timeout/u);
      expect(performance.now()).toBeGreaterThanOrEqual(closeStartBy - 5);

      cleanupPhaseDeadline = undefined;
      const clients = ["app", "observer", "worker", "gate"];
      const closeStarts: Array<{ client: string; at: number; budget: number }> =
        [];
      const resolvers: Array<() => void> = [];
      const shutdowns = startOwnedShutdowns(clients, {
        now: () => performance.now(),
        closeStartDeadline: cleanupDeadline,
        cleanupDeadline,
        close(client, timeoutSeconds) {
          closeStarts.push({
            client,
            at: performance.now(),
            budget: timeoutSeconds,
          });
          return new Promise<void>((resolve) => resolvers.push(resolve));
        },
        onClosed: () => {},
        onFailure: (error) => {
          throw error;
        },
      });
      expect(shutdowns.attempted).toEqual(clients);
      expect(closeStarts.map(({ client }) => client)).toEqual(clients);
      expect(
        closeStarts.every(
          ({ at, budget }) => at < cleanupDeadline && budget > 0,
        ),
      ).toBe(true);
      expect(closeStarts[0]?.at).toBeLessThanOrEqual(closeStartBy + 25);
      for (const resolve of resolvers) resolve();
      await Promise.all(shutdowns.tasks);
    } finally {
      cleanupDeadline = prior.cleanupDeadline;
      cleanupPhaseDeadline = prior.cleanupPhaseDeadline;
    }
  });

  it("blocks DNS, fetch, HTTP, TLS, datagrams, and nonliteral sockets then restores exact descriptors", () => {
    const refs: Array<[object, PropertyKey]> = [
      [globalThis, "fetch"],
      [dns, "lookup"],
      [dns, "resolve4"],
      [dns.promises, "lookup"],
      [dns.promises, "resolve4"],
      [dns.Resolver.prototype, "resolve4"],
      [http, "request"],
      [http, "get"],
      [https, "request"],
      [https, "get"],
      [http2, "connect"],
      [tls, "connect"],
      [dgram.Socket.prototype, "send"],
      [net.Socket.prototype, "connect"],
    ];
    const before = refs.map(([target, key]) =>
      Object.getOwnPropertyDescriptor(target, key),
    );
    const attemptsBefore = outgoingAttempts;
    const blockedBefore = blockedNetworkAttempts;
    const restore = installExternalIoRestrictions();
    const originals = [...savedIoDescriptors.entries()];
    try {
      expect(() => (globalThis.fetch as unknown as () => void)()).toThrow(
        /fetch_blocked/u,
      );
      expect(() => dns.lookup("example.invalid", () => {})).toThrow(
        /dns_blocked/u,
      );
      expect(() => dns.resolve4("example.invalid", () => {})).toThrow(
        /dns_blocked/u,
      );
      expect(() => dns.promises.lookup("example.invalid")).toThrow(
        /dns_blocked/u,
      );
      expect(() =>
        new dns.Resolver().resolve4("example.invalid", () => {}),
      ).toThrow(/dns_blocked/u);
      expect(() => http.request("http://example.invalid")).toThrow(
        /http_blocked/u,
      );
      expect(() => http.get("http://example.invalid")).toThrow(/http_blocked/u);
      expect(() => https.request("https://example.invalid")).toThrow(
        /https_blocked/u,
      );
      expect(() => https.get("https://example.invalid")).toThrow(
        /https_blocked/u,
      );
      expect(() => http2.connect("https://example.invalid")).toThrow(
        /http2_blocked/u,
      );
      expect(() => tls.connect(443, "example.invalid")).toThrow(/tls_blocked/u);
      expect(() =>
        Reflect.apply(
          dgram.Socket.prototype.send,
          Object.create(dgram.Socket.prototype),
          [],
        ),
      ).toThrow(/datagram_blocked/u);
      expect(() =>
        Reflect.apply(
          net.Socket.prototype.connect,
          Object.create(net.Socket.prototype),
          [{ host: "example.invalid", port: 443 }],
        ),
      ).toThrow(/socket_blocked/u);
      expect(() =>
        Reflect.apply(
          net.Socket.prototype.connect,
          Object.create(net.Socket.prototype),
          [{ host: targetHost, port: targetPort, path: "/tmp/override.sock" }],
        ),
      ).toThrow(/socket_blocked/u);
      expect(outgoingAttempts - attemptsBefore).toBe(14);
      expect(blockedNetworkAttempts - blockedBefore).toBe(14);
    } finally {
      restore();
    }
    expect(
      refs.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key)),
    ).toEqual(before);
    for (const [reference, descriptor] of originals)
      expect(
        Object.getOwnPropertyDescriptor(reference.target, reference.key),
      ).toEqual(descriptor);
  });

  it("blocks lazy client query-chain dispatch after HOLD is latched", () => {
    const prior = { holdLatched, dispatchStopped, cleanupMode };
    let dispatches = 0;
    const lazy = {
      values() {
        return this;
      },
      execute() {
        dispatches += 1;
        return Promise.resolve("rows");
      },
    };
    // biome-ignore lint/suspicious/noThenProperty: This is a synthetic postgres-js lazy query lifecycle control.
    Object.defineProperty(lazy, "then", {
      value(resolve: (value: string) => unknown) {
        dispatches += 1;
        return Promise.resolve("rows").then(resolve);
      },
    });
    try {
      cleanupMode = true;
      holdLatched = false;
      dispatchStopped = false;
      const chained = guardQuery(lazy).values();
      holdLatched = true;
      expect(() =>
        (
          chained as unknown as {
            then(callback: (value: string) => unknown): unknown;
          }
        ).then((value) => value),
      ).toThrow(/dispatch_stopped/u);
      expect(() => chained.execute()).toThrow(/dispatch_stopped/u);
      expect(dispatches).toBe(0);
    } finally {
      holdLatched = prior.holdLatched;
      dispatchStopped = prior.dispatchStopped;
      cleanupMode = prior.cleanupMode;
    }
  });

  it("latches an unexpected case error before async finalizers while expected rejects stay verifiable", async () => {
    const prior = {
      nativeCaseActive,
      holdLatched,
      dispatchStopped,
      cleanupDeadline,
      cleanupPhaseDeadline,
      caseDeadline,
    };
    let ordinaryDispatches = 0;
    let privateCleanupChecks = 0;
    const retainedQuery = guardQuery({
      execute() {
        ordinaryDispatches += 1;
        return Promise.resolve();
      },
    });
    try {
      nativeCaseActive = true;
      holdLatched = false;
      dispatchStopped = false;
      cleanupDeadline = performance.now() + 1_000;
      cleanupPhaseDeadline = undefined;
      caseDeadline = cleanupDeadline;
      await expect(
        (async () => {
          try {
            throw new Error("unexpected operation failure");
          } catch (error) {
            latchUnexpectedCaseFailure(error);
            throw error;
          } finally {
            try {
              retainedQuery.execute();
            } catch {}
            assertCleanupTime("offline private cleanup capability");
            privateCleanupChecks += 1;
          }
        })(),
      ).rejects.toThrow("unexpected operation failure");
      expect(holdLatched).toBe(true);
      expect(dispatchStopped).toBe(true);
      expect(ordinaryDispatches).toBe(0);
      expect(privateCleanupChecks).toBe(1);
      expect(() => assertTime("offline resumed ordinary work")).toThrow(
        /dispatch_stopped/u,
      );

      holdLatched = false;
      dispatchStopped = false;
      const expectedOutcome = await settled(
        Promise.reject(new Error("expected negative transaction outcome")),
      );
      expect(expectedOutcome.status).toBe("rejected");
      expect(() =>
        assertTime("offline expected-result verification"),
      ).not.toThrow();
      ownedWork.pop();
    } finally {
      nativeCaseActive = prior.nativeCaseActive;
      holdLatched = prior.holdLatched;
      dispatchStopped = prior.dispatchStopped;
      cleanupDeadline = prior.cleanupDeadline;
      cleanupPhaseDeadline = prior.cleanupPhaseDeadline;
      caseDeadline = prior.caseDeadline;
    }
  });

  it("preserves the actual postgres-js lazy Query shape without dispatch", async () => {
    const client = postgres(literalTargetUrl, { max: 1, prepare: false });
    try {
      const pending = client.unsafe("select 1 as fixture_value");
      expect(pending).toBeInstanceOf(Promise);
      expect(typeof pending.values).toBe("function");
      expect(typeof pending.cancel).toBe("function");
      expect((pending as unknown as { executed: boolean }).executed).toBe(
        false,
      );
      const observed = observeDispatchResult(pending);
      expect(observed).toBeInstanceOf(Promise);
      expect(typeof observed.values).toBe("function");
      expect(typeof observed.cancel).toBe("function");
      const valuesQuery = guardQuery(pending).values();
      expect(typeof valuesQuery.cancel).toBe("function");
      expect((pending as unknown as { executed: boolean }).executed).toBe(
        false,
      );
      expect((pending as unknown as { isRaw: string }).isRaw).toBe("values");
    } finally {
      await client.end({ timeout: 1 });
    }
  });

  it("rejects absent, partial, malformed, override and password-bearing authority", () => {
    const prior = new Map(
      environmentNames.map((name) => [name, process.env[name]]),
    );
    try {
      for (const name of environmentNames) delete process.env[name];
      expect(() => validateAuthorityEnvironment()).toThrow(/opt_in_required/u);
      process.env[optInEnv] = "root-approved-local-only";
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
      process.env[cidrEnv] = "172.17.0.2/32";
      process.env[portEnv] = "5432";
      process.env[startEnv] = "2026-10-26 00:00:00+00";
      process.env[ownerEnv] = targetRole;
      process.env[sessionEnv] = targetRole;
      process.env[currentEnv] = targetRole;
      process.env[versionEnv] = "180006";
      expect(validateAuthorityEnvironment()).toMatchObject({
        expectedOid: 12345,
        expectedCidr: "172.17.0.2/32",
        expectedPort: 5432,
        expectedOwner: targetRole,
        expectedSessionUser: targetRole,
        expectedCurrentUser: targetRole,
        expectedVersion: 180006,
      });
      process.env[cidrEnv] = "127.0.0.0/24";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /authority_malformed/u,
      );
      process.env[cidrEnv] = "172.17.0.2/32";
      process.env[portEnv] = "5433";
      expect(validateAuthorityEnvironment().expectedPort).toBe(5433);
      process.env[portEnv] = "05433";
      expect(() => validateAuthorityEnvironment()).toThrow(
        /authority_malformed/u,
      );
      process.env[portEnv] = "5432";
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

    async function openDedicatedDatabase() {
      rootPreflight = parseRootPreflight(process.env[rootPreflightEnv]);
      configureRootDeadlines(rootPreflight);
      await verifyRootPreflight(rootPreflight);
      await checkCanonicalMigrationBytes();
      restoreIo = installExternalIoRestrictions();
      blockedCountAtNativeStart = blockedNetworkAttempts;
      outgoingCountAtNativeStart = outgoingAttempts;
      const authority = validateAuthorityEnvironment();
      const preflightName = appName("preflight");
      const preflight = dispatchPreflight("preflight-client", () =>
        makeNativeClient(preflightName),
      );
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
               inet_server_addr()::cidr::text as server_cidr,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start,
               inet_server_addr()::cidr = ${authority.expectedCidr}::cidr as exact_server_cidr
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
          identity.exact_server_cidr !== true ||
          identity.server_cidr !== authority.expectedCidr
        )
          throw new Error("intelligence_terminal_target_identity_mismatch");
        connectionIdentity = identity as Record<string, unknown>;
        await trackOwnedBackend(preflight, preflightName);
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

      const adminName = appName("migrations");
      admin = dispatchPreflight("migration-client", () =>
        makeNativeClient(adminName),
      );
      await trackOwnedBackend(admin, adminName);
      await applyCanonicalMigrations();
    }

    beforeAll(async () => {
      saveEnvironment();
      if (schemaUrl) {
        const { openResearchFixture } = await import(
          "./pilot-research-protocol.test-fixture"
        );
        restoreIo = installExternalIoRestrictions(
          Number(new URL(schemaUrl).port),
        );
        blockedCountAtNativeStart = blockedNetworkAttempts;
        outgoingCountAtNativeStart = outgoingAttempts;
        schemaFixture = await openResearchFixture(schemaUrl);
        const [row] = await schemaFixture.client`
          SELECT current_database() AS database, current_user AS role, oid::text
          FROM pg_database WHERE datname=current_database()`;
        isolated = {
          url: schemaUrl,
          namespace: schemaFixture.namespace,
          database: row.database,
          role: row.role,
          oid: row.oid,
        };
      } else await openDedicatedDatabase();

      const appNameForClient = appName("app");
      appApplicationName = appNameForClient;
      appClient = dispatchPreflight("app-client", () =>
        makeNativeClient(appNameForClient),
      );
      await trackOwnedBackend(appClient, appApplicationName);
      appDb = guardDb(
        drizzle(appClient, { schema: dbSchema }) as unknown as AppDb,
      );
      testDbRef.current = appDb;
      const observerNameForClient = appName("observer");
      observerApplicationName = observerNameForClient;
      observer = dispatchPreflight("observer-client", () =>
        makeNativeClient(observerNameForClient),
      );
      await trackOwnedBackend(observer, observerApplicationName);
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
      invariantWorkspace = await fixture({ competitor: false });
      const sentinelWorkspace = invariantWorkspace;
      if (!sentinelWorkspace)
        throw new Error("intelligence_terminal_invariant_workspace_missing");
      const invariantCancellation = await withServiceWorkspaceMutation(
        issueCapability(),
        {
          workspaceId: sentinelWorkspace.workspaceId,
          initiatorUserId: sentinelWorkspace.ownerId,
        },
        "owner",
        (tx) =>
          currentRepository().cancelResearchJob(
            tx as unknown as AppTxExecutor,
            sentinelWorkspace.workspaceId,
            sentinelWorkspace.jobId,
          ),
      );
      if (invariantCancellation.state !== "cancelled")
        throw new Error("intelligence_terminal_invariant_job_not_cancelled");
      invariantWorkspaceSnapshot = await snapshot(
        invariantWorkspace.workspaceId,
        invariantWorkspace.jobId,
      );
    }, workLimitMs);

    async function finishCases() {
      startCleanupWindow();
      for (const release of barrierReleases) {
        try {
          release();
        } catch (error) {
          cleanupFailures.push(error);
        }
      }
      const closeStartDeadline = forceCloseStartDeadline(
        performance.now(),
        cleanupDeadline,
      );
      cleanupPhaseDeadline = closeStartDeadline;
      const cleanupObserver = observer;
      if (
        cleanupObserver &&
        performance.now() < closeStartDeadline &&
        Date.now() < rootCleanupDeadlineEpoch
      ) {
        for (const backend of ownedBackendPids.values()) {
          if (backend.applicationName === observerApplicationName) continue;
          if (
            performance.now() >= closeStartDeadline ||
            Date.now() >= rootCleanupDeadlineEpoch
          ) {
            cleanupFailures.push(
              new Error("intelligence_terminal_cancel_phase_deadline_exceeded"),
            );
            break;
          }
          await attemptCleanup(async () => {
            const [active] = await runOwnedCleanupSql<Record<string, unknown>>(
              cleanupObserver,
              "inspectBackend",
              [
                backend.pid,
                backend.backendStart,
                backend.applicationName,
                backend.databaseOid,
                isolated?.database ?? targetName,
                isolated?.role ?? targetRole,
              ],
            );
            if (!active) return;
            if (
              Number(active.pid) !== backend.pid ||
              active.backend_start !== backend.backendStart ||
              active.application_name !== backend.applicationName ||
              String(active.database_oid) !== backend.databaseOid ||
              active.datname !== (isolated?.database ?? targetName) ||
              active.usename !== (isolated?.role ?? targetRole) ||
              active.state !== "active" ||
              typeof active.query !== "string" ||
              !active.query ||
              !active.query_start
            )
              throw new Error(
                `intelligence_terminal_owned_query_identity_missing:${backend.applicationName}`,
              );
            const [cancelled] = await runOwnedCleanupSql<
              Record<string, unknown>
            >(cleanupObserver, "cancelBackend", [
              backend.pid,
              backend.backendStart,
              backend.applicationName,
              backend.databaseOid,
              isolated?.database ?? targetName,
              isolated?.role ?? targetRole,
              active.query,
              active.query_start,
            ]);
            if (cancelled?.cancelled !== true)
              throw new Error(
                `intelligence_terminal_owned_query_cancel_unconfirmed:${backend.applicationName}`,
              );
          }, `cancel-owned-backend:${backend.applicationName}`);
        }
      }
      cleanupPhaseDeadline = undefined;
      const shutdowns = startOwnedShutdowns([...ownedConnections], {
        now: performance.now.bind(performance),
        closeStartDeadline: cleanupDeadline,
        cleanupDeadline,
        close(client, timeoutSeconds) {
          assertCleanupTime("owned-connection-close-start");
          const shutdown = client.end({ timeout: timeoutSeconds });
          trackDispatchOutcome(shutdown);
          return shutdown;
        },
        onClosed(client) {
          ownedConnections.delete(client);
        },
        onFailure(error) {
          cleanupFailures.push(error);
        },
      });
      ownedWork.push(...shutdowns.tasks);
      try {
        await drainWithinCleanup(shutdowns.tasks, "owned-connection-shutdowns");
      } catch (error) {
        cleanupFailures.push(error);
      }
      let drained = false;
      try {
        await drainWithinCleanup(ownedWork, "owned-work-drain");
        drained = true;
      } catch (error) {
        cleanupFailures.push(error);
      }
      const restore = () => {
        if (schemaUrl) return;
        testDbRef.current = null;
        restoreProcessState();
        if (restoreIo) {
          restoreIo();
          restoreIo = undefined;
        }
      };
      if (ownedConnections.size || !drained)
        cleanupFailures.push(
          new Error("intelligence_terminal_cleanup_unsettled"),
        );
      if (cleanupFailures.length) {
        restore();
        throw new Error("intelligence_terminal_owned_cleanup_uncertain", {
          cause: cleanupFailures[0],
        });
      }
      if (
        outgoingAttempts !== outgoingCountAtNativeStart ||
        blockedNetworkAttempts !== blockedCountAtNativeStart
      ) {
        restore();
        throw new Error(
          `intelligence_terminal_external_attempts:${outgoingAttempts - outgoingCountAtNativeStart}`,
        );
      }
      if (
        performance.now() >= cleanupDeadline ||
        Date.now() >= rootCleanupDeadlineEpoch
      ) {
        restore();
        throw new Error("intelligence_terminal_cleanup_deadline_exceeded");
      }
      if (schemaUrl) {
        restore();
        if (nativeCaseFailures || nativeCaseSuccesses !== 12)
          throw new Error("intelligence_terminal_incomplete_schema_run");
        return;
      }
      if (
        connectionIdentity &&
        connectionIdentity.database_name !== targetName
      ) {
        restore();
        throw new Error("intelligence_terminal_target_identity_changed");
      }
      if (
        nativeCaseFailures !== 0 ||
        nativeCaseSuccesses !== 12 ||
        !rootPreflight?.conditionalSuccessTeardown ||
        !rootPreflight.successTeardownGranted ||
        ownedConnections.size !== 0 ||
        !drained
      ) {
        restore();
        throw new Error("intelligence_terminal_hold_target_preserved");
      }
      try {
        await teardownOwnedTarget();
      } finally {
        restore();
      }
    }
    afterAll(async () => {
      try {
        await finishCases();
      } finally {
        if (schemaUrl) {
          try {
            await schemaFixture?.close();
          } finally {
            testDbRef.current = null;
            restoreProcessState();
            restoreIo = undefined;
          }
        }
      }
    }, 35_000);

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
              providerUsage: { kind: "not_reported" },
            };
          },
        };
        const before = await snapshot(f.workspaceId, f.jobId);
        const result = await runIntelligenceWorkerWithCapabilityForTests(
          issueCapability(),
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
          { billing, schedulerEnabled: true, providerPorts },
        );
        expect(result).toMatchObject({ jobsClaimed: 1, jobsFinished: 1 });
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
        expect(after.receiptSources).toEqual([
          expect.objectContaining({
            workspace_id: f.workspaceId,
            actor_id: f.ownerId,
            operation: "research.create",
            key: `fixture-receipt-${f.jobId}`,
            evidence_id: after.evidence[0]?.id,
          }),
        ]);
        expect(after.audit.map((row) => row.action)).toEqual([
          "intelligence.research.succeeded",
        ]);
        expect(after.billingTables).toEqual(before.billingTables);
        const rerun = await runIntelligenceWorkerWithCapabilityForTests(
          issueCapability(),
          { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
          { billing, schedulerEnabled: true, providerPorts },
        );
        expect(rerun.jobsClaimed).toBe(0);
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
                providerUsage: { kind: "not_reported" },
              };
            },
          };
          const result = await runIntelligenceWorkerWithCapabilityForTests(
            issueCapability(),
            { maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 60_000 },
            { billing, schedulerEnabled: true, providerPorts },
          );
          expect(result).toMatchObject({ jobsClaimed: 1, jobsFinished: 1 });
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
                return { results: [], providerUsage: { kind: "not_reported" } };
              },
            },
          },
        );
        expect(secondPass.jobsClaimed).toBe(0);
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

        const generationFixture = await fixture();
        const generationClaim = await claim({
          ...generationFixture,
          configRevision: generationFixture.configRevision,
        });
        if (!generationClaim)
          throw new Error("generation_fixture_claim_failed");
        const generationBefore = await snapshot(
          generationFixture.workspaceId,
          generationFixture.jobId,
        );
        await raw(
          `update intelligence_workspace_state set generation=generation+1,updated_at=clock_timestamp() where workspace_id=$1`,
          [generationFixture.workspaceId],
        );
        const generationResult = await terminal(
          generationFixture,
          generationClaim,
          [
            {
              target: { id: generationFixture.competitorId, version: 1 },
              result: providerResult({
                externalId: `generation-change-${generationFixture.jobId}`,
              }),
            },
          ],
        );
        expect(generationResult).toMatchObject({
          committed: true,
          outcome: "cancelled",
        });
        const generationAfter = await snapshot(
          generationFixture.workspaceId,
          generationFixture.jobId,
        );
        expect(generationAfter.job).toMatchObject({
          state: "cancelled",
          safe_reason: "inputs_changed",
          billing_state: "unknown",
        });
        expect(generationAfter.batches).toEqual([]);
        expect(generationAfter.evidence).toEqual([]);
        expect(generationAfter.observations).toEqual([]);
        expect(generationAfter.receipts).toEqual(generationBefore.receipts);
        expect(generationAfter.receiptSources).toEqual(
          generationBefore.receiptSources,
        );
        expect(generationAfter.audit).toHaveLength(1);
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
        const blockerName = appName("scope-blocker");
        const blocker = makeNativeClient(blockerName);
        await trackOwnedBackend(blocker, blockerName);
        const appNameWaiting = appName("scope-waiter");
        let release!: () => void;
        let locked!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        barrierReleases.add(release);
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
          await trackOwnedBackend(waitingClient, appNameWaiting);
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
        } catch (error) {
          latchUnexpectedCaseFailure(error);
          throw error;
        } finally {
          release();
          await attemptCleanup(blockerOutcome, "blocker drain");
          if (terminalOutcome)
            await attemptCleanup(terminalOutcome, "terminal wait cleanup");
          const closingWaiter = waitingClient;
          if (closingWaiter)
            await attemptCleanup(
              () => closingWaiter.end({ timeout: 5 }),
              "scope waiter close",
            );
          await attemptCleanup(
            () => blocker.end({ timeout: 5 }),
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
        barrierReleases.add(releaseDiscovery);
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
              providerUsage: { kind: "not_reported" },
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
          expect(secondPass.jobsClaimed).toBe(0);
          expect(discoveries).toBe(1);
          noFinancialCalls(billing);
        } catch (error) {
          latchUnexpectedCaseFailure(error);
          throw error;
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
        const blockerName = appName("expiry-blocker");
        const blocker = makeNativeClient(blockerName);
        await trackOwnedBackend(blocker, blockerName);
        const waiterName = appName("expiry-waiter");
        let release!: () => void;
        let locked!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        barrierReleases.add(release);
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
          await trackOwnedBackend(waiter, waiterName);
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
          expect(leaseWait.clockAfterUs).toBeGreaterThan(leaseWait.leaseUs);
        } catch (error) {
          latchUnexpectedCaseFailure(error);
          throw error;
        } finally {
          release();
          await attemptCleanup(blockerOutcome, "expiry blocker drain");
          if (commitOutcome)
            await attemptCleanup(commitOutcome, "expiry terminal cleanup");
          const closingWaiter = waiter;
          if (closingWaiter)
            await attemptCleanup(
              () => closingWaiter.end({ timeout: 5 }),
              "expiry waiter close",
            );
          await attemptCleanup(
            () => blocker.end({ timeout: 5 }),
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
          `insert into intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,origin,provider,provider_version,external_id${isolated ? ",source_class" : ""}) values ($1,$2,1,'prior accepted excerpt','https://fixture.invalid/prior','provider','meta_ad_library','v1.0',$3${isolated ? ",'competitor_ad'" : ""})`,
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
        const gateName = appName("fence-gate");
        const gateClient = makeNativeClient(gateName);
        await trackOwnedBackend(gateClient, gateName);
        let gateLocked = false;
        let terminalOutcome: Promise<Outcome<unknown>> | undefined;
        let before: Awaited<ReturnType<typeof snapshot>> | undefined;
        try {
          assertTime("final-fence-gate-acquire");
          await gateClient`select pg_advisory_lock(${firstKey},${secondKey})`;
          gateLocked = true;
          before = await snapshot(f.workspaceId, f.jobId);
          const dispatchClock = await dbClock();
          const leaseValue = before.job?.lease_until_epoch_us;
          if (!leaseValue || !/^\d+$/u.test(String(leaseValue)))
            throw new Error(
              "intelligence_terminal_lease_timestamp_precision_missing",
            );
          const dispatchLease = BigInt(String(leaseValue));
          if (dispatchClock >= dispatchLease)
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
          expect(leaseWait.leaseUs).toBe(dispatchLease);
          expect(leaseWait.clockAtWaitUs).toBeLessThan(leaseWait.leaseUs);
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
        } catch (error) {
          latchUnexpectedCaseFailure(error);
          throw error;
        } finally {
          if (gateLocked)
            await attemptCleanup(
              () =>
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
              () =>
                rawCleanup(
                  `drop trigger if exists ${triggerName} on intelligence_research_batches`,
                ),
              "drop final fence trigger",
            );
            await attemptCleanup(
              () => rawCleanup(`drop function if exists ${functionName}()`),
              "drop final fence function",
            );
          }
          await attemptCleanup(
            () => gateClient.end({ timeout: 5 }),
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
                  target: { id: f.competitorId, version: 1 },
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
