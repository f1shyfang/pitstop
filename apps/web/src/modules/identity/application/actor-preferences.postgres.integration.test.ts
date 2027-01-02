import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import net, { isIP } from "node:net";
import { performance } from "node:perf_hooks";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import { updateActorPreferences } from "@/modules/identity/application/preferences";
import { userId } from "@/modules/identity/domain/ids";
import {
  identityNativeTarget,
  migrateIdentitySchema,
} from "@/modules/identity/infrastructure/identity-native.test-fixture";

vi.mock("server-only", () => ({}));

const targetName = "slowlane_test_identity_actor_preferences_20261026";
const targetRole = "slowlane_test";
const repositoryRoot = new URL("../../../../../../", import.meta.url);
const configKeys = {
  optIn: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_NATIVE",
  url: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_DATABASE_URL_UNPOOLED",
  databaseOid: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_DATABASE_OID",
  serverAddress: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_SERVER_ADDRESS_CIDR",
  serverPort: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_SERVER_PORT",
  postmasterStart: "SLOWLANE_TEST_IDENTITY_ACTOR_PREFERENCES_POSTMASTER_START",
} as const;

type NativeEnvironment = Partial<Record<string, string | undefined>>;
type NativeConfig = {
  url: URL;
  databaseOid: number;
  serverAddressCidr: string;
  serverPort: number;
  postmasterStart: string;
};
type PreferenceActivity = {
  pid: number;
  datname: string;
  usename: string;
  application_name: string;
  backend_start: string;
  query: string;
  wait_event_type: string | null;
  blocker_pids: number[];
};

function validateNativeConfig(env: NativeEnvironment): NativeConfig {
  const rawUrl = env[configKeys.url];
  if (env[configKeys.optIn] !== "1" || !rawUrl)
    throw new Error(
      "Dedicated Identity preference native target is not enabled",
    );

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Dedicated Identity preference target URL is invalid");
  }
  const canonicalUrls = [
    `postgres://${targetRole}@127.0.0.1:55432/${targetName}`,
    `postgresql://${targetRole}@127.0.0.1:55432/${targetName}`,
  ];
  if (
    !canonicalUrls.includes(rawUrl) ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${targetName}` ||
    url.username !== targetRole ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error("Dedicated Identity preference target URL is invalid");

  const oidRaw = env[configKeys.databaseOid];
  const addressCidr = env[configKeys.serverAddress];
  const portRaw = env[configKeys.serverPort];
  const postmasterStart = env[configKeys.postmasterStart];
  const databaseOid = Number(oidRaw);
  const serverPort = Number(portRaw);
  const [address, prefix, ...extra] = addressCidr?.split("/") ?? [];
  const prefixNumber = Number(prefix);
  const maxPrefix = isIP(address ?? "") === 4 ? 32 : 128;
  if (
    !oidRaw ||
    !Number.isSafeInteger(databaseOid) ||
    databaseOid <= 0 ||
    String(databaseOid) !== oidRaw ||
    !addressCidr ||
    !address ||
    isIP(address) === 0 ||
    extra.length > 0 ||
    !prefix ||
    !Number.isInteger(prefixNumber) ||
    String(prefixNumber) !== prefix ||
    prefixNumber < 0 ||
    prefixNumber > maxPrefix ||
    !portRaw ||
    !Number.isSafeInteger(serverPort) ||
    serverPort <= 0 ||
    serverPort > 65_535 ||
    String(serverPort) !== portRaw ||
    !postmasterStart
  )
    throw new Error(
      "Independent Identity preference target attestation is incomplete",
    );

  return {
    url,
    databaseOid,
    serverAddressCidr: addressCidr,
    serverPort,
    postmasterStart,
  };
}

async function runBeforeDeadline<T>(
  operation: () => Promise<T>,
  label: string,
  deadline: number,
  minimumRemainingMs = 0,
): Promise<T> {
  const remaining = deadline - performance.now();
  if (remaining <= minimumRemainingMs)
    throw new Error(`Deadline elapsed before ${label}; operation not started`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function startBeforeDeadline<T>(
  operation: () => Promise<T>,
  label: string,
  deadline: number,
  minimumRemainingMs = 0,
) {
  const remaining = deadline - performance.now();
  if (remaining <= minimumRemainingMs)
    throw new Error(`Deadline elapsed before ${label}; operation not started`);
  return operation();
}

function installSocketGuard(allowedPort = 55432) {
  const descriptor = Object.getOwnPropertyDescriptor(
    net.Socket.prototype,
    "connect",
  );
  if (!descriptor || typeof descriptor.value !== "function")
    throw new Error(
      "Identity preference socket guard could not inspect connect",
    );
  const original = descriptor.value as (...args: unknown[]) => unknown;
  let allowedCalls = 0;
  Object.defineProperty(net.Socket.prototype, "connect", {
    ...descriptor,
    value: function guardedConnect(this: net.Socket, ...args: unknown[]) {
      const [first, second] = args;
      let host: unknown;
      let port: unknown;
      if (typeof first === "object" && first !== null) {
        const options = first as {
          host?: unknown;
          port?: unknown;
          path?: unknown;
        };
        if (options.path !== undefined)
          throw new Error(
            "Identity preference socket guard blocked a socket path",
          );
        host = options.host;
        port = options.port;
      } else {
        port = first;
        host = second;
      }
      if (host !== "127.0.0.1" || port !== allowedPort)
        throw new Error(
          "Identity preference socket guard blocked a non-target socket",
        );
      allowedCalls += 1;
      return original.apply(this, args);
    },
  });
  return {
    restore: () =>
      Object.defineProperty(net.Socket.prototype, "connect", descriptor),
    allowedCalls: () => allowedCalls,
  };
}

function isExpectedConflict(reason: unknown) {
  return (
    typeof reason === "object" &&
    reason !== null &&
    "code" in reason &&
    reason.code === "CONFLICT" &&
    "status" in reason &&
    reason.status === 409
  );
}

function isExpectedCancellation(reason: unknown) {
  return (
    typeof reason === "object" &&
    reason !== null &&
    "code" in reason &&
    reason.code === "57014"
  );
}

describe("Identity actor preference native target guards", () => {
  it("rejects missing, password-bearing, and option-bearing targets without opening sockets", () => {
    expect(() => validateNativeConfig({})).toThrow("not enabled");
    const complete: NativeEnvironment = {
      [configKeys.optIn]: "1",
      [configKeys.url]: `postgres://${targetRole}@127.0.0.1:55432/${targetName}`,
      [configKeys.databaseOid]: "16384",
      [configKeys.serverAddress]: "172.17.0.2/32",
      [configKeys.serverPort]: "5432",
      [configKeys.postmasterStart]: "2026-10-26 00:00:00+00",
    };
    expect(validateNativeConfig(complete).url.hostname).toBe("127.0.0.1");
    expect(() =>
      validateNativeConfig({
        ...complete,
        [configKeys.url]: `postgres://${targetRole}:secret@127.0.0.1:55432/${targetName}`,
      }),
    ).toThrow("target URL is invalid");
    expect(() =>
      validateNativeConfig({
        ...complete,
        [configKeys.url]: `postgres://${targetRole}@127.0.0.1:55432/${targetName}?options=unsafe`,
      }),
    ).toThrow("target URL is invalid");
    expect(() =>
      validateNativeConfig({
        ...complete,
        [configKeys.url]: `postgres://${targetRole}@127.0.0.1:55432/${targetName}?`,
      }),
    ).toThrow("target URL is invalid");
  });

  it("rejects ambiguous, unallocated and application targets before connecting", () => {
    const raw = "postgres://owner@127.0.0.1:55433/test_identity";
    const env = { IDENTITY_CANONICAL_TEST_DATABASE_URL: raw };
    for (const key of [
      configKeys.optIn,
      "SLOWLANE_IDENTITY_NOOP_DATABASE_URL",
      "SLOWLANE_TEST_IDENTITY_PROVENANCE_DATABASE_URL_UNPOOLED",
      "TEST_DATABASE_URL",
      "TEST_DATABASE_URL_UNPOOLED",
    ])
      expect(() => identityNativeTarget({ ...env, [key]: raw })).toThrow(
        "single dedicated test target",
      );
    expect(() => identityNativeTarget(env)).toThrow("allocation manifest");
    expect(() =>
      identityNativeTarget({
        ...env,
        DATABASE_URL: raw.replace("127.0.0.1", "localhost"),
      }),
    ).toThrow("application databases");
  });

  it("resolves pinned inputs from the repository root", async () => {
    const lockfile = await readFile(new URL("pnpm-lock.yaml", repositoryRoot));
    const rootPackage = await readFile(new URL("package.json", repositoryRoot));
    const webPackage = await readFile(
      new URL("apps/web/package.json", repositoryRoot),
    );
    const preferences = await readFile(
      new URL(
        "apps/web/src/modules/identity/application/preferences.ts",
        repositoryRoot,
      ),
    );
    expect(createHash("sha256").update(lockfile).digest("hex")).toBe(
      "4370fac3805d44c82fbaae442995760385c5513a36fe3f46ec662080c01098a2",
    );
    expect(createHash("sha256").update(rootPackage).digest("hex")).toBe(
      "7a567da65f5df9360f81f976d604536a9f6b22534b1797aea133a459a35855d9",
    );
    expect(JSON.parse(webPackage.toString()).name).toBe("@repo/web");
    expect(createHash("sha256").update(preferences).digest("hex")).toBe(
      "70772f83c1fb1d9c926a0d53b3a2da24a8d2414b7f51c202e560ba8972aaa719",
    );
  });
});

