import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";

vi.mock("server-only", () => ({}));

const fixturePath = fileURLToPath(import.meta.url);
const webRoot = resolve(dirname(fixturePath), "../../../../../");
const repoRoot = resolve(webRoot, "../..");
const planPath =
  "/workspace/slowlane-mvp-content-inventory-20261029/docs/slowlane/recovery/mvp-creative-c2-repair-plan-20261029.md";
const planSha256 =
  "0dfd710e939194ef07767f8431f0eb9e9ed3a35ae75913322a66b4b5e10294f0";
const nodePath = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const pnpmPath = "/workspace/slowlane-toolchain/node_modules/pnpm/pnpm";
const databaseName = "slowlane_test_mvp_creative_c2_20261029";
const expectedUrl = `postgres://slowlane_test@127.0.0.1:55432/${databaseName}`;
const purpose = "slowlane-creative-m2a-native-acceptance";
const auditFaultFunction = "creative_m2a_reject_cleanup_audit_fn";
const auditFaultTrigger = "creative_m2a_reject_cleanup_audit";
const canonicalHashes = {
  "0000_create_users.sql":
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql":
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql":
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  "0006_creative.sql":
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
} as const;

type NativeAuthority = {
  purpose: typeof purpose;
  version: 1;
  source: {
    head: string;
    tree: string;
    planSha256: string;
    fixtureSha256: string;
    loadedSourceSha256: string;
    canonicalSha256: Record<keyof typeof canonicalHashes, string>;
    lockSha256: string;
    packageManifestSha256: string;
    resolvedDependencyRoots: Array<{ path: string; sha256: string }>;
    node: { path: string; realpath: string; sha256: string; version: string };
    pnpm: { path: string; realpath: string; sha256: string; version: string };
  };
  target: {
    database: typeof databaseName;
    oid: string;
    role: "slowlane_test";
    owner: "slowlane_test";
    currentUser: "slowlane_test";
    sessionUser: "slowlane_test";
    serverAddress: string;
    serverPort: 5432;
    serverVersionNum: 180006;
    postmasterStart: string;
  };
  window: {
    issuedAt: string;
    workUntil: string;
    cleanupUntil: string;
    expiresAt: string;
    maximumSuiteMs: number;
    maximumCaseMs: number;
    maximumCleanupMs: number;
  };
  cleanup: {
    retainTarget: true;
    allowFixtureControlCreation: boolean;
    allowFixtureControlRemoval: boolean;
  };
};

const rawUrl = process.env.SLOWLANE_TEST_CREATIVE_C2_DATABASE_URL;
const rawAuthority = process.env.SLOWLANE_TEST_CREATIVE_C2_ROOT_AUTHORITY;
const nativeRequested = rawUrl !== undefined || rawAuthority !== undefined;
const nativeEnabled = rawUrl !== undefined && rawAuthority !== undefined;
const nativePreflightStarted = performance.now();

function exactKeys(value: unknown, keys: readonly string[]) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertPreflightWithin22Seconds() {
  if (nativeEnabled && performance.now() - nativePreflightStarted > 22_000) {
    throw new Error(
      "Creative C2 M2a source/dependency preflight exceeded its 22-second hard cap.",
    );
  }
}

type PackageManifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

function packageJson(path: string): PackageManifest {
  const result = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
  assertPreflightWithin22Seconds();
  return result;
}

function isolatedLocalToolEnv() {
  const names = [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
  ] as const;
  return Object.fromEntries(
    names.flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]!]],
    ),
  ) as NodeJS.ProcessEnv;
}

function gitOutput(args: string[]) {
  const value = execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 1_200,
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
  assertPreflightWithin22Seconds();
  return value;
}

function hashTrackedGitTree() {
  const output = execFileSync(
    "git",
    ["ls-tree", "-rz", "--full-tree", "HEAD"],
    { cwd: repoRoot, timeout: 1_500, maxBuffer: 64 * 1024 * 1024 },
  );
  assertPreflightWithin22Seconds();
  const hasher = createHash("sha256");
  for (const record of output.toString("utf8").split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    hasher.update(`${record.slice(0, tab)}\0${record.slice(tab + 1)}\n`);
  }
  const digest = hasher.digest("hex");
  assertPreflightWithin22Seconds();
  return digest;
}

function hashPackageManifestSet() {
  const paths = gitOutput([
    "ls-files",
    "-z",
    "--",
    "package.json",
    "**/package.json",
  ])
    .split("\0")
    .filter(Boolean)
    .sort();
  const hasher = createHash("sha256");
  for (const path of paths) {
    hasher.update(`${path}\0${sha256(readFileSync(join(repoRoot, path)))}\n`);
    assertPreflightWithin22Seconds();
  }
  return hasher.digest("hex");
}

function hashReferentTree(root: string) {
  const hasher = createHash("sha256");
  const visitedDirectories = new Set<string>();
  function visit(path: string, relativePath: string) {
    assertPreflightWithin22Seconds();
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      const targetText = readlinkSync(path);
      hasher.update(`L\0${relativePath}\0${targetText}\n`);
      const target = realpathSync(path);
      const targetInfo = statSync(target);
      hasher.update(`R\0${relativePath}\0${target}\n`);
      if (targetInfo.isDirectory())
        visitDirectory(target, `${relativePath}/@referent`);
      else {
        hasher.update(readFileSync(target));
        assertPreflightWithin22Seconds();
      }
      return;
    }
    if (info.isDirectory()) {
      visitDirectory(path, relativePath);
      return;
    }
    if (!info.isFile())
      throw new Error(
        `Unsupported dependency referent in pinned tree: ${path}`,
      );
    hasher.update(`F\0${relativePath}\0${info.mode & 0o777}\0${info.size}\n`);
    hasher.update(readFileSync(path));
    assertPreflightWithin22Seconds();
  }
  function visitDirectory(path: string, relativePath: string) {
    assertPreflightWithin22Seconds();
    const real = realpathSync(path);
    if (visitedDirectories.has(real)) {
      hasher.update(`DUP\0${relativePath}\0${real}\n`);
      return;
    }
    visitedDirectories.add(real);
    hasher.update(`D\0${relativePath}\0${real}\n`);
    for (const name of readdirSync(path).sort())
      visit(join(path, name), `${relativePath}/${name}`);
  }
  visit(root, ".");
  const digest = hasher.digest("hex");
  assertPreflightWithin22Seconds();
  return digest;
}

function installedPackageRoot(from: NodeJS.Require, name: string) {
  for (const searchPath of from.resolve.paths(name) ?? []) {
    const manifestPath = join(searchPath, ...name.split("/"), "package.json");
    try {
      if (packageJson(manifestPath).name === name)
        return realpathSync(dirname(manifestPath));
    } catch {
      /* Some packages intentionally have no exported JavaScript entry; inspect the exact installed manifest path. */
    }
  }
  throw new Error(`Cannot locate the resolved package root for ${name}.`);
}

