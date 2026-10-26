import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import type { verifyProvisioningDeliveryOnAppTx } from "@/modules/provisioning/adapters/billing-purchase-payment";
import type { ProvisioningJob } from "@/modules/provisioning/application/runner";

const dbBinding = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => dbBinding.database as AppDb,
    closeDb: async () => {},
  };
});

const TARGET = "slowlane_test_delivery_verifier_locks_20261026";
const AUTHORITY_KEYS = [
  "SLOWLANE_DELIVERY_VERIFIER_NATIVE_AUTHORITY",
  "SLOWLANE_DELIVERY_VERIFIER_GRANT_EXPIRES_AT",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SOURCE_HEAD",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_TEST_SHA256",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SOURCE_SHA256",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_CLOSURE_SHA256",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_NODE_SHA256",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_PNPM_SHA256",
  "SLOWLANE_DELIVERY_VERIFIER_DATABASE_URL",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_DATABASE_OID",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_CIDR",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_PORT",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SESSION_USER",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_CURRENT_USER",
  "SLOWLANE_DELIVERY_VERIFIER_EXPECTED_POSTMASTER_START",
] as const;
const NATIVE_OPT_IN = AUTHORITY_KEYS.some(
  (key) => process.env[key] !== undefined,
);

type NativeAuthority = {
  url: string;
  databaseOid: string;
  serverCidr: string;
  serverPort: number;
  sessionUser: string;
  currentUser: string;
  postmasterStart: string;
  expiresAt: number;
  sourceHead: string;
  testHash: string;
  sourceHash: string;
  closureHash: string;
  nodeHash: string;
  pnpmHash: string;
};

type DeliveryVerifierInput = Parameters<
  typeof verifyProvisioningDeliveryOnAppTx
>[1];
type SupplierLookupJob = Extract<ProvisioningJob, { kind: "supplier.lookup" }>;

function requireSupplierLookupJob(
  job: ProvisioningJob | null,
  expected: { workspaceId: string; orderId: string; operationId: string },
): SupplierLookupJob {
  if (
    job?.kind !== "supplier.lookup" ||
    job.workspaceId !== expected.workspaceId ||
    job.orderId !== expected.orderId ||
    job.operationId !== expected.operationId
  )
    throw new Error(
      "Claimed job was not the expected owner-scoped supplier lookup",
    );
  return job;
}

function guardLazyResult<T>(
  pending: T,
  label: string,
  checkDeadline: (label: string) => void,
): T {
  if (
    !pending ||
    (typeof pending !== "object" && typeof pending !== "function") ||
    typeof (pending as { then?: unknown }).then !== "function"
  )
    return pending;
  return new Proxy(pending as object, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        checkDeadline(`${label}.${String(key)}`);
        return guardLazyResult(
          Reflect.apply(value, target, args),
          `${label}.${String(key)}`,
          checkDeadline,
        );
      };
    },
  }) as T;
}

describe("billing delivery native authority guard", () => {
  it("rejects partial authority and keeps client and server addresses distinct", () => {
    expect(() =>
      parseNativeAuthority({
        SLOWLANE_DELIVERY_VERIFIER_DATABASE_URL:
          "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_delivery_verifier_locks_20261026",
      }),
    ).toThrow(/Partial/);
    const complete = Object.fromEntries(
      AUTHORITY_KEYS.map((key) => [key, "x"]),
    );
    Object.assign(complete, {
      SLOWLANE_DELIVERY_VERIFIER_NATIVE_AUTHORITY: "root-approved-local-only",
      SLOWLANE_DELIVERY_VERIFIER_GRANT_EXPIRES_AT: new Date(
        Date.now() + 60_000,
      ).toISOString(),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SOURCE_HEAD: "a".repeat(40),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_TEST_SHA256: "b".repeat(64),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SOURCE_SHA256: "c".repeat(64),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_CLOSURE_SHA256: "d".repeat(64),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_NODE_SHA256: "e".repeat(64),
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_PNPM_SHA256: "f".repeat(64),
      SLOWLANE_DELIVERY_VERIFIER_DATABASE_URL: `postgres://slowlane_test@127.0.0.1:55432/${TARGET}`,
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_DATABASE_OID: "180006",
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_CIDR: "172.17.0.2/32",
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_PORT: "5432",
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SESSION_USER: "slowlane_test",
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_CURRENT_USER: "slowlane_test",
      SLOWLANE_DELIVERY_VERIFIER_EXPECTED_POSTMASTER_START:
        "2026-10-26 00:00:00+00",
    });
    expect(parseNativeAuthority(complete)).toMatchObject({
      serverCidr: "172.17.0.2/32",
      serverPort: 5432,
    });
    expect(() =>
      parseNativeAuthority({
        ...complete,
        SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_CIDR: "127.0.0.1/32",
      }),
    ).toThrow();
    expect(() =>
      parseNativeAuthority({
        ...complete,
        SLOWLANE_DELIVERY_VERIFIER_EXPECTED_SERVER_PORT: "055432",
      }),
    ).toThrow();
    expect(() =>
      parseNativeAuthority({
        ...complete,
        SLOWLANE_DELIVERY_VERIFIER_EXPECTED_POSTMASTER_START: "",
      }),
    ).toThrow(/Partial/);
    expect(() =>
      parseNativeAuthority({
        ...complete,
        SLOWLANE_DELIVERY_VERIFIER_GRANT_EXPIRES_AT: new Date(
          Date.now() - 1,
        ).toISOString(),
      }),
    ).toThrow(/expired/);
  });

  it("rejects lazy postgres query dispatch after the absolute guard closes", () => {
    let open = true;
    let dispatches = 0;
    const deferred = {
      values() {
        return this;
      },
      // biome-ignore lint/suspicious/noThenProperty: the deferred-query guard control must model postgres-js thenability.
      then(resolve: (value: string) => unknown) {
        dispatches += 1;
        return Promise.resolve("rows").then(resolve);
      },
    };
    const guarded = guardLazyResult(deferred, "tagged query", (label) => {
      if (!open) throw new Error(`expired before ${label}`);
    });
    const chained = guarded.values();
    open = false;
    expect(() => chained.then((value) => value)).toThrow(
      /expired before tagged query\.values\.then/,
    );
    expect(dispatches).toBe(0);
  });
});