const migrationHashes: Record<string, string> = {
  "0000_create_users.sql":
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql":
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql":
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
};
const pinnedInputHashes: Record<string, string> = {
  "pnpm-lock.yaml":
    "4370fac3805d44c82fbaae442995760385c5513a36fe3f46ec662080c01098a2",
  "package.json":
    "7a567da65f5df9360f81f976d604536a9f6b22534b1797aea133a459a35855d9",
  "apps/web/package.json":
    "dfbb0234e3f1ab14c5bdb42f56e457091cdd2c1d31f511de7b38779f774a20dd",
  "apps/web/src/modules/identity/application/preferences.ts":
    "70772f83c1fb1d9c926a0d53b3a2da24a8d2414b7f51c202e560ba8972aaa719",
  "apps/web/src/modules/identity/application/core.ts":
    "58bb06fd45c99e880bfd76d13a320aa10fcb1bc4ec57da099acc8d75d799ff6a",
  "apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts":
    "1919deda3030d791bcd18d2a4446971e368daf6590cf3e61fe52b5f05255000e",
  "apps/web/src/modules/identity/application/invitation-create.test.ts":
    "83fcb8f6e0c3c268cfbd9e2d333a8d4a65d2545cb0fa797d35ee858dd1081594",
  "apps/web/src/modules/identity/infrastructure/pglite-migrations.test.ts":
    "9790524d2f22c5dd728ebbfc0af04c1c5eb90c387c4582367d90c29266a6b19e",
  "apps/web/src/modules/identity/infrastructure/invitations-lifecycle.test.ts":
    "4e1a21eebfb661d529aa1c7f84c61c6ca8ea8f3ad16e3fc91618011f7380cae6",
  "apps/web/src/modules/identity/application/service-workspace-provenance.postgres.integration.test.ts":
    "95f9f9626f34af1d81bd19fd1de1c7e5a146e0a7ba813fc34e56170213b84131",
};