function discoverResolvedDependencyRoots() {
  const roots = new Set<string>();
  const visited = new Set<string>();
  const queue: Array<{ manifestPath: string; includeDev: boolean }> = [
    { manifestPath: join(repoRoot, "package.json"), includeDev: true },
    { manifestPath: join(webRoot, "package.json"), includeDev: true },
  ];
  while (queue.length) {
    assertPreflightWithin22Seconds();
    const current = queue.shift()!;
    const manifestPath = realpathSync(current.manifestPath);
    if (visited.has(manifestPath)) continue;
    visited.add(manifestPath);
    const manifest = packageJson(manifestPath);
    const required = {
      ...(manifest.dependencies ?? {}),
      ...(current.includeDev ? (manifest.devDependencies ?? {}) : {}),
      ...(manifest.peerDependencies ?? {}),
    };
    const optional = {
      ...(manifest.optionalDependencies ?? {}),
      ...Object.fromEntries(
        Object.entries(manifest.peerDependenciesMeta ?? {})
          .filter(([, item]) => item.optional)
          .map(([name]) => [name, "optional-peer"]),
      ),
    };
    for (const name of [
      ...new Set([...Object.keys(required), ...Object.keys(optional)]),
    ].sort()) {
      assertPreflightWithin22Seconds();
      if (
        builtinModules.includes(name) ||
        builtinModules.includes(`node:${name}`)
      )
        continue;
      const from = createRequire(manifestPath);
      let root: string;
      try {
        root = installedPackageRoot(from, name);
      } catch (error) {
        if (Object.hasOwn(optional, name)) continue;
        throw new Error(
          `Required installed dependency ${name} cannot resolve from ${manifestPath}: ${String(error)}`,
        );
      }
      roots.add(root);
      const childManifest = join(root, "package.json");
      if (!visited.has(realpathSync(childManifest)))
        queue.push({ manifestPath: childManifest, includeDev: false });
    }
  }
  for (const binDirectory of [
    join(repoRoot, "node_modules/.bin"),
    join(webRoot, "node_modules/.bin"),
  ]) {
    assertPreflightWithin22Seconds();
    if (!existsSync(binDirectory) || !statSync(binDirectory).isDirectory())
      continue;
    for (const entry of readdirSync(binDirectory).sort())
      roots.add(join(binDirectory, entry));
  }
  return [...roots].sort();
}

function assertResolvedRootPins(
  actual: string[],
  supplied: Array<{ path: string; sha256: string }>,
) {
  const expectedPaths = supplied.map((entry) => entry.path).sort();
  if (
    new Set(expectedPaths).size !== expectedPaths.length ||
    actual.join("\0") !== expectedPaths.join("\0")
  ) {
    throw new Error(
      "Creative C2 M2a resolved dependency root coverage is incomplete or changed.",
    );
  }
}

function loadAuthority(): NativeAuthority {
  if (!nativeEnabled || rawUrl !== expectedUrl)
    throw new Error(
      "Creative C2 M2a native authority must target the exact Root-approved local database URL.",
    );
  let value: unknown;
  try {
    value = JSON.parse(rawAuthority!);
  } catch {
    throw new Error("Creative C2 M2a Root authority is malformed.");
  }
  if (
    !exactKeys(value, [
      "purpose",
      "version",
      "source",
      "target",
      "window",
      "cleanup",
    ])
  )
    throw new Error("Creative C2 M2a Root authority has an unexpected shape.");
  const grant = value as NativeAuthority;
  if (
    grant.purpose !== purpose ||
    grant.version !== 1 ||
    !exactKeys(grant.source, [
      "head",
      "tree",
      "planSha256",
      "fixtureSha256",
      "loadedSourceSha256",
      "canonicalSha256",
      "lockSha256",
      "packageManifestSha256",
      "resolvedDependencyRoots",
      "node",
      "pnpm",
    ]) ||
    !exactKeys(grant.source.node, ["path", "realpath", "sha256", "version"]) ||
    !exactKeys(grant.source.pnpm, ["path", "realpath", "sha256", "version"]) ||
    !exactKeys(grant.target, [
      "database",
      "oid",
      "role",
      "owner",
      "currentUser",
      "sessionUser",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
      "postmasterStart",
    ]) ||
    !exactKeys(grant.window, [
      "issuedAt",
      "workUntil",
      "cleanupUntil",
      "expiresAt",
      "maximumSuiteMs",
      "maximumCaseMs",
      "maximumCleanupMs",
    ]) ||
    !exactKeys(grant.cleanup, [
      "retainTarget",
      "allowFixtureControlCreation",
      "allowFixtureControlRemoval",
    ]) ||
    !exactKeys(grant.source.canonicalSha256, Object.keys(canonicalHashes)) ||
    grant.source.resolvedDependencyRoots.some(
      (entry) => !exactKeys(entry, ["path", "sha256"]),
    )
  ) {
    throw new Error(
      "Creative C2 M2a Root authority is incomplete or malformed.",
    );
  }
  if (
    grant.target.database !== databaseName ||
    grant.target.role !== "slowlane_test" ||
    grant.target.owner !== "slowlane_test" ||
    grant.target.currentUser !== "slowlane_test" ||
    grant.target.sessionUser !== "slowlane_test" ||
    !/^\d+$/.test(grant.target.oid) ||
    !grant.target.serverAddress ||
    grant.target.serverPort !== 5432 ||
    grant.target.serverVersionNum !== 180006 ||
    !grant.target.postmasterStart ||
    !Number.isFinite(Date.parse(grant.window.issuedAt)) ||
    Date.parse(grant.window.issuedAt) > Date.now() ||
    !Number.isFinite(Date.parse(grant.window.workUntil)) ||
    Date.parse(grant.window.workUntil) >
      Date.parse(grant.window.cleanupUntil) ||
    !Number.isFinite(Date.parse(grant.window.cleanupUntil)) ||
    !Number.isFinite(Date.parse(grant.window.expiresAt)) ||
    Date.now() >= Date.parse(grant.window.workUntil) ||
    Date.now() >= Date.parse(grant.window.expiresAt) ||
    grant.window.maximumSuiteMs !== 180_000 ||
    grant.window.maximumCaseMs !== 30_000 ||
    grant.window.maximumCleanupMs !== 20_000 ||
    grant.cleanup.retainTarget !== true ||
    typeof grant.cleanup.allowFixtureControlCreation !== "boolean" ||
    typeof grant.cleanup.allowFixtureControlRemoval !== "boolean"
  ) {
    throw new Error(
      "Creative C2 M2a Root authority does not bind a live exact target and finite work window.",
    );
  }
  const requiredSha256 = /^[a-f0-9]{64}$/;
  const requiredGitObjectId = /^[a-f0-9]{40}$/;
  if (
    !requiredGitObjectId.test(grant.source.head) ||
    !requiredGitObjectId.test(grant.source.tree)
  )
    throw new Error("Creative C2 M2a source Git object pin is malformed.");
  for (const pin of [
    grant.source.planSha256,
    grant.source.fixtureSha256,
    grant.source.loadedSourceSha256,
    grant.source.lockSha256,
    grant.source.packageManifestSha256,
    grant.source.node.sha256,
    grant.source.pnpm.sha256,
  ]) {
    if (!requiredSha256.test(pin))
      throw new Error("Creative C2 M2a source/tool SHA-256 pin is malformed.");
  }
  if (
    !Array.isArray(grant.source.resolvedDependencyRoots) ||
    !grant.source.resolvedDependencyRoots.length ||
    grant.source.resolvedDependencyRoots.some(
      (entry) =>
        !exactKeys(entry, ["path", "sha256"]) ||
        !entry.path ||
        !entry.path.startsWith("/") ||
        !requiredSha256.test(entry.sha256),
    ) ||
    new Set(grant.source.resolvedDependencyRoots.map((entry) => entry.path))
      .size !== grant.source.resolvedDependencyRoots.length
  ) {
    throw new Error(
      "Creative C2 M2a resolved dependency pins are incomplete or duplicated.",
    );
  }
  const head = gitOutput(["rev-parse", "HEAD"]);
  const tree = gitOutput(["rev-parse", "HEAD^{tree}"]);
  if (
    head !== grant.source.head ||
    tree !== grant.source.tree ||
    gitOutput(["status", "--porcelain", "--untracked-files=all"]) !== ""
  )
    throw new Error(
      "Creative C2 M2a source commit/tree differs from the independent grant or checkout is dirty.",
    );
  if (hashTrackedGitTree() !== grant.source.loadedSourceSha256)
    throw new Error(
      "Creative C2 M2a tracked source tree differs from the independent pin.",
    );
  if (
    sha256(readFileSync(resolve(repoRoot, "pnpm-lock.yaml"))) !==
      grant.source.lockSha256 ||
    hashPackageManifestSet() !== grant.source.packageManifestSha256
  ) {
    throw new Error(
      "Creative C2 M2a lockfile or package manifests differ from the independent pin.",
    );
  }
  const resolvedRoots = discoverResolvedDependencyRoots();
  assertResolvedRootPins(resolvedRoots, grant.source.resolvedDependencyRoots);
  for (const dependency of grant.source.resolvedDependencyRoots) {
    if (hashReferentTree(dependency.path) !== dependency.sha256)
      throw new Error(
        `Creative C2 M2a dependency referent differs from the independent pin: ${dependency.path}`,
      );
  }
  assertPreflightWithin22Seconds();
  if (
    sha256(readFileSync(planPath)) !== grant.source.planSha256 ||
    grant.source.planSha256 !== planSha256
  )
    throw new Error(
      "Creative C2 M2a reviewed repair plan differs from its exact pin.",
    );
  if (
    grant.source.node.path !== nodePath ||
    realpathSync(nodePath) !== grant.source.node.realpath ||
    realpathSync(process.execPath) !== grant.source.node.realpath ||
    sha256(readFileSync(grant.source.node.realpath)) !==
      grant.source.node.sha256 ||
    process.versions.node !== grant.source.node.version ||
    grant.source.node.version !== "24.22.1"
  ) {
    throw new Error(
      "Creative C2 M2a Node executable differs from the independent pin.",
    );
  }
  if (
    grant.source.pnpm.path !== pnpmPath ||
    realpathSync(grant.source.pnpm.path) !== grant.source.pnpm.realpath ||
    sha256(readFileSync(grant.source.pnpm.realpath)) !==
      grant.source.pnpm.sha256 ||
    grant.source.pnpm.version !== "12.14.0" ||
    !execFileSync(grant.source.pnpm.path, ["--version"], {
      encoding: "utf8",
      timeout: 1_200,
      env: isolatedLocalToolEnv(),
    })
      .trim()
      .startsWith(grant.source.pnpm.version)
  ) {
    throw new Error(
      "Creative C2 M2a pnpm executable differs from the independent pin.",
    );
  }
  if (sha256(readFileSync(fixturePath)) !== grant.source.fixtureSha256)
    throw new Error(
      "Creative C2 M2a native fixture differs from the independent pin.",
    );
  assertPreflightWithin22Seconds();
  for (const [name, expected] of Object.entries(canonicalHashes)) {
    const actual = sha256(readFileSync(resolve(webRoot, "drizzle", name)));
    if (
      actual !== expected ||
      grant.source.canonicalSha256[name as keyof typeof canonicalHashes] !==
        expected
    ) {
      throw new Error(
        `Creative C2 M2a canonical migration pin mismatch: ${name}.`,
      );
    }
  }
  return grant;
}