function parseNativeAuthority(
  env: Readonly<Record<string, string | undefined>>,
): NativeAuthority {
  const values = AUTHORITY_KEYS.map((key) => env[key]?.trim() ?? "");
  if (values.every((value) => !value))
    throw new Error("Root-issued native authority is absent");
  if (values.some((value) => !value))
    throw new Error("Partial root-issued native authority is forbidden");
  const [
    authority,
    expires,
    sourceHead,
    testHash,
    sourceHash,
    closureHash,
    nodeHash,
    pnpmHash,
    url,
    oid,
    serverCidr,
    portText,
    sessionUser,
    currentUser,
    postmasterStart,
  ] = values;
  if (authority !== "root-approved-local-only")
    throw new Error("Native authority token is not root-approved");
  const expiresAt = Date.parse(expires);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error("Native authority has expired");
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("Native target URL is invalid");
  }
  const ipv4Cidr =
    /^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\/32$/;
  const serverPort = Number(portText);
  if (
    !["postgres:", "postgresql:"].includes(parsedUrl.protocol) ||
    parsedUrl.hostname !== "127.0.0.1" ||
    parsedUrl.port !== "55432" ||
    parsedUrl.username !== "slowlane_test" ||
    parsedUrl.password !== "" ||
    parsedUrl.pathname !== `/${TARGET}` ||
    parsedUrl.search ||
    parsedUrl.hash ||
    !/^[1-9][0-9]*$/.test(oid) ||
    !Number.isSafeInteger(Number(oid)) ||
    !ipv4Cidr.test(serverCidr) ||
    serverCidr === "127.0.0.1/32" ||
    !Number.isInteger(serverPort) ||
    serverPort < 1 ||
    serverPort > 65535 ||
    String(serverPort) !== portText ||
    sessionUser !== "slowlane_test" ||
    currentUser !== "slowlane_test" ||
    !/^202[0-9]-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d(?::?\d\d)?$/.test(
      postmasterStart,
    ) ||
    !/^[0-9a-f]{40}$/.test(sourceHead) ||
    !/^[0-9a-f]{64}$/.test(testHash) ||
    !/^[0-9a-f]{64}$/.test(sourceHash) ||
    !/^[0-9a-f]{64}$/.test(closureHash) ||
    !/^[0-9a-f]{64}$/.test(nodeHash) ||
    !/^[0-9a-f]{64}$/.test(pnpmHash)
  )
    throw new Error(
      "Native target authority is not the exact reviewed local target",
    );
  return {
    url,
    databaseOid: oid,
    serverCidr,
    serverPort,
    sessionUser,
    currentUser,
    postmasterStart,
    expiresAt,
    sourceHead,
    testHash,
    sourceHash,
    closureHash,
    nodeHash,
    pnpmHash,
  };
}
const native = describe.skipIf(!NATIVE_OPT_IN)(
  "Billing delivery verifier on root-guarded PostgreSQL",
  () => {
    let authority: NativeAuthority | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let app: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let barrier: ReturnType<typeof postgres> | undefined;
    let schemaCreated = false;
    let restoreSocketGuard: (() => void) | undefined;
    let holdLatched = false;
    let testFailed = false;
    let adminIdentity:
      | { pid: number; backendStart: string; applicationName: string }
      | undefined;
    let workDeadline = 0;
    let cleanupDeadline = 0;
    const ownedTasks: Promise<unknown>[] = [];
    const barrierReleases = new Set<() => void>();
    const schema = `billing_delivery_${randomUUID().replaceAll("-", "")}`;
    const appName = `billing-delivery-${schema.slice(-16)}`;
    const originalEnv = new Map<string, string | undefined>();
    const envKeys = [
      "DATABASE_URL",
      "DATABASE_URL_UNPOOLED",
      "APP_ORIGIN",
      "CLERK_SECRET_KEY",
      "CLERK_WORKSPACE_INVITES_VERIFIED",
      "INVITATION_DELIVERY",
      "INVITATION_SIGNING_KEYS",
      "INVITATION_ACTIVE_KEY_ID",
      "INTERNAL_JOB_TOKEN",
      "INTERNAL_JOB_SCOPES",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_RETURN_BASE_URL",
      "STRIPE_PRICE_IDS",
      "PROVISIONING_SUPPLIER_BASE_URL",
      "PROVISIONING_SUPPLIER_API_KEY",
    ];
    let previousFetch: typeof fetch | undefined;
    let rejectingFetch: ReturnType<typeof vi.fn> | undefined;

    function guardedUrl(): URL {
      authority ??= parseNativeAuthority(process.env);
      if (!workDeadline)
        throw new Error("Native work deadline was not initialized");
      return new URL(authority.url);
    }

    function checkWork(label: string): void {
      if (holdLatched) throw new Error(`Native HOLD latched before ${label}`);
      if (
        !workDeadline ||
        Date.now() >= Math.min(workDeadline, authority?.expiresAt ?? 0)
      )
        throw new Error(`Native whole-work deadline expired before ${label}`);
    }

    function checkCleanup(label: string): void {
      if (
        !cleanupDeadline ||
        Date.now() >= Math.min(cleanupDeadline, authority?.expiresAt ?? 0)
      )
        throw new Error(`Native cleanup deadline expired before ${label}`);
    }

    async function awaitWork<T>(
      pending: Promise<T>,
      label: string,
    ): Promise<T> {
      checkWork(label);
      const remaining =
        Math.min(workDeadline, authority?.expiresAt ?? 0) - Date.now();
      if (remaining <= 0)
        throw new Error(`Native work deadline expired while awaiting ${label}`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          pending.then((value) => ({ value })),
          new Promise<{ timeout: true }>((resolve) => {
            timer = setTimeout(() => resolve({ timeout: true }), remaining);
          }),
        ]);
        if ("timeout" in outcome)
          throw new Error(
            `Native work deadline expired while awaiting ${label}`,
          );
        return outcome.value;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function latchHold(reason: string): void {
      holdLatched = true;
      testFailed = true;
      for (const release of barrierReleases) release();
      if (!reason) throw new Error("HOLD reason is required");
    }

    function checkDispatch(label: string): void {
      if (cleanupDeadline) checkCleanup(label);
      else checkWork(label);
    }

    function guardDeferred<T>(pending: T, label: string): T {
      return guardLazyResult(pending, label, checkDispatch);
    }

    // biome-ignore lint/suspicious/noExplicitAny: postgres-js exposes a generic tagged-query callable.
    function guardedSql<T extends (...args: any[]) => any>(client: T): T {
      return new Proxy(client, {
        apply(target, thisArg, args) {
          checkDispatch("postgres tagged-query dispatch");
          return guardDeferred(
            Reflect.apply(target, thisArg, args),
            "postgres tagged-query await",
          );
        },
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            checkDispatch(`postgres ${String(key)} dispatch`);
            if (key === "begin" && typeof args[0] === "function") {
              const callback = args[0] as (tx: T) => unknown;
              args[0] = (tx: T) => callback(guardedSql(tx));
            }
            const result = Reflect.apply(value, target, args);
            return key === "begin" || key === "end"
              ? guardDeferred(result, `postgres ${String(key)}`)
              : guardDeferred(result, `postgres ${String(key)} await`);
          };
        },
      }) as T;
    }

    async function verifyAdminTargetStillOwned(): Promise<void> {
      checkCleanup("admin target ownership recheck");
      if (!admin || !authority || !adminIdentity)
        throw new Error("Owned admin identity is unavailable");
      const [row] = await admin`
        select pg_backend_pid() as pid, backend_start::text as backend_start,
          application_name, current_database() as database_name, d.oid::text as database_oid,
          session_user, current_user, pg_get_userbyid(d.datdba) as database_owner,
          inet_server_addr()::cidr::text as server_cidr, inet_server_port() as server_port,
          pg_postmaster_start_time()::text as postmaster_start
        from pg_stat_activity a cross join pg_database d
        where d.datname=current_database() and a.pid=pg_backend_pid()
      `;
      if (
        Number(row?.pid) !== adminIdentity.pid ||
        row.backend_start !== adminIdentity.backendStart ||
        row.application_name !== adminIdentity.applicationName ||
        row.database_name !== TARGET ||
        row.database_oid !== authority.databaseOid ||
        row.session_user !== authority.sessionUser ||
        row.current_user !== authority.currentUser ||
        row.database_owner !== "slowlane_test" ||
        row.server_cidr !== authority.serverCidr ||
        row.server_port !== authority.serverPort ||
        row.postmaster_start !== authority.postmasterStart
      )
        throw new Error(
          "Refusing cleanup after owned database target identity changed",
        );
    }

    async function cancelOnlyOwnedBlockedQueries(): Promise<void> {
      checkCleanup("owned query cancellation");
      if (!admin || !adminIdentity || !authority)
        throw new Error(
          "Cannot cancel without the recorded native admin identity",
        );
      await verifyAdminTargetStillOwned();
      const ownedNames = [appName, `${appName}-observer`, `${appName}-barrier`];
      const blockers = await admin<
        {
          pid: number;
          backend_start: string;
          application_name: string;
          query: string;
          blockers: number[];
          blocker_starts: string[];
          blocker_names: string[];
        }[]
      >`
        select a.pid,a.backend_start::text as backend_start,a.application_name,a.query,
          pg_blocking_pids(a.pid) as blockers,
          (select array_agg(b.backend_start::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_starts,
          (select array_agg(b.application_name order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_names
        from pg_stat_activity a join pg_database d on d.oid=a.datid
        where d.datname=${TARGET} and a.pid<>pg_backend_pid()
          and a.application_name=any(${ownedNames}::text[])
          and a.state='active' and a.wait_event_type='Lock'
          and a.query ~* '(provisioning_orders|provisioning_operations|provisioning_units|billing_purchase_payments)'
      `;
      for (const row of blockers) {
        checkCleanup("exact owned query cancellation dispatch");
        if (
          !row.blockers.length ||
          row.blockers.length !== row.blocker_starts.length ||
          row.blockers.length !== row.blocker_names.length ||
          row.blocker_names.some((name) => !ownedNames.includes(name))
        )
          throw new Error(
            "Refusing cancellation because blocker identity is not entirely owned",
          );
        const [result] = await admin<{ cancelled: boolean }[]>`
          select pg_cancel_backend(a.pid) as cancelled
          from pg_stat_activity a join pg_database d on d.oid=a.datid
          where a.pid=${row.pid} and a.backend_start::text=${row.backend_start}
            and a.application_name=${row.application_name} and a.query=${row.query}
            and d.datname=${TARGET} and d.oid::text=${authority.databaseOid}
            and a.state='active' and a.wait_event_type='Lock'
            and (select array_agg(b.backend_start::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${row.blocker_starts}::text[]
            and (select array_agg(b.application_name order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${row.blocker_names}::text[]
            and cardinality(pg_blocking_pids(a.pid))>0
        `;
        if (!result?.cancelled)
          throw new Error(
            "Exact owned query could not be cancelled after ownership recheck",
          );
      }
    }

    function guardSockets(): () => void {
      const socketPrototype = net.Socket.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(
        socketPrototype,
        "connect",
      );
      if (!descriptor?.value) throw new Error("Socket guard unavailable");
      const original = descriptor.value as (...args: unknown[]) => unknown;
      const guarded = function (this: net.Socket, ...args: unknown[]) {
        const first = args[0];
        const options =
          typeof first === "object" && first !== null
            ? (first as { host?: string; port?: number; path?: string })
            : undefined;
        if (
          !options ||
          options.path ||
          options.host !== "127.0.0.1" ||
          options.port !== 55432
        )
          throw new Error("Blocked socket outside the root-granted endpoint");
        return original.apply(this, args);
      };
      Object.defineProperty(socketPrototype, "connect", {
        ...descriptor,
        value: guarded,
      });
      return () =>
        Object.defineProperty(socketPrototype, "connect", descriptor);
    }

    function appUrl(): string {
      const url = guardedUrl();
      url.searchParams.set("options", `-c search_path=${schema}`);
      url.searchParams.set("application_name", appName);
      return url.toString();
    }

    beforeAll(async () => {
      try {
        authority = parseNativeAuthority(process.env);
        workDeadline = Math.min(Date.now() + 180_000, authority.expiresAt);
      const url = guardedUrl();
      const migrationPins = [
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
      const rootPackageBytes = await readFile(
        new URL("../../../../../../package.json", import.meta.url),
      );
      const appPackageBytes = await readFile(
        new URL("../../../../package.json", import.meta.url),
      );
      const workspaceLockBytes = await readFile(
        new URL("../../../../../../pnpm-lock.yaml", import.meta.url),
      );
      const rootPackage = JSON.parse(rootPackageBytes.toString("utf8")) as {
        packageManager?: string;
        engines?: { node?: string };
      };
      const appPackage = JSON.parse(appPackageBytes.toString("utf8")) as {
        name?: string;
      };
      if (
        rootPackage.packageManager !== "pnpm@12.14.0" ||
        rootPackage.engines?.node !== "24.22.1" ||
        process.versions.node !== "24.22.1" ||
        appPackage.name !== "@repo/web" ||
        !process.env.npm_config_user_agent?.includes("pnpm/12.14.0") ||
        createHash("sha256").update(rootPackageBytes).digest("hex") !==
          "7a567da65f5df9360f81f976d604536a9f6b22534b1797aea133a459a35855d9" ||
        createHash("sha256").update(appPackageBytes).digest("hex") !==
          "d42e78212babc789fdf35946161f50d7b68ce971ad56864188b0a27d0b38aeb8" ||
        createHash("sha256").update(workspaceLockBytes).digest("hex") !==
          "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd"
      )
        throw new Error("Toolchain pins did not match the approved runtime");
        const gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
          encoding: "utf8",
        }).trim();
        const sourceHead = execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: gitRoot,
          encoding: "utf8",
        }).trim();
        const sourceStatus = execFileSync(
          "git",
          ["status", "--porcelain", "--untracked-files=no"],
          { cwd: gitRoot, encoding: "utf8" },
        ).trim();
        const testBytes = await readFile(new URL(import.meta.url));
        const testHash = createHash("sha256").update(testBytes).digest("hex");
        const pnpmBytes = await readFile(
          "/workspace/slowlane-toolchain/node_modules/.bin/pnpm",
        );
        const nodeBytes = await readFile(process.execPath);
        const closurePins = [
          [
            "apps/web/src/modules/provisioning/adapters/billing-purchase-payment.ts",
            "005f21ab21e6f472580073cf94e98eec3e6069afd4a7351912ade5ec3c6b6dbd",
          ],
          [
            "apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts",
            "dcf8c48eaadf73e7747fbf67ee8d4acd4bd1e34e881ebf38aaa08744f27abaa7",
          ],
          [
            "apps/web/src/modules/provisioning/infrastructure/schema.ts",
            "c6cbadac4297558df0e3f8574a96aa3553c6eaf169030bc6c7e8f8212148d833",
          ],
          [
            "apps/web/src/modules/billing/application/purchase-payments.ts",
            "466e928bdc1781b5387db4426ed778dc0b66e5f0adf3e33856be617d54ecd4b2",
          ],
          [
            "apps/web/src/modules/billing/infrastructure/postgres-purchase-repository.ts",
            "196af0fe2d35b5f89a985721ab2db99d8405092c48319f7bcd78ce4c7ea21a36",
          ],
          [
            "apps/web/src/modules/billing/infrastructure/effect-runtime.ts",
            "c426dc8d461f6e49e0221ebfb7f9e745b815f12d8df575f70b77d135c4e7d5a4",
          ],
          [
            "apps/web/src/modules/billing/infrastructure/purchase-service-context.ts",
            "53d95e2bf73cd4482e458c30a0ff8922f1ec0bb2b6e037d2367e4c90d4508afb",
          ],
          [
            "apps/web/src/modules/provisioning/infrastructure/capture-projection-store.ts",
            "e4326aff59abf5083cb018f33e0d5040cb1fd6a19e16e00df95c055189f3fbd9",
          ],
          [
            "apps/web/src/modules/identity/application/workspaces.ts",
            "abbecd73a5ab88534794e3fe17ec4c8bcf77383f6de3ccfd8b965312861afec8",
          ],
          [
            "apps/web/src/lib/jobs/service.ts",
            "48ff38676b5371da4be6b17682b0b948f93f53d3f315256808c245484250895c",
          ],
          [
            "apps/web/src/lib/db/schema.ts",
            "9bcd79872ce48ce24a7b5ecd9c47c3d2f5834437bb08d764f06225ad18d3208e",
          ],
          [
            "apps/web/src/lib/db/index.ts",
            "61d6c9aa85bf75b527c8590b595ded7fecd82b4753e61b9e8f92379724b0586d",
          ],
        ] as const;
        const closureParts: string[] = [];
        for (const [path, expectedHash] of closurePins) {
          const bytes = await readFile(new URL(path, `file://${gitRoot}/`));
          const actualHash = createHash("sha256").update(bytes).digest("hex");
          if (actualHash !== expectedHash)
            throw new Error(`Imported production source pin mismatch: ${path}`);
          closureParts.push(`${path}\0${expectedHash}\n`);
        }
        const closureHash = createHash("sha256")
          .update(closureParts.join(""))
          .digest("hex");
        if (
          sourceHead !== authority.sourceHead ||
          sourceStatus !== "" ||
          testHash !== authority.testHash ||
          closureHash !== authority.closureHash
        )
          throw new Error(
            "Reviewed source closure or clean HEAD did not match root authority",
          );
        if (
          createHash("sha256").update(nodeBytes).digest("hex") !==
            authority.nodeHash ||
          createHash("sha256").update(pnpmBytes).digest("hex") !==
            authority.pnpmHash
        )
          throw new Error("Root-pinned executable hash did not match");
      const verifierBytes = await readFile(
        new URL("../adapters/billing-purchase-payment.ts", import.meta.url),
      );
      if (
        createHash("sha256").update(verifierBytes).digest("hex") !==
          authority.sourceHash
      )
        throw new Error("Root-pinned verifier source hash did not match");
      for (const [name, expectedHash] of migrationPins) {
        const bytes = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
        );
        if (createHash("sha256").update(bytes).digest("hex") !== expectedHash)
          throw new Error(`Canonical migration pin mismatch: ${name}`);
      }

      restoreSocketGuard = guardSockets();
      const baseOptions = {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: appName,
          statement_timeout: 15_000,
          lock_timeout: 3_000,
        },
        onnotice: () => {},
      } as const;
        admin = guardedSql(postgres(url.toString(), baseOptions));
      const [identity] = await admin<
        {
          database_name: string;
          database_oid: string;
          database_owner: string;
            session_user: string;
          current_role: string;
          version_num: number;
            server_cidr: string | null;
          server_port: number;
            postmaster_start: string;
            pid: number;
            backend_start: string;
            application_name: string;
          public_table_count: number;
          user_schema_count: number;
        }[]
      >`
        select current_database() as database_name,
          d.oid::text as database_oid,
          d.datdba::regrole::text as database_owner,
          pg_backend_pid() as pid,
          a.backend_start::text as backend_start,
          a.application_name,
          session_user,
          current_user as current_role,
          current_setting('server_version_num')::integer as version_num,
          inet_server_addr()::cidr::text as server_cidr,
          inet_server_port() as server_port,
          pg_postmaster_start_time()::text as postmaster_start,
          (select count(*)::int from pg_tables where schemaname='public') as public_table_count,
          (select count(*)::int from pg_namespace
            where nspname not like 'pg_%' and nspname<>'information_schema') as user_schema_count
        from pg_database d join pg_stat_activity a on a.pid=pg_backend_pid()
        where d.datname=current_database()
      `;
      if (
        identity?.database_name !== TARGET ||
          identity.database_oid !== authority.databaseOid ||
        identity.database_owner !== "slowlane_test" ||
          identity.session_user !== authority.sessionUser ||
        identity.current_role !== "slowlane_test" ||
        identity.version_num !== 180006 ||
          identity.server_cidr !== authority.serverCidr ||
          identity.server_port !== authority.serverPort ||
        identity.public_table_count !== 0 ||
        identity.user_schema_count !== 1 ||
          identity.postmaster_start !== authority.postmasterStart
      )
        throw new Error(
          "Connected PostgreSQL identity did not match the grant",
        );
        adminIdentity = {
          pid: Number(identity.pid),
          backendStart: identity.backend_start,
          applicationName: identity.application_name,
        };

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
        app = guardedSql(
          postgres(url.toString(), {
        ...baseOptions,
        max: 8,
        connection: { ...baseOptions.connection, search_path: schema },
          }),
        );
        observer = guardedSql(
          postgres(url.toString(), {
        ...baseOptions,
        connection: {
          ...baseOptions.connection,
          search_path: schema,
          application_name: `${appName}-observer`,
        },
          }),
        );
        barrier = guardedSql(
          postgres(url.toString(), {
        ...baseOptions,
        max: 8,
        connection: {
          ...baseOptions.connection,
          search_path: schema,
          application_name: `${appName}-barrier`,
        },
          }),
        );
      const migrationNames = [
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
      ];
      for (const name of migrationNames) {
        let migration = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        if (name === "0002_identity_foundation.sql")
          migration = migration.replaceAll('"public".', `"${schema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await app.unsafe(statement);
      }
        const appSchema = await import("@/lib/db/schema");
        dbBinding.database = drizzle(app, { schema: appSchema });

      for (const key of envKeys) originalEnv.set(key, process.env[key]);
      Object.assign(process.env, {
        DATABASE_URL: appUrl(),
        DATABASE_URL_UNPOOLED: appUrl(),
        APP_ORIGIN: "https://billing-delivery.test",
        CLERK_SECRET_KEY: "sk_test_delivery_verifier_only",
        CLERK_WORKSPACE_INVITES_VERIFIED: "true",
        INVITATION_DELIVERY: "disabled",
        INVITATION_SIGNING_KEYS:
          "test-key-id:test-signing-key-for-delivery-verifier",
        INVITATION_ACTIVE_KEY_ID: "test-key-id",
        INTERNAL_JOB_TOKEN: "delivery-verifier-internal-job-token",
        INTERNAL_JOB_SCOPES: "provisioning.jobs.run,billing.jobs.run",
        STRIPE_SECRET_KEY: "sk_test_deliveryverifier123456789",
        STRIPE_WEBHOOK_SECRET: "whsec_deliveryverifier123456789",
        STRIPE_RETURN_BASE_URL: "https://billing-delivery.test",
        STRIPE_PRICE_IDS: "{}",
        PROVISIONING_SUPPLIER_BASE_URL: "https://supplier.invalid",
        PROVISIONING_SUPPLIER_API_KEY: "delivery-verifier-supplier-test-key",
      });
      previousFetch = globalThis.fetch;
      rejectingFetch = vi.fn(async (input: RequestInfo | URL) => {
        throw new Error(`Blocked external request: ${String(input)}`);
      });
      globalThis.fetch = rejectingFetch as typeof fetch;
      } catch (error) {
        latchHold("native authority or setup failed");
        throw error;
      }
    }, 180_000);

    afterAll(async () => {
      const failures: unknown[] = [];
      cleanupDeadline = Math.min(
        Date.now() + 20_000,
        authority?.expiresAt ?? 0,
      );
      const preserveSchema = testFailed || holdLatched;
      holdLatched = true;
      for (const release of barrierReleases) release();
      const attempt = async (action: () => Promise<unknown>) => {
        try {
          checkCleanup("cleanup action");
        } catch (error) {
          failures.push(error);
          return;
        }
        try {
          await action();
        } catch (error) {
          failures.push(error);
        }
      };
      const drainOwnedTasks = async () => {
        if (!ownedTasks.length) return;
        const remaining =
          Math.min(cleanupDeadline, authority?.expiresAt ?? 0) - Date.now();
        if (remaining <= 0)
          throw new Error("No cleanup budget remains to drain owned work");
        let timer: ReturnType<typeof setTimeout> | undefined;
      try {
          const outcome = await Promise.race([
            Promise.allSettled(ownedTasks).then((settled) => ({ settled })),
            new Promise<{ timeout: true }>((resolve) => {
              timer = setTimeout(() => resolve({ timeout: true }), remaining);
            }),
          ]);
          if ("timeout" in outcome)
            throw new Error(
              "Owned PostgreSQL tasks did not settle within cleanup budget",
            );
          const rejected = outcome.settled.filter(
            (result) => result.status === "rejected",
          );
          if (rejected.length)
            throw new AggregateError(
              rejected.map((result) =>
                result.status === "rejected" ? result.reason : undefined,
              ),
              "Owned native task rejected during cleanup",
            );
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      try {
        if (ownedTasks.length) {
          try {
            await drainOwnedTasks();
          } catch (error) {
            failures.push(error);
            if (
              error instanceof Error &&
              error.message.includes("did not settle")
            ) {
              await attempt(cancelOnlyOwnedBlockedQueries);
              await attempt(drainOwnedTasks);
            }
          }
        }
        const closeClients = [app, observer, barrier].flatMap((client) =>
          client ? [() => client.end({ timeout: 3 })] : [],
        );
        await Promise.all(
          closeClients.map((closeClient) => attempt(closeClient)),
        );
        if (ownedTasks.length) await attempt(drainOwnedTasks);
        if (
          admin &&
          schemaCreated &&
          !preserveSchema &&
          failures.length === 0
        ) {
          const adminDb = admin;
          await attempt(async () => {
            await verifyAdminTargetStillOwned();
            await adminDb.begin(async (tx) => {
              checkCleanup("owned schema drop transaction");
                  await tx`set local statement_timeout='4s'`;
              checkCleanup("owned schema drop dispatch");
                  await tx.unsafe(`drop schema if exists "${schema}" cascade`);
            });
          });
        }
        const adminToClose = admin;
        if (adminToClose) await attempt(() => adminToClose.end({ timeout: 3 }));
      } finally {
        if (previousFetch) globalThis.fetch = previousFetch;
        for (const [key, value] of originalEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        restoreSocketGuard?.();
      }
      if (failures.length)
        throw new AggregateError(
          failures,
          "Guarded PostgreSQL cleanup did not complete",
        );
    }, 20_000);

    it("verifies current delivery proof from the exact Payment and Order tuple", async () => {
      if (!app || !observer || !barrier)
        throw new Error("Guarded PostgreSQL is unavailable");
      try {
      const observerDb = observer;
      const barrierDb = barrier;
      const workspaceId = randomUUID();
      const creatorId = randomUUID();
      const orderId = randomUUID();
      const paymentOperationId = `ffffffff-ffff-4fff-8fff-${randomUUID().split("-")[4]}`;
      const supplierOperationId = `00000000-0000-4000-8000-${randomUUID().split("-")[4]}`;
      const eventId = randomUUID();
      const sourceEvidenceRef = `delivery-source-${randomUUID()}`;
      const externalUnitId = `delivery-unit-${randomUUID()}`;
      const paymentId = paymentOperationId;
        const providerSuffix = paymentId.replaceAll("-", "");
      const sessionId = `cs_test_${providerSuffix}`;
      const intentId = `pi_test_${providerSuffix}`;
      const paymentIntentBySession = new Map([[sessionId, intentId]]);
      const paymentIdByIntent = new Map([[intentId, paymentId]]);
      const supplierEvidenceByPayment = new Map([[paymentId, eventId]]);
      const evidenceVersionByPayment = new Map([[paymentId, 4]]);
        let providerState: "requires_capture" | "succeeded" =
          "requires_capture";
      let capturePostCount = 0;
      let cancelPostCount = 0;
      let refundPostCount = 0;
      let providerRefundedMinor = 0;
        const providerRefundReceipts: Array<{ id: string; amount: number }> =
          [];
      const now = Date.now();
      const expires = new Date(now + 10 * 60_000).toISOString();
      const dbModule = await import("@/lib/db");
      const { sql } = await import("drizzle-orm");
      const { identityMemberships, identityWorkspaces, users } = await import(
        "@/lib/db/schema"
      );
      const {
        provisioningOffers,
        provisioningOrders,
        provisioningOperations,
        provisioningOutbox,
        provisioningReservations,
        provisioningUnits,
        provisioningEvents,
      } = await import("./schema");
      vi.resetModules();
      const applicationDb = await import("@/lib/db");
      const fixture = await applicationDb.getDb().transaction(async (tx) => {
        await tx.insert(users).values({
          id: creatorId,
          email: `delivery-${creatorId}@example.invalid`,
        });
        await tx.insert(identityWorkspaces).values({
          id: workspaceId,
          name: "Delivery verifier integration",
          ownerUserId: creatorId,
        });
        await tx
          .insert(identityMemberships)
          .values({ workspaceId, userId: creatorId });
        const [offer] = await tx
          .insert(provisioningOffers)
          .values({
            supplierId: "delivery-verifier-supplier",
            externalOfferId: `offer-${orderId}`,
            platform: "tiktok",
            version: 1,
            attributes: {},
            priceMinor: 1200,
            currency: "USD",
            availableCount: 0,
            verifiedAt: new Date(now - 60_000),
            validUntil: new Date(now + 120_000),
            sourceEvidenceRef: `catalog-${orderId}`,
            availabilityMode: "indicative",
          })
          .returning();
        if (!offer) throw new Error("Offer fixture was not inserted");
        await tx.insert(provisioningOrders).values({
          id: orderId,
          workspaceId,
          creatorActorId: creatorId,
          offerId: offer.id,
          offerVersion: 1,
          quotePriceMinor: 1200,
          currency: "USD",
          quoteSnapshot: {
            supplierId: "delivery-verifier-supplier",
            externalOfferId: `offer-${orderId}`,
            availabilityMode: "indicative",
            platform: "tiktok",
            attributes: {},
            priceMinor: 1200,
            currency: "USD",
          },
          billingAuthorizationRef: sessionId,
          billingAuthorizationExpiresAt: new Date(expires),
          fulfillment: "fulfilled",
          payment: "pending",
          recovery: "clear",
          version: 3,
        });
        await tx.insert(provisioningOperations).values([
          {
            workspaceId,
            orderId,
            kind: "checkout",
            operationId: paymentOperationId,
            generation: 1,
            providerNamespace: "purchase-payment",
            requestHash: `checkout-${orderId}`,
            dispatchStatus: "confirmed",
          },
          {
            workspaceId,
            orderId,
            kind: "submit",
            operationId: supplierOperationId,
            generation: 1,
            providerNamespace: "supplier",
            requestHash: `supplier-${orderId}`,
            dispatchStatus: "confirmed",
          },
        ]);
        await tx.insert(provisioningUnits).values({
          supplierId: "delivery-verifier-supplier",
          externalUnitId,
          offerId: offer.id,
          platform: "tiktok",
          state: "delivered",
          sourceEvidenceRef,
          originWorkspaceId: workspaceId,
          originOrderId: orderId,
        });
        await tx.insert(provisioningEvents).values({
          id: eventId,
          providerNamespace: "supplier",
          eventId: `${supplierOperationId}:1`,
          payloadDigest: createHash("sha256")
            .update(
              JSON.stringify({
                operationId: supplierOperationId,
                status: "delivered",
                externalReference: `supplier-order-${orderId}`,
                evidenceRef: sourceEvidenceRef,
                sourceVersion: "1",
                unitId: externalUnitId,
                platform: "tiktok",
              }),
            )
            .digest("hex"),
          sanitizedPayload: {
            operationId: supplierOperationId,
            status: "delivered",
            externalReference: `supplier-order-${orderId}`,
            evidenceRef: sourceEvidenceRef,
            sourceVersion: "1",
            unitId: externalUnitId,
            platform: "tiktok",
          },
          evidenceRef: sourceEvidenceRef,
          authenticationMetadata: {
            transport: "https",
            authentication: "supplier_api_bearer",
          },
          operationId: supplierOperationId,
          sourceVersion: "1",
          processingStatus: "processed",
        });
        await tx.execute(sql`
          insert into billing_purchase_payments
            (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,
             currency,state,authorized_minor,authorization_expires_at,
             provider,provider_payment_id,checkout_session_id,evidence_version,
             checkout_intent_key)
          values(${paymentId}::uuid,${workspaceId},${creatorId}::uuid,${orderId}::uuid,
            1200,'USD','authorized',1200,${expires},'stripe',${sessionId},
            ${sessionId},4,
            ${`delivery:${paymentId}`})
        `);
        return { offerId: offer.id };
      });
      const { verifyProvisioningDeliveryOnAppTx } = await import(
        "../adapters/billing-purchase-payment"
      );
      const input: DeliveryVerifierInput = {
        operationId: paymentId,
        workspaceId,
        orderId,
        initiatorUserId: creatorId,
        supplierEvidenceId: eventId,
      };
      const proof = await applicationDb
        .getDb()
        .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input));
      expect(proof).toMatchObject({
        verified: true,
        operationId: paymentId,
        workspaceId,
        orderId,
        supplierEvidenceId: eventId,
        revision: 3,
      });
      expect(Date.parse(proof.deliveredAt)).toBeGreaterThan(0);

      const fallbackUnitSourceRef = `unit-source-before-delivery-${randomUUID()}`;
      const [fallbackUnit] = await observerDb<{ id: string }[]>`
        select id from provisioning_units where origin_order_id=${orderId}::uuid
      `;
      if (!fallbackUnit)
        throw new Error("Reservation fallback unit fixture is missing");
      await observerDb`
        update provisioning_units set source_evidence_ref=${fallbackUnitSourceRef}
        where id=${fallbackUnit.id}::uuid
      `;
      const [fallbackReservation] = await applicationDb
        .getDb()
        .insert(provisioningReservations)
        .values({
          workspaceId,
          orderId,
          unitId: fallbackUnit.id,
          expiresAt: new Date(now - 60_000),
          releasedAt: new Date(now - 30_000),
          releaseEvidenceRef: sourceEvidenceRef,
        })
        .returning({ id: provisioningReservations.id });
      if (!fallbackReservation)
        throw new Error("Reservation fallback witness was not inserted");
      const reservationFallbackProof = await applicationDb
        .getDb()
        .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input));
      expect(reservationFallbackProof.verified).toBe(true);

      let releaseWitnessRows!: () => void;
      let signalWitnessRows!: () => void;
      const witnessRowsGate = new Promise<void>((resolve) => {
        releaseWitnessRows = resolve;
      });
      const witnessRowsReached = new Promise<void>((resolve) => {
        signalWitnessRows = resolve;
      });
      const witnessRowsHolder = barrierDb.begin(async (tx) => {
        await tx`
          select id from provisioning_events where id=${eventId}::uuid for update
        `;
        await tx`
          select id from provisioning_reservations
          where id=${fallbackReservation.id}::uuid for update
        `;
        signalWitnessRows();
        await witnessRowsGate;
      });
        await awaitWork(witnessRowsReached, "witnessRowsReached barrier");
      let releaseWitnessUnit!: () => void;
      let signalWitnessUnit!: () => void;
      const witnessUnitGate = new Promise<void>((resolve) => {
        releaseWitnessUnit = resolve;
      });
      const witnessUnitReached = new Promise<void>((resolve) => {
        signalWitnessUnit = resolve;
      });
      const witnessUnitHolder = barrierDb.begin(async (tx) => {
        await tx`
          select id from provisioning_units where id=${fallbackUnit.id}::uuid
          for update
        `;
        signalWitnessUnit();
        await witnessUnitGate;
      });
        await awaitWork(witnessUnitReached, "witnessUnitReached barrier");
      const witnessLockVerifier = applicationDb
        .getDb()
        .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
        .then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
      let verifierAtUnitWithWitnessesHeld = false;
      const witnessUnitWaitDeadline = Date.now() + 3_000;
      try {
        while (Date.now() < witnessUnitWaitDeadline) {
          const [activity] = await observerDb<
            { query: string; blockers: number[] }[]
          >`
            select query,pg_blocking_pids(pid) as blockers
            from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
          if (activity?.query.includes("provisioning_units")) {
            verifierAtUnitWithWitnessesHeld = true;
            expect(activity.blockers.length).toBeGreaterThan(0);
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(verifierAtUnitWithWitnessesHeld).toBe(true);
      } finally {
        releaseWitnessUnit();
        await witnessUnitHolder;
      }
      try {
        expect(await witnessLockVerifier).toMatchObject({
          result: { verified: true, supplierEvidenceId: eventId },
        });
      } finally {
        releaseWitnessRows();
        await witnessRowsHolder;
        await observerDb`
          delete from provisioning_reservations where id=${fallbackReservation.id}::uuid
        `;
        await observerDb`
          update provisioning_units set source_evidence_ref=${sourceEvidenceRef}
          where id=${fallbackUnit.id}::uuid
        `;
      }

      const holdPaymentAndObserve = async <T>(
        work: () => Promise<T>,
        sqlFragment: string,
        allowExpectedError = false,
      ): Promise<T> => {
        if (!barrier || !observer)
          throw new Error("Barrier and observer clients are unavailable");
        let signalReady!: () => void;
        let release!: () => void;
        let holderPid = 0;
        const ready = new Promise<void>((resolve) => {
          signalReady = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const holder = barrierDb.begin(async (tx) => {
          const [locked] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid from billing_purchase_payments
            where operation_id=${paymentId}::uuid for update
          `;
          holderPid = locked.pid;
          signalReady();
          await gate;
        });
        await ready;
        const pending = work().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        let observed:
          | { pid: number; query: string; blockers: number[] }
          | undefined;
        const deadline = performance.now() + 2_500;
        try {
          while (performance.now() < deadline) {
            const [activity] = await observerDb<
              { pid: number; query: string; blockers: number[] }[]
            >`
              select pid,query,pg_blocking_pids(pid) as blockers
              from pg_stat_activity
              where application_name=${appName}
                and wait_event_type='Lock'
                and pid<>pg_backend_pid()
              order by query_start desc limit 1
            `;
            if (activity?.query.includes(sqlFragment)) {
              observed = activity;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(observed).toBeDefined();
          expect(observed?.blockers).toContain(holderPid);
          expect(observed?.query).not.toMatch(
            /provisioning_orders|provisioning_operations|provisioning_units/i,
          );
        } finally {
          release();
          await holder;
        }
        const result = await pending;
        if ("error" in result) {
          if (allowExpectedError) return result.error as T;
          throw result.error;
        }
        return result.value;
      };
      await holdPaymentAndObserve(
        () =>
          applicationDb
            .getDb()
              .transaction((tx) =>
                verifyProvisioningDeliveryOnAppTx(tx, input),
              ),
        "billing_purchase_payments",
      );

      let releaseForeignPayment!: () => void;
      let signalForeignPayment!: () => void;
      let foreignPaymentPid = 0;
      const foreignPaymentGate = new Promise<void>((resolve) => {
        releaseForeignPayment = resolve;
      });
      const foreignPaymentReached = new Promise<void>((resolve) => {
        signalForeignPayment = resolve;
      });
      const foreignPaymentHolder = barrierDb.begin(async (tx) => {
        const [locked] = await tx<{ pid: number }[]>`
          select pg_backend_pid() as pid from billing_purchase_payments
          where operation_id=${paymentId}::uuid for update
        `;
        foreignPaymentPid = locked.pid;
        signalForeignPayment();
        await foreignPaymentGate;
      });
        await awaitWork(foreignPaymentReached, "foreignPaymentReached barrier");
      const foreignPaymentLookup = applicationDb
        .getDb()
        .transaction((tx) =>
          verifyProvisioningDeliveryOnAppTx(tx, {
            ...input,
            workspaceId: randomUUID(),
          }),
        )
        .then(
          () => ({ rejected: false }),
          () => ({ rejected: true }),
        );
      let foreignTupleBlocked = false;
      const foreignTupleDeadline = Date.now() + 1_000;
      try {
        while (Date.now() < foreignTupleDeadline) {
          const [activity] = await observerDb<{ pid: number }[]>`
            select waiting.pid from pg_stat_activity waiting
            where waiting.application_name=${appName}
              and waiting.wait_event_type='Lock'
              and query ilike '%billing_purchase_payments%'
              and ${foreignPaymentPid}=any(pg_blocking_pids(waiting.pid))
          `;
          if (activity) {
            foreignTupleBlocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(await foreignPaymentLookup).toEqual({ rejected: true });
        expect(foreignTupleBlocked).toBe(false);
      } finally {
        releaseForeignPayment();
        await foreignPaymentHolder;
      }

      await observerDb`
        update billing_purchase_payments set provider=null
        where operation_id=${paymentId}::uuid
      `;
      const nullProviderProof = await applicationDb
        .getDb()
        .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input));
      expect(nullProviderProof.verified).toBe(true);
      await observerDb`
        update billing_purchase_payments set provider='stripe'
        where operation_id=${paymentId}::uuid
      `;

      const unitExpiry = new Date(Date.now() + 1_000).toISOString();
      await observerDb`
        update billing_purchase_payments
        set authorization_expires_at=${unitExpiry}
        where operation_id=${paymentId}::uuid
      `;
      let signalUnitReady!: () => void;
      let releaseUnit!: () => void;
      const unitReady = new Promise<void>((resolve) => {
        signalUnitReady = resolve;
      });
      const unitGate = new Promise<void>((resolve) => {
        releaseUnit = resolve;
      });
      const unitHolder = barrierDb.begin(async (tx) => {
        await tx`
          select id from provisioning_units
          where origin_order_id=${orderId}::uuid for update
        `;
        signalUnitReady();
        await unitGate;
      });
        await awaitWork(unitReady, "unitReady barrier");
      const expiresDuringWait = applicationDb
        .getDb()
        .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
        .then(
          () => ({ accepted: true as const }),
          (error: unknown) => ({ accepted: false as const, error }),
        );
      let unitWaitObserved = false;
      const unitDeadline = performance.now() + 2_500;
      try {
        while (performance.now() < unitDeadline) {
          const [activity] = await observerDb<
            { query: string; blockers: number[] }[]
          >`
            select query,pg_blocking_pids(pid) as blockers
            from pg_stat_activity
            where application_name=${appName} and wait_event_type='Lock'
              and pid<>pg_backend_pid()
            order by query_start desc limit 1
          `;
          if (activity?.query.includes("provisioning_units")) {
            unitWaitObserved = true;
            expect(activity.blockers.length).toBeGreaterThan(0);
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(unitWaitObserved).toBe(true);
        const remaining = Date.parse(unitExpiry) - Date.now() + 100;
        if (remaining > 0)
          await new Promise((resolve) => setTimeout(resolve, remaining));
      } finally {
        releaseUnit();
        await unitHolder;
      }
      expect((await expiresDuringWait).accepted).toBe(false);
      await observerDb`
        update billing_purchase_payments
        set authorization_expires_at=${expires}
        where operation_id=${paymentId}::uuid
      `;

      const wholeFixture = async () => {
        const [snapshot] = await observerDb<{ state: unknown }[]>`
          select jsonb_build_object(
            'payment', (select to_jsonb(row) from billing_purchase_payments row where operation_id=${paymentId}::uuid),
            'order', (select to_jsonb(row) from provisioning_orders row where id=${orderId}::uuid),
            'operations', (select jsonb_agg(to_jsonb(row) order by operation_id) from provisioning_operations row where order_id=${orderId}::uuid),
            'events', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_events row where operation_id=${supplierOperationId}::uuid),
            'units', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_units row where origin_order_id=${orderId}::uuid),
            'reservations', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_reservations row where order_id=${orderId}::uuid)
          ) as state
        `;
        return snapshot.state;
      };
      const assertRejectedWithoutWrites = async (
        mutate: () => Promise<unknown>,
        restore: () => Promise<unknown>,
        candidate = input,
      ) => {
        await mutate();
          const beforeVerifier = await wholeFixture();
          let rejectionAndSnapshotPassed = false;
        try {
          await expect(
            applicationDb
              .getDb()
              .transaction((tx) =>
                verifyProvisioningDeliveryOnAppTx(tx, candidate),
              ),
          ).rejects.toThrow();
            expect(await wholeFixture()).toEqual(beforeVerifier);
            rejectionAndSnapshotPassed = true;
          } catch (error) {
            latchHold(
              "rejected delivery proof changed persisted state or unexpectedly succeeded",
            );
            throw error;
        }
          if (!rejectionAndSnapshotPassed)
            throw new Error(
              "Refusing to restore a failed negative delivery-verifier control",
            );
          await restore();
      };
      await assertRejectedWithoutWrites(
        async () => undefined,
        async () => undefined,
        { ...input, workspaceId: randomUUID() },
      );
      await assertRejectedWithoutWrites(
        async () => undefined,
        async () => undefined,
        { ...input, orderId: randomUUID() },
      );
      await assertRejectedWithoutWrites(
        async () => undefined,
        async () => undefined,
        { ...input, initiatorUserId: randomUUID() },
      );
      await assertRejectedWithoutWrites(
        async () => undefined,
        async () => undefined,
        { ...input, operationId: randomUUID() },
      );
      await assertRejectedWithoutWrites(
        async () => undefined,
        async () => undefined,
        { ...input, supplierEvidenceId: "invalid-uuid" },
      );
      const invalidFixtureStates: Array<{
        mutate: () => Promise<unknown>;
        restore: () => Promise<unknown>;
      }> = [
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set amount_minor=1201 where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set amount_minor=1200 where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set currency='EUR' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set currency='USD' where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set state='paid' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set state='authorized' where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set authorized_minor=1199 where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set authorized_minor=1200 where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set evidence_version=0 where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set evidence_version=4 where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set provider_payment_id='wrong-provider-reference' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set provider_payment_id=${sessionId} where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set provider='other' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set provider='stripe' where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update billing_purchase_payments set authorization_expires_at=${new Date(Date.now() - 1_000).toISOString()} where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update billing_purchase_payments set authorization_expires_at=${expires} where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set quote_price_minor=1201 where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set quote_price_minor=1200 where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set currency='EUR' where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set currency='USD' where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set fulfillment_state='cancelled' where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set fulfillment_state='fulfilled' where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set recovery_state='reconciliation_required' where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set recovery_state='clear' where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set payment_state='confirmed' where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set payment_state='pending' where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set billing_authorization_ref='wrong-reference' where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set billing_authorization_ref=${sessionId} where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set quote_snapshot=jsonb_set(quote_snapshot,'{supplierId}','"other-supplier"') where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set quote_snapshot=jsonb_set(quote_snapshot,'{supplierId}','"delivery-verifier-supplier"') where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_orders set quote_snapshot=jsonb_set(quote_snapshot,'{platform}','"instagram"') where id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_orders set quote_snapshot=jsonb_set(quote_snapshot,'{platform}','"tiktok"') where id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set provider_namespace='other' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set provider_namespace='purchase-payment' where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set generation=2 where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set generation=1 where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set dispatch_status='queued' where operation_id=${paymentId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set dispatch_status='confirmed' where operation_id=${paymentId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set kind='cancel' where operation_id=${supplierOperationId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set kind='submit' where operation_id=${supplierOperationId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set provider_namespace='other' where operation_id=${supplierOperationId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set provider_namespace='supplier' where operation_id=${supplierOperationId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set generation=2 where operation_id=${supplierOperationId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set generation=1 where operation_id=${supplierOperationId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set provider_namespace='other' where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set provider_namespace='supplier' where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_operations set dispatch_status='unknown' where operation_id=${supplierOperationId}::uuid`,
          restore: () =>
            observerDb`update provisioning_operations set dispatch_status='confirmed' where operation_id=${supplierOperationId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set operation_id=${paymentId}::uuid where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set operation_id=${supplierOperationId}::uuid where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set processing_status='quarantined' where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set processing_status='processed' where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set authentication_metadata='{"transport":"https","authentication":"none"}'::jsonb where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set authentication_metadata='{"transport":"https","authentication":"supplier_api_bearer"}'::jsonb where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set authentication_metadata=jsonb_set(authentication_metadata,'{transport}','"http"') where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set authentication_metadata=jsonb_set(authentication_metadata,'{transport}','"https"') where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set evidence_ref=null where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set evidence_ref=${sourceEvidenceRef} where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set source_version='malformed' where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set source_version='1' where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{status}','"rejected"') where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{status}','"delivered"') where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{unitId}','"wrong-unit"') where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{unitId}',to_jsonb(${externalUnitId}::text)) where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{platform}','"instagram"') where id=${eventId}::uuid`,
          restore: () =>
            observerDb`update provisioning_events set sanitized_payload=jsonb_set(sanitized_payload,'{platform}','"tiktok"') where id=${eventId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_units set state='quarantined' where origin_order_id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_units set state='delivered' where origin_order_id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_units set supplier_id='other-supplier' where origin_order_id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_units set supplier_id='delivery-verifier-supplier' where origin_order_id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_units set external_unit_id='wrong-unit' where origin_order_id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_units set external_unit_id=${externalUnitId} where origin_order_id=${orderId}::uuid`,
        },
        {
          mutate: () =>
            observerDb`update provisioning_units set platform='instagram' where origin_order_id=${orderId}::uuid`,
          restore: () =>
            observerDb`update provisioning_units set platform='tiktok' where origin_order_id=${orderId}::uuid`,
        },
      ];
      for (const state of invalidFixtureStates)
        await assertRejectedWithoutWrites(state.mutate, state.restore, input);
      const staleAppliedEventId = randomUUID();
      const staleEventId = `higher-version-${supplierOperationId}`;
      await assertRejectedWithoutWrites(
        async () => observerDb`
          insert into provisioning_events
            (id,provider_namespace,event_id,payload_digest,sanitized_payload,
             evidence_ref,authentication_metadata,operation_id,source_version,processing_status)
          values(${staleAppliedEventId}::uuid,'supplier',${staleEventId},'higher-version-digest',
            '{"status":"accepted"}'::jsonb,${sourceEvidenceRef},
            '{"transport":"https","authentication":"supplier_api_bearer"}'::jsonb,
            ${supplierOperationId}::uuid,'2','processed')
        `,
        async () =>
          observerDb`delete from provisioning_events where id=${staleAppliedEventId}::uuid`,
        input,
      );
      const ambiguousCheckoutId = randomUUID();
      await assertRejectedWithoutWrites(
        async () => observerDb`
          insert into provisioning_operations
            (workspace_id,order_id,kind,operation_id,generation,provider_namespace,request_hash,dispatch_status)
          values(${workspaceId}::uuid,${orderId}::uuid,'checkout',${ambiguousCheckoutId}::uuid,
            2,'purchase-payment','ambiguous-checkout','confirmed')
        `,
        async () =>
          observerDb`delete from provisioning_operations where operation_id=${ambiguousCheckoutId}::uuid`,
        input,
      );
      const ambiguousSupplierId = randomUUID();
      await assertRejectedWithoutWrites(
        async () => observerDb`
          insert into provisioning_operations
            (workspace_id,order_id,kind,operation_id,generation,provider_namespace,
             request_hash,dispatch_status)
          values(${workspaceId}::uuid,${orderId}::uuid,'submit',
            ${ambiguousSupplierId}::uuid,1,'supplier','ambiguous-supplier','confirmed')
        `,
        async () =>
          observerDb`delete from provisioning_operations where operation_id=${ambiguousSupplierId}::uuid`,
        input,
      );
      const ambiguousUnitId = randomUUID();
      await assertRejectedWithoutWrites(
        async () => observerDb`
          insert into provisioning_units
            (id,supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref,origin_workspace_id,origin_order_id)
          values(${ambiguousUnitId}::uuid,'delivery-verifier-supplier',${`ambiguous-${externalUnitId}`},
            ${fixture.offerId}::uuid,'tiktok','delivered',${sourceEvidenceRef},
            ${workspaceId}::uuid,${orderId}::uuid)
        `,
        async () =>
          observerDb`delete from provisioning_units where id=${ambiguousUnitId}::uuid`,
        input,
      );
      const wrongReleaseRefReservationId = randomUUID();
      const wrongReleaseRef = `wrong-release-${randomUUID()}`;
      await assertRejectedWithoutWrites(
        async () => {
          await observerDb`
            update provisioning_units set source_evidence_ref=${fallbackUnitSourceRef}
            where id=${fallbackUnit.id}::uuid
          `;
          await observerDb`
            insert into provisioning_reservations
              (id,workspace_id,order_id,unit_id,expires_at,released_at,
               release_evidence_ref)
            values(${wrongReleaseRefReservationId}::uuid,${workspaceId}::uuid,
              ${orderId}::uuid,${fallbackUnit.id}::uuid,clock_timestamp()-interval '1 minute',
              clock_timestamp(),${wrongReleaseRef})
          `;
        },
        async () => {
          await observerDb`
            delete from provisioning_reservations
            where id=${wrongReleaseRefReservationId}::uuid
          `;
          await observerDb`
            update provisioning_units set source_evidence_ref=${sourceEvidenceRef}
            where id=${fallbackUnit.id}::uuid
          `;
        },
        input,
      );

      const seedLockOrder = async (
        reverse: boolean,
        withSupplierOutbox = false,
      ) => {
        const lockWorkspaceId = randomUUID();
        const lockCreatorId = randomUUID();
        const lockOrderId = randomUUID();
        const lowTail = randomUUID().split("-")[4];
        const highTail = randomUUID().split("-")[4];
        const lockPaymentId = reverse
          ? `00000000-0000-4000-8000-${lowTail}`
          : `ffffffff-ffff-4fff-8fff-${highTail}`;
        const lockSupplierId = reverse
          ? `ffffffff-ffff-4fff-8fff-${highTail}`
          : `00000000-0000-4000-8000-${lowTail}`;
        const lockEventId = randomUUID();
        const lockEvidenceRef = `lock-order-${randomUUID()}`;
        const lockUnitId = `unit-${randomUUID()}`;
          const lockSessionId = `cs_test_${lockPaymentId.replaceAll("-", "")}`;
        const lockExpiry = new Date(Date.now() + 120_000).toISOString();
        await applicationDb.getDb().transaction(async (tx) => {
          await tx.insert(users).values({
            id: lockCreatorId,
            email: `delivery-${lockCreatorId}@example.invalid`,
          });
          await tx.insert(identityWorkspaces).values({
            id: lockWorkspaceId,
            name: "Delivery lock order integration",
            ownerUserId: lockCreatorId,
          });
          await tx.insert(identityMemberships).values({
            workspaceId: lockWorkspaceId,
            userId: lockCreatorId,
          });
          await tx.insert(provisioningOrders).values({
            id: lockOrderId,
            workspaceId: lockWorkspaceId,
            creatorActorId: lockCreatorId,
            offerId: fixture.offerId,
            offerVersion: 1,
            quotePriceMinor: 1200,
            currency: "USD",
            quoteSnapshot: {
              supplierId: "delivery-verifier-supplier",
              platform: "tiktok",
              priceMinor: 1200,
              currency: "USD",
            },
            billingAuthorizationRef: lockSessionId,
            billingAuthorizationExpiresAt: new Date(lockExpiry),
            fulfillment: "fulfilled",
            payment: "pending",
            recovery: "clear",
            version: 1,
          });
          await tx.insert(provisioningOperations).values([
            {
              workspaceId: lockWorkspaceId,
              orderId: lockOrderId,
              kind: "checkout",
              operationId: lockPaymentId,
              generation: 1,
              providerNamespace: "purchase-payment",
              requestHash: `checkout-${lockOrderId}`,
              dispatchStatus: "confirmed",
            },
            {
              workspaceId: lockWorkspaceId,
              orderId: lockOrderId,
              kind: "submit",
              operationId: lockSupplierId,
              generation: 1,
              providerNamespace: "supplier",
              requestHash: `supplier-${lockOrderId}`,
              dispatchStatus: "confirmed",
            },
          ]);
          await tx.insert(provisioningUnits).values({
            supplierId: "delivery-verifier-supplier",
            externalUnitId: lockUnitId,
            offerId: fixture.offerId,
            platform: "tiktok",
            state: "delivered",
            sourceEvidenceRef: lockEvidenceRef,
            originWorkspaceId: lockWorkspaceId,
            originOrderId: lockOrderId,
          });
          await tx.insert(provisioningEvents).values({
            id: lockEventId,
            providerNamespace: "supplier",
            eventId: `supplier-event-${lockSupplierId}`,
            payloadDigest: createHash("sha256")
              .update(lockEventId)
              .digest("hex"),
            sanitizedPayload: {
              status: "delivered",
              evidenceRef: lockEvidenceRef,
              sourceVersion: "1",
              unitId: lockUnitId,
              platform: "tiktok",
            },
            evidenceRef: lockEvidenceRef,
            authenticationMetadata: {
              transport: "https",
              authentication: "supplier_api_bearer",
            },
            operationId: lockSupplierId,
            sourceVersion: "1",
            processingStatus: "processed",
          });
          await tx.execute(sql`
            insert into billing_purchase_payments
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,
               currency,state,authorized_minor,authorization_expires_at,
               provider,provider_payment_id,evidence_version,checkout_intent_key)
            values(${lockPaymentId}::uuid,${lockWorkspaceId},${lockCreatorId}::uuid,
              ${lockOrderId}::uuid,1200,'USD','authorized',1200,${lockExpiry},
              'stripe',${lockSessionId},1,${`delivery:${lockPaymentId}`})
          `);
          if (withSupplierOutbox)
            await tx.insert(provisioningOutbox).values({
              workspaceId: lockWorkspaceId,
              orderId: lockOrderId,
              topic: "provisioning.supplier.lookup",
              idempotencyKey: `delivery-lock-writer:${lockOrderId}`,
              payload: { operationId: lockSupplierId, orderId: lockOrderId },
              status: "pending",
            });
        });
        return {
          paymentId: lockPaymentId,
          supplierId: lockSupplierId,
          unitId: lockUnitId,
          input: {
            operationId: lockPaymentId,
            workspaceId: lockWorkspaceId,
            orderId: lockOrderId,
            initiatorUserId: lockCreatorId,
            supplierEvidenceId: lockEventId,
          },
        };
      };
      const assertAscendingOperationLocks = async (
        candidate: Awaited<ReturnType<typeof seedLockOrder>>,
      ) => {
        const lowId = [candidate.paymentId, candidate.supplierId].sort()[0];
        const highId = [candidate.paymentId, candidate.supplierId].sort()[1];
        let releaseLow!: () => void;
        let releaseHigh!: () => void;
        let lowPid = 0;
        let highPid = 0;
        const lowGate = new Promise<void>((resolve) => {
          releaseLow = resolve;
        });
        const highGate = new Promise<void>((resolve) => {
          releaseHigh = resolve;
        });
        let signalLow!: () => void;
        let signalHigh!: () => void;
        const lowReady = new Promise<void>((resolve) => {
          signalLow = resolve;
        });
        const highReady = new Promise<void>((resolve) => {
          signalHigh = resolve;
        });
        const lockExactOperation = async (
          operationId: string,
          signal: () => void,
          gate: Promise<void>,
        ) => {
          await barrierDb.begin(async (tx) => {
            const [pid] = await tx<{ pid: number }[]>`
              select pg_backend_pid() as pid from provisioning_operations
              where operation_id=${operationId}::uuid for update
            `;
            if (operationId === lowId) lowPid = pid.pid;
            else highPid = pid.pid;
            signal();
            await gate;
          });
        };
        const lowHolder = lockExactOperation(lowId, signalLow, lowGate);
        const highHolder = lockExactOperation(highId, signalHigh, highGate);
        await Promise.all([lowReady, highReady]);
        const pending = applicationDb
          .getDb()
          .transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
          )
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        const blockedBy = async (pid: number): Promise<boolean> => {
          const deadline = performance.now() + 2_500;
          while (performance.now() < deadline) {
            const [activity] = await observerDb<
              { blockers: number[]; query: string }[]
            >`
              select pg_blocking_pids(pid) as blockers,query
              from pg_stat_activity
              where application_name=${appName} and wait_event_type='Lock'
                and pid<>pg_backend_pid()
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(pid)) {
              expect(activity.query).toMatch(/provisioning_operations/i);
              return true;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          return false;
        };
        try {
          expect(await blockedBy(lowPid)).toBe(true);
          releaseLow();
          await lowHolder;
          expect(await blockedBy(highPid)).toBe(true);
          releaseHigh();
          await highHolder;
        } finally {
          releaseLow();
          releaseHigh();
          await Promise.allSettled([lowHolder, highHolder]);
        }
        const result = await pending;
        if ("error" in result) throw result.error;
        expect(result.value.verified).toBe(true);
      };
      const supplierFirst = await seedLockOrder(false, true);
      await assertAscendingOperationLocks(supplierFirst);
      const checkoutFirst = await seedLockOrder(true);
      await assertAscendingOperationLocks(checkoutFirst);

      const { createDrizzleProvisioningRunnerStore } = await import(
        "./drizzle-provisioning-repository"
      );
      const { serviceCapabilityForCli, withServiceWorkspaceMutation } =
        await import("@/lib/jobs/service");
        let pauseWriterCommit = false;
        let signalWriterStaged: (() => void) | undefined;
        let writerCommitGate: Promise<void> | undefined;
        let stagedWriterPid = 0;
        let stagedWriterBackendStart = "";
      const runner = createDrizzleProvisioningRunnerStore(
        applicationDb.getDb() as never,
        (job, run) =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            job,
            "owner",
              async (tx) => {
                const identities = await tx.execute(sql`
                select pg_backend_pid() as pid,backend_start::text as backend_start
                from pg_stat_activity where pid=pg_backend_pid()
              `);
                stagedWriterPid = Number(identities[0]?.pid);
                stagedWriterBackendStart = String(
                  identities[0]?.backend_start ?? "",
                );
                const result = await run(tx as never);
                if (pauseWriterCommit) {
                  signalWriterStaged?.();
                  if (!writerCommitGate)
                    throw new Error(
                      "Writer commit barrier was not initialized",
                    );
                  await writerCommitGate;
                }
                return result;
              },
          ),
      );
        const claimActualSupplierOutcome = async (
        candidate: Awaited<ReturnType<typeof seedLockOrder>>,
        suffix: string,
      ) => {
        const outboxId = randomUUID();
        await observerDb`
          update provisioning_operations
          set dispatch_status='unknown',lease_owner=null,lease_until=null
          where operation_id=${candidate.supplierId}::uuid
        `;
        await observerDb`
          insert into provisioning_outbox
            (id,event_id,workspace_id,order_id,topic,idempotency_key,payload,status)
          values(${outboxId}::uuid,${randomUUID()}::uuid,
            ${candidate.input.workspaceId}::uuid,${candidate.input.orderId}::uuid,
            'provisioning.supplier.lookup',${`delivery-writer:${suffix}:${outboxId}`},
            ${JSON.stringify({
              operationId: candidate.supplierId,
              orderId: candidate.input.orderId,
            })}::jsonb,'pending')
        `;
        const job = await runner.claimNext({
          workerId: `delivery-writer-${suffix}`,
          leaseMilliseconds: 30_000,
        });
        expect(job).toMatchObject({
          kind: "supplier.lookup",
          orderId: candidate.input.orderId,
          operationId: candidate.supplierId,
        });
        if (!job)
          throw new Error("Actual owner-scoped supplier job was not claimed");
        return requireSupplierLookupJob(job, {
          workspaceId: candidate.input.workspaceId,
          orderId: candidate.input.orderId,
          operationId: candidate.supplierId,
        });
        };
        const recordClaimedSupplierOutcome = async (
          candidate: Awaited<ReturnType<typeof seedLockOrder>>,
          job: SupplierLookupJob,
          version: string,
          status: "delivered" | "rejected",
          suffix: string,
        ) => {
        await runner.recordSupplierOutcome(job, {
          operationId: candidate.supplierId,
          status,
            externalReference: `supplier-order-${candidate.input.orderId}`,
            evidenceRef: `writer-${suffix}-${version}`,
            sourceVersion: version,
            unitId: candidate.unitId,
            platform: "tiktok",
          });
        };
        const recordActualSupplierOutcome = async (
          candidate: Awaited<ReturnType<typeof seedLockOrder>>,
          version: string,
          status: "delivered" | "rejected",
          suffix: string,
        ) => {
          const job = await claimActualSupplierOutcome(candidate, suffix);
          await recordClaimedSupplierOutcome(
            candidate,
            job,
            version,
            status,
            suffix,
          );
        };
        const waitForOrderBlock = async (
          workerPid: number,
          workerStart: string,
          blockerPid: number,
          blockerStart: string,
        ): Promise<void> => {
          const deadline = Math.min(workDeadline, Date.now() + 2_500);
          while (Date.now() < deadline) {
            const [row] = await observerDb<
              { backend_start: string; blockers: number[]; query: string }[]
            >`
            select backend_start::text as backend_start, pg_blocking_pids(pid) as blockers, query
            from pg_stat_activity where pid=${workerPid} and application_name=${appName}
          `;
            const [blocker] = await observerDb<{ backend_start: string }[]>`
            select backend_start::text as backend_start from pg_stat_activity where pid=${blockerPid}
          `;
            if (
              row?.backend_start === workerStart &&
              blocker?.backend_start === blockerStart &&
              row.blockers.some(
                (pid: number | string) => Number(pid) === blockerPid,
              ) &&
              /provisioning_orders/i.test(row.query)
            )
              return;
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          throw new Error(
            `Actual supplier writer/verifier was not observed blocked on Order by owned PID ${blockerPid}`,
          );
        };
        const raceActualSupplierOutcome = async (
          candidate: Awaited<ReturnType<typeof seedLockOrder>>,
          version: string,
          status: "delivered" | "rejected",
          suffix: string,
          writerWins: boolean,
        ) => {
          const job = await claimActualSupplierOutcome(candidate, suffix);
          if (writerWins) {
            let signal!: () => void;
            let release!: () => void;
            const ready = new Promise<void>((resolve) => {
              signal = resolve;
            });
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            writerCommitGate = gate;
            barrierReleases.add(release);
            signalWriterStaged = signal;
            pauseWriterCommit = true;
            stagedWriterPid = 0;
            stagedWriterBackendStart = "";
            const writer = recordClaimedSupplierOutcome(
              candidate,
              job,
              version,
              status,
              suffix,
            ).then(
              () => ({ ok: true as const }),
              (error: unknown) => ({ error }),
            );
            ownedTasks.push(writer);
            const readyOrFailure = await Promise.race([
              ready.then(() => "ready" as const),
              writer.then((_result) => "writer-finished" as const),
              new Promise<"deadline">((resolve) =>
                setTimeout(
                  () => resolve("deadline"),
                  Math.max(0, Math.min(2_500, workDeadline - Date.now())),
                ),
              ),
            ]);
            if (readyOrFailure !== "ready")
              throw new Error(
                "Actual supplier writer failed before staging its Order mutation",
              );
            const pid = stagedWriterPid;
            let verifierPid = 0;
            let verifierBackendStart = "";
            const verifier = applicationDb
              .getDb()
              .transaction(async (tx) => {
                const identities = await tx.execute(
                  sql`select pg_backend_pid() as pid,backend_start::text as backend_start from pg_stat_activity where pid=pg_backend_pid()`,
                );
                verifierPid = Number(identities[0]?.pid);
                verifierBackendStart = String(
                  identities[0]?.backend_start ?? "",
                );
                return verifyProvisioningDeliveryOnAppTx(tx, candidate.input);
              })
              .then(
                () => ({ accepted: true as const }),
                (error: unknown) => ({ error }),
              );
            ownedTasks.push(verifier);
            const waitDeadline = Math.min(workDeadline, Date.now() + 2_500);
            let verifierObserved = false;
            while (Date.now() < waitDeadline && !verifierObserved) {
              const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock' and query ilike '%provisioning_orders%'
                and ${pid} = any(pg_blocking_pids(pid)) order by query_start desc limit 1
            `;
              if (activity && activity.pid === verifierPid)
                verifierObserved = true;
              else await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (!verifierObserved)
              throw new Error(
                "Verifier did not wait on staged actual supplier writer",
              );
            try {
              await waitForOrderBlock(
                verifierPid,
                verifierBackendStart,
                pid,
                stagedWriterBackendStart,
              );
            } finally {
              release();
              barrierReleases.delete(release);
            }
            await gate;
            pauseWriterCommit = false;
            const [writerResult, verifierResult] = await Promise.all([
              writer,
              verifier,
            ]);
            if ("error" in writerResult) throw writerResult.error;
            expect(verifierResult).toHaveProperty("error");
          } else {
            let signalUnit!: () => void;
            let releaseUnit!: () => void;
            const unitReady = new Promise<void>((resolve) => {
              signalUnit = resolve;
            });
            const unitGate = new Promise<void>((resolve) => {
              releaseUnit = resolve;
            });
            barrierReleases.add(releaseUnit);
            const unitHolder = barrierDb
              .begin(async (tx) => {
                await tx`select id from provisioning_units where origin_order_id=${candidate.input.orderId}::uuid for update`;
                signalUnit();
                await unitGate;
              })
              .then(
                () => ({ ok: true as const }),
                (error: unknown) => ({ error }),
              );
            ownedTasks.push(unitHolder);
            await awaitWork(unitReady, "unitReady barrier");
            let verifierPid = 0;
            let verifierBackendStart = "";
            const verifier = applicationDb
              .getDb()
              .transaction(async (tx) => {
                const identities = await tx.execute(
                  sql`select pg_backend_pid() as pid,backend_start::text as backend_start from pg_stat_activity where pid=pg_backend_pid()`,
                );
                verifierPid = Number(identities[0]?.pid);
                verifierBackendStart = String(
                  identities[0]?.backend_start ?? "",
                );
                return verifyProvisioningDeliveryOnAppTx(tx, candidate.input);
              })
              .then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              );
            ownedTasks.push(verifier);
            let verifierObservedOnUnit = false;
            const blockedDeadline = Math.min(workDeadline, Date.now() + 2_500);
            while (Date.now() < blockedDeadline && !verifierObservedOnUnit) {
              const [row] = await observerDb<{ pid: number; query: string }[]>`
              select pid,query from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock' and query ilike '%provisioning_units%'
              order by query_start desc limit 1
            `;
              if (row && row.pid === verifierPid) verifierObservedOnUnit = true;
              else await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (!verifierObservedOnUnit)
              throw new Error(
                "Verifier never reached its genuine final Unit lock",
              );
            stagedWriterPid = 0;
            stagedWriterBackendStart = "";
            const writer = recordClaimedSupplierOutcome(
              candidate,
              job,
              version,
              status,
              suffix,
            ).then(
              () => ({ ok: true as const }),
              (error: unknown) => ({ error }),
            );
            ownedTasks.push(writer);
            let holderResult: Awaited<typeof unitHolder> | undefined;
            try {
              const waitDeadline = Math.min(workDeadline, Date.now() + 2_500);
              let writerWaitObserved = false;
              while (Date.now() < waitDeadline && !writerWaitObserved) {
                const [row] = await observerDb<
                  {
                    pid: number;
                    backend_start: string;
                    query: string;
                    blockers: number[];
                  }[]
                >`
                select pid,backend_start::text as backend_start,query,pg_blocking_pids(pid) as blockers from pg_stat_activity
                where application_name=${appName} and wait_event_type='Lock'
                  and query ilike '%provisioning_orders%'
                  and ${verifierPid}=any(pg_blocking_pids(pid)) order by query_start desc limit 1
              `;
                writerWaitObserved = Boolean(
                  row?.pid &&
                    row.backend_start === stagedWriterBackendStart &&
                    row.blockers.some(
                      (pid: number | string) => Number(pid) === verifierPid,
                    ),
                );
                if (writerWaitObserved) {
                  const [blocker] = await observerDb<
                    { backend_start: string }[]
                  >`
                  select backend_start::text as backend_start from pg_stat_activity where pid=${verifierPid}
                `;
                  writerWaitObserved =
                    blocker?.backend_start === verifierBackendStart;
                }
                if (!writerWaitObserved)
                  await new Promise((resolve) => setTimeout(resolve, 10));
              }
              if (!writerWaitObserved)
                throw new Error(
                  "Actual supplier outcome writer did not wait on B's true Order lock",
                );
            } finally {
              releaseUnit();
              holderResult = await unitHolder;
              barrierReleases.delete(releaseUnit);
            }
            if (holderResult && "error" in holderResult)
              throw holderResult.error;
            const [verifierResult, writerResult] = await Promise.all([
              verifier,
              writer,
            ]);
            if ("error" in verifierResult) throw verifierResult.error;
            expect(verifierResult.value.verified).toBe(true);
            if ("error" in writerResult) throw writerResult.error;
          }
      };
      await recordActualSupplierOutcome(
        supplierFirst,
        "2",
        "delivered",
        "higher",
      );
      const [higherEvent] = await observerDb<
        { source_version: string; processing_status: string }[]
      >`
        select source_version,processing_status from provisioning_events
        where provider_namespace='supplier'
          and operation_id=${supplierFirst.supplierId}::uuid
          and source_version='2'
      `;
      expect(higherEvent).toMatchObject({
        source_version: "2",
        processing_status: "processed",
      });
      await expect(
        applicationDb
          .getDb()
          .transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx, supplierFirst.input),
          ),
      ).rejects.toThrow();
      await recordActualSupplierOutcome(
        supplierFirst,
        "0",
        "delivered",
        "stale",
      );
      const [staleEvent] = await observerDb<
        { source_version: string; processing_status: string }[]
      >`
        select source_version,processing_status from provisioning_events
        where provider_namespace='supplier'
          and operation_id=${supplierFirst.supplierId}::uuid
          and source_version='0'
      `;
      expect(staleEvent).toMatchObject({
        source_version: "0",
        processing_status: "quarantined",
      });
      await recordActualSupplierOutcome(
        supplierFirst,
        "2",
        "rejected",
        "digest",
      );
      const [digestQuarantine] = await observerDb<
        { source_version: string; processing_status: string }[]
      >`
        select source_version,processing_status from provisioning_events
        where provider_namespace='supplier'
          and operation_id=${supplierFirst.supplierId}::uuid
          and source_version='2'
      `;
      expect(digestQuarantine).toMatchObject({
        source_version: "2",
        processing_status: "quarantined",
      });
        const supplierRaceCases = [
          { label: "higher", version: "2", status: "delivered" as const },
          { label: "stale", version: "0", status: "delivered" as const },
          { label: "digest", version: "2", status: "rejected" as const },
        ];
        for (const raceCase of supplierRaceCases) {
          for (const writerWins of [true, false]) {
            const candidate = await seedLockOrder(writerWins);
            const suffix = `race-${raceCase.label}-${writerWins ? "writer" : "verifier"}-${randomUUID()}`;
            await raceActualSupplierOutcome(
              candidate,
              raceCase.version,
              raceCase.status,
              suffix,
              writerWins,
        );
            if (!writerWins)
      await expect(
        applicationDb
          .getDb()
          .transaction((tx) =>
                    verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
          ),
      ).rejects.toThrow();
            const [actualOutcome] = await observerDb<
              { source_version: string; processing_status: string }[]
      >`
            select source_version,processing_status from provisioning_events
            where provider_namespace='supplier' and operation_id=${candidate.supplierId}::uuid
            order by created_at desc,id desc limit 1
      `;
            expect(actualOutcome?.source_version).toBe(raceCase.version);
            expect(actualOutcome?.processing_status).toBe(
              raceCase.label === "higher" ? "processed" : "quarantined",
      );
          }
        }

      const cancellationWorkspaceId = randomUUID();
      const cancellationCreatorId = randomUUID();
      const cancellationOrderId = randomUUID();
      const cancellationPaymentId = randomUUID();
      const cancellationSupplierId = randomUUID();
      const cancellationEventId = randomUUID();
      const cancellationUnitId = randomUUID();
      const cancellationEvidenceRef = `cancel-reservation-${randomUUID()}`;
        const cancellationSessionId = `cs_test_${cancellationPaymentId.replaceAll("-", "")}`;
      const cancellationExpiry = new Date(Date.now() + 120_000).toISOString();
      await applicationDb.getDb().transaction(async (tx) => {
        await tx.insert(users).values({
          id: cancellationCreatorId,
          email: `delivery-${cancellationCreatorId}@example.invalid`,
        });
        await tx.insert(identityWorkspaces).values({
          id: cancellationWorkspaceId,
          name: "Delivery cancellation integration",
          ownerUserId: cancellationCreatorId,
        });
        await tx.insert(identityMemberships).values({
          workspaceId: cancellationWorkspaceId,
          userId: cancellationCreatorId,
        });
        await tx.insert(provisioningOrders).values({
          id: cancellationOrderId,
          workspaceId: cancellationWorkspaceId,
          creatorActorId: cancellationCreatorId,
          offerId: fixture.offerId,
          offerVersion: 1,
          quotePriceMinor: 1200,
          currency: "USD",
          quoteSnapshot: {
            supplierId: "delivery-verifier-supplier",
            platform: "tiktok",
            priceMinor: 1200,
            currency: "USD",
            availabilityMode: "local",
          },
          billingAuthorizationRef: cancellationSessionId,
          billingAuthorizationExpiresAt: new Date(cancellationExpiry),
          fulfillment: "pending",
          payment: "pending",
          recovery: "clear",
          version: 1,
        });
        await tx.insert(provisioningOperations).values([
          {
            workspaceId: cancellationWorkspaceId,
            orderId: cancellationOrderId,
            kind: "checkout",
            operationId: cancellationPaymentId,
            generation: 1,
            providerNamespace: "purchase-payment",
            requestHash: `checkout-${cancellationOrderId}`,
            dispatchStatus: "queued",
          },
          {
            workspaceId: cancellationWorkspaceId,
            orderId: cancellationOrderId,
            kind: "submit",
            operationId: cancellationSupplierId,
            generation: 1,
            providerNamespace: "supplier",
            requestHash: `supplier-${cancellationOrderId}`,
            dispatchStatus: "queued",
          },
        ]);
        const [unit] = await tx
          .insert(provisioningUnits)
          .values({
            id: cancellationUnitId,
            supplierId: "delivery-verifier-supplier",
            externalUnitId: `reserved-${cancellationOrderId}`,
            offerId: fixture.offerId,
            platform: "tiktok",
            state: "reserved",
            sourceEvidenceRef: cancellationEvidenceRef,
            originWorkspaceId: cancellationWorkspaceId,
            originOrderId: cancellationOrderId,
          })
          .returning();
        if (!unit) throw new Error("Reserved unit fixture was not inserted");
        await tx.insert(provisioningReservations).values({
          workspaceId: cancellationWorkspaceId,
          orderId: cancellationOrderId,
          unitId: unit.id,
          expiresAt: new Date(Date.now() + 60_000),
        });
        await tx.insert(provisioningEvents).values({
          id: cancellationEventId,
          providerNamespace: "supplier",
          eventId: `supplier-event-${cancellationSupplierId}`,
          payloadDigest: createHash("sha256")
            .update(cancellationEventId)
            .digest("hex"),
          sanitizedPayload: {
            status: "delivered",
            evidenceRef: cancellationEvidenceRef,
            sourceVersion: "1",
            unitId: unit.externalUnitId,
            platform: "tiktok",
          },
          evidenceRef: cancellationEvidenceRef,
          authenticationMetadata: {
            transport: "https",
            authentication: "supplier_api_bearer",
          },
          operationId: cancellationSupplierId,
          sourceVersion: "1",
          processingStatus: "processed",
        });
        await tx.execute(sql`
          insert into billing_purchase_payments
            (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,
             currency,state,authorized_minor,authorization_expires_at,
             provider,provider_payment_id,evidence_version,checkout_intent_key)
          values(${cancellationPaymentId}::uuid,${cancellationWorkspaceId},
            ${cancellationCreatorId}::uuid,${cancellationOrderId}::uuid,1200,
            'USD','authorized',1200,${cancellationExpiry},
            'stripe',${cancellationSessionId},1,${`delivery:${cancellationPaymentId}`})
        `);
      });
      const { createDrizzleProvisioningRepository } = await import(
        "./drizzle-provisioning-repository"
      );
      const provisioningRepository = createDrizzleProvisioningRepository(
        applicationDb.getDb() as never,
      );
        let cancellationWriterPid = 0;
        const actualRequestCancellation = async (pauseAfterWrites?: {
          ready: () => void;
          gate: Promise<void>;
        }) =>
          withServiceWorkspaceMutation(
        serviceCapabilityForCli("provisioning.jobs.run"),
        {
          workspaceId: cancellationWorkspaceId,
          initiatorUserId: cancellationCreatorId,
        },
        "owner",
            async (tx, identity) => {
              const result = await provisioningRepository.requestCancellation({
            transaction: tx,
            actor: {
              actorId: identity.initiatorUserId,
              workspaceId: identity.workspaceId,
              role: identity.role,
            },
            operationId: randomUUID(),
            orderId: cancellationOrderId,
            expectedVersion: 1,
                idempotencyKey: `cancel-${cancellationOrderId}-${randomUUID()}`,
            requestHash: `cancel-hash-${cancellationOrderId}`,
              });
              if (pauseAfterWrites) {
                const identityRows = await tx.execute(
                  sql`select pg_backend_pid() as pid`,
                );
                cancellationWriterPid = Number(identityRows[0]?.pid);
                pauseAfterWrites.ready();
                await pauseAfterWrites.gate;
              }
              return result;
            },
          );
        let signalVerifier!: () => void;
        let releaseVerifier!: () => void;
        const verifierReady = new Promise<void>((resolve) => {
          signalVerifier = resolve;
        });
        const verifierGate = new Promise<void>((resolve) => {
          releaseVerifier = resolve;
        });
        barrierReleases.add(releaseVerifier);
        let verifierPid = 0;
        const verifierFirst = applicationDb
          .getDb()
          .transaction(async (tx) => {
            const pidRows = await tx.execute(
              sql`select pg_backend_pid() as pid`,
            );
            verifierPid = Number(pidRows[0]?.pid);
            try {
              return await verifyProvisioningDeliveryOnAppTx(tx, {
                operationId: cancellationPaymentId,
                workspaceId: cancellationWorkspaceId,
                orderId: cancellationOrderId,
                initiatorUserId: cancellationCreatorId,
                supplierEvidenceId: cancellationEventId,
              });
            } catch (error) {
              signalVerifier();
              await verifierGate;
              throw error;
            }
          })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        ownedTasks.push(verifierFirst);
        await awaitWork(verifierReady, "verifierReady barrier");
        const cancellationWaitsForVerifier = actualRequestCancellation().then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
        ownedTasks.push(cancellationWaitsForVerifier);
        let cancellationWaitObserved = false;
        const cancelWaitDeadline = Math.min(workDeadline, Date.now() + 2_500);
        while (Date.now() < cancelWaitDeadline && !cancellationWaitObserved) {
          const [activity] = await observerDb<
            { blockers: number[]; query: string }[]
          >`
          select pg_blocking_pids(pid) as blockers,query from pg_stat_activity
          where application_name=${appName} and wait_event_type='Lock'
            and query ilike '%provisioning_orders%'
        `;
          cancellationWaitObserved = Boolean(
            activity?.blockers.some(
              (pid: number | string) => Number(pid) === verifierPid,
            ),
          );
          if (!cancellationWaitObserved)
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        try {
          expect(cancellationWaitObserved).toBe(true);
        } finally {
          releaseVerifier();
          barrierReleases.delete(releaseVerifier);
        }
        expect("error" in (await verifierFirst)).toBe(true);
        const cancellationResult = await cancellationWaitsForVerifier;
        if ("error" in cancellationResult) throw cancellationResult.error;
        expect(cancellationResult.result.dispatched).toBe(false);

        await observerDb`
        update provisioning_orders set fulfillment_state='pending',cancel_requested_at=null,version=1
        where id=${cancellationOrderId}::uuid and workspace_id=${cancellationWorkspaceId}::uuid
      `;
        await observerDb`
        update provisioning_units set state='reserved',origin_workspace_id=${cancellationWorkspaceId}::uuid,
          origin_order_id=${cancellationOrderId}::uuid,source_evidence_ref=${cancellationEvidenceRef}
        where id=${cancellationUnitId}::uuid
      `;
        await observerDb`
        update provisioning_reservations set released_at=null,release_evidence_ref=null,
          expires_at=now()+interval '60 seconds'
        where order_id=${cancellationOrderId}::uuid and unit_id=${cancellationUnitId}::uuid
      `;
        let signalCancellation!: () => void;
        let releaseCancellation!: () => void;
        const cancellationStaged = new Promise<void>((resolve) => {
          signalCancellation = resolve;
        });
        const cancellationGate = new Promise<void>((resolve) => {
          releaseCancellation = resolve;
        });
        barrierReleases.add(releaseCancellation);
        const actualCancellationFirst = actualRequestCancellation({
          ready: signalCancellation,
          gate: cancellationGate,
        }).then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
        ownedTasks.push(actualCancellationFirst);
        await cancellationStaged;
        const cancellationVerifier = applicationDb
          .getDb()
          .transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx, {
              operationId: cancellationPaymentId,
              workspaceId: cancellationWorkspaceId,
              orderId: cancellationOrderId,
              initiatorUserId: cancellationCreatorId,
              supplierEvidenceId: cancellationEventId,
          }),
          )
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        ownedTasks.push(cancellationVerifier);
        let verifierWaitObserved = false;
        const verifierWaitDeadline = Math.min(workDeadline, Date.now() + 2_500);
        while (Date.now() < verifierWaitDeadline && !verifierWaitObserved) {
          const [activity] = await observerDb<
            { blockers: number[]; query: string }[]
          >`
          select pg_blocking_pids(pid) as blockers,query from pg_stat_activity
          where application_name=${appName} and wait_event_type='Lock'
            and query ilike '%provisioning_orders%'
        `;
          verifierWaitObserved = Boolean(
            activity?.blockers.some(
              (pid: number | string) => Number(pid) === cancellationWriterPid,
            ),
      );
          if (!verifierWaitObserved)
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        try {
          expect(verifierWaitObserved).toBe(true);
        } finally {
          releaseCancellation();
          barrierReleases.delete(releaseCancellation);
        }
        const [cancellationWriteResult, cancellationVerifierResult] =
          await Promise.all([actualCancellationFirst, cancellationVerifier]);
        if ("error" in cancellationWriteResult)
          throw cancellationWriteResult.error;
        expect(cancellationWriteResult.result.dispatched).toBe(false);
        expect("error" in cancellationVerifierResult).toBe(true);
      const cancellationState = await observerDb<
        {
          fulfillment_state: string;
          cancel_requested_at: Date | null;
          reservation_released_at: Date | null;
          release_evidence_ref: string | null;
          unit_state: string;
          unit_origin_order_id: string | null;
        }[]
      >`
        select orders.fulfillment_state,orders.cancel_requested_at,
          reservation.released_at as reservation_released_at,
          reservation.release_evidence_ref,unit.state as unit_state,
          unit.origin_order_id as unit_origin_order_id
        from provisioning_orders orders
        join provisioning_reservations reservation
          on reservation.order_id=orders.id
        join provisioning_units unit on unit.id=reservation.unit_id
        where orders.id=${cancellationOrderId}::uuid
      `;
      expect(cancellationState[0]).toMatchObject({
        fulfillment_state: "cancelled",
        release_evidence_ref: "local_cancel_before_dispatch",
        unit_state: "available",
        unit_origin_order_id: null,
      });
      expect(cancellationState[0]?.cancel_requested_at).toBeTruthy();
      expect(cancellationState[0]?.reservation_released_at).toBeTruthy();
      const cancelledVerifierInput = {
        operationId: cancellationPaymentId,
        workspaceId: cancellationWorkspaceId,
        orderId: cancellationOrderId,
        initiatorUserId: cancellationCreatorId,
        supplierEvidenceId: cancellationEventId,
      };
      await expect(
        applicationDb
          .getDb()
          .transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx, cancelledVerifierInput),
          ),
      ).rejects.toThrow();

      const collisionOrigin = await seedLockOrder(true);
      const collisionForeign = await seedLockOrder(false, true);
        for (const candidate of [supplierFirst, checkoutFirst]) {
          const idempotencyKey = `delivery-lock-writer:${candidate.input.orderId}`;
          const [outbox] = await observerDb<
            {
              id: string;
              workspace_id: string;
              order_id: string;
              topic: string;
              status: string;
              operation_id: string;
            }[]
          >`
          select id,workspace_id,order_id,topic,status,payload->>'operationId' as operation_id
          from provisioning_outbox where idempotency_key=${idempotencyKey}
        `;
          expect(outbox).toMatchObject({
            workspace_id: candidate.input.workspaceId,
            order_id: candidate.input.orderId,
            topic: "provisioning.supplier.lookup",
            status: "pending",
            operation_id: candidate.supplierId,
          });
          if (!outbox)
            throw new Error(
              "Exact case-local supplier outbox row was not present",
            );
      await observerDb`
          update provisioning_outbox set next_attempt_at=now()+interval '1 hour'
          where id=${outbox.id}::uuid and workspace_id=${candidate.input.workspaceId}::uuid
            and order_id=${candidate.input.orderId}::uuid and topic='provisioning.supplier.lookup'
            and idempotency_key=${idempotencyKey} and status='pending'
            and payload->>'operationId'=${candidate.supplierId}
      `;
          const [deferred] = await observerDb<
            { status: string; eligible: boolean }[]
          >`
          select status,next_attempt_at>now() as eligible from provisioning_outbox
          where id=${outbox.id}::uuid and workspace_id=${candidate.input.workspaceId}::uuid
            and order_id=${candidate.input.orderId}::uuid and topic='provisioning.supplier.lookup'
            and idempotency_key=${idempotencyKey} and payload->>'operationId'=${candidate.supplierId}
        `;
          expect(deferred).toEqual({ status: "pending", eligible: true });
        }
      let pauseCollisionCommit = false;
      let signalCollisionStaged!: () => void;
      let releaseCollision!: () => void;
      let collisionWriterPid = 0;
      const collisionStaged = new Promise<void>((resolve) => {
        signalCollisionStaged = resolve;
      });
      const collisionGate = new Promise<void>((resolve) => {
        releaseCollision = resolve;
      });
      const collisionRunner = createDrizzleProvisioningRunnerStore(
        applicationDb.getDb() as never,
        (job, run) =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            job,
            "owner",
            async (tx) => {
              const result = await run(tx as never);
              if (pauseCollisionCommit) {
                  checkWork("collision writer PID query");
                  const identities = await tx.execute(
                    sql`select pg_backend_pid() as pid`,
                  );
                  collisionWriterPid = Number(identities[0]?.pid);
                signalCollisionStaged();
                await collisionGate;
              }
              return result;
            },
          ),
      );
      const collisionJob = await collisionRunner.claimNext({
        workerId: `collision-claim-${randomUUID()}`,
        leaseMilliseconds: 30_000,
      });
      expect(collisionJob).toMatchObject({
        kind: "supplier.lookup",
        workspaceId: collisionForeign.input.workspaceId,
        orderId: collisionForeign.input.orderId,
        operationId: collisionForeign.supplierId,
      });
      if (!collisionJob)
        throw new Error(
          "Cross-workspace supplier collision job was not claimed",
        );
      const collisionSupplierJob = requireSupplierLookupJob(collisionJob, {
        workspaceId: collisionForeign.input.workspaceId,
        orderId: collisionForeign.input.orderId,
        operationId: collisionForeign.supplierId,
      });
      pauseCollisionCommit = true;
      const collisionWriter = collisionRunner
        .recordSupplierOutcome(collisionSupplierJob, {
          operationId: collisionForeign.supplierId,
          status: "delivered",
          externalReference: `supplier-order-${collisionForeign.input.orderId}`,
          evidenceRef: `collision-${randomUUID()}`,
          sourceVersion: "2",
          unitId: collisionOrigin.unitId,
          platform: "tiktok",
        })
        .then(
          () => ({ committed: true as const }),
          (error: unknown) => ({ committed: false as const, error }),
        );
      await collisionStaged;
      const collisionBlockedB = applicationDb
        .getDb()
        .transaction((tx) =>
          verifyProvisioningDeliveryOnAppTx(tx, collisionOrigin.input),
        )
        .then(
          () => ({ accepted: true as const }),
          (error: unknown) => ({ accepted: false as const, error }),
        );
      let collisionWaitObserved = false;
      const collisionWaitDeadline = performance.now() + 2_500;
      try {
        while (performance.now() < collisionWaitDeadline) {
          const [activity] = await observerDb<
            { blockers: number[]; query: string }[]
          >`
            select pg_blocking_pids(pid) as blockers,query
            from pg_stat_activity
            where application_name=${appName} and wait_event_type='Lock'
              and pid<>pg_backend_pid()
            order by query_start desc limit 1
          `;
          if (
            activity?.query.includes("provisioning_units") &&
            activity.blockers.includes(collisionWriterPid)
          ) {
            collisionWaitObserved = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(collisionWaitObserved).toBe(true);
      } finally {
        releaseCollision();
      }
      const collisionResult = await collisionWriter;
      if (!collisionResult.committed) throw collisionResult.error;
      expect((await collisionBlockedB).accepted).toBe(false);
      const [quarantinedOriginUnit] = await observerDb<
        {
          state: string;
          origin_workspace_id: string;
          origin_order_id: string;
        }[]
      >`
        select state,origin_workspace_id,origin_order_id from provisioning_units
        where supplier_id='delivery-verifier-supplier'
          and external_unit_id=${collisionOrigin.unitId}
      `;
      expect(quarantinedOriginUnit).toMatchObject({
        state: "quarantined",
        origin_workspace_id: collisionOrigin.input.workspaceId,
        origin_order_id: collisionOrigin.input.orderId,
      });

      if (!rejectingFetch)
        throw new Error("Rejecting outbound-request sentinel is unavailable");
      const rollbackRequestId = randomUUID();
      const wholeBillingSnapshot = async () => {
        const [snapshot] = await observerDb<{ state: unknown }[]>`
          select jsonb_build_object(
            'payment', (select to_jsonb(row) from billing_purchase_payments row where operation_id=${paymentId}::uuid),
            'effects', (select jsonb_agg(to_jsonb(row) order by id) from billing_purchase_effects row where operation_id=${paymentId}::uuid),
            'billing_outbox', (select jsonb_agg(to_jsonb(row) order by id) from billing_provider_outbox row where effect_key like ${`purchase:${paymentId}:%`}),
            'order', (select to_jsonb(row) from provisioning_orders row where id=${orderId}::uuid),
            'operations', (select jsonb_agg(to_jsonb(row) order by operation_id) from provisioning_operations row where order_id=${orderId}::uuid),
            'events', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_events row where operation_id=${supplierOperationId}::uuid),
            'reservations', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_reservations row where order_id=${orderId}::uuid),
            'units', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_units row where origin_order_id=${orderId}::uuid),
            'audit', (select jsonb_agg(to_jsonb(row) order by id) from identity_audit_events row where workspace_id=${workspaceId}::uuid)
          ) as state
        `;
        return snapshot.state;
      };
      const billingBeforeRollback = await wholeBillingSnapshot();
      const outboundCallsBeforeRollback = rejectingFetch.mock.calls.length;
      const { createPostgresPurchasePaymentRepository } = await import(
        "@/modules/billing/infrastructure/postgres-purchase-repository"
      );
      const billingRepository = createPostgresPurchasePaymentRepository(
        applicationDb.getDb() as never,
      );
      await expect(
        billingRepository.transaction(paymentId, async (tx) => {
          const evidence = await tx.find(paymentId);
          if (!evidence || !tx.appTx)
            throw new Error("Billing transaction did not expose its AppTx");
          const currentProof = await verifyProvisioningDeliveryOnAppTx(
            tx.appTx,
            input,
          );
          const proofHash = createHash("sha256")
            .update(
              JSON.stringify([
                currentProof.operationId,
                currentProof.workspaceId,
                currentProof.orderId,
                currentProof.supplierEvidenceId,
                currentProof.revision,
                currentProof.deliveredAt,
              ]),
            )
            .digest("hex");
          expect(
            await tx.reserveEffect({
              operationId: paymentId,
              kind: "capture",
              requestId: rollbackRequestId,
              amountMinor: evidence.amountMinor,
              initiatorUserId: creatorId,
              expectedVersion: evidence.version,
              supplierEvidenceId: eventId,
              supplierEvidenceRevision: currentProof.revision,
              supplierEvidenceHash: proofHash,
            }),
          ).toBe("created");
          throw new Error("ROLLBACK_AFTER_B_PROOF_SENTINEL");
        }),
      ).rejects.toThrow("ROLLBACK_AFTER_B_PROOF_SENTINEL");
      expect(await wholeBillingSnapshot()).toEqual(billingBeforeRollback);
        expect(rejectingFetch).toHaveBeenCalledTimes(
          outboundCallsBeforeRollback,
        );

      const providerFetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          const method = init?.method ?? "GET";
          if (url.origin !== "https://api.stripe.com")
            throw new Error(`Unexpected external request to ${url.origin}`);
          if (
            method === "GET" &&
            url.pathname.startsWith("/v1/checkout/sessions/") &&
            paymentIntentBySession.has(url.pathname.split("/").at(-1) ?? "")
          ) {
            const requestedSession = url.pathname.split("/").at(-1) ?? "";
            return Response.json({
              id: requestedSession,
              status: "complete",
                payment_status:
                  providerState === "succeeded" ? "paid" : "unpaid",
              amount_total: 1200,
              currency: "usd",
              payment_intent: paymentIntentBySession.get(requestedSession),
            });
          }
          if (
            method === "GET" &&
            url.pathname.startsWith("/v1/payment_intents/") &&
            [...paymentIntentBySession.values()].includes(
              url.pathname.split("/").at(-1) ?? "",
            )
          ) {
            const requestedIntent = url.pathname.split("/").at(-1) ?? "";
            return Response.json({
              id: requestedIntent,
              status: providerState,
              amount: 1200,
              amount_capturable: providerState === "succeeded" ? 0 : 1200,
              amount_received: providerState === "succeeded" ? 1200 : 0,
              currency: "usd",
              latest_charge: {
                id: "ch_delivery_verifier",
                amount: 1200,
                amount_refunded: providerRefundedMinor,
                currency: "usd",
                captured: providerState === "succeeded",
                paid: providerState === "succeeded",
                payment_method_details: {
                    card: {
                      capture_before: Math.floor((now + 120_000) / 1000),
                    },
                },
                refunds: { data: providerRefundReceipts },
              },
            });
          }
          if (
            method === "POST" &&
            url.pathname.startsWith("/v1/payment_intents/") &&
            url.pathname.endsWith("/capture") &&
            paymentIdByIntent.has(url.pathname.split("/").at(-2) ?? "")
          ) {
            const requestedIntent = url.pathname.split("/").at(-2) ?? "";
            const requestedPayment = paymentIdByIntent.get(requestedIntent);
            if (!requestedPayment)
              throw new Error("Capture did not map to a persisted Payment");
            capturePostCount += 1;
            providerState = "succeeded";
            const pendingEffect = await observerDb<
              { state: string; supplier_evidence_id: string | null }[]
            >`
              select state,supplier_evidence_id from billing_purchase_effects
              where operation_id=${requestedPayment}::uuid and kind='capture'
            `;
            const pendingPayment = await observerDb<
              { state: string; evidence_version: number }[]
            >`
              select state,evidence_version from billing_purchase_payments
              where operation_id=${requestedPayment}::uuid
            `;
            const activeProofLocks = await observerDb<{ count: number }[]>`
              select count(*)::int as count
              from pg_locks lock
              join pg_stat_activity activity on activity.pid=lock.pid
              where activity.application_name=${appName}
                and lock.relation='billing_purchase_payments'::regclass
                and lock.mode='RowShareLock' and lock.granted
            `;
            expect(pendingEffect[0]).toMatchObject({
              state: "pending",
              supplier_evidence_id:
                supplierEvidenceByPayment.get(requestedPayment),
            });
            expect(pendingPayment[0]).toMatchObject({
              state: "authorized",
                evidence_version:
                  evidenceVersionByPayment.get(requestedPayment),
            });
            expect(activeProofLocks[0]?.count).toBe(0);
            providerState = "succeeded";
            return Response.json({
              id: requestedIntent,
              status: "succeeded",
            });
          }
          if (method === "POST" && url.pathname === "/v1/refunds") {
            refundPostCount += 1;
            const body = new URLSearchParams(String(init?.body ?? ""));
            if (body.get("payment_intent") !== intentId)
              throw new Error("Refund targeted an unexpected payment intent");
            const amount = Number(body.get("amount"));
            if (!Number.isSafeInteger(amount) || amount <= 0)
              throw new Error("Refund amount was not a positive integer");
            providerRefundedMinor += amount;
            const receipt = {
              id: `re_delivery${providerRefundedMinor}`,
              amount,
            };
            providerRefundReceipts.push(receipt);
            return Response.json({ id: receipt.id });
          }
          if (
            method === "POST" &&
            url.pathname.startsWith("/v1/payment_intents/") &&
            url.pathname.endsWith("/cancel") &&
            [...paymentIntentBySession.values()].includes(
              url.pathname.split("/").at(-2) ?? "",
            )
          ) {
            cancelPostCount += 1;
            return Response.json({
              id: url.pathname.split("/").at(-2),
              status: "canceled",
            });
          }
          throw new Error(
            `Unexpected provider request: ${method} ${url.pathname}`,
          );
        },
      );
      const originalFetch = globalThis.fetch;
      globalThis.fetch = providerFetch as typeof fetch;
      try {
        const { createDefaultPurchasePaymentActions } = await import(
          "@/modules/billing/infrastructure/effect-runtime"
        );
        const { issuePurchaseServiceContext } = await import(
          "@/modules/billing/infrastructure/purchase-service-context"
        );
        const actions = createDefaultPurchasePaymentActions(
          applicationDb.getDb() as never,
        );
        const context = await withServiceWorkspaceMutation(
          serviceCapabilityForCli("provisioning.jobs.run"),
          { workspaceId, initiatorUserId: creatorId },
          "owner",
          async (_tx, identity) =>
            issuePurchaseServiceContext({
              operationId: paymentId,
              identity,
            }),
        );
        const captureRequestId = randomUUID();
        await observerDb.unsafe(
          "create sequence delivery_test_commit_failure_counter",
        );
        await observerDb.unsafe(`
          create function reject_delivery_capture_commit() returns trigger
          language plpgsql as $$
          begin
            if new.state='paid' then
              perform nextval('delivery_test_commit_failure_counter');
              raise exception 'delivery verifier test-owned C1a commit barrier';
            end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger reject_delivery_capture_commit_trigger
          before update of state on billing_purchase_payments
          for each row execute function reject_delivery_capture_commit()
        `);
        try {
          const c1aAttempt = await holdPaymentAndObserve(
            () =>
              actions.captureVerifiedPurchase(context, {
                operationId: paymentId,
                expectedVersion: 4,
                requestId: captureRequestId,
                supplierEvidenceId: eventId,
              }),
            "billing_purchase_payments",
            true,
          );
          expect(c1aAttempt).toBeInstanceOf(Error);
        } finally {
          await observerDb.unsafe(
            "drop trigger reject_delivery_capture_commit_trigger on billing_purchase_payments",
          );
          await observerDb.unsafe(
            "drop function reject_delivery_capture_commit()",
          );
        }
        const [c1aFailureCount] = await observerDb<
          { last_value: string; is_called: boolean }[]
        >`select last_value::text as last_value,is_called from delivery_test_commit_failure_counter`;
        expect(c1aFailureCount).toEqual({ last_value: "1", is_called: true });
        expect(capturePostCount).toBe(1);
        expect(providerFetch).toHaveBeenCalled();
        const [unknownCapture] = await observerDb<
          { state: string; paid_minor: string; evidence_version: number }[]
        >`
          select state,paid_minor::text as paid_minor,evidence_version
          from billing_purchase_payments where operation_id=${paymentId}::uuid
        `;
        expect(unknownCapture).toMatchObject({
          state: "authorized",
          paid_minor: "0",
          evidence_version: 4,
        });
        const [unknownCaptureEffect] = await observerDb<
          { state: string; supplier_evidence_id: string | null }[]
        >`
          select state,supplier_evidence_id from billing_purchase_effects
          where operation_id=${paymentId}::uuid and request_id=${captureRequestId}
        `;
        expect(unknownCaptureEffect).toMatchObject({
          state: "unknown",
          supplier_evidence_id: eventId,
        });
        const [captureOutbox] = await observerDb<
          { state: string; effect_key: string }[]
        >`
          select state,effect_key from billing_provider_outbox
          where effect_key=${`purchase:${paymentId}:capture:${captureRequestId}`}
        `;
        expect(captureOutbox?.state).toBe("retry");
        await observerDb`
          update billing_provider_outbox
          set available_at=clock_timestamp()
          where effect_key=${`purchase:${paymentId}:capture:${captureRequestId}`}
        `;
        const { createDefaultBillingEffects } = await import(
          "@/modules/billing/infrastructure/effect-runtime"
        );
        const reconciliation = createDefaultBillingEffects(
          applicationDb.getDb() as never,
        );
        if (!reconciliation)
          throw new Error("Default C1b reconciliation was unavailable");
        const c1bRequestOffset = providerFetch.mock.calls.length;
        const [c1bUnit] = await observerDb<{ id: string }[]>`
          select id from provisioning_units
          where origin_workspace_id=${workspaceId}::uuid
            and origin_order_id=${orderId}::uuid
        `;
        if (!c1bUnit) throw new Error("C1b verifier unit was not found");
        let releaseC1bUnit!: () => void;
        let signalC1bUnit!: () => void;
        const c1bUnitGate = new Promise<void>((resolve) => {
          releaseC1bUnit = resolve;
        });
        const c1bUnitReached = new Promise<void>((resolve) => {
          signalC1bUnit = resolve;
        });
        const c1bUnitHolder = barrierDb.begin(async (tx) => {
          await tx`
            select id from provisioning_units where id=${c1bUnit.id}::uuid
            for update
          `;
          signalC1bUnit();
          await c1bUnitGate;
        });
          await awaitWork(c1bUnitReached, "c1bUnitReached barrier");
        const c1bVerifier = applicationDb
          .getDb()
          .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        let c1bVerifierPid: number | undefined;
        const c1bVerifierDeadline = Date.now() + 3_000;
        while (Date.now() < c1bVerifierDeadline) {
          const [activity] = await observerDb<{ pid: number }[]>`
            select pid from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
          if (activity) {
            c1bVerifierPid = activity.pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(c1bVerifierPid).toBeDefined();
        let c1bRun:
          | Promise<{ result: unknown } | { error: unknown }>
          | undefined;
        let c1bPaymentWait = false;
        try {
          c1bRun = reconciliation.runOnce().then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
          const c1bWaitDeadline = Date.now() + 3_000;
          while (Date.now() < c1bWaitDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(c1bVerifierPid ?? -1)) {
              c1bPaymentWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(c1bPaymentWait).toBe(true);
        } finally {
          releaseC1bUnit();
          await c1bUnitHolder;
        }
        expect(await c1bVerifier).toMatchObject({
          result: {
            verified: true,
            operationId: paymentId,
            orderId,
          },
        });
        const c1bResult = await c1bRun;
        if (!c1bResult || "error" in c1bResult)
            throw (
              c1bResult?.error ?? new Error("C1b reconciliation did not run")
            );
        expect(c1bResult.result).toEqual({
          claimed: 1,
          completed: 1,
          retried: 0,
        });
        const c1bRequests = providerFetch.mock.calls
          .slice(c1bRequestOffset)
          .map(([request, init]) => [
            init?.method ?? "GET",
            new URL(String(request)).pathname,
          ]);
        expect(c1bRequests).toEqual([
          ["GET", `/v1/checkout/sessions/${sessionId}`],
          ["GET", `/v1/payment_intents/${intentId}`],
        ]);
        expect(c1bRequests.some(([method]) => method === "POST")).toBe(false);
        const [reconciledCapture] = await observerDb<
          {
            state: string;
            paid_minor: string;
            refunded_minor: string;
            pending_refund_minor: string;
            evidence_version: number;
          }[]
        >`
          select state,paid_minor::text as paid_minor,
            refunded_minor::text as refunded_minor,
            pending_refund_minor::text as pending_refund_minor,evidence_version
          from billing_purchase_payments where operation_id=${paymentId}::uuid
        `;
        expect(reconciledCapture).toMatchObject({
          state: "paid",
          paid_minor: "1200",
          refunded_minor: "0",
          pending_refund_minor: "0",
        });

        const c1bFirstCandidate = await seedLockOrder(false);
          const c1bProviderSuffix = c1bFirstCandidate.paymentId.replaceAll(
            "-",
            "",
          );
        const c1bProviderSession = `cs_test_${c1bProviderSuffix}`;
        const c1bProviderIntent = `pi_test_${c1bProviderSuffix}`;
        paymentIntentBySession.set(c1bProviderSession, c1bProviderIntent);
        paymentIdByIntent.set(c1bProviderIntent, c1bFirstCandidate.paymentId);
        supplierEvidenceByPayment.set(
          c1bFirstCandidate.paymentId,
          c1bFirstCandidate.input.supplierEvidenceId,
        );
        evidenceVersionByPayment.set(c1bFirstCandidate.paymentId, 1);
        const c1bFirstContext = await withServiceWorkspaceMutation(
          serviceCapabilityForCli("provisioning.jobs.run"),
          {
            workspaceId: c1bFirstCandidate.input.workspaceId,
            initiatorUserId: c1bFirstCandidate.input.initiatorUserId,
          },
          "owner",
          async (_tx, identity) =>
            issuePurchaseServiceContext({
              operationId: c1bFirstCandidate.paymentId,
              identity,
            }),
        );
        providerState = "requires_capture";
        const c1bFirstCaptureRequestId = randomUUID();
        await observerDb.unsafe(`
          create function reject_c1b_first_capture_commit() returns trigger
          language plpgsql as $$
          begin
            if new.operation_id='${c1bFirstCandidate.paymentId}'
              and new.state='paid' then
              perform nextval('delivery_test_commit_failure_counter');
              raise exception 'delivery verifier test-owned C1a commit barrier';
            end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger reject_c1b_first_capture_commit_trigger
          before update of state on billing_purchase_payments
          for each row execute function reject_c1b_first_capture_commit()
        `);
        try {
          await expect(
            actions.captureVerifiedPurchase(c1bFirstContext, {
              operationId: c1bFirstCandidate.paymentId,
              expectedVersion: 1,
              requestId: c1bFirstCaptureRequestId,
              supplierEvidenceId: c1bFirstCandidate.input.supplierEvidenceId,
            }),
          ).rejects.toThrow();
        } finally {
          await observerDb.unsafe(
            "drop trigger reject_c1b_first_capture_commit_trigger on billing_purchase_payments",
          );
          await observerDb.unsafe(
            "drop function reject_c1b_first_capture_commit()",
          );
        }
        const [secondC1aFailureCount] = await observerDb<
          { last_value: string; is_called: boolean }[]
        >`select last_value::text as last_value,is_called from delivery_test_commit_failure_counter`;
        expect(secondC1aFailureCount).toEqual({
          last_value: "2",
          is_called: true,
        });
        const [c1bFirstCaptureOutbox] = await observerDb<
          { state: string; effect_key: string }[]
        >`
          select state,effect_key from billing_provider_outbox
          where effect_key=${`purchase:${c1bFirstCandidate.paymentId}:capture:${c1bFirstCaptureRequestId}`}
        `;
        expect(c1bFirstCaptureOutbox?.state).toBe("retry");
        await observerDb`
          update billing_provider_outbox set available_at=clock_timestamp()
          where effect_key=${`purchase:${c1bFirstCandidate.paymentId}:capture:${c1bFirstCaptureRequestId}`}
        `;
        const c1bFirstRunner = createDefaultBillingEffects(
          applicationDb.getDb() as never,
        );
        if (!c1bFirstRunner)
          throw new Error("Second actual C1b runner was unavailable");
        await observerDb.unsafe(`
          create function pause_c1b_first_reconciliation() returns trigger
          language plpgsql as $$
          begin
            if new.operation_id='${c1bFirstCandidate.paymentId}'
              and new.state='paid' then perform pg_sleep(2); end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger pause_c1b_first_reconciliation_trigger
          before update of state on billing_purchase_payments
          for each row execute function pause_c1b_first_reconciliation()
        `);
        let c1bFirstRun:
          | Promise<{ result: unknown } | { error: unknown }>
          | undefined;
        const c1bFirstNoPostOffset = capturePostCount;
        const c1bFirstRequestOffset = providerFetch.mock.calls.length;
        try {
          c1bFirstRun = c1bFirstRunner.runOnce().then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
          let c1bFirstPid: number | undefined;
          const c1bFirstDeadline = Date.now() + 3_000;
          while (Date.now() < c1bFirstDeadline) {
            const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity where application_name=${appName}
                and query ilike '%update billing_purchase_payments set state%'
              order by query_start desc limit 1
            `;
            if (activity) {
              c1bFirstPid = activity.pid;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(c1bFirstPid).toBeDefined();
          const c1bFirstVerifier = applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, c1bFirstCandidate.input),
            )
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let c1bFirstWaitObserved = false;
          const c1bFirstWaitDeadline = Date.now() + 1_500;
          while (Date.now() < c1bFirstWaitDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(c1bFirstPid ?? -1)) {
              c1bFirstWaitObserved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(c1bFirstWaitObserved).toBe(true);
          expect("error" in (await c1bFirstVerifier)).toBe(true);
          const c1bFirstOutcome = await c1bFirstRun;
          if (!c1bFirstOutcome || "error" in c1bFirstOutcome)
            throw c1bFirstOutcome?.error ?? new Error("C1b-first failed");
          expect(c1bFirstOutcome.result).toEqual({
            claimed: 1,
            completed: 1,
            retried: 0,
          });
        } finally {
          await observerDb.unsafe(
            "drop trigger pause_c1b_first_reconciliation_trigger on billing_purchase_payments",
          );
          await observerDb.unsafe(
            "drop function pause_c1b_first_reconciliation()",
          );
          if (c1bFirstRun) await c1bFirstRun;
        }
        expect(capturePostCount).toBe(c1bFirstNoPostOffset);
        const c1bFirstRequests = providerFetch.mock.calls
          .slice(c1bFirstRequestOffset)
          .map(([request, init]) => [
            init?.method ?? "GET",
            new URL(String(request)).pathname,
          ]);
        expect(c1bFirstRequests).toEqual([
          ["GET", `/v1/checkout/sessions/${c1bProviderSession}`],
          ["GET", `/v1/payment_intents/${c1bProviderIntent}`],
        ]);
        const [c1bFirstFinalPayment] = await observerDb<
          { state: string; paid_minor: string }[]
        >`
          select state,paid_minor::text as paid_minor
          from billing_purchase_payments
          where operation_id=${c1bFirstCandidate.paymentId}::uuid
        `;
        expect(c1bFirstFinalPayment).toEqual({
          state: "paid",
          paid_minor: "1200",
        });
        const successfulC1aCandidate = await seedLockOrder(false);
          const successfulC1aSuffix =
            successfulC1aCandidate.paymentId.replaceAll("-", "");
        const successfulC1aSession = `cs_test_${successfulC1aSuffix}`;
        const successfulC1aIntent = `pi_test_${successfulC1aSuffix}`;
        paymentIntentBySession.set(successfulC1aSession, successfulC1aIntent);
        paymentIdByIntent.set(
          successfulC1aIntent,
          successfulC1aCandidate.paymentId,
        );
        supplierEvidenceByPayment.set(
          successfulC1aCandidate.paymentId,
          successfulC1aCandidate.input.supplierEvidenceId,
        );
        evidenceVersionByPayment.set(successfulC1aCandidate.paymentId, 1);
        const successfulC1aContext = await withServiceWorkspaceMutation(
          serviceCapabilityForCli("provisioning.jobs.run"),
          {
            workspaceId: successfulC1aCandidate.input.workspaceId,
            initiatorUserId: successfulC1aCandidate.input.initiatorUserId,
          },
          "owner",
          async (_tx, identity) =>
            issuePurchaseServiceContext({
              operationId: successfulC1aCandidate.paymentId,
              identity,
            }),
        );
        providerState = "requires_capture";
        const successfulC1aRequestOffset = capturePostCount;
        const successfulC1a = await actions.captureVerifiedPurchase(
          successfulC1aContext,
          {
            operationId: successfulC1aCandidate.paymentId,
            expectedVersion: 1,
            requestId: randomUUID(),
              supplierEvidenceId:
                successfulC1aCandidate.input.supplierEvidenceId,
          },
        );
        expect(successfulC1a).toMatchObject({
          state: "paid",
          paidMinor: "1200",
        });
        expect(capturePostCount - successfulC1aRequestOffset).toBe(1);
        const [successfulC1aPayment] = await observerDb<
          { state: string; paid_minor: string; evidence_version: number }[]
        >`
          select state,paid_minor::text as paid_minor,evidence_version
          from billing_purchase_payments
          where operation_id=${successfulC1aCandidate.paymentId}::uuid
        `;
        expect(successfulC1aPayment).toMatchObject({
          state: "paid",
          paid_minor: "1200",
        });
        expect(successfulC1aPayment?.evidence_version).toBeGreaterThan(1);
        const projectionOperationId = randomUUID();
          const projectionOutboxId = randomUUID();
          const projectionOutboxKey = `delivery-verifier-projection:${randomUUID()}`;
        await applicationDb.getDb().transaction(async (tx) => {
          await tx.insert(provisioningOperations).values({
            workspaceId,
            orderId,
            kind: "handoff",
            operationId: projectionOperationId,
            providerNamespace: "purchase-payment",
            requestHash: `capture:${orderId}:${sourceEvidenceRef}`,
            dispatchStatus: "unknown",
            fenceVersion: 1,
          });
          await tx.insert(provisioningOutbox).values({
              id: projectionOutboxId,
            workspaceId,
            orderId,
            topic: "provisioning.payment.capture_lookup",
              idempotencyKey: projectionOutboxKey,
            payload: {
              operationId: projectionOperationId,
              supplierEvidenceId: eventId,
              supplierEvidenceRef: sourceEvidenceRef,
            },
            status: "pending",
          });
        });
        const { createDrizzleCaptureProjectionStore } = await import(
          "./capture-projection-store"
        );
        const projectionCapability = serviceCapabilityForCli(
          "provisioning.jobs.run",
        );
        const projectionStore = createDrizzleCaptureProjectionStore(
          applicationDb.getDb() as never,
          projectionCapability,
        );
        const lookupClaim = await projectionStore.claimCaptureLookup({
          workerId: "delivery-verifier-projection-worker",
          leaseMilliseconds: 30_000,
        });
        expect(lookupClaim).toMatchObject({
          operationId: projectionOperationId,
          workspaceId,
          orderId,
          originalInitiatorId: creatorId,
        });
        if (!lookupClaim)
          throw new Error(
            "Actual capture projection did not claim its fixture",
          );
        const providerCallsBeforeProjection = providerFetch.mock.calls.length;
        expect(
          await projectionStore.projectCaptureLookup(
            projectionCapability,
            lookupClaim,
          ),
        ).toEqual({ disposition: "completed", outcome: "paid" });
        expect(providerFetch).toHaveBeenCalledTimes(
          providerCallsBeforeProjection,
        );
        const [projectedOrder] = await observerDb<
          { payment_state: string; recovery_state: string }[]
        >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}::uuid
        `;
        expect(projectedOrder).toEqual({
          payment_state: "confirmed",
          recovery_state: "clear",
        });
        const resetProjection = async () => {
            const [orderBeforeReset] = await observerDb<
              { payment_state: string; recovery_state: string }[]
            >`
            select payment_state,recovery_state from provisioning_orders
            where id=${orderId}::uuid and workspace_id=${workspaceId}::uuid
          `;
            const [operationBeforeReset] = await observerDb<
              {
                dispatch_status: string;
                kind: string;
                provider_namespace: string;
              }[]
            >`
            select dispatch_status,kind,provider_namespace from provisioning_operations
            where operation_id=${projectionOperationId}::uuid and workspace_id=${workspaceId}::uuid
              and order_id=${orderId}::uuid
          `;
            const [outboxBeforeReset] = await observerDb<
              { status: string; topic: string; operation_id: string }[]
            >`
            select status,topic,payload->>'operationId' as operation_id from provisioning_outbox
            where id=${projectionOutboxId}::uuid and idempotency_key=${projectionOutboxKey}
              and workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid
          `;
            expect(orderBeforeReset?.payment_state).toBe("confirmed");
            expect(operationBeforeReset).toEqual({
              dispatch_status: "confirmed",
              kind: "handoff",
              provider_namespace: "purchase-payment",
            });
            expect(outboxBeforeReset).toEqual({
              status: "delivered",
              topic: "provisioning.payment.capture_lookup",
              operation_id: projectionOperationId,
            });
          await observerDb`
            update provisioning_orders
            set payment_state='pending',recovery_state='clear'
            where id=${orderId}::uuid and workspace_id=${workspaceId}::uuid
          `;
          await observerDb`
            update provisioning_operations set dispatch_status='unknown',
              lease_owner=null,lease_until=null,attempts=0
            where operation_id=${projectionOperationId}::uuid and workspace_id=${workspaceId}::uuid
              and order_id=${orderId}::uuid and kind='handoff'
              and provider_namespace='purchase-payment' and dispatch_status='confirmed'
          `;
          await observerDb`
            update provisioning_outbox set status='pending',delivered_at=null,
              lease_owner=null,lease_until=null,next_attempt_at=null
            where id=${projectionOutboxId}::uuid and idempotency_key=${projectionOutboxKey}
              and workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid
              and topic='provisioning.payment.capture_lookup' and status='delivered'
              and payload->>'operationId'=${projectionOperationId}
          `;
        };
        await resetProjection();
        const verifierFirstClaim = await projectionStore.claimCaptureLookup({
          workerId: "delivery-verifier-projection-verifier-first",
          leaseMilliseconds: 30_000,
        });
        if (!verifierFirstClaim)
          throw new Error("Verifier-first projection claim was unavailable");
        const [projectionUnit] = await observerDb<{ id: string }[]>`
          select id from provisioning_units
          where origin_workspace_id=${workspaceId}::uuid
            and origin_order_id=${orderId}::uuid
        `;
        if (!projectionUnit)
          throw new Error("Projection fixture unit was not found");
        let releaseVerifierUnit!: () => void;
        let signalVerifierUnit!: () => void;
        const verifierUnitGate = new Promise<void>((resolve) => {
          releaseVerifierUnit = resolve;
        });
        const verifierUnitReached = new Promise<void>((resolve) => {
          signalVerifierUnit = resolve;
        });
        const verifierUnitHolder = barrierDb.begin(async (tx) => {
          await tx`
            select id from provisioning_units where id=${projectionUnit.id}::uuid
            for update
          `;
          signalVerifierUnit();
          await verifierUnitGate;
        });
          await awaitWork(verifierUnitReached, "verifierUnitReached barrier");
        const verifierFirst = applicationDb
          .getDb()
          .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
          let verifierUnitWaiter:
            | { pid: number; blockers: number[] }
            | undefined;
        const verifierUnitDeadline = Date.now() + 3_000;
        try {
          while (Date.now() < verifierUnitDeadline) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[] }[]
            >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock' and query ilike '%provisioning_units%'
              order by query_start desc limit 1
            `;
            if (activity) {
              verifierUnitWaiter = activity;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(verifierUnitWaiter?.blockers.length).toBeGreaterThan(0);
          const projectionRequestOffset = providerFetch.mock.calls.length;
          const projectionBehindVerifier = projectionStore
            .projectCaptureLookup(projectionCapability, verifierFirstClaim)
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let projectionWaitObserved = false;
          const projectionWaitDeadline = Date.now() + 3_000;
          try {
            while (Date.now() < projectionWaitDeadline) {
              const [activity] = await observerDb<{ blockers: number[] }[]>`
                select pg_blocking_pids(pid) as blockers
                from pg_stat_activity where application_name=${appName}
                  and wait_event_type='Lock'
                  and query ilike '%from billing_purchase_payments%'
                order by query_start desc limit 1
              `;
                if (
                  activity?.blockers.includes(verifierUnitWaiter?.pid ?? -1)
                ) {
                projectionWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(projectionWaitObserved).toBe(true);
          } finally {
            releaseVerifierUnit();
            await verifierUnitHolder;
          }
          expect("error" in (await verifierFirst)).toBe(true);
          expect(await projectionBehindVerifier).toEqual({
            result: { disposition: "completed", outcome: "paid" },
          });
            expect(providerFetch).toHaveBeenCalledTimes(
              projectionRequestOffset,
            );
        } finally {
          releaseVerifierUnit();
          await verifierUnitHolder;
          await verifierFirst;
        }

        await resetProjection();
          const projectionFirstClaim = await projectionStore.claimCaptureLookup(
            {
          workerId: "delivery-verifier-projection-projection-first",
          leaseMilliseconds: 30_000,
            },
          );
        if (!projectionFirstClaim)
          throw new Error("Projection-first claim was unavailable");
        await observerDb.unsafe(`
          create function pause_delivery_projection_order() returns trigger
          language plpgsql as $$
          begin
            if new.payment_state='confirmed' then perform pg_sleep(2); end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger pause_delivery_projection_order_trigger
          before update of payment_state on provisioning_orders
          for each row execute function pause_delivery_projection_order()
        `);
        let projectionFirstOutcome:
          | Promise<{ result: unknown } | { error: unknown }>
          | undefined;
        const projectionFirstRequests = providerFetch.mock.calls.length;
        try {
          projectionFirstOutcome = projectionStore
            .projectCaptureLookup(projectionCapability, projectionFirstClaim)
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let projectionBackendPid: number | undefined;
          const projectionBackendDeadline = Date.now() + 3_000;
          while (Date.now() < projectionBackendDeadline) {
            const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity
              where application_name=${appName}
                and query ilike 'update provisioning_orders set payment_state%'
              order by query_start desc limit 1
            `;
            if (activity) {
              projectionBackendPid = activity.pid;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(projectionBackendPid).toBeDefined();
          const blockedVerifier = applicationDb
            .getDb()
            .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let verifierWaitObserved = false;
          const verifierWaitDeadline = Date.now() + 1_500;
          while (Date.now() < verifierWaitDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(projectionBackendPid ?? -1)) {
              verifierWaitObserved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(verifierWaitObserved).toBe(true);
          expect("error" in (await blockedVerifier)).toBe(true);
          expect(await projectionFirstOutcome).toEqual({
            result: { disposition: "completed", outcome: "paid" },
          });
            expect(providerFetch).toHaveBeenCalledTimes(
              projectionFirstRequests,
            );
        } finally {
          await observerDb.unsafe(
            "drop trigger pause_delivery_projection_order_trigger on provisioning_orders",
          );
          await observerDb.unsafe(
            "drop function pause_delivery_projection_order()",
          );
          if (projectionFirstOutcome) await projectionFirstOutcome;
        }

        const cancelCallsBeforePaidCancellation =
          providerFetch.mock.calls.length;
        await expect(
          actions.cancelPurchasePayment(context, {
            operationId: paymentId,
            expectedVersion: reconciledCapture?.evidence_version ?? 6,
            requestId: randomUUID(),
          }),
        ).rejects.toThrow();
        expect(providerFetch).toHaveBeenCalledTimes(
          cancelCallsBeforePaidCancellation,
        );

        await observerDb`
          update provisioning_orders set payment_state='pending',recovery_state='clear'
          where id=${orderId}::uuid
        `;
          const [refundBefore] = await observerDb<
            { evidence_version: number }[]
          >`
          select evidence_version from billing_purchase_payments
          where operation_id=${paymentId}::uuid
        `;
        if (!refundBefore)
          throw new Error("C1b purchase evidence disappeared before refund");
        const refundRequestId = randomUUID();
        const [refundUnit] = await observerDb<{ id: string }[]>`
          select id from provisioning_units
          where origin_workspace_id=${workspaceId}::uuid
            and origin_order_id=${orderId}::uuid
        `;
        if (!refundUnit) throw new Error("Refund fixture unit was not found");
        let releaseRefundVerifier!: () => void;
        let signalRefundVerifier!: () => void;
        const refundVerifierGate = new Promise<void>((resolve) => {
          releaseRefundVerifier = resolve;
        });
        const refundVerifierReached = new Promise<void>((resolve) => {
          signalRefundVerifier = resolve;
        });
        const refundVerifierUnitHolder = barrierDb.begin(async (tx) => {
          const [pid] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid
          `;
          await tx`
            select id from provisioning_units where id=${refundUnit.id}::uuid
            for update
          `;
          signalRefundVerifier();
          await refundVerifierGate;
          return pid.pid;
        });
          await awaitWork(
            refundVerifierReached,
            "refundVerifierReached barrier",
          );
        const refundVerifier = applicationDb
          .getDb()
          .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        let refundVerifierPid: number | undefined;
        const refundVerifierDeadline = Date.now() + 3_000;
        while (Date.now() < refundVerifierDeadline) {
          const [activity] = await observerDb<{ pid: number }[]>`
            select pid from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
          if (activity) {
            refundVerifierPid = activity.pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(refundVerifierPid).toBeDefined();
        const refundPostOffset = refundPostCount;
        const refundWaitingBehindVerifier = actions
          .refundPurchasePayment(context, {
            operationId: paymentId,
            expectedVersion: refundBefore.evidence_version,
            requestId: refundRequestId,
            refundMinor: "500",
          })
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        let refundPaymentWaitObserved = false;
        const refundPaymentDeadline = Date.now() + 3_000;
        try {
          while (Date.now() < refundPaymentDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(refundVerifierPid ?? -1)) {
              refundPaymentWaitObserved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(refundPaymentWaitObserved).toBe(true);
        } finally {
          releaseRefundVerifier();
          await refundVerifierUnitHolder;
        }
        const refundVerifierResult = await refundVerifier;
        expect("error" in refundVerifierResult).toBe(true);
        const partialRefund = await refundWaitingBehindVerifier;
        if ("error" in partialRefund) throw partialRefund.error;
        expect(partialRefund.result).toMatchObject({
          state: "partially_refunded",
          paidMinor: "1200",
          refundedMinor: "500",
        });
        expect(refundPostCount - refundPostOffset).toBe(1);
        expect(capturePostCount).toBe(3);
        const [partialRefundRows] = await observerDb<
          {
            state: string;
            paid_minor: string;
            refunded_minor: string;
            pending_refund_minor: string;
          }[]
        >`
          select state,paid_minor::text as paid_minor,
            refunded_minor::text as refunded_minor,
            pending_refund_minor::text as pending_refund_minor
          from billing_purchase_payments where operation_id=${paymentId}::uuid
        `;
        expect(partialRefundRows).toEqual({
          state: "partially_refunded",
          paid_minor: "1200",
          refunded_minor: "500",
          pending_refund_minor: "0",
        });

        const mainQuarantineOutboxId = randomUUID();
        await observerDb`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${supplierOperationId}::uuid
        `;
        await observerDb`
          insert into provisioning_outbox
            (id,event_id,workspace_id,order_id,topic,idempotency_key,payload,status)
          values(${mainQuarantineOutboxId}::uuid,${randomUUID()}::uuid,
            ${workspaceId}::uuid,${orderId}::uuid,'provisioning.supplier.lookup',
            ${`delivery-verifier-main-quarantine:${mainQuarantineOutboxId}`},
            ${JSON.stringify({ operationId: supplierOperationId, orderId })}::jsonb,
            'pending')
        `;
        const mainQuarantineJob = await runner.claimNext({
          workerId: `delivery-verifier-main-quarantine-${mainQuarantineOutboxId}`,
          leaseMilliseconds: 30_000,
        });
        expect(mainQuarantineJob).toMatchObject({
          kind: "supplier.lookup",
          orderId,
          operationId: supplierOperationId,
        });
        if (!mainQuarantineJob)
            throw new Error(
              "Main-order supplier quarantine job was not claimed",
            );
        const mainSupplierJob = requireSupplierLookupJob(mainQuarantineJob, {
          workspaceId,
          orderId,
          operationId: supplierOperationId,
        });
        await runner.recordSupplierOutcome(mainSupplierJob, {
          operationId: supplierOperationId,
          status: "rejected",
          externalReference: `supplier-order-${orderId}`,
          evidenceRef: `conflicting-supplier-evidence-${randomUUID()}`,
          sourceVersion: "1",
          unitId: externalUnitId,
          platform: "tiktok",
        });
        const [historicalCaptureEvent] = await observerDb<
          { processing_status: string; source_version: string }[]
        >`
          select processing_status,source_version from provisioning_events
          where id=${eventId}::uuid
        `;
        expect(historicalCaptureEvent).toEqual({
          processing_status: "quarantined",
          source_version: "1",
        });

        const replacementOwnerId = randomUUID();
        await applicationDb.getDb().transaction(async (tx) => {
          await tx.insert(users).values({
            id: replacementOwnerId,
            email: `delivery-replacement-${replacementOwnerId}@example.invalid`,
          });
          await tx.insert(identityMemberships).values({
            workspaceId,
            userId: replacementOwnerId,
          });
        });
          const { transferOwnershipWithDb, leaveWorkspaceWithDb } =
            await import("@/modules/identity/application/workspaces");
        const creatorActor = {
          userId: creatorId,
          clerkUserId: `delivery-creator-${creatorId}`,
          sessionId: `delivery-session-${creatorId}`,
        } as never;
        await transferOwnershipWithDb(
          applicationDb.getDb() as never,
          creatorActor,
          workspaceId,
          replacementOwnerId,
          1,
        );
        await leaveWorkspaceWithDb(
          applicationDb.getDb() as never,
          creatorActor,
          workspaceId,
        );
        const [departedCreator] = await observerDb<{ count: number }[]>`
          select count(*)::int as count from identity_memberships
          where workspace_id=${workspaceId}::uuid and user_id=${creatorId}::uuid
        `;
        expect(departedCreator?.count).toBe(0);

        await resetProjection();
        const refundedProjectionClaim =
          await projectionStore.claimCaptureLookup({
            workerId: "delivery-verifier-refund-hold-projection",
            leaseMilliseconds: 30_000,
          });
        if (!refundedProjectionClaim)
          throw new Error("Refund hold projection claim was unavailable");
        const refundProjection = await projectionStore.projectCaptureLookup(
          projectionCapability,
          refundedProjectionClaim,
        );
        expect(refundProjection).toEqual({
          disposition: "completed",
          outcome: "capture_with_hold",
        });
        const [refundHeldOrder] = await observerDb<
          { payment_state: string; recovery_state: string }[]
        >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}::uuid
        `;
        expect(refundHeldOrder).toEqual({
          payment_state: "pending",
          recovery_state: "reconciliation_required",
        });

        await observerDb`
          update provisioning_orders set payment_state='pending',recovery_state='clear'
          where id=${orderId}::uuid
        `;
        const [fullRefundBefore] = await observerDb<
          { evidence_version: number }[]
        >`
          select evidence_version from billing_purchase_payments
          where operation_id=${paymentId}::uuid
        `;
        if (!fullRefundBefore)
          throw new Error("Partial refund evidence disappeared");
        const fullRefundRequestId = randomUUID();
        await observerDb.unsafe(`
          create function pause_delivery_refund_reservation() returns trigger
          language plpgsql as $$
          begin
            if new.pending_refund_minor > old.pending_refund_minor
              then perform pg_sleep(2);
            end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger pause_delivery_refund_reservation_trigger
          before update of pending_refund_minor on billing_purchase_payments
          for each row execute function pause_delivery_refund_reservation()
        `);
        let fullRefundAttempt:
          | Promise<{ result: unknown } | { error: unknown }>
          | undefined;
        const refundFirstBRequestOffset = providerFetch.mock.calls.length;
        try {
          fullRefundAttempt = actions
            .refundPurchasePayment(context, {
              operationId: paymentId,
              expectedVersion: fullRefundBefore.evidence_version,
              requestId: fullRefundRequestId,
              refundMinor: "700",
            })
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let refundReservationPid: number | undefined;
          const refundReservationDeadline = Date.now() + 3_000;
          while (Date.now() < refundReservationDeadline) {
            const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity
              where application_name=${appName}
                and query ilike '%update billing_purchase_payments set pending_refund_minor%'
              order by query_start desc limit 1
            `;
            if (activity) {
              refundReservationPid = activity.pid;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(refundReservationPid).toBeDefined();
          const refundFirstVerifier = applicationDb
            .getDb()
            .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let refundFirstVerifierWait = false;
          const refundFirstVerifierDeadline = Date.now() + 1_500;
          while (Date.now() < refundFirstVerifierDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(refundReservationPid ?? -1)) {
              refundFirstVerifierWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(refundFirstVerifierWait).toBe(true);
          expect("error" in (await refundFirstVerifier)).toBe(true);
          const fullRefund = await fullRefundAttempt;
          if (!fullRefund || "error" in fullRefund)
            throw (
              fullRefund?.error ?? new Error("Full refund did not complete")
            );
          expect(fullRefund.result).toMatchObject({
            state: "refunded",
            paidMinor: "1200",
            refundedMinor: "1200",
          });
        } finally {
          await observerDb.unsafe(
            "drop trigger pause_delivery_refund_reservation_trigger on billing_purchase_payments",
          );
          await observerDb.unsafe(
            "drop function pause_delivery_refund_reservation()",
          );
          if (fullRefundAttempt) await fullRefundAttempt;
        }
        expect(refundPostCount).toBe(2);
        expect(capturePostCount).toBe(3);
        expect(providerFetch.mock.calls.length).toBeGreaterThan(
          refundFirstBRequestOffset,
        );
        const [fullRefundRows] = await observerDb<
          {
            state: string;
            paid_minor: string;
            refunded_minor: string;
            pending_refund_minor: string;
          }[]
        >`
          select state,paid_minor::text as paid_minor,
            refunded_minor::text as refunded_minor,
            pending_refund_minor::text as pending_refund_minor
          from billing_purchase_payments where operation_id=${paymentId}::uuid
        `;
        expect(fullRefundRows).toEqual({
          state: "refunded",
          paid_minor: "1200",
          refunded_minor: "1200",
          pending_refund_minor: "0",
        });

        const cancelBFirst = await seedLockOrder(false);
        const cancelFirst = await seedLockOrder(true);
        const registerProviderPayment = (operationId: string) => {
            const suffix = operationId.replaceAll("-", "");
          const session = `cs_test_${suffix}`;
          const intent = `pi_test_${suffix}`;
          paymentIntentBySession.set(session, intent);
          paymentIdByIntent.set(intent, operationId);
          return { session, intent };
        };
        const cancelBFirstProvider = registerProviderPayment(
          cancelBFirst.paymentId,
        );
        const cancelFirstProvider = registerProviderPayment(
          cancelFirst.paymentId,
        );
        providerState = "requires_capture";
        const issueCandidateContext = async (
          candidate: Awaited<ReturnType<typeof seedLockOrder>>,
        ) =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            {
              workspaceId: candidate.input.workspaceId,
              initiatorUserId: candidate.input.initiatorUserId,
            },
            "owner",
            async (_tx, identity) =>
              issuePurchaseServiceContext({
                operationId: candidate.paymentId,
                identity,
              }),
          );
        const cancelBFirstContext = await issueCandidateContext(cancelBFirst);
        let releaseCancelOrder!: () => void;
        let signalCancelOrder!: () => void;
        const cancelOrderGate = new Promise<void>((resolve) => {
          releaseCancelOrder = resolve;
        });
        const cancelOrderReached = new Promise<void>((resolve) => {
          signalCancelOrder = resolve;
        });
        const cancelOrderHolder = barrierDb.begin(async (tx) => {
          const [pid] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid from provisioning_orders
            where id=${cancelBFirst.input.orderId}::uuid for update
          `;
          signalCancelOrder();
          await cancelOrderGate;
          return pid.pid;
        });
          await awaitWork(cancelOrderReached, "cancelOrderReached barrier");
        const cancelBVerifier = applicationDb
          .getDb()
          .transaction((tx) =>
            verifyProvisioningDeliveryOnAppTx(tx, cancelBFirst.input),
          )
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        let cancelBVerifierPid: number | undefined;
        const cancelBVerifierDeadline = Date.now() + 3_000;
        while (Date.now() < cancelBVerifierDeadline) {
          const [activity] = await observerDb<{ pid: number }[]>`
            select pid from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_orders%'
            order by query_start desc limit 1
          `;
          if (activity) {
            cancelBVerifierPid = activity.pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(cancelBVerifierPid).toBeDefined();
        const cancelBRequestOffset = cancelPostCount;
        const cancelWaitingBehindVerifier = actions.cancelPurchasePayment(
          cancelBFirstContext,
          {
            operationId: cancelBFirst.paymentId,
            expectedVersion: 1,
            requestId: randomUUID(),
          },
        );
        let cancellationPaymentWaitObserved = false;
        const cancellationPaymentDeadline = Date.now() + 3_000;
        try {
          while (Date.now() < cancellationPaymentDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(cancelBVerifierPid ?? -1)) {
              cancellationPaymentWaitObserved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(cancellationPaymentWaitObserved).toBe(true);
        } finally {
          releaseCancelOrder();
          await cancelOrderHolder;
        }
        const cancelBProof = await cancelBVerifier;
        expect(cancelBProof).toMatchObject({
          result: {
            verified: true,
            operationId: cancelBFirst.paymentId,
            orderId: cancelBFirst.input.orderId,
          },
        });
        expect(await cancelWaitingBehindVerifier).toMatchObject({
          state: "canceled",
        });
        expect(cancelPostCount - cancelBRequestOffset).toBe(1);

        const cancelFirstContext = await issueCandidateContext(cancelFirst);
        await observerDb.unsafe(`
          create function pause_delivery_payment_cancel() returns trigger
          language plpgsql as $$
          begin
            if new.state='canceled' then perform pg_sleep(2); end if;
            return new;
          end $$
        `);
        await observerDb.unsafe(`
          create trigger pause_delivery_payment_cancel_trigger
          before update of state on billing_purchase_payments
          for each row execute function pause_delivery_payment_cancel()
        `);
        let cancelFirstAttempt:
          | Promise<{ result: unknown } | { error: unknown }>
          | undefined;
        const cancelFirstPostOffset = cancelPostCount;
        try {
          cancelFirstAttempt = actions
            .cancelPurchasePayment(cancelFirstContext, {
              operationId: cancelFirst.paymentId,
              expectedVersion: 1,
              requestId: randomUUID(),
            })
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let cancelPaymentUpdatePid: number | undefined;
          const cancelPaymentUpdateDeadline = Date.now() + 3_000;
          while (Date.now() < cancelPaymentUpdateDeadline) {
            const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity where application_name=${appName}
                and query ilike '%update billing_purchase_payments set state%'
              order by query_start desc limit 1
            `;
            if (activity) {
              cancelPaymentUpdatePid = activity.pid;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(cancelPaymentUpdatePid).toBeDefined();
          const cancelFirstVerifier = applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, cancelFirst.input),
            )
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          let cancelFirstWaitObserved = false;
          const cancelFirstWaitDeadline = Date.now() + 1_500;
          while (Date.now() < cancelFirstWaitDeadline) {
            const [activity] = await observerDb<{ blockers: number[] }[]>`
              select pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
            if (activity?.blockers.includes(cancelPaymentUpdatePid ?? -1)) {
              cancelFirstWaitObserved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(cancelFirstWaitObserved).toBe(true);
          expect("error" in (await cancelFirstVerifier)).toBe(true);
          const canceled = await cancelFirstAttempt;
          if (!canceled || "error" in canceled)
            throw canceled?.error ?? new Error("Payment cancellation failed");
          expect(canceled.result).toMatchObject({ state: "canceled" });
        } finally {
          await observerDb.unsafe(
            "drop trigger pause_delivery_payment_cancel_trigger on billing_purchase_payments",
          );
          await observerDb.unsafe(
            "drop function pause_delivery_payment_cancel()",
          );
          if (cancelFirstAttempt) await cancelFirstAttempt;
        }
        expect(cancelPostCount - cancelFirstPostOffset).toBe(1);
        expect(cancelPostCount).toBe(2);
        expect(cancelBFirstProvider.session).toMatch(/^cs_test_/);
        expect(cancelFirstProvider.intent).toMatch(/^pi_test_/);
      } finally {
        globalThis.fetch = originalFetch;
      }

      const before = await observerDb<
        {
          state: string;
          payment_state: string;
          processing_status: string;
          unit_state: string;
        }[]
      >`
        select payment.state,orders.payment_state,event.processing_status,unit.state as unit_state
        from billing_purchase_payments payment
        join provisioning_orders orders on orders.id=${orderId}::uuid
        join provisioning_events event on event.id=${eventId}::uuid
        join provisioning_units unit on unit.origin_order_id=orders.id
        where payment.operation_id=${paymentId}::uuid
      `;
      await expect(
        applicationDb.getDb().transaction((tx) =>
          verifyProvisioningDeliveryOnAppTx(tx, {
            ...input,
            supplierEvidenceId: randomUUID(),
          }),
        ),
      ).rejects.toThrow();
      const after = await observerDb<
        {
          state: string;
          payment_state: string;
          processing_status: string;
          unit_state: string;
        }[]
      >`
        select payment.state,orders.payment_state,event.processing_status,unit.state as unit_state
        from billing_purchase_payments payment
        join provisioning_orders orders on orders.id=${orderId}::uuid
        join provisioning_events event on event.id=${eventId}::uuid
        join provisioning_units unit on unit.origin_order_id=orders.id
        where payment.operation_id=${paymentId}::uuid
      `;
      expect(after).toEqual(before);
      expect(fixture.offerId).toMatch(/[0-9a-f-]{36}/i);
      await applicationDb.closeDb();
      await dbModule.closeDb();
      vi.resetModules();
      } catch (error) {
        latchHold("native integration assertion or workload failed");
        throw error;
      }
    }, 180_000);
  },
);

void native;

describe("delivery verifier native target guard", () => {
  it("fails closed without complete root-issued authority", () => {
    expect(() => parseNativeAuthority({})).toThrow(/absent/);
  });
});