const canonicalTarget = identityNativeTarget();
const nativeOptIn = process.env[configKeys.optIn] === "1";
const nativeUrl = process.env[configKeys.url];
const enabled = Boolean(canonicalTarget || (nativeOptIn && nativeUrl));
const native = describe.skipIf(!enabled)(
  "Identity actor preferences on guarded native PostgreSQL",
  () => {
    const runId = randomUUID().replaceAll("-", "");
    const ownedSchema = `identity_actor_preferences_${runId}`;
    const migrationRoot = new URL("../../../../drizzle/", import.meta.url);
    const appNames = {
      admin: `idprefs-${runId}-admin`,
      seed: `idprefs-${runId}-seed`,
      observer: `idprefs-${runId}-observer`,
      first: `idprefs-${runId}-first`,
      second: `idprefs-${runId}-second`,
    };

    const database = canonicalTarget?.database ?? targetName;
    const role = canonicalTarget?.role ?? targetRole;
    let config: NativeConfig | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let seed: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let appClientOne: ReturnType<typeof postgres> | undefined;
    let appClientTwo: ReturnType<typeof postgres> | undefined;
    let appDbOne: AppDb | undefined;
    let appDbTwo: AppDb | undefined;
    let socketGuard: ReturnType<typeof installSocketGuard> | undefined;
    let priorFetch: PropertyDescriptor | undefined;
    let fetchPatched = false;
    let outboundCalls = 0;
    let schemaCreated = false;
    let overallWorkDeadline = 0;
    let cleanupDeadline: number | undefined;
    let cleanupUncertain = false;
    const clients: Array<{
      name: string;
      client: ReturnType<typeof postgres>;
    }> = [];
    const closeStarted = new Set<ReturnType<typeof postgres>>();

    function makeClient(
      name: string,
      max = 1,
      withOwnedSearchPath = true,
      statementTimeout = 15_000,
    ) {
      const url = canonicalTarget?.url ?? config?.url;
      if (!url)
        throw new Error("Native Identity preference target is unconfigured");
      const client = postgres(url.toString(), {
        max,
        prepare: false,
        connect_timeout: 10,
        connection: {
          ...(withOwnedSearchPath
            ? { search_path: `"${ownedSchema}",public` }
            : {}),
          application_name: name,
          statement_timeout: statementTimeout,
          lock_timeout: 3_000,
        },
        onnotice: () => {},
      });
      clients.push({ name, client });
      return client;
    }

    async function runWork<T>(
      operation: () => Promise<T>,
      label: string,
      minimumRemainingMs = 15_000,
    ) {
      return runBeforeDeadline(
        operation,
        label,
        overallWorkDeadline,
        minimumRemainingMs,
      );
    }

    async function updatePreferences(
      db: AppDb,
      actor: Actor,
      input: Parameters<typeof updateActorPreferences>[2],
      label: string,
    ) {
      return runWork(
        () => updateActorPreferences(db, actor, input),
        label,
        25_000,
      );
    }

    async function assertPinnedInputs() {
      if (process.versions.node !== "24.22.1")
        throw new Error(
          "Native Identity preference test requires pinned Node 24.22.1",
        );
      const packageManager = await readFile(
        new URL("package.json", repositoryRoot),
        "utf8",
      );
      if (
        !/"packageManager"\s*:\s*"pnpm@12\.14\.0"/.test(packageManager) ||
        !/"node"\s*:\s*"24\.22\.1"/.test(packageManager)
      )
        throw new Error("Repository package manager/runtime pins changed");
      const toolPath = "/workspace/slowlane-toolchain/node_modules/.bin";
      const installedPnpm = execFileSync(`${toolPath}/pnpm`, ["--version"], {
        encoding: "utf8",
        timeout: 5_000,
        env: { ...process.env, PATH: `${toolPath}:${process.env.PATH ?? ""}` },
      }).trim();
      if (installedPnpm !== "12.14.0")
        throw new Error(
          "Native Identity preference test requires pinned pnpm 12.14.0",
        );
      const rootPath = repositoryRoot.pathname.replace(/\/$/, "");
      const gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: rootPath,
        encoding: "utf8",
      }).trim();
      const status = execFileSync(
        "git",
        ["status", "--porcelain=v1", "--untracked-files=all"],
        { cwd: rootPath, encoding: "utf8" },
      ).trim();
      const changedPaths = execFileSync(
        "git",
        [
          "diff",
          "--name-only",
          "ac1558cb6b719d10456dd40682667d4172ccbe1e...HEAD",
        ],
        { cwd: rootPath, encoding: "utf8" },
      )
        .trim()
        .split("\n")
        .filter(Boolean)
        .sort();
      const expectedPaths = [
        "apps/web/src/modules/identity/application/actor-preferences.postgres.integration.test.ts",
        "apps/web/src/modules/identity/application/preferences.ts",
      ];
      if (
        gitRoot !== rootPath ||
        status !== "" ||
        JSON.stringify(changedPaths) !== JSON.stringify(expectedPaths)
      )
        throw new Error(
          "Native Identity preference source must be the clean two-file isolated change",
        );
      for (const [relativePath, expectedHash] of Object.entries(
        pinnedInputHashes,
      )) {
        const input = await readFile(new URL(relativePath, repositoryRoot));
        if (createHash("sha256").update(input).digest("hex") !== expectedHash)
          throw new Error(
            `Pinned Identity preference input changed: ${relativePath}`,
          );
      }
      for (const [name, expectedHash] of Object.entries(migrationHashes)) {
        const canonical = await readFile(new URL(name, migrationRoot));
        if (
          createHash("sha256").update(canonical).digest("hex") !== expectedHash
        )
          throw new Error(
            `Canonical Identity fixture migration changed: ${name}`,
          );
      }
    }

    async function runMigration(sqlText: string) {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      for (const statement of sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await runWork(
          () => fixtureSeed.unsafe(statement),
          "canonical Identity migration statement",
          15_000,
        );
    }

    function actorFor(id: string, clerkId = `synthetic-${id}`): Actor {
      return {
        userId: userId(id),
        clerkUserId: clerkId,
        sessionId: `synthetic-session-${id}`,
      } as Actor;
    }

    async function createActorFixture(
      options: {
        id?: string;
        selectedWorkspaceId?: string | null;
        timezone?: string;
        region?: string | null;
        withPreferences?: boolean;
      } = {},
    ) {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      const id = options.id ?? randomUUID();
      const actor = actorFor(id);
      await runWork(
        () =>
          fixtureSeed`
            insert into users (id, clerk_user_id, email)
            values (${id}, ${actor.clerkUserId}, ${`${id}@identity-preferences.example.test`})
          `,
        "synthetic actor fixture insert",
      );
      if (options.withPreferences !== false)
        await runWork(
          () =>
            fixtureSeed`
              insert into identity_preferences
                (user_id, selected_workspace_id, timezone, region, version)
              values (
                ${id}, ${options.selectedWorkspaceId ?? null},
                ${options.timezone ?? "UTC"}, ${options.region ?? null}, 1
              )
            `,
          "synthetic preference fixture insert",
        );
      return { id, actor };
    }

    async function createWorkspace(ownerId: string, name: string) {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      const id = randomUUID();
      await runWork(
        () =>
          fixtureSeed.begin(async (tx) => {
            await tx`
              insert into identity_workspaces (id, name, owner_user_id)
              values (${id}, ${name}, ${ownerId})
            `;
            await tx`
              insert into identity_memberships (workspace_id, user_id)
              values (${id}, ${ownerId})
            `;
          }),
        "synthetic workspace and owner membership fixture insert",
      );
      return id;
    }

    async function addMembership(workspace: string, memberId: string) {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      await runWork(
        () =>
          fixtureSeed`
            insert into identity_memberships (workspace_id, user_id)
            values (${workspace}, ${memberId})
          `,
        "synthetic member fixture insert",
      );
    }

    async function readPreferences(actorId: string) {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      const [row] = await runWork(
        () =>
          fixtureSeed`select * from identity_preferences where user_id=${actorId}`,
        "Identity preference row read",
      );
      return row as Record<string, unknown> | undefined;
    }

    async function countAuditAndOperations() {
      if (!seed) throw new Error("Identity preference seed client is absent");
      const fixtureSeed = seed;
      const [counts] = await runWork(
        () =>
          fixtureSeed`
            select
              (select count(*)::int from identity_audit_events) as audit_count,
              (select count(*)::int from identity_operations) as operation_count
          `,
        "Identity audit and operation counts",
      );
      return counts;
    }

    async function waitForOwnedPreferenceWaiters(
      blockerPid: number,
      blockerBackendStart: string,
      blockerName: string,
      deadline: number,
    ) {
      if (!observer) throw new Error("Identity preference observer is absent");
      const fixtureObserver = observer;
      const names = [appNames.first, appNames.second];
      const ownedNames = [...names, blockerName];
      while (performance.now() < deadline) {
        const rows = await runBeforeDeadline(
          () =>
            fixtureObserver.unsafe(
              `select pid, datname, usename, application_name,
                      backend_start::text as backend_start, query,
                      wait_event_type, pg_blocking_pids(pid) as blocker_pids
               from pg_stat_activity
               where application_name = any($1::text[])
                 and datname=current_database() and usename=current_user`,
              [ownedNames],
            ),
          "Identity preference waiter observation",
          deadline,
          2_000,
        );
        const activities = rows as unknown as PreferenceActivity[];
        const byPid = new Map<number, PreferenceActivity>(
          activities.map((row) => [row.pid, row]),
        );
        const blocker = activities.find((row) => row.pid === blockerPid);
        const observed = activities.filter(
          (row) =>
            row.pid > 0 &&
            row.datname === database &&
            row.usename === role &&
            names.includes(row.application_name) &&
            typeof row.backend_start === "string" &&
            row.wait_event_type === "Lock" &&
            typeof row.query === "string" &&
            /^update\s+"?identity_preferences"?/i.test(row.query.trim()) &&
            waiterChainReachesOwnedBlocker(row, byPid, blockerPid),
        );
        if (
          blocker &&
          blocker.datname === database &&
          blocker.usename === role &&
          blocker.application_name === blockerName &&
          blocker.backend_start === blockerBackendStart &&
          typeof blocker.query === "string" &&
          /identity_preferences/i.test(blocker.query) &&
          new Set(observed.map((row) => row.application_name)).size === 2
        )
          return observed;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Both Identity preference CAS waiters were not observed");
    }

    function waiterChainReachesOwnedBlocker(
      waiter: {
        pid: number;
        blocker_pids: number[];
      },
      rowsByPid: Map<number, PreferenceActivity>,
      blockerPid: number,
    ) {
      const visited = new Set<number>();
      const pending = [...waiter.blocker_pids];
      let reachedOwnedBlocker = false;
      if (pending.length === 0) return false;
      while (pending.length) {
        const pid = pending.pop();
        if (pid === blockerPid) {
          reachedOwnedBlocker = true;
          continue;
        }
        if (pid === undefined || visited.has(pid)) continue;
        visited.add(pid);
        const intermediate = rowsByPid.get(pid);
        if (
          !intermediate ||
          intermediate.datname !== database ||
          intermediate.usename !== role ||
          ![appNames.first, appNames.second].includes(
            intermediate.application_name,
          ) ||
          typeof intermediate.backend_start !== "string" ||
          intermediate.wait_event_type !== "Lock" ||
          typeof intermediate.query !== "string" ||
          !/^update\s+"?identity_preferences"?/i.test(intermediate.query.trim())
        )
          return false;
        if (
          !Array.isArray(intermediate.blocker_pids) ||
          intermediate.blocker_pids.length === 0
        )
          return false;
        pending.push(...intermediate.blocker_pids);
      }
      return reachedOwnedBlocker;
    }

    async function cancelOwnedWaiter(
      applicationName: string,
      deadline: number,
    ) {
      if (!observer || !admin)
        throw new Error("Cannot safely cancel without Identity observer/admin");
      const fixtureObserver = observer;
      const fixtureAdmin = admin;
      const [candidate] = await runBeforeDeadline(
        () =>
          fixtureObserver.unsafe(
            `select pid, datname, usename, application_name,
                    backend_start::text as backend_start, query
             from pg_stat_activity
             where application_name=$1 and datname=current_database()
               and usename=current_user`,
            [applicationName],
          ),
        "Identity waiter activity observation",
        deadline,
        3_000,
      );
      if (
        !candidate ||
        candidate.pid <= 0 ||
        candidate.datname !== database ||
        candidate.usename !== role ||
        candidate.application_name !== applicationName ||
        typeof candidate.backend_start !== "string" ||
        typeof candidate.query !== "string" ||
        !/^update\s+"?identity_preferences"?/i.test(candidate.query.trim())
      )
        throw new Error(
          "Refusing to cancel an unverified Identity preference waiter",
        );
      const [rechecked] = await runBeforeDeadline(
        () =>
          fixtureObserver.unsafe(
            `select pid, datname, usename, application_name,
                    backend_start::text as backend_start, query
             from pg_stat_activity where pid=$1`,
            [candidate.pid],
          ),
        "Identity waiter activity revalidation",
        deadline,
        3_000,
      );
      if (
        !rechecked ||
        rechecked.datname !== database ||
        rechecked.usename !== role ||
        rechecked.application_name !== applicationName ||
        rechecked.backend_start !== candidate.backend_start ||
        rechecked.query !== candidate.query
      )
        throw new Error(
          "Identity preference waiter changed before cancellation",
        );
      const [canceled] = await runBeforeDeadline(
        () =>
          fixtureAdmin`with owned as materialized (
            select pid from pg_stat_activity
            where pid=${candidate.pid}
              and datname=current_database()
              and usename=current_user
              and application_name=${applicationName}
              and backend_start=${candidate.backend_start}::timestamptz
              and query=${candidate.query}
          )
          select pg_cancel_backend(pid) as canceled from owned`,
        "owned Identity waiter cancellation",
        deadline,
        3_000,
      );
      if (canceled?.canceled !== true)
        throw new Error(
          "PostgreSQL did not cancel the verified Identity waiter",
        );
    }

    async function attestLegacy(fixtureAdmin: ReturnType<typeof postgres>) {
      if (!config) throw new Error("Missing Identity preference target");
      const [identity] = await runBeforeDeadline(
        () => fixtureAdmin`
        select current_database() as database_name,
               session_user,
               current_user,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version_num,
               inet_server_addr()::cidr::text as server_address_cidr,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start,
               current_setting('role') as active_role,
               (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace
                 where n.nspname not in ('pg_catalog','information_schema')
                   and n.nspname !~ '^pg_toast' and c.relkind in ('r','p','v','m','S','f')) as user_relation_count,
               (select count(*)::int from pg_namespace n
                 where n.nspname not in ('pg_catalog','information_schema','public')
                   and n.nspname !~ '^pg_toast') as extra_schema_count
        from pg_database d where d.datname=current_database()
      `,
        "attested native database profile read",
        overallWorkDeadline,
        12_000,
      );
      if (
        identity?.database_name !== targetName ||
        identity.session_user !== targetRole ||
        identity.current_user !== targetRole ||
        identity.database_owner !== targetRole ||
        Number(identity.database_oid) !== config.databaseOid ||
        identity.version_num !== 180006 ||
        identity.server_address_cidr !== config.serverAddressCidr ||
        Number(identity.server_port) !== config.serverPort ||
        identity.postmaster_start !== config.postmasterStart ||
        identity.active_role !== "none" ||
        identity.user_relation_count !== 0 ||
        identity.extra_schema_count !== 0
      )
        throw new Error(
          "Fresh Identity preference target profile did not match attestation",
        );
    }
    async function migrateLegacy() {
      for (const [name, expectedHash] of Object.entries(migrationHashes)) {
        const canonical = await readFile(new URL(name, migrationRoot));
        if (
          createHash("sha256").update(canonical).digest("hex") !== expectedHash
        )
          throw new Error(
            `Canonical Identity fixture migration changed: ${name}`,
          );
        const migrationText = canonical.toString("utf8");
        const adapted =
          name === "0002_identity_foundation.sql"
            ? migrationText.replaceAll('"public".', `"${ownedSchema}".`)
            : migrationText;
        if (name === "0002_identity_foundation.sql") {
          if (!migrationText.includes('"public".'))
            throw new Error(
              "Expected quoted public-schema references in canonical 0002",
            );
          if (
            adapted.replaceAll(`"${ownedSchema}".`, '"public".') !==
            migrationText
          )
            throw new Error(
              "Canonical 0002 fixture adaptation changed unexpected SQL",
            );
        }
        await runMigration(adapted);
      }
    }
    beforeAll(async () => {
      if (!canonicalTarget) {
        config = validateNativeConfig(process.env);
        await assertPinnedInputs();
      }
      overallWorkDeadline = performance.now() + 180_000;
      priorFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
      socketGuard = installSocketGuard(
        canonicalTarget ? Number(canonicalTarget.url.port) : 55432,
      );
      globalThis.fetch = async () => {
        outboundCalls += 1;
        throw new Error("Unexpected outbound HTTP blocked by Identity fixture");
      };
      fetchPatched = true;
      admin = makeClient(appNames.admin, 1, false, 2_000);
      const fixtureAdmin = admin;
      if (canonicalTarget)
        await runWork(
          () => canonicalTarget.attest(fixtureAdmin),
          "attested Identity server and extensions",
        );
      else await attestLegacy(fixtureAdmin);
      await runBeforeDeadline(
        () => fixtureAdmin.unsafe(`create schema "${ownedSchema}"`),
        "owned Identity preference schema creation",
        overallWorkDeadline,
        3_000,
      );
      schemaCreated = true;
      seed = makeClient(appNames.seed);
      const migrationClient = seed;
      if (canonicalTarget)
        await runWork(
          () => migrateIdentitySchema(migrationClient, ownedSchema),
          "Identity preference registered migrations",
        );
      else await migrateLegacy();
      observer = makeClient(appNames.observer, 1, true, 2_000);
      appClientOne = makeClient(appNames.first);
      appClientTwo = makeClient(appNames.second);
      appDbOne = drizzle(appClientOne, {
        schema: schemaExports,
      }) as unknown as AppDb;
      appDbTwo = drizzle(appClientTwo, {
        schema: schemaExports,
      }) as unknown as AppDb;
    }, 60_000);

    afterAll(async () => {
      const cleanupErrors: unknown[] = [];
      const deadline = cleanupDeadline ?? performance.now() + 20_000;
      try {
        expect(outboundCalls).toBe(0);
        expect(socketGuard?.allowedCalls()).toBeGreaterThan(0);
      } catch (error) {
        cleanupErrors.push(error);
      } finally {
        let clientsClosed = true;
        for (const { name, client } of clients) {
          if (client === admin) continue;
          try {
            await runBeforeDeadline(
              () => {
                closeStarted.add(client);
                return client.end({ timeout: 1 });
              },
              `${name} client close`,
              deadline,
              1_000,
            );
          } catch (error) {
            clientsClosed = false;
            cleanupErrors.push(error);
            if (!closeStarted.has(client)) {
              try {
                await runBeforeDeadline(
                  () => client.end({ timeout: 1 }),
                  `${name} handle discard`,
                  deadline,
                  1_000,
                );
              } catch (discardError) {
                cleanupErrors.push(discardError);
              }
            }
          }
        }
        if (admin && schemaCreated && clientsClosed && !cleanupUncertain) {
          const fixtureAdmin = admin;
          try {
            await runBeforeDeadline(
              () =>
                fixtureAdmin.unsafe(
                  `drop schema if exists "${ownedSchema}" cascade`,
                ),
              "owned Identity preference schema drop",
              deadline,
              3_000,
            );
          } catch (error) {
            cleanupErrors.push(error);
          }
        } else if (admin && schemaCreated) {
          cleanupErrors.push(
            new Error("Owned fixture cleanup is uncertain; preserving schema"),
          );
        }
        if (admin) {
          const fixtureAdmin = admin;
          let adminCloseStarted = false;
          try {
            await runBeforeDeadline(
              () => {
                adminCloseStarted = true;
                return fixtureAdmin.end({ timeout: 1 });
              },
              "Identity preference admin close",
              deadline,
              1_000,
            );
          } catch (error) {
            cleanupErrors.push(error);
            if (!adminCloseStarted) {
              try {
                await runBeforeDeadline(
                  () => fixtureAdmin.end({ timeout: 1 }),
                  "Identity preference admin handle discard",
                  deadline,
                  1_000,
                );
              } catch (discardError) {
                cleanupErrors.push(discardError);
              }
            }
          }
        }
        try {
          socketGuard?.restore();
        } catch (error) {
          cleanupErrors.push(error);
        }
        if (fetchPatched) {
          try {
            if (priorFetch)
              Object.defineProperty(globalThis, "fetch", priorFetch);
            else Reflect.deleteProperty(globalThis, "fetch");
          } catch (error) {
            cleanupErrors.push(error);
          }
        }
      }
      if (cleanupErrors.length)
        throw new AggregateError(
          cleanupErrors,
          "Identity preference native cleanup failed",
        );
    }, 20_000);

    it("denies explicit null for owners, members, and membership beyond the initial page atomically", async () => {
      if (!seed || !appDbOne)
        throw new Error("Identity preference fixture is not ready");
      const fixtureSeed = seed;
      const fixtureDb = appDbOne;
      const ownerFixture = await createActorFixture({
        timezone: "UTC",
        region: "CA",
      });
      await createWorkspace(ownerFixture.id, "Owner membership");

      const memberFixture = await createActorFixture({
        timezone: "UTC",
        region: "CA",
      });
      const otherOwner = await createActorFixture();
      const memberWorkspace = await createWorkspace(
        otherOwner.id,
        "Member membership",
      );
      await addMembership(memberWorkspace, memberFixture.id);

      const pagedFixture = await createActorFixture({
        timezone: "UTC",
        region: "US",
      });
      await runWork(
        () =>
          fixtureSeed.begin(async (tx) => {
            const manyWorkspaces = await tx`
              insert into identity_workspaces (name, owner_user_id)
              select 'Membership page ' || n, ${pagedFixture.id}
              from generate_series(1, 101) as n
              returning id
            `;
            for (const workspace of manyWorkspaces)
              await tx`
                insert into identity_memberships (workspace_id, user_id)
                values (${workspace.id}, ${pagedFixture.id})
              `;
          }),
        "101-member ownership fixture insert",
      );
      const observerFixture = await createActorFixture({
        timezone: "UTC",
        region: null,
      });

      for (const fixture of [ownerFixture, memberFixture, pagedFixture]) {
        const before = await readPreferences(fixture.id);
        const otherBefore = await readPreferences(observerFixture.id);
        const effectsBefore = await countAuditAndOperations();
        await expect(
          updatePreferences(
            fixtureDb,
            fixture.actor,
            {
              selectedWorkspaceId: null,
              timezone: "Pacific/Auckland",
              region: "NZ",
              version: 1,
            },
            "explicit null membership denial",
          ),
        ).rejects.toMatchObject({
          code: "VALIDATION_ERROR",
          status: 400,
        });
        expect(await readPreferences(fixture.id)).toEqual(before);
        expect(await readPreferences(observerFixture.id)).toEqual(otherBefore);
        expect(await countAuditAndOperations()).toEqual(effectsBefore);
      }
    }, 30_000);

    it("allows explicit null only for actors without memberships and increments exactly once", async () => {
      if (!seed || !appDbOne)
        throw new Error("Identity preference fixture is not ready");
      const fixtureDb = appDbOne;
      const fixture = await createActorFixture({ region: null });
      const before = await readPreferences(fixture.id);
      const first = await updatePreferences(
        fixtureDb,
        fixture.actor,
        {
          selectedWorkspaceId: null,
          timezone: "Asia/Tokyo",
          region: "JP",
          version: 1,
        },
        "no-membership explicit null update",
      );
      expect(first.preferences).toMatchObject({
        selectedWorkspaceId: null,
        timezone: "Asia/Tokyo",
        region: "JP",
        version: 2,
      });
      const afterFirst = await readPreferences(fixture.id);
      expect(afterFirst).toMatchObject({
        selected_workspace_id: null,
        timezone: "Asia/Tokyo",
        region: "JP",
        version: 2,
      });
      expect(afterFirst?.version).toBe(Number(before?.version) + 1);

      await updatePreferences(
        fixtureDb,
        fixture.actor,
        { selectedWorkspaceId: null, version: 2 },
        "already-null preference update",
      );
      const afterAlreadyNull = await readPreferences(fixture.id);
      expect(afterAlreadyNull).toMatchObject({
        selected_workspace_id: null,
        region: "JP",
        version: 3,
      });
      await updatePreferences(
        fixtureDb,
        fixture.actor,
        { selectedWorkspaceId: null, region: null, version: 3 },
        "nullable-region preference update",
      );
      expect(await readPreferences(fixture.id)).toMatchObject({
        selected_workspace_id: null,
        region: null,
        version: 4,
      });
    }, 30_000);

    it("preserves missing-row conflicts, omitted selection, valid switches, foreign denial, and stale precedence", async () => {
      if (!seed || !appDbOne)
        throw new Error("Identity preference fixture is not ready");
      const fixtureSeed = seed;
      const fixtureDb = appDbOne;
      const missing = await createActorFixture({ withPreferences: false });
      await expect(
        updatePreferences(
          fixtureDb,
          missing.actor,
          { selectedWorkspaceId: null, version: 1 },
          "missing preference row conflict",
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(await readPreferences(missing.id)).toBeUndefined();

      const fixture = await createActorFixture();
      const firstWorkspace = await createWorkspace(
        fixture.id,
        "Selected workspace one",
      );
      const secondWorkspace = await createWorkspace(
        fixture.id,
        "Selected workspace two",
      );
      await runWork(
        () =>
          fixtureSeed`
            update identity_preferences set selected_workspace_id=${firstWorkspace}
            where user_id=${fixture.id}
          `,
        "preference selection fixture setup",
      );
      await updatePreferences(
        fixtureDb,
        fixture.actor,
        { timezone: "America/New_York", region: "US", version: 1 },
        "omitted selection preference update",
      );
      expect(await readPreferences(fixture.id)).toMatchObject({
        selected_workspace_id: firstWorkspace,
        timezone: "America/New_York",
        region: "US",
        version: 2,
      });
      await updatePreferences(
        fixtureDb,
        fixture.actor,
        { selectedWorkspaceId: secondWorkspace, version: 2 },
        "valid nonnull selection update",
      );
      const switched = await readPreferences(fixture.id);
      expect(switched).toMatchObject({
        selected_workspace_id: secondWorkspace,
        version: 3,
      });

      const foreignOwner = await createActorFixture();
      const foreignWorkspace = await createWorkspace(
        foreignOwner.id,
        "Foreign workspace",
      );
      const beforeForeignDenial = await readPreferences(fixture.id);
      await expect(
        updatePreferences(
          fixtureDb,
          fixture.actor,
          {
            selectedWorkspaceId: foreignWorkspace,
            timezone: "Europe/Paris",
            region: "FR",
            version: 3,
          },
          "foreign nonmember selection denial",
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
      expect(await readPreferences(fixture.id)).toEqual(beforeForeignDenial);

      await expect(
        updatePreferences(
          fixtureDb,
          fixture.actor,
          {
            selectedWorkspaceId: null,
            timezone: "Europe/Paris",
            region: "FR",
            version: 1,
          },
          "stale explicit-null conflict",
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(await readPreferences(fixture.id)).toEqual(beforeForeignDenial);
    }, 30_000);

    it("serializes two actual same-version CAS contenders behind the preference row lock", async () => {
      if (!seed || !observer || !appDbOne || !appDbTwo)
        throw new Error("Identity preference fixture is not ready");
      if (performance.now() >= overallWorkDeadline)
        throw new Error("Identity preference overall work deadline elapsed");
      const fixtureSeed = seed;
      const fixtureDbOne = appDbOne;
      const fixtureDbTwo = appDbTwo;
      const fixture = await createActorFixture();
      const selectedWorkspace = await createWorkspace(
        fixture.id,
        "CAS membership",
      );
      await runWork(
        () =>
          fixtureSeed`
            update identity_preferences set selected_workspace_id=${selectedWorkspace}
            where user_id=${fixture.id}
          `,
        "CAS selected-membership fixture setup",
      );
      const before = await readPreferences(fixture.id);
      expect(before?.selected_workspace_id).toBe(selectedWorkspace);
      const blockerName = `idprefs-${runId}-blocker`;
      const blocker = makeClient(blockerName);
      let resolveRelease!: () => void;
      const release = new Promise<void>((resolve) => {
        resolveRelease = resolve;
      });
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      let blockerPid = 0;
      let blockerBackendStart = "";
      const blockerPromise = startBeforeDeadline(
        () =>
          blocker.begin(async (tx) => {
            const [pid] = await tx`
              select pg_backend_pid()::int as pid,
                     backend_start::text as backend_start
              from pg_stat_activity where pid=pg_backend_pid()
            `;
            blockerPid = pid.pid;
            blockerBackendStart = pid.backend_start;
            await tx`
              select user_id from identity_preferences
              where user_id=${fixture.id} for update
            `;
            resolveReady();
            await release;
          }),
        "preference blocker transaction",
        overallWorkDeadline,
        25_000,
      );
      const blockerSettled = blockerPromise.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
      const contenders: Array<
        Promise<
          | { status: "fulfilled"; value: unknown }
          | { status: "rejected"; reason: unknown }
        >
      > = [];
      let primaryError: unknown;
      const cleanupErrors: unknown[] = [];
      try {
        await runBeforeDeadline(
          () => ready,
          "preference blocker lock acquisition",
          Math.min(overallWorkDeadline, performance.now() + 15_000),
          1_000,
        );
        expect(blockerPid).toBeGreaterThan(0);
        expect(blockerBackendStart).not.toBe("");
        const concurrentDeadline = Math.min(
          overallWorkDeadline,
          performance.now() + 30_000,
        );
        const first = startBeforeDeadline(
          () =>
            updateActorPreferences(fixtureDbOne, fixture.actor, {
              selectedWorkspaceId: selectedWorkspace,
              timezone: "America/Los_Angeles",
              version: 1,
            }),
          "first same-version preference contender",
          concurrentDeadline,
          25_000,
        );
        const second = startBeforeDeadline(
          () =>
            updateActorPreferences(fixtureDbTwo, fixture.actor, {
              selectedWorkspaceId: selectedWorkspace,
              timezone: "Europe/Paris",
              version: 1,
            }),
          "second same-version preference contender",
          concurrentDeadline,
          25_000,
        );
        const settle = <T>(promise: Promise<T>) =>
          promise.then(
            (value) => ({ status: "fulfilled" as const, value }),
            (reason: unknown) => ({ status: "rejected" as const, reason }),
          );
        contenders.push(settle(first), settle(second));
        const waiters = await waitForOwnedPreferenceWaiters(
          blockerPid,
          blockerBackendStart,
          blockerName,
          concurrentDeadline,
        );
        expect(waiters).toHaveLength(2);
        resolveRelease();
        const results = await runBeforeDeadline(
          () => Promise.all(contenders),
          "both preference CAS contenders",
          concurrentDeadline,
          1_000,
        );
        expect(
          results.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          results.filter((result) => result.status === "rejected"),
        ).toHaveLength(1);
        expect(
          results.find((result) => result.status === "rejected"),
        ).toMatchObject({ reason: { code: "CONFLICT", status: 409 } });
        const finalRow = await readPreferences(fixture.id);
        expect(finalRow?.version).toBe(2);
        expect(finalRow?.selected_workspace_id).toBe(selectedWorkspace);
        expect(finalRow?.region).toBe(before?.region);
        expect(finalRow?.created_at).toEqual(before?.created_at);
        expect(["America/Los_Angeles", "Europe/Paris"]).toContain(
          finalRow?.timezone,
        );
        expect(finalRow).toEqual({
          ...before,
          selected_workspace_id: selectedWorkspace,
          timezone: finalRow?.timezone,
          version: 2,
          updated_at: finalRow?.updated_at,
        });
      } catch (error) {
        primaryError = error;
      } finally {
        cleanupDeadline = performance.now() + 20_000;
        const cancelDeadline = cleanupDeadline - 5_000;
        resolveRelease();
        try {
          const blockerResult = await runBeforeDeadline(
            () => blockerSettled,
            "preference blocker settlement",
            Math.min(cleanupDeadline, performance.now() + 3_000),
          );
          if (blockerResult.status === "rejected")
            cleanupErrors.push(blockerResult.reason);
        } catch (error) {
          cleanupErrors.push(error);
        }
        const settleDeadline = Math.min(
          cleanupDeadline - 5_000,
          performance.now() + 3_000,
        );
        for (const [index, contender] of contenders.entries()) {
          try {
            const result = await runBeforeDeadline(
              () => contender,
              `preference contender ${index} settlement`,
              settleDeadline,
            );
            if (
              result.status === "rejected" &&
              !isExpectedConflict(result.reason)
            )
              cleanupErrors.push(result.reason);
          } catch {
            try {
              await cancelOwnedWaiter(
                index === 0 ? appNames.first : appNames.second,
                cancelDeadline,
              );
              const result = await runBeforeDeadline(
                () => contender,
                `canceled preference contender ${index} settlement`,
                cancelDeadline,
              );
              if (
                result.status === "rejected" &&
                !isExpectedConflict(result.reason) &&
                !isExpectedCancellation(result.reason)
              )
                cleanupErrors.push(result.reason);
            } catch (cancelError) {
              cleanupErrors.push(cancelError);
            }
          }
        }
        if (cleanupErrors.length) cleanupUncertain = true;
      }
      if (cleanupErrors.length) {
        const errors = primaryError
          ? [primaryError, ...cleanupErrors]
          : cleanupErrors;
        throw new AggregateError(errors, "Preference CAS cleanup is uncertain");
      }
      if (primaryError) throw primaryError;
    }, 90_000);
  },
);

void native;