const authority = nativeEnabled ? loadAuthority() : undefined;
const nativeDescribe = nativeEnabled ? describe : describe.skip;
const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;
const appName = `${purpose}-app`;
const blockerName = `${purpose}-blocker`;
const observerName = `${purpose}-observer`;
let appClient: ReturnType<typeof postgres> | undefined;
let secondAppClient: ReturnType<typeof postgres> | undefined;
let blockerClient: ReturnType<typeof postgres> | undefined;
let observerClient: ReturnType<typeof postgres> | undefined;
let recovery: ReturnType<typeof createAppMediaRecoverySql> | undefined;
let secondRecovery: ReturnType<typeof createAppMediaRecoverySql> | undefined;
let workspaceId = "";
let actorId = "";
let otherWorkspaceId = "";
let otherActorId = "";
let baselineMediaId = "";
let auditFaultTargetId: string | undefined;
const suiteStartedAt = performance.now();

function requireAuthority() {
  if (!authority) throw new Error("Root authority is absent.");
  if (
    Date.now() >= Date.parse(authority.window.workUntil) ||
    performance.now() - suiteStartedAt >= authority.window.maximumSuiteMs
  ) {
    throw new Error("Creative C2 M2a native work allowance expired.");
  }
  return authority;
}

function requireCleanupAuthority() {
  if (!authority) throw new Error("Root cleanup authority is absent.");
  if (
    Date.now() >= Date.parse(authority.window.cleanupUntil) ||
    Date.now() >= Date.parse(authority.window.expiresAt)
  )
    throw new Error(
      "Creative C2 M2a cleanup allowance expired; retaining target and controls for Root review.",
    );
  return authority;
}

function requireRecovery() {
  if (!recovery || !appClient)
    throw new Error("Native Creative C2 access is not connected.");
  return { access: recovery, app: appClient };
}

