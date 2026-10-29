import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
const databaseName = "slowlane_test_mvp_creative_c2_20261029";
const expectedUrl = `postgres://slowlane_test@127.0.0.1:55432/${databaseName}`;
const purpose = "slowlane-creative-m2a-native-acceptance";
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
  cleanup: { retainTarget: true; allowFixtureControlRemoval: boolean };
};

const rawUrl = process.env.SLOWLANE_TEST_CREATIVE_C2_DATABASE_URL;
const rawAuthority = process.env.SLOWLANE_TEST_CREATIVE_C2_ROOT_AUTHORITY;
const nativeRequested = rawUrl !== undefined || rawAuthority !== undefined;
const nativeEnabled = rawUrl !== undefined && rawAuthority !== undefined;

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
    !exactKeys(grant.cleanup, ["retainTarget", "allowFixtureControlRemoval"]) ||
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
    grant.cleanup.allowFixtureControlRemoval !== false
  ) {
    throw new Error(
      "Creative C2 M2a Root authority does not bind a live exact target and finite work window.",
    );
  }
  const head = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const tree = execFileSync(
    "git",
    ["-C", repoRoot, "rev-parse", "HEAD^{tree}"],
    { encoding: "utf8" },
  ).trim();
  const status = execFileSync(
    "git",
    ["-C", repoRoot, "status", "--porcelain", "--untracked-files=all"],
    { encoding: "utf8" },
  );
  const planPath =
    "/workspace/slowlane-mvp-content-inventory-20261029/docs/slowlane/recovery/mvp-creative-c2-repair-plan-20261029.md";
  const nodeBytes = readFileSync(realpathSync(process.execPath));
  if (
    head !== grant.source.head ||
    tree !== grant.source.tree ||
    status !== "" ||
    sha256(readFileSync(fixturePath)) !== grant.source.fixtureSha256 ||
    sha256(readFileSync(planPath)) !== grant.source.planSha256 ||
    sha256(readFileSync(resolve(repoRoot, "pnpm-lock.yaml"))) !==
      grant.source.lockSha256 ||
    sha256(readFileSync(resolve(webRoot, "package.json"))) !==
      grant.source.packageManifestSha256 ||
    realpathSync(process.execPath) !== grant.source.node.realpath ||
    process.version !== grant.source.node.version ||
    sha256(nodeBytes) !== grant.source.node.sha256
  ) {
    throw new Error(
      "Creative C2 M2a source or native fixture differs from the independently pinned Root source.",
    );
  }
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
  const [row] = await client.unsafe<{ row: Record<string, unknown> }[]>(
    "SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id],
  );
  if (!row) throw new Error("Native media fixture disappeared.");
  return row.row;
}

async function databaseTimePlus(
  client: ReturnType<typeof postgres>,
  milliseconds: number,
) {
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

async function createMedia(id = randomUUID()) {
  const client = appClient;
  if (!client) throw new Error("Native application client is unavailable.");
  await client.unsafe(
    `INSERT INTO creative_media (workspace_id,created_by,id,object_key,context,declared_bytes,expires_at,status,upload_state,quota_state,updated_at,recovery_fence)
     VALUES ($1,$2,$3,$4,'library',100,clock_timestamp()-interval '1 day','rejected','cleanup_pending','unknown',clock_timestamp()-interval '1 day',0)`,
    [workspaceId, actorId, id, `creative/private/${workspaceId}/uploads/${id}`],
  );
  return id;
}

async function captureEffect(client: ReturnType<typeof postgres>, id: string) {
  const [row] = await client.unsafe<{ row: Record<string, unknown> }[]>(
    "SELECT to_jsonb(e) AS row FROM creative_media_effects e WHERE workspace_id=$1 AND media_id=$2 AND effect_kind='delete'",
    [workspaceId, id],
  );
  if (!row) throw new Error("Native delete-effect fixture disappeared.");
  return row.row;
}

function scope(id: string, leaseToken: string, fence: number) {
  return {
    workspaceId,
    actorId,
    uploadId: id,
    objectKey: `creative/private/${workspaceId}/uploads/${id}`,
    reservationKey: `creative:upload:${id}`,
    reservationId: null,
    leaseToken,
    fence,
  };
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
      });
    },
    Math.min(25_000, authority?.window.maximumSuiteMs ?? 25_000),
  );

  afterAll(async () => {
    try {
      const closes = [
        observerClient?.end({ timeout: 5 }),
        blockerClient?.end({ timeout: 5 }),
        secondAppClient?.end({ timeout: 5 }),
        appClient?.end({ timeout: 5 }),
      ].filter((promise): promise is Promise<void> => promise !== undefined);
      await Promise.all(closes);
    } finally {
      if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
      if (originalJobScopes === undefined)
        delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    }
  });

  it(
    "denies an unchanged media-row claim after the observed lock wait crosses database time",
    async () => {
      requireAuthority();
      const { access, app } = requireRecovery();
      const id = await createMedia();
      const before = await captureRow(app, id);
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
        try {
          release();
          const result = await pending;
          expect(result).toBeNull();
        } finally {
          release();
          await pending.then(
            () => undefined,
            () => undefined,
          );
        }
      });
      expect(await captureRow(app, id)).toEqual(before);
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
        const waiter = await waitForObservedLockWait(blocker);
        expect(waiter.query.toLowerCase()).toContain("identity_workspaces");
        expect(waiter.query.toLowerCase()).toContain("for update");
        expect(Date.parse(waiter.query_start)).toBeLessThan(
          leaseUntil.getTime(),
        );
        await waitForDbTime(app, leaseUntil);
        try {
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
      await lockMediaUntilReleased(id, async (blocker, release) => {
        await expectDatabaseTimeLive(app, leaseUntil);
        const pending = access.authorizeEffect(input);
        void pending.catch(() => undefined);
        const waiter = await waitForObservedLockWait(blocker);
        expect(waiter.query.toLowerCase()).toContain("from creative_media");
        expect(waiter.query.toLowerCase()).toContain("for update");
        expect(Date.parse(waiter.query_start)).toBeLessThan(
          leaseUntil.getTime(),
        );
        await waitForDbTime(app, leaseUntil);
        try {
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
          const waiter = await waitForObservedLockWait(blocker);
          expect(waiter.query.toLowerCase()).toContain(
            "creative_media_effects",
          );
          expect(waiter.query.toLowerCase()).toContain("for update");
          expect(Date.parse(waiter.query_start)).toBeLessThan(
            leaseUntil.getTime(),
          );
          await waitForDbTime(app, leaseUntil);
          try {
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
    },
    Math.min(30_000, authority?.window.maximumCaseMs ?? 30_000),
  );
});

if (nativeRequested && !nativeEnabled) {
  throw new Error(
    "Creative C2 M2a native execution requires both dedicated URL and Root authority; refusing partial native configuration.",
  );
}