async function waitFor<T>(
  run: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline =
    performance.now() +
    Math.min(timeoutMs, requireAuthority().window.maximumCaseMs);
  let last!: T;
  while (performance.now() < deadline) {
    requireAuthority();
    last = await run();
    if (accept(last)) return last;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error(
    `Creative C2 M2a native observation timed out; last value: ${JSON.stringify(last)}.`,
  );
}

async function captureRow(client: ReturnType<typeof postgres>, id: string) {
  requireAuthority();
  const [row] = await client.unsafe<{ row: Record<string, unknown> }[]>(
    "SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id],
  );
  if (!row) throw new Error("Native media fixture disappeared.");
  return row.row;
}

async function verifyTargetIdentity(
  client: ReturnType<typeof postgres>,
  cleanup = false,
) {
  const grant = cleanup ? requireCleanupAuthority() : requireAuthority();
  const [identity] = await client.unsafe<
    Array<{
      database_name: string;
      database_oid: number;
      database_owner: string;
      current_user: string;
      session_user: string;
      server_addr: string;
      server_port: number;
      server_version_num: number;
      postmaster_start: string;
    }>
  >(`SELECT current_database() AS database_name,(SELECT oid FROM pg_database WHERE datname=current_database()) AS database_oid,
    (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS database_owner,current_user,session_user,
    inet_server_addr()::text AS server_addr,inet_server_port() AS server_port,current_setting('server_version_num')::int AS server_version_num,
    pg_postmaster_start_time()::text AS postmaster_start`);
  expect(identity).toMatchObject({
    database_name: grant.target.database,
    database_owner: grant.target.owner,
    current_user: grant.target.currentUser,
    session_user: grant.target.sessionUser,
    server_addr: grant.target.serverAddress,
    server_port: grant.target.serverPort,
    server_version_num: grant.target.serverVersionNum,
    postmaster_start: grant.target.postmasterStart,
  });
  expect(Number(identity!.database_oid)).toBe(Number(grant.target.oid));
}

async function createAuditFaultControl(targetId: string) {
  const client = appClient;
  if (!client || !requireAuthority().cleanup.allowFixtureControlCreation)
    throw new Error(
      "Root authority does not permit creation of the fixed audit fault control.",
    );
  await verifyTargetIdentity(client);
  const [existing] = await client.unsafe<
    { function_exists: boolean; trigger_exists: boolean }[]
  >(
    `SELECT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=$1) AS function_exists,
      EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='identity_audit_events' AND t.tgname=$2 AND NOT t.tgisinternal) AS trigger_exists`,
    [auditFaultFunction, auditFaultTrigger],
  );
  if (existing!.function_exists || existing!.trigger_exists)
    throw new Error(
      "Fixed audit fault control name already exists; refusing to replace it.",
    );
  await client.begin(async (tx) => {
    await tx.unsafe(`CREATE FUNCTION public.${auditFaultFunction}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'controlled Creative C2 audit fault'; END $$`);
    await tx.unsafe(`CREATE TRIGGER ${auditFaultTrigger} BEFORE INSERT ON public.identity_audit_events
      FOR EACH ROW WHEN (NEW.action='creative.media.upload.reject' AND NEW.target_id='${targetId}')
      EXECUTE FUNCTION public.${auditFaultFunction}()`);
  });
  const [control] = await client.unsafe<
    { table_name: string; function_name: string; definition: string }[]
  >(
    `SELECT c.relname AS table_name,p.proname AS function_name,pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND t.tgname=$1`,
    [auditFaultTrigger],
  );
  expect(control).toMatchObject({
    table_name: "identity_audit_events",
    function_name: auditFaultFunction,
  });
  expect(control!.definition).toContain(auditFaultFunction);
  expect(control!.definition).toContain(targetId);
}

async function databaseTimePlus(
  client: ReturnType<typeof postgres>,
  milliseconds: number,
) {
  requireAuthority();
  const [row] = await client.unsafe<{ lease_until: Date }[]>(
    "SELECT clock_timestamp()+($1::int * interval '1 millisecond') AS lease_until",
    [milliseconds],
  );
  return row!.lease_until;
}

async function waitForDbTime(
  client: ReturnType<typeof postgres>,
  target: Date,
) {
  requireAuthority();
  await waitFor(
    async () => {
      const [row] = await client.unsafe<{ expired: boolean }[]>(
        "SELECT clock_timestamp()>$1::timestamptz AS expired",
        [target],
      );
      return row!.expired;
    },
    Boolean,
    8_000,
  );
}

async function expectDatabaseTimeLive(
  client: ReturnType<typeof postgres>,
  target: Date,
) {
  requireAuthority();
  const [row] = await client.unsafe<{ live: boolean }[]>(
    "SELECT clock_timestamp()<$1::timestamptz AS live",
    [target],
  );
  expect(row!.live).toBe(true);
}

async function waitForObservedLockWait(
  blocker: BlockerIdentity,
  targetPid?: number,
) {
  const observer = observerClient;
  if (!observer) throw new Error("Native observer is unavailable.");
  const row = await waitFor(
    async () => {
      const rows = await observer.unsafe<
        Array<{
          pid: number;
          backend_start: string;
          datid: number;
          datname: string;
          usename: string;
          application_name: string;
          query: string;
          query_start: string;
          wait_event_type: string;
          wait_event: string | null;
          blockers: number[];
        }>
      >(
        `SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name,query,query_start::text AS query_start,wait_event_type,wait_event,pg_blocking_pids(pid) AS blockers
         FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' AND application_name=ANY($2::text[])
           AND ($3::int IS NULL OR pid=$3) ORDER BY query_start DESC LIMIT 1`,
        [databaseName, [appName, `${purpose}-app-2`], targetPid ?? null],
      );
      return rows[0];
    },
    (value) =>
      Boolean(
        value &&
          value.wait_event_type === "Lock" &&
          value.blockers.map(Number).includes(blocker.pid),
      ),
    8_000,
  );
  expect(Number(row.datid)).toBe(Number(requireAuthority().target.oid));
  expect(row.datname).toBe(databaseName);
  expect(row.usename).toBe("slowlane_test");
  expect(row.blockers.map(Number)).toContain(blocker.pid);
  const [holder] = await observer.unsafe<
    Array<{
      pid: number;
      backend_start: string;
      datid: number;
      datname: string;
      usename: string;
      application_name: string;
    }>
  >(
    `SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name FROM pg_stat_activity
      WHERE pid=$1 AND backend_start=$2::timestamptz`,
    [blocker.pid, blocker.backendStart],
  );
  expect(holder).toMatchObject({
    pid: blocker.pid,
    backend_start: blocker.backendStart,
    datname: databaseName,
    usename: "slowlane_test",
    application_name: blockerName,
  });
  expect(Number(holder!.datid)).toBe(Number(requireAuthority().target.oid));
  return row;
}

type BlockerIdentity = { pid: number; backendStart: string };

async function holdRowUntilReleased(
  query: string,
  values: readonly unknown[],
  run: (blocker: BlockerIdentity, release: () => void) => Promise<void>,
) {
  if (!blockerClient) throw new Error("Native blocker is unavailable.");
  let announce!: (value: BlockerIdentity) => void;
  let release!: () => void;
  const ready = new Promise<BlockerIdentity>((resolvePromise) => {
    announce = resolvePromise;
  });
  const gate = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  const original = blockerClient.begin(async (tx) => {
    const [identity] = await tx.unsafe<
      { pid: number; backend_start: string }[]
    >(
      "SELECT pg_backend_pid() AS pid,backend_start::text AS backend_start FROM pg_stat_activity WHERE pid=pg_backend_pid()",
    );
    await tx.unsafe(query, [...values] as never[]);
    announce({
      pid: Number(identity!.pid),
      backendStart: identity!.backend_start,
    });
    await gate;
  });
  const active = original.then(() => undefined);
  try {
    const blocker = await Promise.race([
      ready,
      original.then(() => {
        throw new Error(
          "Native row-lock holder transaction ended before its lock was observed.",
        );
      }),
    ]);
    await run(blocker, release);
  } finally {
    release();
    await active;
  }
}

function lockMediaUntilReleased(
  id: string,
  run: (blocker: BlockerIdentity, release: () => void) => Promise<void>,
) {
  return holdRowUntilReleased(
    "SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
    [workspaceId, id],
    run,
  );
}

function lockWorkspaceUntilReleased(
  run: (blocker: BlockerIdentity, release: () => void) => Promise<void>,
) {
  return holdRowUntilReleased(
    "SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE",
    [workspaceId],
    run,
  );
}

async function createMedia(
  id: string = randomUUID(),
  input: {
    workspaceId?: string;
    actorId?: string;
    status?: string;
    uploadState?: string;
    quotaState?: string;
    multipartState?: string;
    multipartUploadId?: string | null;
    reservationId?: string | null;
    storageVersion?: string | null;
  } = {},
) {
  requireAuthority();
  const client = appClient;
  if (!client) throw new Error("Native application client is unavailable.");
  await client.unsafe(
    `INSERT INTO creative_media (workspace_id,created_by,id,object_key,context,declared_bytes,reservation_id,expires_at,status,upload_state,quota_state,multipart_state,multipart_upload_id,storage_version,updated_at,recovery_fence)
     VALUES ($1,$2,$3,$4,'library',100,$5,clock_timestamp()-interval '1 day',$6,$7,$8,$9,$10,$11,clock_timestamp()-interval '1 day',0)`,
    [
      input.workspaceId ?? workspaceId,
      input.actorId ?? actorId,
      id,
      `creative/private/${input.workspaceId ?? workspaceId}/uploads/${id}`,
      input.reservationId ?? null,
      input.status ?? "rejected",
      input.uploadState ?? "cleanup_pending",
      input.quotaState ?? "unknown",
      input.multipartState ?? "aborted",
      input.multipartUploadId ?? null,
      input.storageVersion ?? null,
    ],
  );
  return id;
}

type FamilySnapshot = {
  media: Record<string, unknown>[];
  effects: Record<string, unknown>[];
  workspaces: Record<string, unknown>[];
  memberships: Record<string, unknown>[];
  audits: Record<string, unknown>[];
  sets: Record<string, unknown>[];
  members: Record<string, unknown>[];
  personas: Record<string, unknown>[];
  users: Record<string, unknown>[];
};

async function familySnapshot(): Promise<FamilySnapshot> {
  requireAuthority();
  const db = appClient;
  if (!db || !otherWorkspaceId)
    throw new Error("Native family fixture is not initialized.");
  const workspaceIds = [workspaceId, otherWorkspaceId];
  const [
    media,
    effects,
    workspaces,
    memberships,
    audits,
    sets,
    members,
    personas,
    users,
  ] = await Promise.all([
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(e) AS row FROM creative_media_effects e WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(w) AS row FROM identity_workspaces w WHERE id=ANY($1::uuid[]) ORDER BY id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(m) AS row FROM identity_memberships m WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,user_id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(a) AS row FROM identity_audit_events a WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(s) AS row FROM creative_sets s WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(m) AS row FROM creative_set_members m WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,set_id,position",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(p) AS row FROM creative_personas p WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id",
      [workspaceIds],
    ),
    db.unsafe<{ row: Record<string, unknown> }[]>(
      "SELECT to_jsonb(u) AS row FROM users u WHERE email LIKE '%@creative-m2a.example.test' ORDER BY id",
    ),
  ]);
  return {
    media: media.map(({ row }) => row),
    effects: effects.map(({ row }) => row),
    workspaces: workspaces.map(({ row }) => row),
    memberships: memberships.map(({ row }) => row),
    audits: audits.map(({ row }) => row),
    sets: sets.map(({ row }) => row),
    members: members.map(({ row }) => row),
    personas: personas.map(({ row }) => row),
    users: users.map(({ row }) => row),
  };
}

async function captureEffect(client: ReturnType<typeof postgres>, id: string) {
  requireAuthority();
  const [row] = await client.unsafe<{ row: Record<string, unknown> }[]>(
    "SELECT to_jsonb(e) AS row FROM creative_media_effects e WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'",
    [workspaceId, id],
  );
  if (!row) throw new Error("Native delete-effect fixture disappeared.");
  return row.row;
}

function scope(
  id: string,
  leaseToken: string,
  fence: number,
  input: {
    actorId?: string;
    workspaceId?: string;
    reservationId?: string | null;
    multipartUploadId?: string;
  } = {},
) {
  const scopedWorkspace = input.workspaceId ?? workspaceId;
  return {
    workspaceId: scopedWorkspace,
    actorId: input.actorId ?? actorId,
    uploadId: id,
    objectKey: `creative/private/${scopedWorkspace}/uploads/${id}`,
    reservationKey: `creative:upload:${id}`,
    reservationId: input.reservationId ?? null,
    ...(input.multipartUploadId
      ? { multipartUploadId: input.multipartUploadId }
      : {}),
    leaseToken,
    fence,
  };
}

async function insertDeleteReceipt(
  id: string,
  leaseToken: string,
  leaseUntil: Date,
  fence: number,
  objectVersion: string,
  providerRequestId: string,
) {
  requireAuthority();
  const app = appClient;
  if (!app) throw new Error("Native application client is unavailable.");
  const binding = mediaDeleteBindingSha256({
    workspaceId,
    uploadId: id,
    actorId,
    reservationKey: `creative:upload:${id}`,
    objectKey: `creative/private/${workspaceId}/uploads/${id}`,
    objectVersion,
  });
  await app.unsafe(
    "UPDATE creative_media SET storage_version=$3 WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id, objectVersion],
  );
  await app.unsafe(
    `INSERT INTO creative_media_effects
    (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,provider_request_id,command_binding_sha256,outcome,recovery_lease_token,recovery_lease_until,recovery_fence)
    VALUES ($1,$2,$3,'delete',$4,$5,$6,$7,$8,'deleted',$9,$10,$11)`,
    [
      workspaceId,
      id,
      actorId,
      `creative:upload:${id}`,
      `creative/private/${workspaceId}/uploads/${id}`,
      objectVersion,
      providerRequestId,
      binding,
      leaseToken,
      leaseUntil,
      fence,
    ],
  );
}

nativeDescribe("Creative C2 M2a native PostgreSQL lease fences", () => {
  beforeAll(
    async () => {
      const grant = requireAuthority();
      process.env.INTERNAL_JOB_TOKEN =
        "creative-m2a-native-synthetic-token-only";
      process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
      appClient = postgres(expectedUrl, {
        max: 5,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 10,
        connection: {
          application_name: appName,
          lock_timeout: 12_000,
          statement_timeout: 15_000,
        },
      });
      const [identity] = await appClient.unsafe<
        Array<{
          database_name: string;
          database_oid: number;
          database_owner: string;
          current_user: string;
          session_user: string;
          server_addr: string;
          server_port: number;
          server_version_num: number;
          postmaster_start: string;
          pid: number;
          other_sessions: number;
        }>
      >(
        `SELECT current_database() AS database_name,(SELECT oid FROM pg_database WHERE datname=current_database()) AS database_oid,
          (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS database_owner,
          current_user,session_user,inet_server_addr()::text AS server_addr,inet_server_port() AS server_port,
          current_setting('server_version_num')::int AS server_version_num,pg_postmaster_start_time()::text AS postmaster_start,
          pg_backend_pid() AS pid,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS other_sessions`,
      );
      expect(identity).toMatchObject({
        database_name: grant.target.database,
        database_owner: grant.target.owner,
        current_user: grant.target.currentUser,
        session_user: grant.target.sessionUser,
        server_addr: grant.target.serverAddress,
        server_port: grant.target.serverPort,
        server_version_num: grant.target.serverVersionNum,
        postmaster_start: grant.target.postmasterStart,
        other_sessions: 0,
      });
      expect(Number(identity!.database_oid)).toBe(Number(grant.target.oid));
      const [profile] = await appClient.unsafe<
        Array<{ relations: number; routines: number; triggers: number }>
      >(
        `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS relations,
              (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS routines,
              (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS triggers`,
      );
      expect(profile).toEqual({ relations: 0, routines: 0, triggers: 0 });
      for (const name of Object.keys(canonicalHashes) as Array<
        keyof typeof canonicalHashes
      >) {
        await appClient.unsafe(
          readFileSync(resolve(webRoot, "drizzle", name), "utf8"),
        );
      }
      secondAppClient = postgres(expectedUrl, {
        max: 2,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 10,
        connection: {
          application_name: `${purpose}-app-2`,
          lock_timeout: 12_000,
          statement_timeout: 15_000,
        },
      });
      blockerClient = postgres(expectedUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 10,
        connection: {
          application_name: blockerName,
          lock_timeout: 12_000,
          statement_timeout: 15_000,
        },
      });
      observerClient = postgres(expectedUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 10,
        connection: {
          application_name: observerName,
          lock_timeout: 3_000,
          statement_timeout: 5_000,
        },
      });
      const db = drizzle(appClient, { schema }) as unknown as AppDb;
      const db2 = drizzle(secondAppClient, { schema }) as unknown as AppDb;
      recovery = createAppMediaRecoverySql({ database: db });
      secondRecovery = createAppMediaRecoverySql({ database: db2 });
      workspaceId = randomUUID();
      actorId = randomUUID();
      otherWorkspaceId = randomUUID();
      otherActorId = randomUUID();
      await appClient.begin(async (tx) => {
        await tx.unsafe("INSERT INTO users(id,email) VALUES ($1,$2)", [
          actorId,
          `${actorId}@creative-m2a.example.test`,
        ]);
        await tx.unsafe(
          "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ($1,'M2a lease tests',$2)",
          [workspaceId, actorId],
        );
        await tx.unsafe(
          "INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)",
          [workspaceId, actorId],
        );
        await tx.unsafe("INSERT INTO users(id,email) VALUES ($1,$2)", [
          otherActorId,
          `${otherActorId}@creative-m2a.example.test`,
        ]);
        await tx.unsafe(
          "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ($1,'Unrelated M2a workspace',$2)",
          [otherWorkspaceId, otherActorId],
        );
        await tx.unsafe(
          "INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)",
          [otherWorkspaceId, otherActorId],
        );
      });
      baselineMediaId = randomUUID();
      const unrelatedMediaId = randomUUID();
      await createMedia(baselineMediaId, {
        status: "validating",
        uploadState: "multipart_completing",
        multipartState: "complete_pending",
        multipartUploadId: "baseline-multipart",
      });
      await createMedia(unrelatedMediaId, {
        workspaceId: otherWorkspaceId,
        actorId: otherActorId,
      });
      const baselineSetId = randomUUID();
      await appClient.begin(async (tx) => {
        await tx.unsafe(
          "INSERT INTO creative_media_effects(workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,command_binding_sha256,outcome) VALUES ($1,$2,$3,'release',$4,$5,$6,'unknown')",
          [
            workspaceId,
            baselineMediaId,
            actorId,
            `creative:upload:${baselineMediaId}`,
            `creative/private/${workspaceId}/uploads/${baselineMediaId}`,
            "a".repeat(64),
          ],
        );
        await tx.unsafe(
          "INSERT INTO identity_audit_events(workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES ($1,$2,'system','creative.m2a.fixture.baseline','media',$3,'{}'::jsonb)",
          [workspaceId, actorId, baselineMediaId],
        );
        await tx.unsafe(
          "INSERT INTO creative_sets(id,workspace_id,created_by,name,media_type) VALUES ($1,$2,$3,'M2a preservation set','image')",
          [baselineSetId, workspaceId, actorId],
        );
        await tx.unsafe(
          "INSERT INTO creative_set_members(workspace_id,set_id,media_id,media_version,position) VALUES ($1,$2,$3,1,0)",
          [workspaceId, baselineSetId, baselineMediaId],
        );
        await tx.unsafe(
          "INSERT INTO creative_personas(workspace_id,created_by,name,base_media_id,base_media_version) VALUES ($1,$2,'M2a preservation persona',$3,1)",
          [workspaceId, actorId, baselineMediaId],
        );
        await tx.unsafe(
          "INSERT INTO creative_personas(workspace_id,created_by,name,base_media_id,base_media_version) VALUES ($1,$2,'Unrelated preservation persona',$3,1)",
          [otherWorkspaceId, otherActorId, unrelatedMediaId],
        );
      });
      const nonempty = await familySnapshot();
      expect(nonempty).toMatchObject({
        media: expect.any(Array),
        effects: expect.any(Array),
        workspaces: expect.any(Array),
        memberships: expect.any(Array),
        audits: expect.any(Array),
        sets: expect.any(Array),
        members: expect.any(Array),
        personas: expect.any(Array),
        users: expect.any(Array),
      });
      for (const family of Object.values(nonempty))
        expect(family.length).toBeGreaterThan(0);
    },
    Math.min(25_000, authority?.window.maximumSuiteMs ?? 25_000),
  );

  afterAll(async () => {
    const cleanupStarted = performance.now();
    let cleanupFailure: unknown;
    try {
      const cleanupGrant = requireCleanupAuthority();
      if (appClient) await verifyTargetIdentity(appClient, true);
      if (appClient && auditFaultTargetId) {
        if (
          !cleanupGrant.cleanup.allowFixtureControlRemoval ||
          cleanupGrant.window.maximumCleanupMs !== 20_000
        ) {
          throw new Error(
            "Root authority does not permit bounded removal of the fixed audit fault controls.",
          );
        }
        await verifyTargetIdentity(appClient, true);
        const [control] = await appClient.unsafe<
          {
            trigger_exists: boolean;
            function_exists: boolean;
            definition: string | null;
          }[]
        >(
          `SELECT EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relname='identity_audit_events' AND t.tgname=$1 AND NOT t.tgisinternal) AS trigger_exists,
            EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=$2) AS function_exists,
            (SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relname='identity_audit_events' AND t.tgname=$1 AND NOT t.tgisinternal) AS definition`,
          [auditFaultTrigger, auditFaultFunction],
        );
        if (
          !control ||
          !control.trigger_exists ||
          !control.function_exists ||
          !control.definition?.includes(auditFaultFunction)
        )
          throw new Error(
            "Exact fixed audit fault controls do not match the retained fixture identity.",
          );
        expect(control.definition).toContain(auditFaultTargetId);
        await appClient.begin(async (tx) => {
          await tx.unsafe(
            `DROP TRIGGER ${auditFaultTrigger} ON public.identity_audit_events`,
          );
          await tx.unsafe(`DROP FUNCTION public.${auditFaultFunction}()`);
        });
        const [removed] = await appClient.unsafe<
          { trigger_exists: boolean; function_exists: boolean }[]
        >(
          `SELECT EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relname='identity_audit_events' AND t.tgname=$1 AND NOT t.tgisinternal) AS trigger_exists,
            EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=$2) AS function_exists`,
          [auditFaultTrigger, auditFaultFunction],
        );
        expect(removed).toEqual({
          trigger_exists: false,
          function_exists: false,
        });
      }
      if (
        performance.now() - cleanupStarted >
        cleanupGrant.window.maximumCleanupMs
      )
        throw new Error(
          "Creative C2 M2a fixture control cleanup exceeded its Root grant.",
        );
    } catch (error) {
      cleanupFailure = error;
    }
    const closes = [
      observerClient?.end({ timeout: 5 }),
      blockerClient?.end({ timeout: 5 }),
      secondAppClient?.end({ timeout: 5 }),
      appClient?.end({ timeout: 5 }),
    ].filter((promise): promise is Promise<void> => promise !== undefined);
    try {
      await Promise.all(closes);
      if (
        authority &&
        performance.now() - cleanupStarted > authority.window.maximumCleanupMs
      )
        cleanupFailure ??= new Error(
          "Creative C2 M2a owned backend shutdown exceeded its Root cleanup grant.",
        );
    } catch (error) {
      cleanupFailure ??= error;
    } finally {
      if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
      if (originalJobScopes === undefined)
        delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    }
    if (cleanupFailure) throw cleanupFailure;
  });

  it(
    "denies an unchanged media-row claim after the observed lock wait crosses database time",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const before = await captureRow(app, id);
      const familiesBefore = await familySnapshot();
      const leaseToken = randomUUID();
      const leaseUntil = await databaseTimePlus(app, 2_000);
      await lockMediaUntilReleased(id, async (blocker, release) => {
        await expectDatabaseTimeLive(app, leaseUntil);
        const pending = access.claim({
          workspaceId,
          uploadId: id,
          actorId,
          leaseToken,
          leaseUntil,
        });
        void pending.catch(() => undefined);
        let result: number | null | undefined;
        try {
          const waiter = await waitForObservedLockWait(blocker);
          expect(waiter.query.toLowerCase()).toContain("from creative_media");
          expect(waiter.query.toLowerCase()).toContain("for update");
          expect(Date.parse(waiter.query_start)).toBeLessThan(
            leaseUntil.getTime(),
          );
          await waitForDbTime(app, leaseUntil);
          // The blocker performs no UPDATE. This proves the unchanged-row case that an
          // UPDATE predicate evaluated before its wait cannot establish by itself.
          expect(await captureRow(app, id)).toEqual(before);
          release();
          result = await pending;
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
        }
        expect(result).toBeNull();
      });
      expect(await captureRow(app, id)).toEqual(before);
      expect(await familySnapshot()).toEqual(familiesBefore);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rechecks an expired request after its Workspace lock wait",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const before = await captureRow(app, id);
      const familiesBefore = await familySnapshot();
      const leaseToken = randomUUID();
      const leaseUntil = await databaseTimePlus(app, 2_000);
      await lockWorkspaceUntilReleased(async (blocker, release) => {
        await expectDatabaseTimeLive(app, leaseUntil);
        const pending = access.claim({
          workspaceId,
          uploadId: id,
          actorId,
          leaseToken,
          leaseUntil,
        });
        void pending.catch(() => undefined);
        try {
          const waiter = await waitForObservedLockWait(blocker);
          expect(waiter.query.toLowerCase()).toContain("identity_workspaces");
          expect(waiter.query.toLowerCase()).toContain("for update");
          expect(Date.parse(waiter.query_start)).toBeLessThan(
            leaseUntil.getTime(),
          );
          await waitForDbTime(app, leaseUntil);
          release();
          await expect(pending).resolves.toBeNull();
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
        }
      });
      expect(await captureRow(app, id)).toEqual(before);
      expect(await familySnapshot()).toEqual(familiesBefore);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "keeps a live claim positive and serializes two independently competing sessions",
    async () => {
      requireAuthority();
      const { access } = requireRecovery();
      const id = await createMedia();
      const leaseUntil = await databaseTimePlus(appClient!, 30_000);
      const a = randomUUID();
      const b = randomUUID();
      const results = await Promise.all([
        access.claim({
          workspaceId,
          uploadId: id,
          actorId,
          leaseToken: a,
          leaseUntil,
        }),
        secondRecovery!.claim({
          workspaceId,
          uploadId: id,
          actorId,
          leaseToken: b,
          leaseUntil,
        }),
      ]);
      expect(results.filter((result) => result !== null)).toHaveLength(1);
      expect(results.filter((result) => result === null)).toHaveLength(1);
      const [row] = await appClient!.unsafe<
        { recovery_lease_token: string; recovery_fence: string }[]
      >(
        "SELECT recovery_lease_token,recovery_fence::text FROM creative_media WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      expect([a, b]).toContain(row!.recovery_lease_token);
      expect(Number(row!.recovery_fence)).toBe(1);
      const liveToken = String(row!.recovery_lease_token);
      expect(
        await access.authorizeEffect({
          ...scope(id, liveToken, 1),
          action: "cleanup_storage",
        }),
      ).toBe(true);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rejects an effect check after its unchanged media-row wait crosses the live lease",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const leaseToken = randomUUID();
      const leaseUntil = await databaseTimePlus(app, 2_000);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken,
        leaseUntil,
      });
      expect(fence).not.toBeNull();
      const input = {
        ...scope(id, leaseToken, fence!),
        action: "cleanup_storage" as const,
      };
      const before = await captureRow(app, id);
      const familiesBefore = await familySnapshot();
      await lockMediaUntilReleased(id, async (blocker, release) => {
        await expectDatabaseTimeLive(app, leaseUntil);
        const pending = access.authorizeEffect(input);
        void pending.catch(() => undefined);
        try {
          const waiter = await waitForObservedLockWait(blocker);
          expect(waiter.query.toLowerCase()).toContain("from creative_media");
          expect(waiter.query.toLowerCase()).toContain("for update");
          expect(Date.parse(waiter.query_start)).toBeLessThan(
            leaseUntil.getTime(),
          );
          await waitForDbTime(app, leaseUntil);
          release();
          await expect(pending).rejects.toThrow("lease is stale");
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
        }
      });
      expect(await captureRow(app, id)).toEqual(before);
      expect(await familySnapshot()).toEqual(familiesBefore);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rejects delete reconciliation after its exact receipt-row wait crosses the live lease",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const leaseToken = randomUUID();
      const leaseUntil = await databaseTimePlus(app, 2_500);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken,
        leaseUntil,
      });
      expect(fence).not.toBeNull();
      const objectVersion = `native-version-${randomUUID()}`;
      const providerRequestId = `native-delete-${randomUUID()}`;
      const commandBinding = mediaDeleteBindingSha256({
        workspaceId,
        uploadId: id,
        actorId,
        reservationKey: `creative:upload:${id}`,
        objectKey: `creative/private/${workspaceId}/uploads/${id}`,
        objectVersion,
      });
      await app.unsafe(
        "UPDATE creative_media SET storage_version=$3 WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id, objectVersion],
      );
      await app.unsafe(
        `INSERT INTO creative_media_effects
        (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,provider_request_id,command_binding_sha256,outcome,recovery_lease_token,recovery_lease_until,recovery_fence)
       VALUES ($1,$2,$3,'delete',$4,$5,$6,$7,$8,'deleted',$9,$10,$11)`,
        [
          workspaceId,
          id,
          actorId,
          `creative:upload:${id}`,
          `creative/private/${workspaceId}/uploads/${id}`,
          objectVersion,
          providerRequestId,
          commandBinding,
          leaseToken,
          leaseUntil,
          fence,
        ],
      );
      const mediaBefore = await captureRow(app, id);
      const effectBefore = await captureEffect(app, id);
      const familiesBefore = await familySnapshot();
      let callbackCalled = false;
      await holdRowUntilReleased(
        "SELECT id FROM creative_media_effects WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete' FOR UPDATE",
        [workspaceId, id],
        async (blocker, release) => {
          await expectDatabaseTimeLive(app, leaseUntil);
          const pending = access.reconcileDeleted(
            scope(id, leaseToken, fence!),
            100,
            providerRequestId,
            async () => {
              callbackCalled = true;
            },
          );
          void pending.catch(() => undefined);
          try {
            const waiter = await waitForObservedLockWait(blocker);
            expect(waiter.query.toLowerCase()).toContain(
              "creative_media_effects",
            );
            expect(waiter.query.toLowerCase()).toContain("for update");
            expect(Date.parse(waiter.query_start)).toBeLessThan(
              leaseUntil.getTime(),
            );
            await waitForDbTime(app, leaseUntil);
            release();
            await expect(pending).rejects.toThrow(
              "Confirmed media deletion receipt is unavailable",
            );
          } finally {
            release();
            await pending.then(
              () => undefined,
              () => undefined,
            );
          }
        },
      );
      expect(callbackCalled).toBe(false);
      expect(await captureRow(app, id)).toEqual(mediaBefore);
      expect(await captureEffect(app, id)).toEqual(effectBefore);
      expect(await familySnapshot()).toEqual(familiesBefore);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "reasserts disabled job capability after a claim media-lock wait",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const before = await familySnapshot();
      await lockMediaUntilReleased(id, async (blocker, release) => {
        const tokenBefore = process.env.INTERNAL_JOB_SCOPES;
        const pending = access.claim({
          workspaceId,
          uploadId: id,
          actorId,
          leaseToken: randomUUID(),
          leaseUntil: await databaseTimePlus(app, 30_000),
        });
        void pending.catch(() => undefined);
        try {
          await waitForObservedLockWait(blocker);
          process.env.INTERNAL_JOB_SCOPES = "";
          release();
          await expect(pending).rejects.toThrow("Service purpose is disabled");
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
          if (tokenBefore === undefined) delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = tokenBefore;
        }
      });
      expect(await familySnapshot()).toEqual(before);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "reasserts disabled job capability after an effect media-lock wait",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const token = randomUUID();
      const until = await databaseTimePlus(app, 30_000);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      const before = await familySnapshot();
      await lockMediaUntilReleased(id, async (blocker, release) => {
        const tokenBefore = process.env.INTERNAL_JOB_SCOPES;
        let callbackCalled = false;
        const pending = access.withEffect(
          { ...scope(id, token, fence!), action: "cleanup_storage" },
          async () => {
            callbackCalled = true;
          },
        );
        void pending.catch(() => undefined);
        try {
          await waitForObservedLockWait(blocker);
          process.env.INTERNAL_JOB_SCOPES = "";
          release();
          await expect(pending).rejects.toThrow("Service purpose is disabled");
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
          if (tokenBefore === undefined) delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = tokenBefore;
        }
        expect(callbackCalled).toBe(false);
      });
      expect(await familySnapshot()).toEqual(before);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rolls back a staged withEffect mutation and cleanup audit after the final live fence expires",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      await app.unsafe(
        "UPDATE creative_media SET quota_state='released' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      const token = randomUUID();
      const until = await databaseTimePlus(app, 1_200);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      const before = await familySnapshot();
      let callbackCalled = false;
      await expect(
        access.withEffect(
          { ...scope(id, token, fence!), action: "finish_cleanup" },
          async (_appTx, tx) => {
            callbackCalled = true;
            await tx.unsafe(
              "UPDATE creative_media SET upload_state='staging' WHERE workspace_id=$1 AND id=$2",
              [workspaceId, id],
            );
            await app.unsafe("SELECT pg_sleep(1.4)");
            return "staged";
          },
        ),
      ).rejects.toThrow("Media recovery lease is stale");
      expect(callbackCalled).toBe(true);
      expect(await familySnapshot()).toEqual(before);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "commits a live withEffect mutation and its real cleanup audit",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      await app.unsafe(
        "UPDATE creative_media SET quota_state='released' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      const token = randomUUID();
      const until = await databaseTimePlus(app, 30_000);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      const result = await access.withEffect(
        { ...scope(id, token, fence!), action: "finish_cleanup" },
        async (_appTx, tx) => {
          await tx.unsafe(
            "UPDATE creative_media SET upload_state='staging' WHERE workspace_id=$1 AND id=$2",
            [workspaceId, id],
          );
          return "persisted";
        },
      );
      expect(result).toBe("persisted");
      const [media] = await app.unsafe<{ upload_state: string }[]>(
        "SELECT upload_state FROM creative_media WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      const [audit] = await app.unsafe<{ count: number }[]>(
        "SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1 AND target_id=$2 AND action='creative.media.upload.reject'",
        [workspaceId, id],
      );
      expect(media!.upload_state).toBe("staging");
      expect(Number(audit!.count)).toBe(1);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rolls back a staged cleanup mutation when the exact audit fault control rejects its audit",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      await app.unsafe(
        "UPDATE creative_media SET quota_state='released' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      auditFaultTargetId = id;
      await createAuditFaultControl(id);
      const token = randomUUID();
      const until = await databaseTimePlus(app, 30_000);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      const before = await familySnapshot();
      let callbackCalled = false;
      await expect(
        access.withEffect(
          { ...scope(id, token, fence!), action: "finish_cleanup" },
          async (_appTx, tx) => {
            callbackCalled = true;
            await tx.unsafe(
              "UPDATE creative_media SET upload_state='staging' WHERE workspace_id=$1 AND id=$2",
              [workspaceId, id],
            );
          },
        ),
      ).rejects.toThrow("controlled Creative C2 audit fault");
      expect(callbackCalled).toBe(true);
      expect(await familySnapshot()).toEqual(before);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "rolls back reconcileDeleted callback mutations after its final fence expires and commits a live control",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const token = randomUUID();
      const until = await databaseTimePlus(app, 1_300);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      const version = `native-version-${randomUUID()}`;
      const request = `native-delete-${randomUUID()}`;
      await insertDeleteReceipt(id, token, until, fence!, version, request);
      const before = await familySnapshot();
      let callbackCalled = false;
      await expect(
        access.reconcileDeleted(
          scope(id, token, fence!),
          100,
          request,
          async (tx) => {
            callbackCalled = true;
            await tx.execute(
              drizzleSql`UPDATE creative_media SET upload_state='staging' WHERE workspace_id=${workspaceId} AND id=${id}`,
            );
            await tx.execute(drizzleSql`SELECT pg_sleep(1.5)`);
          },
        ),
      ).rejects.toThrow("Media recovery lease is stale");
      expect(callbackCalled).toBe(true);
      expect(await familySnapshot()).toEqual(before);

      const liveId = await createMedia();
      const liveToken = randomUUID();
      const liveUntil = await databaseTimePlus(app, 30_000);
      const liveFence = await access.claim({
        workspaceId,
        uploadId: liveId,
        actorId,
        leaseToken: liveToken,
        leaseUntil: liveUntil,
      });
      expect(liveFence).not.toBeNull();
      const liveVersion = `native-version-${randomUUID()}`;
      const liveRequest = `native-delete-${randomUUID()}`;
      await insertDeleteReceipt(
        liveId,
        liveToken,
        liveUntil,
        liveFence!,
        liveVersion,
        liveRequest,
      );
      await access.reconcileDeleted(
        scope(liveId, liveToken, liveFence!),
        100,
        liveRequest,
        async (tx) => {
          await tx.execute(
            drizzleSql`UPDATE creative_media SET upload_state='staging' WHERE workspace_id=${workspaceId} AND id=${liveId}`,
          );
        },
      );
      const [persisted] = await app.unsafe<{ upload_state: string }[]>(
        "SELECT upload_state FROM creative_media WHERE workspace_id=$1 AND id=$2",
        [workspaceId, liveId],
      );
      expect(persisted!.upload_state).toBe("staging");
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );

  it(
    "allows revoked creator cleanup but denies revoked creator completion",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const revokedActor = randomUUID();
      const multipart = `revoked-multipart-${randomUUID()}`;
      const id = randomUUID();
      await app.unsafe("INSERT INTO users(id,email) VALUES ($1,$2)", [
        revokedActor,
        `${revokedActor}@creative-m2a.example.test`,
      ]);
      await app.unsafe(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, revokedActor],
      );
      await createMedia(id, {
        actorId: revokedActor,
        status: "validating",
        uploadState: "multipart_completing",
        multipartState: "complete_pending",
        multipartUploadId: multipart,
      });
      const token = randomUUID();
      const until = await databaseTimePlus(app, 30_000);
      const fence = await access.claim({
        workspaceId,
        uploadId: id,
        actorId: revokedActor,
        leaseToken: token,
        leaseUntil: until,
      });
      expect(fence).not.toBeNull();
      await app.unsafe(
        "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
        [workspaceId, revokedActor],
      );
      const before = await familySnapshot();
      const revokedScope = scope(id, token, fence!, {
        actorId: revokedActor,
        multipartUploadId: multipart,
      });
      await expect(
        access.authorizeEffect({
          ...revokedScope,
          action: "reconcile_complete",
        }),
      ).rejects.toThrow("not permitted");
      await expect(
        access.authorizeEffect({ ...revokedScope, action: "cleanup_storage" }),
      ).resolves.toBe(false);
      expect(await familySnapshot()).toEqual(before);
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );
});

if (nativeRequested && !nativeEnabled) {
  throw new Error(
    "Creative C2 M2a native execution requires both dedicated URL and Root authority; refusing partial native configuration.",
  );
}
