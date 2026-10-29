import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import { StripeAdapter } from "@/modules/billing/infrastructure/stripe-adapter";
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
  expected: {
    workspaceId: string;
    orderId: string;
    operationId: string;
    initiatorUserId?: string;
  },
): SupplierLookupJob {
  if (
    job?.kind !== "supplier.lookup" ||
    job.workspaceId !== expected.workspaceId ||
    job.orderId !== expected.orderId ||
    job.operationId !== expected.operationId ||
    (expected.initiatorUserId !== undefined &&
      job.initiatorUserId !== expected.initiatorUserId)
  )
    throw new Error(
      "Claimed job was not the expected owner-scoped supplier lookup",
    );
  return job;
}

async function resolveInstalledDependencyManifest(
  dependency: string,
  parentManifestPath: string,
): Promise<string> {
  // Node treats bare built-in names (for example `punycode`) specially and
  // returns null from resolve.paths(name). Appending the manifest subpath keeps
  // package lookup in the parent's physical node_modules context.
  const searchRoots = createRequire(parentManifestPath).resolve.paths(
    `${dependency}/package.json`,
  );
  for (const root of searchRoots ?? []) {
    const candidate = resolve(root, ...dependency.split("/"), "package.json");
    try {
      const manifestPath = realpathSync(candidate);
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (manifest.name === dependency && manifest.version) return manifestPath;
    } catch {
      /* Check the next physical Node resolution root. */
    }
  }
  throw new Error(
    `Required installed dependency manifest cannot be resolved from ${parentManifestPath}: ${dependency}`,
  );
}

function installRootGrantedSocketGuard(
  socketPrototype: typeof net.Socket.prototype,
): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(
    socketPrototype,
    "connect",
  );
  if (!descriptor?.value) throw new Error("Socket guard unavailable");
  const original = descriptor.value as (...args: unknown[]) => unknown;
  const guarded = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0];
    let host: unknown;
    let port: unknown;
    let callbacks: unknown[];
    let forwardedArgs = args;
    if (typeof first === "number") {
      port = first;
      host = args[1];
      callbacks = args.slice(2);
    } else if (typeof first === "object" && first !== null) {
      const options = first as object;
      const optionNames = Reflect.ownKeys(options);
      const hostDescriptor = Object.getOwnPropertyDescriptor(options, "host");
      const portDescriptor = Object.getOwnPropertyDescriptor(options, "port");
      if (
        Object.getPrototypeOf(options) !== Object.prototype ||
        optionNames.length !== 2 ||
        !optionNames.includes("host") ||
        !optionNames.includes("port") ||
        !hostDescriptor ||
        !Object.hasOwn(hostDescriptor, "value") ||
        !portDescriptor ||
        !Object.hasOwn(portDescriptor, "value") ||
        [
          "path",
          "localAddress",
          "localPort",
          "family",
          "lookup",
          "signal",
        ].some((name) => name in options)
      )
        throw new Error("Blocked socket outside the root-granted endpoint");
      host = hostDescriptor.value;
      port = portDescriptor.value;
      callbacks = args.slice(1);
    } else {
      throw new Error("Blocked socket outside the root-granted endpoint");
    }
    if (
      port !== 55432 ||
      host !== "127.0.0.1" ||
      callbacks.length > 1 ||
      callbacks.some((callback) => typeof callback !== "function")
    )
      throw new Error("Blocked socket outside the root-granted endpoint");
    if (typeof first === "object" && first !== null)
      forwardedArgs = [{ host: "127.0.0.1", port: 55432 }, ...callbacks];
    return original.apply(this, forwardedArgs);
  };
  Object.defineProperty(socketPrototype, "connect", {
    ...descriptor,
    value: guarded,
  });
  return () => Object.defineProperty(socketPrototype, "connect", descriptor);
}

async function resolveLoadedSourceClosure(gitRoot: string): Promise<{
  files: Array<{ path: string; sha256: string }>;
  packages: Array<{ name: string; resolvedFile: string }>;
}> {
  const appRoot = resolve(gitRoot, "apps/web");
  const configPath = resolve(appRoot, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error)
    throw new Error("Unable to read TypeScript resolution config");
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    appRoot,
    undefined,
    configPath,
  );
  if (parsed.errors.length)
    throw new Error("TypeScript resolution config is invalid");
  const entry = resolve(
    gitRoot,
    "apps/web/src/modules/provisioning/infrastructure/delivery-verifier-lock-order.postgres.integration.test.ts",
  );
  const pending = [entry];
  const visited = new Set<string>();
  const sourceRoots = [
    resolve(gitRoot, "apps/web/src"),
    resolve(gitRoot, "packages"),
  ];
  const externalPackages = new Map<
    string,
    { name: string; resolvedFile: string }
  >();
  const addSpecifier = (specifier: string, containingFile: string) => {
    const internalAlias =
      specifier.startsWith("@/") || specifier.startsWith("@repo/");
    if (!specifier.startsWith(".") && !internalAlias) {
      if (specifier.startsWith("node:")) return;
      const segments = specifier.split("/");
      const packageName = specifier.startsWith("@")
        ? segments.slice(0, 2).join("/")
        : segments[0];
      if (!packageName)
        throw new Error(`Unable to classify external import: ${specifier}`);
      let resolvedFile: string;
      try {
        resolvedFile = createRequire(containingFile).resolve(specifier);
      } catch {
        throw new Error(
          `Unable to resolve external import in source closure: ${specifier}`,
        );
      }
      const physicalFile = realpathSync(resolvedFile);
      externalPackages.set(`${packageName}\0${physicalFile}`, {
        name: packageName,
        resolvedFile: physicalFile,
      });
      return;
    }
    const result = ts.resolveModuleName(
      specifier,
      containingFile,
      parsed.options,
      ts.sys,
    ).resolvedModule;
    if (!result)
      throw new Error(
        `Unresolved internal import in pinned source closure: ${specifier}`,
      );
    const filename = resolve(result.resolvedFileName);
    if (
      !sourceRoots.some(
        (root) => filename === root || filename.startsWith(`${root}${sep}`),
      )
    )
      throw new Error(
        `Internal import escaped pinned source roots: ${specifier}`,
      );
    pending.push(filename);
  };
  while (pending.length) {
    const filename = pending.pop();
    if (!filename || visited.has(filename)) continue;
    visited.add(filename);
    const sourceText = await readFile(filename, "utf8");
    const source = ts.createSourceFile(
      filename,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        addSpecifier(node.moduleSpecifier.text, filename);
      if (ts.isCallExpression(node)) {
        const arg = node.arguments[0];
        const isDynamicImport =
          node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire =
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require";
        const isMock =
          ts.isPropertyAccessExpression(node.expression) &&
          ["mock", "doMock"].includes(node.expression.name.text);
        if (isDynamicImport || isRequire || isMock) {
          if (!arg || !ts.isStringLiteral(arg))
            throw new Error(
              `Computed module loading is outside the pinned source closure: ${filename}`,
            );
          addSpecifier(arg.text, filename);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const closure: Array<{ path: string; sha256: string }> = [];
  for (const filename of [...visited].sort()) {
    const path = relative(gitRoot, filename).split(sep).join("/");
    const bytes = await readFile(filename);
    closure.push({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return {
    files: closure,
    packages: [...externalPackages.values()].sort((left, right) =>
      `${left.name}\0${left.resolvedFile}`.localeCompare(
        `${right.name}\0${right.resolvedFile}`,
      ),
    ),
  };
}

function guardLazyResult<T>(
  pending: T,
  label: string,
  checkDeadline: (label: string) => void,
  trackDispatched?: (promise: Promise<unknown>) => void,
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
        const result = Reflect.apply(value, target, args);
        if (
          ["then", "catch", "finally", "cancel"].includes(String(key)) &&
          trackDispatched
        )
          trackDispatched(Promise.resolve(result));
        return guardLazyResult(
          result,
          `${label}.${String(key)}`,
          checkDeadline,
          trackDispatched,
        );
      };
    },
  }) as T;
}

type OwnedTaskSettlement =
  | { status: "fulfilled" }
  | { status: "rejected"; reason: unknown };

function observeOwnedTask(
  pending: PromiseLike<unknown>,
): Promise<OwnedTaskSettlement> {
  // Subscribe synchronously while the work guard is open; Promise.resolve would
  // defer guarded-thenable assimilation until a later microtask.
  return new Promise((resolve) => {
    try {
      pending.then(
        () => resolve({ status: "fulfilled" }),
        (reason: unknown) => resolve({ status: "rejected", reason }),
      );
    } catch (reason) {
      resolve({ status: "rejected", reason });
    }
  });
}

describe("billing delivery native authority guard", () => {
  it("uses PaymentIntent IDs accepted by the real Stripe adapter", async () => {
    const requests: string[] = [];
    const adapter = new StripeAdapter(
      {
        secretKey: "sk_test_fixture_only",
        webhookSecret: "whsec_fixture_only",
        returnBaseUrl: "https://app.example.test",
        priceIds: { starter_monthly: "price_approved_fixture" },
      },
      async (url) => {
        requests.push(url);
        return Response.json({
          id: "pi_testfixture",
          status: "requires_capture",
        });
      },
    );

    await expect(
      adapter.retrievePaymentIntent("pi_testfixture"),
    ).resolves.toMatchObject({
      id: "pi_testfixture",
      status: "requires_capture",
    });
    await expect(
      adapter.retrievePaymentIntent("pi_test_fixture"),
    ).rejects.toThrow("Invalid Stripe payment intent id");
    await adapter.retrieveCheckout("cs_test_fixture");
    expect(requests).toEqual([
      "https://api.stripe.com/v1/payment_intents/pi_testfixture?expand[]=latest_charge&expand[]=latest_charge.refunds",
      "https://api.stripe.com/v1/checkout/sessions/cs_test_fixture",
    ]);
  });

  it("resolves a required npm package that collides with a Node builtin", async () => {
    const tr46ManifestPath = fileURLToPath(
      new URL(
        "../../../../../../node_modules/.pnpm/tr46@7.0.0/node_modules/tr46/package.json",
        import.meta.url,
      ),
    );
    const tr46Manifest = JSON.parse(
      await readFile(tr46ManifestPath, "utf8"),
    ) as {
      name?: string;
      version?: string;
      dependencies?: Record<string, string>;
    };
    expect(tr46Manifest).toMatchObject({ name: "tr46", version: "7.0.0" });
    expect(tr46Manifest.dependencies?.punycode).toBeDefined();
    const parentRequire = createRequire(tr46ManifestPath);
    expect(parentRequire.resolve.paths("punycode")).toBeNull();
    expect(
      parentRequire.resolve.paths("punycode/package.json")?.length,
    ).toBeGreaterThan(0);

    const manifestPath = await resolveInstalledDependencyManifest(
      "punycode",
      tr46ManifestPath,
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      name?: string;
      version?: string;
    };
    expect(manifest.name).toBe("punycode");
    expect(manifest.version).toBe("2.3.1");
    expect(manifestPath).toBe(
      realpathSync(
        new URL(
          "../../../../../../node_modules/.pnpm/punycode@2.3.1/node_modules/punycode/package.json",
          import.meta.url,
        ),
      ),
    );
  });

  it("guards postgres Socket.connect overloads at the granted endpoint", () => {
    const socketPrototype = net.Socket.prototype;
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      socketPrototype,
      "connect",
    );
    if (!originalDescriptor?.value)
      throw new Error("Socket connect descriptor is unavailable");
    const forwarded: unknown[][] = [];
    const sentinel = { connected: true };
    Object.defineProperty(socketPrototype, "connect", {
      ...originalDescriptor,
      value: (...args: unknown[]) => {
        forwarded.push(args);
        return sentinel;
      },
    });
    const socket = new net.Socket();
    let restoreGuard: (() => void) | undefined;
    try {
      restoreGuard = installRootGrantedSocketGuard(socketPrototype);
      const connect = socketPrototype.connect as (
        ...args: unknown[]
      ) => unknown;
      const callback = () => {};
      const suppliedOptions = { host: "127.0.0.1", port: 55432 };
      expect(connect.call(socket, 55432, "127.0.0.1", callback)).toBe(sentinel);
      expect(connect.call(socket, suppliedOptions, callback)).toBe(sentinel);
      expect(forwarded[1]?.[0]).not.toBe(suppliedOptions);
      expect(forwarded[1]?.[0]).toEqual({
        host: "127.0.0.1",
        port: 55432,
      });
      expect(Object.getPrototypeOf(forwarded[1]?.[0])).toBe(Object.prototype);

      const inheritedPath = Object.assign(
        Object.create({ path: "/tmp/postgres.sock" }),
        { host: "127.0.0.1", port: 55432 },
      );
      const hiddenLookup = { host: "127.0.0.1", port: 55432 };
      Object.defineProperty(hiddenLookup, "lookup", {
        value: () => "127.0.0.1",
      });
      let hostGetterReads = 0;
      const changingHost = { port: 55432 };
      Object.defineProperty(changingHost, "host", {
        enumerable: true,
        get() {
          hostGetterReads += 1;
          return "127.0.0.1";
        },
      });
      let portGetterReads = 0;
      const changingPort = { host: "127.0.0.1" };
      Object.defineProperty(changingPort, "port", {
        enumerable: true,
        get() {
          portGetterReads += 1;
          return 55432;
        },
      });

      for (const args of [
        [55432, "api.stripe.com"],
        [55433, "127.0.0.1"],
        [55432, "localhost"],
        [55432],
        [55432, "127.0.0.1", "unexpected-extra-argument"],
        [{ host: "127.0.0.1", port: 55432, path: "/tmp/postgres.sock" }],
        [{ host: "127.0.0.1", port: 55432, lookup: () => "127.0.0.1" }],
        [inheritedPath],
        [hiddenLookup],
        [changingHost],
        [changingPort],
      ])
        expect(() => connect.call(socket, ...args)).toThrow(
          /Blocked socket outside the root-granted endpoint/,
        );
      expect(hostGetterReads).toBe(0);
      expect(portGetterReads).toBe(0);
      expect(forwarded).toEqual([
        [55432, "127.0.0.1", callback],
        [{ host: "127.0.0.1", port: 55432 }, callback],
      ]);
    } finally {
      restoreGuard?.();
      Object.defineProperty(socketPrototype, "connect", originalDescriptor);
      socket.destroy();
    }
  });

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

  it("captures an owned lazy task before the cleanup guard closes", async () => {
    let open = true;
    const guarded = guardLazyResult(
      Promise.resolve("settled"),
      "owned task",
      (label) => {
        if (!open) throw new Error(`expired before ${label}`);
      },
    );
    const observed = observeOwnedTask(guarded);
    open = false;
    await expect(observed).resolves.toEqual({ status: "fulfilled" });
    await expect(
      observeOwnedTask(Promise.reject(new Error("expected task rejection"))),
    ).resolves.toMatchObject({
      status: "rejected",
      reason: { message: "expected task rejection" },
    });
  });

  it("guards postgres Query values, cancel, and Promise conversion without eager dispatch", async () => {
    const client = postgres(
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_delivery_verifier_locks_20261026",
      { max: 1, connect_timeout: 1 },
    );
    const query = client`select 1 as value`;
    expect(typeof query.values).toBe("function");
    expect(typeof query.cancel).toBe("function");
    let open = true;
    let dispatches = 0;
    const guarded = guardLazyResult(query, "postgres Query", (label) => {
      if (!open) throw new Error(`expired before ${label}`);
      if (["then", "catch", "finally"].some((method) => label.endsWith(method)))
        dispatches += 1;
    });
    const valued = guarded.values();
    expect(dispatches).toBe(0);
    open = false;
    expect(() => valued.cancel()).toThrow(
      /expired before postgres Query\.values\.cancel/,
    );
    expect(() => valued.catch(() => undefined)).toThrow(
      /expired before postgres Query\.values\.catch/,
    );
    const converted = await Promise.resolve(guarded).then(
      () => false,
      () => true,
    );
    expect(converted).toBe(true);
    expect(dispatches).toBe(0);
    await client.end({ timeout: 1 });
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
    let adminRaw: ReturnType<typeof postgres> | undefined;
    let appRaw: ReturnType<typeof postgres> | undefined;
    let observerRaw: ReturnType<typeof postgres> | undefined;
    let barrierRaw: ReturnType<typeof postgres> | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let cleanupAdmin: ReturnType<typeof postgres> | undefined;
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
    let workDeadlineMonotonic = 0;
    let rootExpiryMonotonic = 0;
    let cleanupDeadlineMonotonic = 0;
    const ownedTasks: Promise<unknown>[] = [];
    const barrierReleases = new Set<() => void>();
    const ownedSessions = new Map<
      number,
      {
        backendStart: string;
        databaseOid: string;
        databaseName: string;
        databaseOwner: string;
        sessionUser: string;
        currentUser: string;
        serverCidr: string;
        serverPort: number;
        postmasterStart: string;
        applicationName: string;
      }
    >();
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
        !workDeadlineMonotonic ||
        performance.now() >=
          Math.min(workDeadlineMonotonic, rootExpiryMonotonic)
      )
        throw new Error(`Native whole-work deadline expired before ${label}`);
    }

    function checkCleanup(label: string): void {
      if (
        !cleanupDeadlineMonotonic ||
        performance.now() >=
          Math.min(cleanupDeadlineMonotonic, rootExpiryMonotonic)
      )
        throw new Error(`Native cleanup deadline expired before ${label}`);
    }

    function workPollDeadline(durationMs: number): number {
      checkWork("poll deadline creation");
      return Math.min(
        performance.now() + durationMs,
        workDeadlineMonotonic,
        rootExpiryMonotonic,
      );
    }

    async function awaitWork<T>(
      pending: Promise<T>,
      label: string,
    ): Promise<T> {
      checkWork(label);
      const remaining = Math.min(
        5_000,
        Math.min(workDeadlineMonotonic, rootExpiryMonotonic) -
          performance.now(),
      );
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

    async function awaitSignalOrTaskFailure(
      signal: Promise<void>,
      task: Promise<unknown>,
      label: string,
    ): Promise<void> {
      const outcome = await awaitWork(
        Promise.race([
          signal.then(() => ({ ready: true as const })),
          task.then(
            () => ({ settled: true as const }),
            (error: unknown) => ({ error }),
          ),
        ]),
        label,
      );
      if ("error" in outcome) throw outcome.error;
      if ("settled" in outcome)
        throw new Error(`${label} task settled before readiness signal`);
    }

    function latchHold(reason: string): void {
      holdLatched = true;
      testFailed = true;
      for (const release of barrierReleases) release();
      if (!reason) throw new Error("HOLD reason is required");
    }

    function registerOwnedTasks(...promises: PromiseLike<unknown>[]): void {
      const registration =
        new Error().stack?.split("\n")[2]?.trim() ?? "unknown registration";
      for (const promise of promises) {
        ownedTasks.push(
          observeOwnedTask(promise).then((settlement) => ({
            ...settlement,
            registration,
          })),
        );
      }
    }

    function trackDeferredSqlChain(promise: Promise<unknown>): void {
      // Individual deferred SQL chains report failures to their owning business
      // task; retain their completion without reclassifying expected query errors.
      ownedTasks.push(
        promise.then(
          () => undefined,
          () => undefined,
        ),
      );
    }

    function cleanupQueryText(args: unknown[]): string {
      const first = args[0];
      if (typeof first === "string") return first.trim();
      if (Array.isArray(first))
        return first.map(String).join("?").replace(/\s+/g, " ").trim();
      return "";
    }

    function allowCleanupSql(key: PropertyKey, args: unknown[]): void {
      checkCleanup(`cleanup ${String(key)} dispatch`);
      if (key === "end" || key === "begin") return;
      const text = cleanupQueryText(args);
      if (
        /^select pg_backend_pid\(\) as pid, backend_start::text as backend_start,/i.test(
          text,
        ) ||
        /^select a\.pid,a\.backend_start::text as backend_start,a\.application_name,a\.query,/i.test(
          text,
        ) ||
        /^select pg_cancel_backend\(a\.pid\) as cancelled/i.test(text) ||
        /^set local statement_timeout='4s'$/i.test(text) ||
        new RegExp(`^drop schema if exists "${schema}" cascade$`, "i").test(
          text,
        )
      )
        return;
      throw new Error(
        "Cleanup SQL was outside its narrow owned-command allowlist",
      );
    }

    function guardDeferred<T>(
      pending: T,
      label: string,
      mode: "work" | "cleanup",
    ): T {
      return guardLazyResult(
        pending,
        label,
        (dispatchLabel) =>
          mode === "cleanup"
            ? checkCleanup(dispatchLabel)
            : checkWork(dispatchLabel),
        trackDeferredSqlChain,
      );
    }

    // biome-ignore lint/suspicious/noExplicitAny: postgres-js exposes a generic tagged-query callable.
    function guardedSql<T extends (...args: any[]) => any>(
      client: T,
      mode: "work" | "cleanup" = "work",
    ): T {
      return new Proxy(client, {
        apply(target, thisArg, args) {
          if (mode === "cleanup") allowCleanupSql("tagged query", args);
          else checkWork("postgres tagged-query dispatch");
          return guardDeferred(
            Reflect.apply(target, thisArg, args),
            "postgres tagged-query await",
            mode,
          );
        },
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (mode === "cleanup") allowCleanupSql(key, args);
            else checkWork(`postgres ${String(key)} dispatch`);
            if (key === "begin" && typeof args[0] === "function") {
              const callback = args[0] as (tx: T) => unknown;
              args[0] = (tx: T) => callback(guardedSql(tx, mode));
            }
            const result = Reflect.apply(value, target, args);
            return key === "begin" || key === "end"
              ? guardDeferred(result, `postgres ${String(key)}`, mode)
              : guardDeferred(result, `postgres ${String(key)} await`, mode);
          };
        },
      }) as T;
    }

    async function registerOwnedSession(
      client: ReturnType<typeof postgres>,
      expectedApplicationName: string,
    ): Promise<number> {
      checkWork("owned PostgreSQL session registration");
      const [row] = await client<
        {
          pid: number;
          backend_start: string;
          database_name: string;
          database_oid: string;
          database_owner: string;
          session_user: string;
          current_user: string;
          application_name: string;
          server_cidr: string | null;
          server_port: number;
          postmaster_start: string;
        }[]
      >`
        select pg_backend_pid() as pid,a.backend_start::text as backend_start,
          current_database() as database_name,d.oid::text as database_oid,
          pg_get_userbyid(d.datdba) as database_owner,session_user,current_user,
          a.application_name,inet_server_addr()::cidr::text as server_cidr,
          inet_server_port() as server_port,pg_postmaster_start_time()::text as postmaster_start
        from pg_stat_activity a cross join pg_database d
        where a.pid=pg_backend_pid() and d.datname=current_database()
      `;
      if (
        !authority ||
        row?.database_name !== TARGET ||
        row.database_oid !== authority.databaseOid ||
        row.database_owner !== "slowlane_test" ||
        row.session_user !== authority.sessionUser ||
        row.current_user !== authority.currentUser ||
        row.application_name !== expectedApplicationName ||
        row.server_cidr !== authority.serverCidr ||
        row.server_port !== authority.serverPort ||
        row.postmaster_start !== authority.postmasterStart
      )
        throw new Error(
          "Owned PostgreSQL session identity did not match root authority",
        );
      const pid = Number(row.pid);
      const previous = ownedSessions.get(pid);
      if (
        previous &&
        (previous.backendStart !== row.backend_start ||
          previous.applicationName !== row.application_name)
      )
        throw new Error(
          "PostgreSQL PID was reused with a different session identity",
        );
      ownedSessions.set(pid, {
        backendStart: row.backend_start,
        databaseOid: row.database_oid,
        databaseName: row.database_name,
        databaseOwner: row.database_owner,
        sessionUser: row.session_user,
        currentUser: row.current_user,
        serverCidr: row.server_cidr ?? "",
        serverPort: row.server_port,
        postmasterStart: row.postmaster_start,
        applicationName: row.application_name,
      });
      return pid;
    }

    async function assertRegisteredSession(pid: number): Promise<void> {
      const expected = ownedSessions.get(Number(pid));
      if (!expected || !authority || !observer)
        throw new Error("Observed PostgreSQL backend was not pre-registered");
      const [actual] = await observer<
        {
          pid: number;
          backend_start: string;
          application_name: string;
          database_name: string;
          database_oid: string;
          database_owner: string;
          session_user: string;
          current_user: string;
          server_cidr: string | null;
          server_port: number;
          postmaster_start: string;
        }[]
      >`
        select a.pid,a.backend_start::text as backend_start,a.application_name,
          d.datname as database_name,d.oid::text as database_oid,
          pg_get_userbyid(d.datdba) as database_owner,a.usename as session_user,
          current_user,inet_server_addr()::cidr::text as server_cidr,
          inet_server_port() as server_port,
          pg_postmaster_start_time()::text as postmaster_start
        from pg_stat_activity a join pg_database d on d.oid=a.datid
        where a.pid=${pid}
      `;
      if (
        Number(actual?.pid) !== Number(pid) ||
        actual.backend_start !== expected.backendStart ||
        actual.application_name !== expected.applicationName ||
        actual.database_name !== expected.databaseName ||
        actual.database_oid !== expected.databaseOid ||
        actual.database_name !== TARGET ||
        actual.database_owner !== expected.databaseOwner ||
        actual.database_owner !== "slowlane_test" ||
        actual.session_user !== expected.sessionUser ||
        actual.session_user !== authority.sessionUser ||
        actual.current_user !== expected.currentUser ||
        actual.current_user !== authority.currentUser ||
        actual.server_cidr !== expected.serverCidr ||
        actual.server_cidr !== authority.serverCidr ||
        actual.server_port !== expected.serverPort ||
        actual.server_port !== authority.serverPort ||
        actual.postmaster_start !== expected.postmasterStart ||
        actual.postmaster_start !== authority.postmasterStart
      )
        throw new Error(
          "Observed PostgreSQL backend identity changed after registration",
        );
    }

    async function prewarmOwnedSessions(
      client: ReturnType<typeof postgres>,
      expectedApplicationName: string,
      count: number,
    ): Promise<void> {
      await awaitWork(
        Promise.all(
          Array.from({ length: count }, () =>
            registerOwnedSession(client, expectedApplicationName),
          ),
        ),
        `pre-register ${count} ${expectedApplicationName} sessions`,
      );
    }

    async function verifyAdminTargetStillOwned(): Promise<void> {
      checkCleanup("admin target ownership recheck");
      if (!cleanupAdmin || !authority || !adminIdentity)
        throw new Error("Owned admin identity is unavailable");
      const [row] = await cleanupAdmin`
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
      if (!cleanupAdmin || !adminIdentity || !authority || !ownedSessions.size)
        throw new Error(
          "Cannot cancel without the recorded native admin identity",
        );
      await verifyAdminTargetStillOwned();
      const ownedPids = [...ownedSessions.keys()];
      if (!ownedPids.length)
        throw new Error(
          "No pre-registered owned sessions are available for cancellation",
        );
      const blockedSessions = await cleanupAdmin<
        {
          pid: number;
          backend_start: string;
          application_name: string;
          database_oid: string;
          database_name: string;
          session_user: string;
          query: string;
          blockers: number[];
          blocker_starts: string[];
          blocker_names: string[];
          blocker_oids: string[];
          blocker_namespaces: string[];
          blocker_users: string[];
        }[]
      >`
        select a.pid,a.backend_start::text as backend_start,a.application_name,a.query,
          d.oid::text as database_oid,d.datname as database_name,a.usename as session_user,
          pg_blocking_pids(a.pid) as blockers,
          (select array_agg(b.backend_start::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_starts,
          (select array_agg(b.application_name order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_names,
          (select array_agg(b.datid::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_oids,
          (select array_agg(db.datname order by b.pid) from pg_stat_activity b join pg_database db on db.oid=b.datid where b.pid=any(pg_blocking_pids(a.pid))) as blocker_namespaces,
          (select array_agg(b.usename order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid))) as blocker_users
        from pg_stat_activity a join pg_database d on d.oid=a.datid
        where a.pid=any(${ownedPids}::int[]) and d.datname=${TARGET}
          and a.state='active' and a.wait_event_type='Lock'
          and a.query ~* '(provisioning_orders|provisioning_operations|provisioning_units|billing_purchase_payments)'
      `;
      for (const row of blockedSessions) {
        checkCleanup("exact owned query cancellation dispatch");
        const ownedWorker = ownedSessions.get(Number(row.pid));
        const exactBlockers = row.blockers
          .map((pid) => ({
            pid: Number(pid),
            identity: ownedSessions.get(Number(pid)),
          }))
          .sort((left, right) => left.pid - right.pid);
        if (
          !ownedWorker ||
          ownedWorker.backendStart !== row.backend_start ||
          ownedWorker.applicationName !== row.application_name ||
          ownedWorker.databaseOid !== row.database_oid ||
          ownedWorker.databaseName !== row.database_name ||
          ownedWorker.sessionUser !== row.session_user ||
          ownedWorker.currentUser !== authority.currentUser ||
          ownedWorker.databaseOwner !== "slowlane_test" ||
          ownedWorker.serverCidr !== authority.serverCidr ||
          ownedWorker.serverPort !== authority.serverPort ||
          ownedWorker.postmasterStart !== authority.postmasterStart ||
          !exactBlockers.length ||
          exactBlockers.some((blocker) => !blocker.identity) ||
          row.blockers.length !== row.blocker_starts.length ||
          row.blockers.length !== row.blocker_names.length ||
          row.blockers.length !== row.blocker_oids.length ||
          row.blockers.length !== row.blocker_namespaces.length ||
          row.blockers.length !== row.blocker_users.length ||
          exactBlockers.some(
            (blocker, index) =>
              blocker.identity?.backendStart !== row.blocker_starts[index] ||
              blocker.identity.applicationName !== row.blocker_names[index] ||
              blocker.identity.databaseOid !== row.blocker_oids[index] ||
              blocker.identity.databaseName !== row.blocker_namespaces[index] ||
              blocker.identity.sessionUser !== row.blocker_users[index],
          )
        )
          throw new Error(
            "Refusing cancellation without exact registered worker and blocker identities",
          );
        const orderedBlockerPids = exactBlockers.map(({ pid }) => pid);
        const orderedBlockerStarts = exactBlockers.map(({ identity }) => {
          if (!identity)
            throw new Error("Registered blocker identity disappeared");
          return identity.backendStart;
        });
        const orderedBlockerNames = exactBlockers.map(({ identity }) => {
          if (!identity)
            throw new Error("Registered blocker identity disappeared");
          return identity.applicationName;
        });
        const orderedBlockerOids = exactBlockers.map(({ identity }) => {
          if (!identity)
            throw new Error("Registered blocker identity disappeared");
          return identity.databaseOid;
        });
        const orderedBlockerUsers = exactBlockers.map(({ identity }) => {
          if (!identity)
            throw new Error("Registered blocker identity disappeared");
          return identity.sessionUser;
        });
        const [result] = await cleanupAdmin<{ cancelled: boolean }[]>`
          select pg_cancel_backend(a.pid) as cancelled
          from pg_stat_activity a join pg_database d on d.oid=a.datid
          where a.pid=${row.pid} and a.backend_start::text=${row.backend_start}
            and a.application_name=${row.application_name} and a.query=${row.query}
            and d.datname=${TARGET} and d.oid::text=${authority.databaseOid}
            and a.usename=${authority.sessionUser} and a.datid::text=${ownedWorker.databaseOid}
            and inet_server_addr()::cidr::text=${authority.serverCidr}
            and inet_server_port()=${authority.serverPort}
            and pg_postmaster_start_time()::text=${authority.postmasterStart}
            and a.state='active' and a.wait_event_type='Lock'
            and (select array_agg(b.pid order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${orderedBlockerPids}::int[]
            and (select array_agg(b.backend_start::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${orderedBlockerStarts}::text[]
            and (select array_agg(b.application_name order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${orderedBlockerNames}::text[]
            and (select array_agg(b.datid::text order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${orderedBlockerOids}::text[]
            and (select array_agg(b.usename order by b.pid) from pg_stat_activity b where b.pid=any(pg_blocking_pids(a.pid)))=${orderedBlockerUsers}::text[]
            and cardinality(pg_blocking_pids(a.pid))>0
        `;
        if (!result?.cancelled)
          throw new Error(
            "Exact owned query could not be cancelled after ownership recheck",
          );
      }
    }

    function guardSockets(): () => void {
      return installRootGrantedSocketGuard(net.Socket.prototype);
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
        const monotonicNow = performance.now();
        rootExpiryMonotonic =
          monotonicNow + Math.max(0, authority.expiresAt - Date.now());
        workDeadlineMonotonic = Math.min(
          monotonicNow + 180_000,
          rootExpiryMonotonic,
        );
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
        const loadedClosure = await resolveLoadedSourceClosure(gitRoot);
        const installedPackages = new Map<
          string,
          { name: string; version: string; manifestPath: string }
        >();
        const packageQueue = [...loadedClosure.packages];
        for (const name of [
          "postgres",
          "drizzle-orm",
          "vitest",
          "typescript",
        ]) {
          packageQueue.push({
            name,
            resolvedFile: createRequire(import.meta.url).resolve(name),
          });
        }
        const locatePackage = async (
          packageName: string,
          resolvedFile: string,
        ) => {
          const resolved = realpathSync(resolvedFile);
          if (basename(resolved) === "package.json") {
            const manifest = JSON.parse(await readFile(resolved, "utf8")) as {
              name?: string;
              version?: string;
            };
            if (manifest.name === packageName && manifest.version)
              return { manifestPath: resolved, manifest };
          }
          let directory = dirname(resolved);
          while (directory !== dirname(directory)) {
            try {
              const manifestPath = resolve(directory, "package.json");
              const manifest = JSON.parse(
                await readFile(manifestPath, "utf8"),
              ) as {
                name?: string;
                version?: string;
              };
              if (manifest.name === packageName && manifest.version)
                return { manifestPath, manifest };
            } catch {
              /* Walk to the owning package root. */
            }
            directory = dirname(directory);
          }
          throw new Error(
            `Unable to resolve installed package manifest: ${packageName}`,
          );
        };
        while (packageQueue.length) {
          const item = packageQueue.shift();
          if (!item) continue;
          const { name: packageName, resolvedFile } = item;
          const { manifestPath, manifest } = await locatePackage(
            packageName,
            resolvedFile,
          );
          if (installedPackages.has(manifestPath)) continue;
          if (!manifest.version)
            throw new Error(`Installed package has no version: ${packageName}`);
          installedPackages.set(manifestPath, {
            name: packageName,
            version: manifest.version,
            manifestPath,
          });
          const packageManifest = JSON.parse(
            await readFile(manifestPath, "utf8"),
          ) as {
            dependencies?: Record<string, string>;
            optionalDependencies?: Record<string, string>;
            peerDependencies?: Record<string, string>;
            peerDependenciesMeta?: Record<string, { optional?: boolean }>;
          };
          const queueDependency = async (
            dependency: string,
            required: boolean,
          ) => {
            try {
              packageQueue.push({
                name: dependency,
                resolvedFile: await resolveInstalledDependencyManifest(
                  dependency,
                  manifestPath,
                ),
              });
            } catch {
              if (required)
                throw new Error(
                  `Required transitive package cannot be resolved: ${packageName} -> ${dependency}`,
                );
            }
          };
          for (const dependency of Object.keys(
            packageManifest.dependencies ?? {},
          ))
            await queueDependency(dependency, true);
          for (const dependency of Object.keys(
            packageManifest.optionalDependencies ?? {},
          ))
            await queueDependency(dependency, false);
          for (const dependency of Object.keys(
            packageManifest.peerDependencies ?? {},
          )) {
            try {
              packageQueue.push({
                name: dependency,
                resolvedFile: await resolveInstalledDependencyManifest(
                  dependency,
                  manifestPath,
                ),
              });
            } catch {
              if (!packageManifest.peerDependenciesMeta?.[dependency]?.optional)
                throw new Error(
                  `Required installed peer dependency is missing: ${dependency}`,
                );
            }
          }
        }
        const versionPins = [
          ["postgres", "3.4.9"],
          ["drizzle-orm", "0.44.7"],
          ["vitest", "4.1.12"],
          ["typescript", "5.9.3"],
        ] as const;
        for (const [packageName, expected] of versionPins) {
          const resolvedPackage = await locatePackage(
            packageName,
            createRequire(import.meta.url).resolve(packageName),
          );
          if (
            installedPackages.get(resolvedPackage.manifestPath)?.version !==
            expected
          )
            throw new Error(
              `Installed package version pin mismatch: ${packageName}`,
            );
        }
        const pnpmVersion = execFileSync(
          "/workspace/slowlane-toolchain/node_modules/.bin/pnpm",
          ["--version"],
          { encoding: "utf8", timeout: 2_000 },
        ).trim();
        if (pnpmVersion !== "12.14.0")
          throw new Error("Installed pnpm executable version pin mismatch");
        const closureParts = loadedClosure.files.map(
          ({ path, sha256 }) => `${path}\0${sha256}\n`,
        );
        for (const item of [...installedPackages.values()].sort((left, right) =>
          `${left.name}\0${left.manifestPath}`.localeCompare(
            `${right.name}\0${right.manifestPath}`,
          ),
        ))
          closureParts.push(
            `package:${item.name}\0${relative(gitRoot, item.manifestPath).split(sep).join("/")}\0${item.version}\n`,
          );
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
        adminRaw = postgres(url.toString(), baseOptions);
        admin = guardedSql(adminRaw);
        cleanupAdmin = guardedSql(adminRaw, "cleanup");
        await registerOwnedSession(admin, appName);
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
        appRaw = postgres(url.toString(), {
          ...baseOptions,
          max: 8,
          connection: { ...baseOptions.connection, search_path: schema },
        });
        app = guardedSql(appRaw);
        observerRaw = postgres(url.toString(), {
          ...baseOptions,
          max: 2,
          connection: {
            ...baseOptions.connection,
            search_path: schema,
            application_name: `${appName}-observer`,
          },
        });
        observer = guardedSql(observerRaw);
        barrierRaw = postgres(url.toString(), {
          ...baseOptions,
          max: 8,
          connection: {
            ...baseOptions.connection,
            search_path: schema,
            application_name: `${appName}-barrier`,
          },
        });
        barrier = guardedSql(barrierRaw);
        await Promise.all([
          prewarmOwnedSessions(app, appName, 8),
          prewarmOwnedSessions(observer, `${appName}-observer`, 2),
          prewarmOwnedSessions(barrier, `${appName}-barrier`, 8),
        ]);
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
      const cleanupStart = performance.now();
      const expiryRemaining = Math.max(
        0,
        (authority?.expiresAt ?? Date.now()) - Date.now(),
      );
      cleanupDeadlineMonotonic =
        cleanupStart + Math.min(20_000, expiryRemaining);
      const preserveSchema = testFailed || holdLatched;
      holdLatched = true;
      for (const release of barrierReleases) release();
      const attempt = async (label: string, action: () => Promise<unknown>) => {
        try {
          checkCleanup(label);
          await action();
        } catch (error) {
          failures.push(error);
        }
      };
      const attemptBounded = async (
        label: string,
        action: () => Promise<unknown>,
        maximumMs: number,
      ) => {
        try {
          checkCleanup(label);
          const remaining =
            Math.min(cleanupDeadlineMonotonic, rootExpiryMonotonic) -
            performance.now();
          const budget = Math.min(maximumMs, Math.max(0, remaining - 5_000));
          if (budget <= 0)
            throw new Error(`No reserved cleanup budget remains for ${label}`);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              action().then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              ),
              new Promise<{ timeout: true }>((resolve) => {
                timer = setTimeout(() => resolve({ timeout: true }), budget);
              }),
            ]);
            if ("timeout" in result)
              throw new Error(`${label} exceeded its bounded cleanup window`);
            if ("error" in result) throw result.error;
          } finally {
            if (timer) clearTimeout(timer);
          }
        } catch (error) {
          failures.push(error);
        }
      };
      const drainOwnedTasks = async (deadline: number) => {
        const remaining =
          Math.min(deadline, cleanupDeadlineMonotonic, rootExpiryMonotonic) -
          performance.now();
        if (remaining <= 0)
          throw new Error(
            "No reserved cleanup budget remains to drain owned work",
          );
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            Promise.all(ownedTasks).then((settled) => ({ settled })),
            new Promise<{ timeout: true }>((resolve) => {
              timer = setTimeout(() => resolve({ timeout: true }), remaining);
            }),
          ]);
          if ("timeout" in result)
            throw new Error(
              "Owned PostgreSQL tasks did not settle within reserved cleanup budget",
            );
          const rejected = result.settled.filter(
            (
              item,
            ): item is {
              status: "rejected";
              reason: unknown;
              registration: string;
            } =>
              item !== null &&
              typeof item === "object" &&
              "status" in item &&
              item.status === "rejected" &&
              "registration" in item,
          );
          if (rejected.length)
            throw new AggregateError(
              rejected.map((item) => item.reason),
              `Owned native tasks rejected: ${rejected
                .map((item) => {
                  const reason = item.reason;
                  const summary =
                    reason instanceof Error
                      ? `${reason.name}: ${reason.message}`
                      : typeof reason;
                  return `${item.registration} (${summary})`;
                })
                .join("; ")}`,
            );
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      const closeWorkClients = async () => {
        const clients = [appRaw, observerRaw, barrierRaw].filter(
          (client): client is ReturnType<typeof postgres> => Boolean(client),
        );
        await Promise.all(
          clients.map((client) =>
            attempt("bounded original client close", () =>
              client.end({ timeout: 2 }),
            ),
          ),
        );
      };
      try {
        // Reserve cancellation and bounded original-client closes before waiting
        // for any transaction or query that may be stuck behind a held lock.
        if (cleanupAdmin && adminIdentity && authority && ownedSessions.size)
          await attemptBounded(
            "exact owned cancellation",
            cancelOnlyOwnedBlockedQueries,
            3_000,
          );
        await closeWorkClients();
        let drained = false;
        try {
          if (ownedTasks.length)
            await drainOwnedTasks(cleanupDeadlineMonotonic - 500);
          drained = true;
        } catch (error) {
          failures.push(error);
        }
        const cleanupAdminClient = cleanupAdmin;
        if (
          adminRaw &&
          cleanupAdminClient &&
          schemaCreated &&
          !preserveSchema &&
          failures.length === 0 &&
          drained
        ) {
          await attempt("owned schema drop", async () => {
            await verifyAdminTargetStillOwned();
            await cleanupAdminClient.begin(async (tx) => {
              checkCleanup("owned schema drop transaction");
              await tx`set local statement_timeout='4s'`;
              checkCleanup("owned schema drop dispatch");
              await tx.unsafe(`drop schema if exists "${schema}" cascade`);
            });
          });
        }
        if (adminRaw)
          await attempt("bounded original admin close", () =>
            adminRaw!.end({ timeout: 2 }),
          );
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
        const intentId = `pi_test${providerSuffix}`;
        const paymentIntentBySession = new Map([[sessionId, intentId]]);
        const paymentIdByIntent = new Map([[intentId, paymentId]]);
        const supplierEvidenceByPayment = new Map([[paymentId, eventId]]);
        const evidenceVersionByPayment = new Map([[paymentId, 4]]);
        let providerState: "requires_capture" | "succeeded" =
          "requires_capture";
        const providerCallTrace: string[] = [];
        const providerStubFailures: string[] = [];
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
        barrierReleases.add(releaseWitnessRows);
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
        registerOwnedTasks(witnessRowsHolder);
        await awaitSignalOrTaskFailure(
          witnessRowsReached,
          witnessRowsHolder,
          "witnessRowsReached barrier",
        );
        let releaseWitnessUnit!: () => void;
        let signalWitnessUnit!: () => void;
        const witnessUnitGate = new Promise<void>((resolve) => {
          releaseWitnessUnit = resolve;
        });
        barrierReleases.add(releaseWitnessUnit);
        const witnessUnitReached = new Promise<void>((resolve) => {
          signalWitnessUnit = resolve;
        });
        let witnessUnitHolderPid = 0;
        const witnessUnitHolder = barrierDb.begin(async (tx) => {
          const [unit] = await tx<{ id: string; pid: number }[]>`
          select id,pg_backend_pid() as pid from provisioning_units where id=${fallbackUnit.id}::uuid
          for update
        `;
          witnessUnitHolderPid = Number(unit?.pid);
          if (!unit)
            throw new Error("Witness Unit holder missed its exact Unit");
          signalWitnessUnit();
          await witnessUnitGate;
        });
        registerOwnedTasks(witnessUnitHolder);
        await awaitSignalOrTaskFailure(
          witnessUnitReached,
          witnessUnitHolder,
          "witnessUnitReached barrier",
        );
        const witnessLockVerifier = applicationDb
          .getDb()
          .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
          .then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
        registerOwnedTasks(witnessLockVerifier);
        let verifierAtUnitWithWitnessesHeld = false;
        const witnessUnitWaitDeadline = workPollDeadline(3_000);
        try {
          while (performance.now() < witnessUnitWaitDeadline) {
            const [activity] = await observerDb<
              { pid: number; query: string; blockers: number[] }[]
            >`
            select pid,query,pg_blocking_pids(pid) as blockers
            from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
            if (activity?.query.includes("provisioning_units")) {
              await assertRegisteredSession(activity.pid);
              expect(activity.blockers).toContain(witnessUnitHolderPid);
              await assertRegisteredSession(witnessUnitHolderPid);
              verifierAtUnitWithWitnessesHeld = true;
              expect(activity.blockers.length).toBeGreaterThan(0);
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(verifierAtUnitWithWitnessesHeld).toBe(true);
        } finally {
          releaseWitnessUnit();
          barrierReleases.delete(releaseWitnessUnit);
          await awaitWork(witnessUnitHolder, "witness Unit holder settlement");
        }
        try {
          expect(
            await awaitWork(witnessLockVerifier, "witness verifier completion"),
          ).toMatchObject({
            result: { verified: true, supplierEvidenceId: eventId },
          });
        } finally {
          releaseWitnessRows();
          barrierReleases.delete(releaseWitnessRows);
          await awaitWork(witnessRowsHolder, "witness rows holder settlement");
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
          barrierReleases.add(release);
          const holder = barrierDb.begin(async (tx) => {
            const [locked] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid from billing_purchase_payments
            where operation_id=${paymentId}::uuid for update
          `;
            holderPid = locked.pid;
            signalReady();
            await gate;
          });
          registerOwnedTasks(holder);
          let pending: Promise<{ value: T } | { error: unknown }> | undefined;
          let observed:
            | { pid: number; query: string; blockers: number[] }
            | undefined;
          let deadline = 0;
          try {
            deadline = workPollDeadline(2_500);
            await awaitSignalOrTaskFailure(
              ready,
              holder,
              "payment row lock readiness",
            );
            pending = work().then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
            registerOwnedTasks(pending);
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
                await assertRegisteredSession(activity.pid);
                observed = activity;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(observed).toBeDefined();
            expect(observed?.blockers).toContain(holderPid);
            await assertRegisteredSession(holderPid);
            expect(observed?.query).not.toMatch(
              /provisioning_orders|provisioning_operations|provisioning_units/i,
            );
          } finally {
            release();
            barrierReleases.delete(release);
            await awaitWork(holder, "payment holder settlement");
          }
          if (!pending)
            throw new Error(
              "Payment work was not started after row lock readiness",
            );
          const result = await awaitWork(
            pending,
            "payment operation completion",
          );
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
        barrierReleases.add(releaseForeignPayment);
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
        registerOwnedTasks(foreignPaymentHolder);
        await awaitSignalOrTaskFailure(
          foreignPaymentReached,
          foreignPaymentHolder,
          "foreignPaymentReached barrier",
        );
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
        registerOwnedTasks(foreignPaymentLookup);
        let foreignTupleBlocked = false;
        const foreignTupleDeadline = workPollDeadline(1_000);
        try {
          while (performance.now() < foreignTupleDeadline) {
            const [activity] = await observerDb<{ pid: number }[]>`
            select waiting.pid from pg_stat_activity waiting
            where waiting.application_name=${appName}
              and waiting.wait_event_type='Lock'
              and query ilike '%billing_purchase_payments%'
              and ${foreignPaymentPid}=any(pg_blocking_pids(waiting.pid))
          `;
            if (activity) {
              await assertRegisteredSession(activity.pid);
              foreignTupleBlocked = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(
            await awaitWork(
              foreignPaymentLookup,
              "foreign Payment lookup completion",
            ),
          ).toEqual({ rejected: true });
          expect(foreignTupleBlocked).toBe(false);
        } finally {
          releaseForeignPayment();
          barrierReleases.delete(releaseForeignPayment);
          await awaitWork(
            foreignPaymentHolder,
            "foreign Payment holder settlement",
          );
          await awaitWork(
            foreignPaymentLookup,
            "foreign Payment lookup settlement",
          );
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
        barrierReleases.add(releaseUnit);
        let unitHolderPid = 0;
        const unitHolder = barrierDb.begin(async (tx) => {
          const [unit] = await tx<{ id: string; pid: number }[]>`
          select id,pg_backend_pid() as pid from provisioning_units
          where origin_order_id=${orderId}::uuid for update
        `;
          unitHolderPid = Number(unit?.pid);
          if (!unit)
            throw new Error("Expiry Unit holder missed its exact Unit");
          signalUnitReady();
          await unitGate;
        });
        registerOwnedTasks(unitHolder);
        await awaitSignalOrTaskFailure(
          unitReady,
          unitHolder,
          "unitReady barrier",
        );
        const expiresDuringWait = applicationDb
          .getDb()
          .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
          .then(
            () => ({ accepted: true as const }),
            (error: unknown) => ({ accepted: false as const, error }),
          );
        registerOwnedTasks(expiresDuringWait);
        let unitWaitObserved = false;
        const unitDeadline = workPollDeadline(2_500);
        try {
          while (performance.now() < unitDeadline) {
            const [activity] = await observerDb<
              { pid: number; query: string; blockers: number[] }[]
            >`
            select pid,query,pg_blocking_pids(pid) as blockers
            from pg_stat_activity
            where application_name=${appName} and wait_event_type='Lock'
              and pid<>pg_backend_pid()
            order by query_start desc limit 1
          `;
            if (activity?.query.includes("provisioning_units")) {
              await assertRegisteredSession(activity.pid);
              expect(activity.blockers).toContain(unitHolderPid);
              await assertRegisteredSession(unitHolderPid);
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
          barrierReleases.delete(releaseUnit);
          await awaitWork(unitHolder, "unit holder settlement");
          await awaitWork(expiresDuringWait, "expiry verifier settlement");
        }
        expect(
          (
            await awaitWork(
              expiresDuringWait,
              "post-Unit expiry verifier completion",
            )
          ).accepted,
        ).toBe(false);
        await observerDb`
        update billing_purchase_payments
        set authorization_expires_at=${expires}
        where operation_id=${paymentId}::uuid
      `;

        const wholeFixture = async () => {
          const [snapshot] = await observerDb<{ state: unknown }[]>`
          select jsonb_build_object(
            'payment', (select to_jsonb(row) from billing_purchase_payments row where operation_id=${paymentId}::uuid),
            'effects', (select jsonb_agg(to_jsonb(row) order by id) from billing_purchase_effects row where operation_id=${paymentId}::uuid),
            'billing_outbox', (select jsonb_agg(to_jsonb(row) order by id) from billing_provider_outbox row where effect_key like ${`purchase:${paymentId}:%`}),
            'order', (select to_jsonb(row) from provisioning_orders row where id=${orderId}::uuid),
            'operations', (select jsonb_agg(to_jsonb(row) order by operation_id) from provisioning_operations row where order_id=${orderId}::uuid),
            'outbox', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_outbox row where workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid),
            'events', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_events row where operation_id=${supplierOperationId}::uuid),
            'units', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_units row where origin_order_id=${orderId}::uuid),
            'reservations', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_reservations row where order_id=${orderId}::uuid),
            'audit', (select jsonb_agg(to_jsonb(row) order by id) from identity_audit_events row where workspace_id=${workspaceId}::uuid)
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
            ${ambiguousSupplierId}::uuid,2,'supplier','ambiguous-supplier','confirmed')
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

        const seedLockOrder = async (reverse: boolean) => {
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
              eventId: `${lockSupplierId}:1`,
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
          });
          return {
            paymentId: lockPaymentId,
            supplierId: lockSupplierId,
            unitId: lockUnitId,
            sourceEvidenceRef: lockEvidenceRef,
            externalReference: `supplier-order-${lockOrderId}`,
            input: {
              operationId: lockPaymentId,
              workspaceId: lockWorkspaceId,
              orderId: lockOrderId,
              initiatorUserId: lockCreatorId,
              supplierEvidenceId: lockEventId,
            },
          };
        };
        type RaceCandidate = Omit<
          Awaited<ReturnType<typeof seedLockOrder>>,
          "input"
        > & {
          input: DeliveryVerifierInput;
          originalInput?: DeliveryVerifierInput;
          digestHistory?: {
            id: string;
            eventKey: string;
            payloadDigest: string;
            payload: unknown;
            authenticationMetadata: unknown;
            receivedAt: string;
            setupRoute: string;
          };
        };
        const assertAscendingOperationLocks = async (
          candidate: RaceCandidate,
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
          barrierReleases.add(releaseLow);
          const highGate = new Promise<void>((resolve) => {
            releaseHigh = resolve;
          });
          barrierReleases.add(releaseHigh);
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
          registerOwnedTasks(lowHolder, highHolder);
          let pending:
            | Promise<
                | {
                    value: Awaited<
                      ReturnType<typeof verifyProvisioningDeliveryOnAppTx>
                    >;
                  }
                | { error: unknown }
              >
            | undefined;
          try {
            await Promise.all([
              awaitSignalOrTaskFailure(
                lowReady,
                lowHolder,
                "low Operation lock readiness",
              ),
              awaitSignalOrTaskFailure(
                highReady,
                highHolder,
                "high Operation lock readiness",
              ),
            ]);
            pending = applicationDb
              .getDb()
              .transaction((tx) =>
                verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
              )
              .then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              );
            registerOwnedTasks(pending);
            const blockedBy = async (pid: number): Promise<boolean> => {
              const deadline = workPollDeadline(2_500);
              while (performance.now() < deadline) {
                const [activity] = await observerDb<
                  { pid: number; blockers: number[]; query: string }[]
                >`
              select pid,pg_blocking_pids(pid) as blockers,query
              from pg_stat_activity
              where application_name=${appName} and wait_event_type='Lock'
                and pid<>pg_backend_pid()
              order by query_start desc limit 1
            `;
                if (activity) await assertRegisteredSession(activity.pid);
                if (activity?.blockers.includes(pid)) {
                  await assertRegisteredSession(pid);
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
              await awaitWork(lowHolder, "low Operation holder settlement");
              expect(await blockedBy(highPid)).toBe(true);
              releaseHigh();
              await awaitWork(highHolder, "high Operation holder settlement");
            } finally {
              releaseLow();
              releaseHigh();
              barrierReleases.delete(releaseLow);
              barrierReleases.delete(releaseHigh);
              await awaitWork(
                Promise.allSettled([lowHolder, highHolder]),
                "ordered Operation holders settlement",
              );
            }
          } finally {
            releaseLow();
            releaseHigh();
            barrierReleases.delete(releaseLow);
            barrierReleases.delete(releaseHigh);
            await awaitWork(
              Promise.allSettled([lowHolder, highHolder]),
              "ordered Operation holder cleanup",
            );
          }
          if (!pending)
            throw new Error(
              "Verifier did not start after Operation holders locked",
            );
          const result = await awaitWork(
            pending,
            "ordered verifier completion",
          );
          if ("error" in result) throw result.error;
          expect(result.value.verified).toBe(true);
        };
        const supplierFirst = await seedLockOrder(false);
        await assertAscendingOperationLocks(supplierFirst);
        const checkoutFirst = await seedLockOrder(true);
        await assertAscendingOperationLocks(checkoutFirst);

        const { createDrizzleProvisioningRunnerStore } = await import(
          "./drizzle-provisioning-repository"
        );
        const { serviceCapabilityForCli, withServiceWorkspaceMutation } =
          await import("@/lib/jobs/service");
        let pauseWriterCommit = false;
        let signalWriterTransactionStarted: (() => void) | undefined;
        let signalWriterStaged: (() => void) | undefined;
        let writerCommitGate: Promise<void> | undefined;
        let stagedWriterPid = 0;
        let stagedWriterBackendStart = "";
        let inspectWriterBeforeCommit:
          | ((tx: AppTx) => Promise<void>)
          | undefined;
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
                signalWriterTransactionStarted?.();
                const result = await run(tx as never);
                if (pauseWriterCommit) {
                  await inspectWriterBeforeCommit?.(tx);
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
        const queueActualSupplierLookup = async (
          candidate: RaceCandidate,
          suffix: string,
        ) => {
          const outboxId = randomUUID();
          const [operationBeforeQueue] = await observerDb<
            {
              dispatch_status: string;
              workspace_id: string;
              order_id: string;
              kind: string;
              provider_namespace: string;
            }[]
          >`
            select dispatch_status,workspace_id,order_id,kind,provider_namespace
            from provisioning_operations where operation_id=${candidate.supplierId}::uuid
        `;
          expect(operationBeforeQueue).toEqual({
            dispatch_status: "confirmed",
            workspace_id: candidate.input.workspaceId,
            order_id: candidate.input.orderId,
            kind: "submit",
            provider_namespace: "supplier",
          });
          await observerDb`
          insert into provisioning_outbox
            (id,event_id,workspace_id,order_id,topic,idempotency_key,payload,status)
          values(${outboxId}::uuid,${randomUUID()}::uuid,
            ${candidate.input.workspaceId}::uuid,${candidate.input.orderId}::uuid,
            'provisioning.supplier.lookup',${`delivery-writer:${suffix}:${outboxId}`},
            ${observerDb.json({
              operationId: candidate.supplierId,
              orderId: candidate.input.orderId,
            })}::jsonb,'pending')
        `;
          const [outboxBeforeClaim] = await observerDb<
            {
              id: string;
              event_id: string;
              workspace_id: string;
              order_id: string;
              topic: string;
              status: string;
              operation_id: string;
              payload_order_id: string;
            }[]
          >`
            select id,event_id::text as event_id,workspace_id,order_id,topic,status,
              payload->>'operationId' as operation_id,payload->>'orderId' as payload_order_id
            from provisioning_outbox where id=${outboxId}::uuid
              and idempotency_key=${`delivery-writer:${suffix}:${outboxId}`}
          `;
          expect(outboxBeforeClaim).toEqual({
            id: outboxId,
            event_id: expect.any(String),
            workspace_id: candidate.input.workspaceId,
            order_id: candidate.input.orderId,
            topic: "provisioning.supplier.lookup",
            status: "pending",
            operation_id: candidate.supplierId,
            payload_order_id: candidate.input.orderId,
          });
          expect(outboxBeforeClaim?.event_id).toMatch(/^[0-9a-f-]{36}$/i);
          expect(outboxBeforeClaim?.event_id).not.toBe(
            candidate.input.supplierEvidenceId,
          );
          return outboxId;
        };
        const readPendingSupplierLookupBaseline = async (
          candidate: RaceCandidate,
          outboxId: string,
        ) => {
          const [state] = await observerDb<
            {
              dispatch_status: string;
              fence_version: number;
              operation_attempts: number;
              operation_lease_owner: string | null;
              outbox_status: string;
              outbox_attempts: number;
              outbox_lease_owner: string | null;
              topic: string;
              operation_id: string;
            }[]
          >`
            select operation.dispatch_status,operation.fence_version,
              operation.attempts as operation_attempts,
              operation.lease_owner as operation_lease_owner,
              outbox.status as outbox_status,outbox.attempts as outbox_attempts,
              outbox.lease_owner as outbox_lease_owner,outbox.topic,
              outbox.payload->>'operationId' as operation_id
            from provisioning_operations operation join provisioning_outbox outbox
              on outbox.id=${outboxId}::uuid
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and outbox.workspace_id=${candidate.input.workspaceId}::uuid
              and outbox.order_id=${candidate.input.orderId}::uuid
              and outbox.topic='provisioning.supplier.lookup'
              and outbox.status='pending'
              and outbox.payload->>'operationId'=${candidate.supplierId}
              and outbox.payload->>'orderId'=${candidate.input.orderId}
          `;
          expect(state).toMatchObject({
            dispatch_status: "confirmed",
            operation_lease_owner: null,
            outbox_status: "pending",
            outbox_lease_owner: null,
            topic: "provisioning.supplier.lookup",
            operation_id: candidate.supplierId,
          });
          if (!state)
            throw new Error(
              "Exact pending supplier lookup tuple was not visible before claim",
            );
          return state;
        };
        const claimQueuedSupplierLookup = async (
          candidate: RaceCandidate,
          suffix: string,
          outboxId: string,
        ) => {
          const baseline = await readPendingSupplierLookupBaseline(
            candidate,
            outboxId,
          );
          const job = await runner.claimNext({
            workerId: `delivery-writer-${suffix}`,
            leaseMilliseconds: 60_000,
          });
          if (!job)
            throw new Error("Actual owner-scoped supplier job was not claimed");
          const supplierJob = requireSupplierLookupJob(job, {
            workspaceId: candidate.input.workspaceId,
            orderId: candidate.input.orderId,
            operationId: candidate.supplierId,
          });
          expect(supplierJob.id).toBe(outboxId);
          const [claimState] = await observerDb<
            {
              dispatch_status: string;
              operation_lease_owner: string | null;
              operation_fence_version: number;
              operation_attempts: number;
              operation_lease_until: string;
              outbox_status: string;
              outbox_attempts: number;
              outbox_lease_owner: string | null;
              topic: string;
              operation_id: string;
            }[]
          >`
            select operation.dispatch_status,operation.lease_owner as operation_lease_owner,
              operation.fence_version as operation_fence_version,
              operation.attempts as operation_attempts,
              operation.lease_until::text as operation_lease_until,
              outbox.status as outbox_status,outbox.attempts as outbox_attempts,
              outbox.lease_owner as outbox_lease_owner,
              outbox.topic,outbox.payload->>'operationId' as operation_id
            from provisioning_operations operation join provisioning_outbox outbox
              on outbox.id=${supplierJob.id}::uuid
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and outbox.workspace_id=${candidate.input.workspaceId}::uuid
              and outbox.order_id=${candidate.input.orderId}::uuid
              and outbox.topic='provisioning.supplier.lookup'
              and outbox.payload->>'operationId'=${candidate.supplierId}
          `;
          expect(claimState).toMatchObject({
            dispatch_status: "dispatching",
            operation_lease_owner: supplierJob.leaseOwner,
            outbox_status: "leased",
            outbox_lease_owner: supplierJob.leaseOwner,
            topic: "provisioning.supplier.lookup",
            operation_id: candidate.supplierId,
          });
          expect(claimState?.operation_fence_version).toBe(
            baseline.fence_version + 1,
          );
          expect(claimState?.operation_attempts).toBe(
            baseline.operation_attempts + 1,
          );
          expect(claimState?.outbox_attempts).toBe(
            baseline.outbox_attempts + 1,
          );
          expect(
            Date.parse(claimState?.operation_lease_until ?? "") - Date.now(),
          ).toBeGreaterThan(10_000);
          await assertPersistedSupplierClaim(
            candidate,
            supplierJob,
            outboxId,
            baseline,
          );
          return { job: supplierJob, outboxId };
        };
        const assertPersistedSupplierClaim = async (
          candidate: RaceCandidate,
          claimedJob: SupplierLookupJob,
          outboxId: string,
          baseline: Awaited<
            ReturnType<typeof readPendingSupplierLookupBaseline>
          >,
        ) => {
          const [state] = await observerDb<
            {
              dispatch_status: string;
              operation_lease_owner: string | null;
              operation_fence_version: number;
              operation_attempts: number;
              operation_lease_until: string;
              outbox_status: string;
              outbox_attempts: number;
              outbox_lease_owner: string | null;
              outbox_lease_until: string;
              topic: string;
              operation_id: string;
            }[]
          >`
            select operation.dispatch_status,
              operation.lease_owner as operation_lease_owner,
              operation.fence_version as operation_fence_version,
              operation.attempts as operation_attempts,
              operation.lease_until::text as operation_lease_until,
              outbox.status as outbox_status,outbox.attempts as outbox_attempts,
              outbox.lease_owner as outbox_lease_owner,
              outbox.lease_until::text as outbox_lease_until,outbox.topic,
              outbox.payload->>'operationId' as operation_id
            from provisioning_operations operation join provisioning_outbox outbox
              on outbox.id=${outboxId}::uuid
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and outbox.workspace_id=${candidate.input.workspaceId}::uuid
              and outbox.order_id=${candidate.input.orderId}::uuid
              and outbox.topic='provisioning.supplier.lookup'
              and outbox.payload->>'operationId'=${candidate.supplierId}
          `;
          expect(state).toMatchObject({
            dispatch_status: "dispatching",
            operation_lease_owner: claimedJob.leaseOwner,
            operation_fence_version: baseline.fence_version + 1,
            operation_attempts: baseline.operation_attempts + 1,
            outbox_status: "leased",
            outbox_attempts: baseline.outbox_attempts + 1,
            outbox_lease_owner: claimedJob.leaseOwner,
            topic: "provisioning.supplier.lookup",
            operation_id: candidate.supplierId,
          });
          expect(
            Date.parse(state?.operation_lease_until ?? "") - Date.now(),
          ).toBeGreaterThan(10_000);
          expect(
            Date.parse(state?.outbox_lease_until ?? "") - Date.now(),
          ).toBeGreaterThan(10_000);
        };
        const claimActualSupplierOutcome = async (
          candidate: RaceCandidate,
          suffix: string,
        ) => {
          const outboxId = await queueActualSupplierLookup(candidate, suffix);
          return claimQueuedSupplierLookup(candidate, suffix, outboxId);
        };
        const prepareRaceCandidate = async (
          candidate: RaceCandidate,
          profile: "higher" | "stale" | "digest",
        ): Promise<RaceCandidate> => {
          const originalInput = { ...candidate.input };
          if (profile !== "digest")
            return {
              ...candidate,
              input: originalInput,
              originalInput,
            };

          // This canonical-valid synthetic row is historical fixture setup only:
          // it creates the current proof without advancing order or unit state.
          const historicalPayload = {
            operationId: candidate.supplierId,
            status: "delivered",
            externalReference: candidate.externalReference,
            evidenceRef: candidate.sourceEvidenceRef,
            sourceVersion: "2",
            unitId: candidate.unitId,
            platform: "tiktok",
          };
          const historicalDigest = createHash("sha256")
            .update(JSON.stringify(historicalPayload))
            .digest("hex");
          const historyEventKey = `${candidate.supplierId}:2`;
          const historyEventId = randomUUID();
          const [activeReservationCount] = await observerDb<
            { count: number }[]
          >`
          select count(*)::int as count from provisioning_reservations
          where workspace_id=${candidate.input.workspaceId}::uuid
            and order_id=${candidate.input.orderId}::uuid and released_at is null
        `;
          expect(activeReservationCount?.count).toBe(0);
          await observerDb`
            insert into provisioning_events
              (id,provider_namespace,event_id,payload_digest,sanitized_payload,
               evidence_ref,operation_id,source_version,authentication_metadata,
               processing_status,processing_reason)
            values(${historyEventId}::uuid,'supplier',${historyEventKey},
              ${historicalDigest},${observerDb.json(historicalPayload)}::jsonb,
              ${candidate.sourceEvidenceRef},${candidate.supplierId}::uuid,'2',
              ${observerDb.json({ transport: "https", authentication: "supplier_api_bearer" })}::jsonb,
              'processed',null)
          `;
          const [historyEvent] = await observerDb<
            {
              id: string;
              provider_namespace: string;
              event_id: string;
              payload_digest: string;
              sanitized_payload: unknown;
              evidence_ref: string;
              authentication_metadata: unknown;
              operation_id: string;
              source_version: string;
              processing_status: string;
              received_at: string;
            }[]
          >`
            select id,provider_namespace,event_id,payload_digest,sanitized_payload,
              evidence_ref,authentication_metadata,operation_id,source_version,
              processing_status,received_at::text as received_at
            from provisioning_events where provider_namespace='supplier'
              and event_id=${historyEventKey}
              and operation_id=${candidate.supplierId}::uuid
              and source_version='2'
          `;
          expect(historyEvent).toMatchObject({
            provider_namespace: "supplier",
            event_id: historyEventKey,
            operation_id: candidate.supplierId,
            source_version: "2",
            processing_status: "processed",
            evidence_ref: candidate.sourceEvidenceRef,
            authentication_metadata: {
              transport: "https",
              authentication: "supplier_api_bearer",
            },
          });
          if (!historyEvent)
            throw new Error(
              "Actual fixture supplier result did not persist its version-2 Event",
            );
          const prepared = {
            ...candidate,
            input: {
              ...candidate.input,
              supplierEvidenceId: historyEvent.id,
            },
            originalInput,
            digestHistory: {
              id: historyEvent.id,
              eventKey: historyEvent.event_id,
              payloadDigest: historyEvent.payload_digest,
              payload: historyEvent.sanitized_payload,
              authenticationMetadata: historyEvent.authentication_metadata,
              receivedAt: historyEvent.received_at,
              setupRoute:
                "canonical-valid synthetic historical fixture row; no writer or vendor truth",
            },
          };
          const positive = await applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, prepared.input),
            );
          expect(positive.verified).toBe(true);
          await expect(
            applicationDb
              .getDb()
              .transaction((tx) =>
                verifyProvisioningDeliveryOnAppTx(tx, originalInput),
              ),
          ).rejects.toThrow(
            "Supplier evidence does not match the immutable order quote",
          );
          return prepared;
        };
        const snapshotRaceCandidate = async (
          candidate: RaceCandidate,
          outboxId: string,
          queryClient:
            | ReturnType<typeof postgres>
            | postgres.TransactionSql = observerDb,
        ) => {
          const [snapshot] = await queryClient<{ state: unknown }[]>`
            select jsonb_build_object(
              'payment',(select to_jsonb(row) from billing_purchase_payments row where operation_id=${candidate.paymentId}::uuid),
              'order',(select to_jsonb(row) from provisioning_orders row where id=${candidate.input.orderId}::uuid),
              'operations',(select jsonb_agg(to_jsonb(row) order by operation_id) from provisioning_operations row where order_id=${candidate.input.orderId}::uuid),
              'events',(select jsonb_agg(to_jsonb(row) order by id) from provisioning_events row where operation_id=${candidate.supplierId}::uuid),
              'units',(select jsonb_agg(to_jsonb(row) order by id) from provisioning_units row where origin_order_id=${candidate.input.orderId}::uuid),
              'reservations',(select jsonb_agg(to_jsonb(row) order by id) from provisioning_reservations row where order_id=${candidate.input.orderId}::uuid),
              'outbox',(select to_jsonb(row) from provisioning_outbox row where id=${outboxId}::uuid and workspace_id=${candidate.input.workspaceId}::uuid and order_id=${candidate.input.orderId}::uuid and topic='provisioning.supplier.lookup'),
              'all_outbox',(select jsonb_agg(to_jsonb(row) order by id) from provisioning_outbox row where workspace_id=${candidate.input.workspaceId}::uuid and order_id=${candidate.input.orderId}::uuid),
              'effects',(select jsonb_agg(to_jsonb(row) order by id) from billing_purchase_effects row where operation_id=${candidate.paymentId}::uuid),
              'billing_outbox',(select jsonb_agg(to_jsonb(row) order by id) from billing_provider_outbox row where effect_key like ${`purchase:${candidate.paymentId}:%`}),
              'audit',(select jsonb_agg(to_jsonb(row) order by id) from identity_audit_events row where workspace_id=${candidate.input.workspaceId}::uuid)
            ) as state
          `;
          return snapshot.state;
        };
        const snapshotRaceFinance = async (candidate: RaceCandidate) => {
          const [snapshot] = await observerDb<{ state: unknown }[]>`
            select jsonb_build_object(
              'payment',(select to_jsonb(row) from billing_purchase_payments row where operation_id=${candidate.paymentId}::uuid),
              'effects',(select jsonb_agg(to_jsonb(row) order by id) from billing_purchase_effects row where operation_id=${candidate.paymentId}::uuid),
              'billing_outbox',(select jsonb_agg(to_jsonb(row) order by id) from billing_provider_outbox row where effect_key like ${`purchase:${candidate.paymentId}:%`})
            ) as state
          `;
          return snapshot.state;
        };
        const assertRaceOutcome = async (
          candidate: RaceCandidate,
          profile: "higher" | "stale" | "digest",
          claimed: { job: SupplierLookupJob; outboxId: string },
        ) => {
          const version =
            profile === "higher" ? "2" : profile === "stale" ? "0" : "2";
          const eventKey = `${candidate.supplierId}:${version}`;
          const [matchingEventCount] = await observerDb<{ count: number }[]>`
            select count(*)::int as count from provisioning_events
            where provider_namespace='supplier' and operation_id=${candidate.supplierId}::uuid
              and event_id=${eventKey}
          `;
          expect(matchingEventCount?.count).toBe(1);
          const [event] = await observerDb<
            {
              id: string;
              event_id: string;
              source_version: string;
              processing_status: string;
              processing_reason: string | null;
              payload_digest: string;
              sanitized_payload: unknown;
              authentication_metadata: unknown;
              received_at: string;
            }[]
          >`
            select id,event_id,source_version,processing_status,processing_reason,
              payload_digest,sanitized_payload,authentication_metadata,
              received_at::text as received_at from provisioning_events
            where provider_namespace='supplier' and operation_id=${candidate.supplierId}::uuid
              and event_id=${eventKey}
          `;
          const [row] = await observerDb<
            {
              dispatch_status: string;
              recovery: string;
              fulfillment: string;
              outbox_status: string;
              outbox_lease_owner: string | null;
            }[]
          >`
            select operation.dispatch_status,ord.recovery_state as recovery,
              ord.fulfillment_state as fulfillment,
              outbox.status as outbox_status,outbox.lease_owner as outbox_lease_owner
            from provisioning_operations operation
            join provisioning_orders ord on ord.id=operation.order_id
            join provisioning_outbox outbox on outbox.id=${claimed.outboxId}::uuid
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and outbox.workspace_id=${candidate.input.workspaceId}::uuid
              and outbox.order_id=${candidate.input.orderId}::uuid
              and outbox.topic='provisioning.supplier.lookup'
              and outbox.payload->>'operationId'=${candidate.supplierId}
          `;
          if (profile === "higher") {
            const [unit] = await observerDb<{ state: string }[]>`
              select state from provisioning_units
              where supplier_id='delivery-verifier-supplier'
                and external_unit_id=${candidate.unitId}
                and origin_workspace_id=${candidate.input.workspaceId}::uuid
                and origin_order_id=${candidate.input.orderId}::uuid
            `;
            expect(event).toMatchObject({
              source_version: "2",
              processing_status: "processed",
            });
            expect(row).toMatchObject({
              dispatch_status: "confirmed",
              recovery: "reconciliation_required",
              fulfillment: "fulfilled",
              outbox_status: "delivered",
              outbox_lease_owner: null,
            });
            expect(unit).toEqual({ state: "quarantined" });
          } else if (profile === "stale") {
            expect(event).toMatchObject({
              source_version: "0",
              processing_status: "quarantined",
              processing_reason:
                "supplier source version is stale or not monotonic",
            });
            expect(row).toMatchObject({
              dispatch_status: "unknown",
              recovery: "reconciliation_required",
              outbox_status: "pending",
              outbox_lease_owner: null,
            });
          } else {
            expect(candidate.digestHistory).toBeDefined();
            const conflictingPayload = {
              operationId: candidate.supplierId,
              status: "rejected",
              externalReference: candidate.externalReference,
              evidenceRef: candidate.sourceEvidenceRef,
              sourceVersion: "2",
              unitId: candidate.unitId,
              platform: "tiktok",
            };
            const conflictingDigest = createHash("sha256")
              .update(JSON.stringify(conflictingPayload))
              .digest("hex");
            expect(conflictingDigest).not.toBe(
              candidate.digestHistory?.payloadDigest,
            );
            expect(candidate.digestHistory?.setupRoute).toMatch(
              /canonical-valid synthetic historical fixture row/,
            );
            expect(event).toMatchObject({
              id: candidate.digestHistory?.id,
              event_id: candidate.digestHistory?.eventKey,
              source_version: "2",
              processing_status: "quarantined",
              processing_reason: "event identity digest mismatch",
              payload_digest: candidate.digestHistory?.payloadDigest,
              sanitized_payload: candidate.digestHistory?.payload,
              authentication_metadata:
                candidate.digestHistory?.authenticationMetadata,
              received_at: candidate.digestHistory?.receivedAt,
            });
            expect(row).toMatchObject({
              dispatch_status: "unknown",
              recovery: "reconciliation_required",
              outbox_status: "pending",
              outbox_lease_owner: null,
            });
          }
          expect(event).toBeDefined();
          return event;
        };
        const recordClaimedSupplierOutcome = async (
          candidate: RaceCandidate,
          claimed: { job: SupplierLookupJob; outboxId: string },
          version: string,
          status: "delivered" | "rejected",
        ) => {
          await runner.recordSupplierOutcome(claimed.job, {
            operationId: candidate.supplierId,
            status,
            externalReference: candidate.externalReference,
            evidenceRef: candidate.sourceEvidenceRef,
            sourceVersion: version,
            unitId: candidate.unitId,
            platform: "tiktok",
          });
          const unknown = version === "0" || status === "rejected";
          const [outcomeState] = await observerDb<
            {
              dispatch_status: string;
              outbox_status: string;
              topic: string;
              operation_id: string;
            }[]
          >`
          select operation.dispatch_status,outbox.status as outbox_status,outbox.topic,
            outbox.payload->>'operationId' as operation_id
          from provisioning_operations operation join provisioning_outbox outbox
            on outbox.id=${claimed.outboxId}::uuid
          where operation.operation_id=${candidate.supplierId}::uuid
            and operation.workspace_id=${candidate.input.workspaceId}::uuid
            and operation.order_id=${candidate.input.orderId}::uuid
            and operation.kind='submit' and operation.provider_namespace='supplier'
            and outbox.workspace_id=${candidate.input.workspaceId}::uuid
            and outbox.order_id=${candidate.input.orderId}::uuid
            and outbox.topic='provisioning.supplier.lookup'
            and outbox.payload->>'operationId'=${candidate.supplierId}
        `;
          expect(outcomeState).toEqual({
            dispatch_status: unknown ? "unknown" : "confirmed",
            outbox_status: unknown ? "pending" : "delivered",
            topic: "provisioning.supplier.lookup",
            operation_id: candidate.supplierId,
          });
          if (unknown) {
            await observerDb`
            update provisioning_outbox set next_attempt_at=now()+interval '1 hour'
            where id=${claimed.outboxId}::uuid
              and workspace_id=${candidate.input.workspaceId}::uuid
              and order_id=${candidate.input.orderId}::uuid
              and topic='provisioning.supplier.lookup' and status='pending'
              and payload->>'operationId'=${candidate.supplierId}
          `;
            const [deferred] = await observerDb<
              {
                id: string;
                status: string;
                eligible: boolean;
                operation_id: string;
              }[]
            >`
            select id,status,next_attempt_at>now() as eligible,
              payload->>'operationId' as operation_id
            from provisioning_outbox where id=${claimed.outboxId}::uuid
              and workspace_id=${candidate.input.workspaceId}::uuid
              and order_id=${candidate.input.orderId}::uuid
              and topic='provisioning.supplier.lookup'
          `;
            expect(deferred).toEqual({
              id: claimed.outboxId,
              status: "pending",
              eligible: true,
              operation_id: candidate.supplierId,
            });
          }
        };
        const recordActualSupplierOutcome = async (
          candidate: RaceCandidate,
          version: string,
          status: "delivered" | "rejected",
          suffix: string,
        ) => {
          const claimed = await claimActualSupplierOutcome(candidate, suffix);
          await recordClaimedSupplierOutcome(
            candidate,
            claimed,
            version,
            status,
          );
        };
        const observeExactLockWait = async (input: {
          workerPid: number;
          workerStart: string;
          blockerPid: number;
          blockerStart: string;
          queryPattern: RegExp;
          label: string;
        }): Promise<void> => {
          if (!input.workerPid || !input.blockerPid)
            throw new Error(
              `${input.label} PID was not captured from its genuine transaction`,
            );
          const deadline = workPollDeadline(5_000);
          while (performance.now() < deadline) {
            const [activity] = await observerDb<
              {
                pid: number;
                backend_start: string;
                application_name: string;
                query: string;
                blockers: number[];
              }[]
            >`
              select a.pid,a.backend_start::text as backend_start,a.application_name,
                a.query,pg_blocking_pids(a.pid) as blockers
              from pg_stat_activity a
              where a.pid=${input.workerPid} and a.datname=${TARGET}
                and a.wait_event_type='Lock'
          `;
            if (
              activity?.backend_start === input.workerStart &&
              activity.application_name === appName &&
              input.queryPattern.test(activity.query) &&
              activity.blockers.includes(input.blockerPid)
            ) {
              await assertRegisteredSession(input.workerPid);
              await assertRegisteredSession(input.blockerPid);
              const [blocker] = await observerDb<
                {
                  backend_start: string;
                  application_name: string;
                  datname: string;
                  usename: string;
                }[]
              >`
                select backend_start::text as backend_start,application_name,datname,usename
                from pg_stat_activity where pid=${input.blockerPid}
              `;
              const identity = ownedSessions.get(input.blockerPid);
              expect(blocker).toMatchObject({
                backend_start: input.blockerStart,
                application_name: identity?.applicationName,
                datname: TARGET,
                usename: authority?.sessionUser,
              });
              expect(identity?.backendStart).toBe(input.blockerStart);
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          throw new Error(
            `Did not observe ${input.label} blocked by the exact registered PID`,
          );
        };
        const startVerifier = (candidate: RaceCandidate) => {
          let pid = 0;
          let backendStart = "";
          let signalReady!: () => void;
          const ready = new Promise<void>((resolve) => {
            signalReady = resolve;
          });
          const task = applicationDb
            .getDb()
            .transaction(async (tx) => {
              const identities = await tx.execute(sql`
              select pg_backend_pid() as pid,backend_start::text as backend_start
              from pg_stat_activity where pid=pg_backend_pid()
            `);
              pid = Number(identities[0]?.pid);
              backendStart = String(identities[0]?.backend_start ?? "");
              signalReady();
              return verifyProvisioningDeliveryOnAppTx(tx, candidate.input);
            })
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(task);
          return {
            task,
            ready,
            get pid() {
              return pid;
            },
            get backendStart() {
              return backendStart;
            },
          };
        };
        const assertSupplierOperationClaimInsideTransaction = async (
          tx: AppTx,
          candidate: RaceCandidate,
          outboxId: string,
          baseline: Awaited<
            ReturnType<typeof readPendingSupplierLookupBaseline>
          >,
        ) => {
          const rows = await tx.execute(sql`
            select operation.dispatch_status,operation.lease_owner,
              operation.fence_version,operation.attempts as operation_attempts,
              operation.lease_until,outbox.status as outbox_status,
              outbox.attempts as outbox_attempts,outbox.lease_owner as outbox_lease_owner,
              outbox.lease_until as outbox_lease_until
            from provisioning_operations operation
            join provisioning_outbox outbox on outbox.id=${outboxId}::uuid
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and outbox.workspace_id=${candidate.input.workspaceId}::uuid
              and outbox.order_id=${candidate.input.orderId}::uuid
              and outbox.topic='provisioning.supplier.lookup'
              and outbox.payload->>'operationId'=${candidate.supplierId}
          `);
          const state = rows[0] as
            | {
                dispatch_status?: string;
                lease_owner?: string | null;
                fence_version?: number;
                operation_attempts?: number;
                lease_until?: Date | string | null;
                outbox_status?: string;
                outbox_attempts?: number;
                outbox_lease_owner?: string | null;
                outbox_lease_until?: Date | string | null;
              }
            | undefined;
          expect(state).toMatchObject({
            dispatch_status: "dispatching",
            outbox_status: "leased",
          });
          expect(state?.lease_owner).toBeTruthy();
          expect(state?.lease_owner).toBe(state?.outbox_lease_owner);
          expect(Number(state?.fence_version)).toBe(baseline.fence_version + 1);
          expect(state?.operation_attempts).toBe(
            baseline.operation_attempts + 1,
          );
          expect(state?.outbox_attempts).toBe(baseline.outbox_attempts + 1);
          expect(
            Date.parse(String(state?.lease_until)) - Date.now(),
          ).toBeGreaterThan(10_000);
          expect(
            Date.parse(String(state?.outbox_lease_until)) - Date.now(),
          ).toBeGreaterThan(10_000);
        };
        const assertSupplierBranchInsideTransaction = async (
          tx: AppTx,
          candidate: RaceCandidate,
          profile: "higher" | "stale" | "digest",
        ) => {
          const version =
            profile === "higher" ? "2" : profile === "stale" ? "0" : "2";
          const eventKey = `${candidate.supplierId}:${version}`;
          const rows = await tx.execute(sql`
            select operation.dispatch_status,ord.recovery_state as recovery,
              ord.fulfillment_state as fulfillment,
              event.event_id,event.source_version,event.processing_status,event.processing_reason,
              unit.state as unit_state
            from provisioning_operations operation
            join provisioning_orders ord on ord.id=operation.order_id
            join provisioning_events event on event.operation_id=operation.operation_id
            join provisioning_units unit on unit.origin_workspace_id=operation.workspace_id
              and unit.origin_order_id=operation.order_id
              and unit.supplier_id='delivery-verifier-supplier'
              and unit.external_unit_id=${candidate.unitId}
            where operation.operation_id=${candidate.supplierId}::uuid
              and operation.workspace_id=${candidate.input.workspaceId}::uuid
              and operation.order_id=${candidate.input.orderId}::uuid
              and operation.kind='submit' and operation.provider_namespace='supplier'
              and event.provider_namespace='supplier' and event.event_id=${eventKey}
          `);
          const row = rows[0];
          if (profile === "higher")
            expect(row).toMatchObject({
              dispatch_status: "confirmed",
              recovery: "reconciliation_required",
              fulfillment: "fulfilled",
              event_id: eventKey,
              source_version: "2",
              processing_status: "processed",
              unit_state: "quarantined",
            });
          else if (profile === "stale")
            expect(row).toMatchObject({
              dispatch_status: "unknown",
              recovery: "reconciliation_required",
              event_id: eventKey,
              source_version: "0",
              processing_status: "quarantined",
              processing_reason:
                "supplier source version is stale or not monotonic",
            });
          else
            expect(row).toMatchObject({
              dispatch_status: "unknown",
              recovery: "reconciliation_required",
              event_id: eventKey,
              source_version: "2",
              processing_status: "quarantined",
              processing_reason: "event identity digest mismatch",
            });
        };
        const runRatifiedSupplierRace = async (
          sourceCandidate: RaceCandidate,
          profile: "higher" | "stale" | "digest",
          schedule: "R1" | "R2" | "R3",
        ) => {
          const candidate = await prepareRaceCandidate(
            sourceCandidate,
            profile,
          );
          const suffix = `ratified-${profile}-${schedule}-${randomUUID()}`;
          const capturesBefore = capturePostCount;
          const [activeReservations] = await observerDb<{ count: number }[]>`
            select count(*)::int as count from provisioning_reservations
            where workspace_id=${candidate.input.workspaceId}::uuid
              and order_id=${candidate.input.orderId}::uuid and released_at is null
          `;
          expect(activeReservations?.count).toBe(0);
          const outboxId = await queueActualSupplierLookup(candidate, suffix);
          let claimed: { job: SupplierLookupJob; outboxId: string } | undefined;
          const result = {
            version:
              profile === "higher" ? "2" : profile === "stale" ? "0" : "2",
            status:
              profile === "digest"
                ? ("rejected" as const)
                : ("delivered" as const),
          };
          if (schedule !== "R2")
            claimed = await claimQueuedSupplierLookup(
              candidate,
              suffix,
              outboxId,
            );

          if (schedule === "R1") {
            let signalStaged!: () => void;
            let releaseWriter!: () => void;
            const staged = new Promise<void>((resolve) => {
              signalStaged = resolve;
            });
            const commitGate = new Promise<void>((resolve) => {
              releaseWriter = resolve;
            });
            barrierReleases.add(releaseWriter);
            pauseWriterCommit = true;
            writerCommitGate = commitGate;
            inspectWriterBeforeCommit = (tx) =>
              assertSupplierBranchInsideTransaction(tx, candidate, profile);
            signalWriterStaged = signalStaged;
            stagedWriterPid = 0;
            stagedWriterBackendStart = "";
            try {
              const writer = recordClaimedSupplierOutcome(
                candidate,
                claimed!,
                result.version,
                result.status,
              ).then(
                () => ({ ok: true as const }),
                (error: unknown) => ({ error }),
              );
              registerOwnedTasks(writer);
              await awaitSignalOrTaskFailure(
                staged,
                writer,
                "R1 genuine post-run commit gate",
              );
              expect(stagedWriterPid).toBeGreaterThan(0);
              const financeBeforeB = await snapshotRaceFinance(candidate);
              const verifier = startVerifier(candidate);
              await awaitSignalOrTaskFailure(
                verifier.ready,
                verifier.task,
                `${schedule} verifier transaction readiness`,
              );
              await observeExactLockWait({
                workerPid: verifier.pid,
                workerStart: verifier.backendStart,
                blockerPid: stagedWriterPid,
                blockerStart: stagedWriterBackendStart,
                queryPattern: /provisioning_orders/i,
                label: "R1 verifier Order wait",
              });
              releaseWriter();
              const [writerResult, verifierResult] = await awaitWork(
                Promise.all([writer, verifier.task]),
                "R1 writer and verifier completion",
              );
              if ("error" in writerResult) throw writerResult.error;
              expect(verifierResult).toHaveProperty("error");
              const persisted = await assertRaceOutcome(
                candidate,
                profile,
                claimed!,
              );
              expect(persisted).toBeDefined();
              expect(await snapshotRaceFinance(candidate)).toEqual(
                financeBeforeB,
              );
              const raceStateBeforeFinalProof = await snapshotRaceCandidate(
                candidate,
                outboxId,
              );
              await expect(
                applicationDb
                  .getDb()
                  .transaction((tx) =>
                    verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
                  ),
              ).rejects.toThrow(/not authoritative/i);
              expect(await snapshotRaceCandidate(candidate, outboxId)).toEqual(
                raceStateBeforeFinalProof,
              );
            } finally {
              releaseWriter();
              barrierReleases.delete(releaseWriter);
              pauseWriterCommit = false;
              writerCommitGate = undefined;
              inspectWriterBeforeCommit = undefined;
              signalWriterStaged = undefined;
            }
          } else if (schedule === "R2") {
            const claimBaseline = await readPendingSupplierLookupBaseline(
              candidate,
              outboxId,
            );
            const [candidateUnit] = await observerDb<{ id: string }[]>`
              select id from provisioning_units where supplier_id='delivery-verifier-supplier'
                and external_unit_id=${candidate.unitId}
                and origin_workspace_id=${candidate.input.workspaceId}::uuid
                and origin_order_id=${candidate.input.orderId}::uuid
            `;
            if (!candidateUnit)
              throw new Error(
                "R2 candidate Unit was not found by full origin tuple",
              );
            let signalUnit!: () => void;
            let releaseUnit!: () => void;
            const unitReady = new Promise<void>((resolve) => {
              signalUnit = resolve;
            });
            const unitGate = new Promise<void>((resolve) => {
              releaseUnit = resolve;
            });
            barrierReleases.add(releaseUnit);
            let unitHolderPid = 0;
            let unitHolderBackendStart = "";
            const holder = barrierDb.begin(async (tx) => {
              const [identity] = await tx<
                { pid: number; backend_start: string }[]
              >`
                select pg_backend_pid() as pid,backend_start::text as backend_start
                from pg_stat_activity where pid=pg_backend_pid()
              `;
              unitHolderPid = Number(identity?.pid);
              unitHolderBackendStart = identity?.backend_start ?? "";
              const [unit] = await tx<{ id: string }[]>`
                select id from provisioning_units where id=${candidateUnit.id}::uuid
                  and origin_workspace_id=${candidate.input.workspaceId}::uuid
                  and origin_order_id=${candidate.input.orderId}::uuid for update
              `;
              if (!unit)
                throw new Error(
                  "R2 read-only Unit holder missed its exact unit",
                );
              signalUnit();
              await unitGate;
              return identity;
            });
            registerOwnedTasks(holder);
            await awaitSignalOrTaskFailure(
              unitReady,
              holder,
              "R2 exact read-only Unit lock",
            );
            const beforeB = await snapshotRaceCandidate(candidate, outboxId);
            const verifier = startVerifier(candidate);
            await awaitSignalOrTaskFailure(
              verifier.ready,
              verifier.task,
              `${schedule} verifier transaction readiness`,
            );
            await observeExactLockWait({
              workerPid: verifier.pid,
              workerStart: verifier.backendStart,
              blockerPid: unitHolderPid,
              blockerStart: unitHolderBackendStart,
              queryPattern: /provisioning_units/i,
              label: "R2 valid B final Unit wait",
            });
            let claimStarted!: () => void;
            let releaseClaimCommit!: () => void;
            const claimReady = new Promise<void>((resolve) => {
              claimStarted = resolve;
            });
            const claimCommitGate = new Promise<void>((resolve) => {
              releaseClaimCommit = resolve;
            });
            barrierReleases.add(releaseClaimCommit);
            let signalClaimTransactionStarted!: () => void;
            const claimTransactionStarted = new Promise<void>((resolve) => {
              signalClaimTransactionStarted = resolve;
            });
            stagedWriterPid = 0;
            stagedWriterBackendStart = "";
            let claimObserved = false;
            pauseWriterCommit = true;
            signalWriterTransactionStarted = signalClaimTransactionStarted;
            signalWriterStaged = undefined;
            writerCommitGate = claimCommitGate;
            inspectWriterBeforeCommit = async (tx) => {
              await assertSupplierOperationClaimInsideTransaction(
                tx,
                candidate,
                outboxId,
                claimBaseline,
              );
              claimObserved = true;
              claimStarted();
              await claimCommitGate;
            };
            try {
              const claimPromise = runner
                .claimNext({
                  workerId: `delivery-writer-${suffix}`,
                  leaseMilliseconds: 60_000,
                })
                .then(
                  (job) => ({ job }),
                  (error: unknown) => ({ error }),
                );
              registerOwnedTasks(claimPromise);
              await awaitSignalOrTaskFailure(
                claimTransactionStarted,
                claimPromise,
                "R2 actual claim transaction readiness",
              );
              await observeExactLockWait({
                workerPid: stagedWriterPid,
                workerStart: stagedWriterBackendStart,
                blockerPid: verifier.pid,
                blockerStart: verifier.backendStart,
                queryPattern: /provisioning_orders/i,
                label: "R2 actual claim Order wait",
              });
              const [stillConfirmed] = await observerDb<
                { dispatch_status: string; status: string }[]
              >`
              select operation.dispatch_status,outbox.status
              from provisioning_operations operation join provisioning_outbox outbox
                on outbox.id=${outboxId}::uuid
              where operation.operation_id=${candidate.supplierId}::uuid
                and operation.workspace_id=${candidate.input.workspaceId}::uuid
                and operation.order_id=${candidate.input.orderId}::uuid
                and operation.kind='submit' and operation.provider_namespace='supplier'
                and outbox.workspace_id=${candidate.input.workspaceId}::uuid
                and outbox.order_id=${candidate.input.orderId}::uuid
                and outbox.topic='provisioning.supplier.lookup'
                and outbox.status='pending'
            `;
              expect(stillConfirmed).toEqual({
                dispatch_status: "confirmed",
                status: "pending",
              });
              releaseUnit();
              await awaitWork(holder, "R2 read-only Unit holder settlement");
              const verifierResult = await awaitWork(
                verifier.task,
                "R2 verified B completion",
              );
              if ("error" in verifierResult) throw verifierResult.error;
              expect(verifierResult.value.verified).toBe(true);
              expect(await snapshotRaceCandidate(candidate, outboxId)).toEqual(
                beforeB,
              );
              await awaitSignalOrTaskFailure(
                claimReady,
                claimPromise,
                "R2 claim business mutation before commit",
              );
              expect(claimObserved).toBe(true);
              releaseClaimCommit();
              const claimedResult = await awaitWork(
                claimPromise,
                "R2 genuine claim commit",
              );
              if ("error" in claimedResult) throw claimedResult.error;
              const supplierJob = requireSupplierLookupJob(
                claimedResult.job ?? null,
                {
                  workspaceId: candidate.input.workspaceId,
                  orderId: candidate.input.orderId,
                  operationId: candidate.supplierId,
                  initiatorUserId: candidate.input.initiatorUserId,
                },
              );
              expect(supplierJob.leaseOwner).toBe(`delivery-writer-${suffix}`);
              claimed = { job: supplierJob, outboxId };
              expect(supplierJob.id).toBe(outboxId);
              await assertPersistedSupplierClaim(
                candidate,
                supplierJob,
                outboxId,
                claimBaseline,
              );
            } finally {
              releaseUnit();
              releaseClaimCommit();
              pauseWriterCommit = false;
              writerCommitGate = undefined;
              inspectWriterBeforeCommit = undefined;
              signalWriterTransactionStarted = undefined;
              signalWriterStaged = undefined;
              barrierReleases.delete(releaseUnit);
              barrierReleases.delete(releaseClaimCommit);
            }
            await recordClaimedSupplierOutcome(
              candidate,
              claimed!,
              result.version,
              result.status,
            );
            await assertRaceOutcome(candidate, profile, claimed!);
            const raceStateBeforeFinalProof = await snapshotRaceCandidate(
              candidate,
              outboxId,
            );
            await expect(
              applicationDb
                .getDb()
                .transaction((tx) =>
                  verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
                ),
            ).rejects.toThrow(/not authoritative/i);
            expect(await snapshotRaceCandidate(candidate, outboxId)).toEqual(
              raceStateBeforeFinalProof,
            );
          } else {
            const beforeB = await snapshotRaceCandidate(
              candidate,
              claimed!.outboxId,
            );
            let signalOperation!: () => void;
            let releaseOperation!: () => void;
            const operationReady = new Promise<void>((resolve) => {
              signalOperation = resolve;
            });
            const operationGate = new Promise<void>((resolve) => {
              releaseOperation = resolve;
            });
            barrierReleases.add(releaseOperation);
            let holderPid = 0;
            let holderBackendStart = "";
            const holder = barrierDb.begin(async (tx) => {
              const [identity] = await tx<
                { pid: number; backend_start: string }[]
              >`
                select pg_backend_pid() as pid,backend_start::text as backend_start
                from pg_stat_activity where pid=pg_backend_pid()
            `;
              holderPid = Number(identity?.pid);
              holderBackendStart = identity?.backend_start ?? "";
              const [operation] = await tx<{ operation_id: string }[]>`
                select operation_id from provisioning_operations
                where operation_id=${candidate.supplierId}::uuid
                  and workspace_id=${candidate.input.workspaceId}::uuid
                  and order_id=${candidate.input.orderId}::uuid
                  and kind='submit' and provider_namespace='supplier'
                for update
              `;
              if (!operation)
                throw new Error(
                  "R3 exact supplier-operation holder missed row",
                );
              signalOperation();
              await operationGate;
              return identity;
            });
            registerOwnedTasks(holder);
            await awaitSignalOrTaskFailure(
              operationReady,
              holder,
              "R3 exact supplier-operation lock",
            );
            let releaseWriterCommit = () => {};
            let pauseR3WriterCommit = false;
            try {
              const holderIdentity = {
                pid: holderPid,
                backend_start: holderBackendStart,
              };
              if (!holderIdentity.pid || !holderIdentity.backend_start)
                throw new Error(
                  "R3 operation-lock holder identity is unavailable",
                );
              const verifier = startVerifier(candidate);
              await awaitSignalOrTaskFailure(
                verifier.ready,
                verifier.task,
                `${schedule} verifier transaction readiness`,
              );
              await observeExactLockWait({
                workerPid: verifier.pid,
                workerStart: verifier.backendStart,
                blockerPid: Number(holderIdentity.pid),
                blockerStart: holderIdentity.backend_start,
                queryPattern: /provisioning_operations/i,
                label: "R3 verifier supplier-operation wait",
              });
              stagedWriterPid = 0;
              stagedWriterBackendStart = "";
              let signalWriterCommit!: () => void;
              const writerReady = new Promise<void>((resolve) => {
                signalWriterCommit = resolve;
              });
              const writerGate = new Promise<void>((resolve) => {
                releaseWriterCommit = resolve;
              });
              barrierReleases.add(releaseWriterCommit);
              let signalTransactionStarted!: () => void;
              const writerTransactionStarted = new Promise<void>((resolve) => {
                signalTransactionStarted = resolve;
              });
              pauseWriterCommit = true;
              pauseR3WriterCommit = true;
              writerCommitGate = writerGate;
              signalWriterStaged = signalWriterCommit;
              signalWriterTransactionStarted = signalTransactionStarted;
              inspectWriterBeforeCommit = (tx) =>
                assertSupplierBranchInsideTransaction(tx, candidate, profile);
              const writer = recordClaimedSupplierOutcome(
                candidate,
                claimed!,
                result.version,
                result.status,
              ).then(
                () => ({ ok: true as const }),
                (error: unknown) => ({ error }),
              );
              registerOwnedTasks(writer);
              try {
                await awaitSignalOrTaskFailure(
                  writerTransactionStarted,
                  writer,
                  "R3 result-writer transaction readiness",
                );
                await observeExactLockWait({
                  workerPid: stagedWriterPid,
                  workerStart: stagedWriterBackendStart,
                  blockerPid: verifier.pid,
                  blockerStart: verifier.backendStart,
                  queryPattern: /provisioning_orders/i,
                  label: "R3 actual result-writer Order wait",
                });
              } finally {
                releaseOperation();
                barrierReleases.delete(releaseOperation);
              }
              const verifierResult = await awaitWork(
                verifier.task,
                "R3 dispatching proof rejection",
              );
              expect(verifierResult).toHaveProperty("error");
              expect(
                (verifierResult as { error?: unknown }).error,
              ).toMatchObject({
                message: expect.stringMatching(/not authoritative/i),
              });
              await awaitWork(writerReady, "R3 writer staged after B rollback");
              expect(
                await snapshotRaceCandidate(candidate, claimed!.outboxId),
              ).toEqual(beforeB);
              releaseWriterCommit();
              barrierReleases.delete(releaseWriterCommit);
              const writerResult = await awaitWork(
                writer,
                "R3 genuine result writer completion",
              );
              if ("error" in writerResult) throw writerResult.error;
              await assertRaceOutcome(candidate, profile, claimed!);
              const raceStateBeforeFinalProof = await snapshotRaceCandidate(
                candidate,
                claimed!.outboxId,
              );
              await expect(
                applicationDb
                  .getDb()
                  .transaction((tx) =>
                    verifyProvisioningDeliveryOnAppTx(tx, candidate.input),
                  ),
              ).rejects.toThrow(/not authoritative/i);
              expect(
                await snapshotRaceCandidate(candidate, claimed!.outboxId),
              ).toEqual(raceStateBeforeFinalProof);
              releaseOperation();
              releaseWriterCommit();
              pauseWriterCommit = false;
              writerCommitGate = undefined;
              inspectWriterBeforeCommit = undefined;
              signalWriterStaged = undefined;
              barrierReleases.delete(releaseOperation);
            } finally {
              releaseOperation();
              releaseWriterCommit();
              barrierReleases.delete(releaseOperation);
              barrierReleases.delete(releaseWriterCommit);
              if (pauseR3WriterCommit) {
                pauseWriterCommit = false;
                writerCommitGate = undefined;
                inspectWriterBeforeCommit = undefined;
                signalWriterStaged = undefined;
                signalWriterTransactionStarted = undefined;
              }
              await awaitWork(holder, "R3 operation-lock holder settlement");
            }
          }
          expect(capturePostCount).toBe(capturesBefore);
        };
        await recordActualSupplierOutcome(
          supplierFirst,
          "2",
          "delivered",
          "sequential-higher",
        );
        const [higherEvent] = await observerDb<
          {
            event_id: string;
            source_version: string;
            processing_status: string;
          }[]
        >`
        select event_id,source_version,processing_status from provisioning_events
        where provider_namespace='supplier' and operation_id=${supplierFirst.supplierId}::uuid
          and source_version='2'
      `;
        expect(higherEvent).toMatchObject({
          event_id: `${supplierFirst.supplierId}:2`,
          source_version: "2",
          processing_status: "processed",
        });
        const [higherEventBeforeRepeat] = await observerDb<
          {
            id: string;
            payload_digest: string;
            sanitized_payload: unknown;
            authentication_metadata: unknown;
            received_at: string;
          }[]
        >`
        select id,payload_digest,sanitized_payload,authentication_metadata,
          received_at::text as received_at from provisioning_events
        where provider_namespace='supplier' and operation_id=${supplierFirst.supplierId}::uuid
          and event_id=${`${supplierFirst.supplierId}:2`}
      `;
        const [higherStateBeforeRepeat] = await observerDb<
          { order_state: unknown; unit_state: string }[]
        >`
        select to_jsonb(orders) as order_state,unit.state as unit_state
        from provisioning_orders orders join provisioning_units unit
          on unit.origin_workspace_id=orders.workspace_id and unit.origin_order_id=orders.id
        where orders.id=${supplierFirst.input.orderId}::uuid
          and unit.external_unit_id=${supplierFirst.unitId}
      `;
        const repeatedHigherClaim = await claimActualSupplierOutcome(
          supplierFirst,
          "same-payload-repeat-control",
        );
        await recordClaimedSupplierOutcome(
          supplierFirst,
          repeatedHigherClaim,
          "2",
          "delivered",
        );
        const [higherEventAfterRepeat] = await observerDb<
          {
            id: string;
            payload_digest: string;
            sanitized_payload: unknown;
            authentication_metadata: unknown;
            received_at: string;
          }[]
        >`
        select id,payload_digest,sanitized_payload,authentication_metadata,
          received_at::text as received_at from provisioning_events
        where provider_namespace='supplier' and operation_id=${supplierFirst.supplierId}::uuid
          and event_id=${`${supplierFirst.supplierId}:2`}
      `;
        const [higherStateAfterRepeat] = await observerDb<
          { order_state: unknown; unit_state: string }[]
        >`
        select to_jsonb(orders) as order_state,unit.state as unit_state
        from provisioning_orders orders join provisioning_units unit
          on unit.origin_workspace_id=orders.workspace_id and unit.origin_order_id=orders.id
        where orders.id=${supplierFirst.input.orderId}::uuid
          and unit.external_unit_id=${supplierFirst.unitId}
      `;
        expect(higherEventAfterRepeat).toEqual(higherEventBeforeRepeat);
        expect(higherStateAfterRepeat).toEqual(higherStateBeforeRepeat);
        await assertRaceOutcome(supplierFirst, "higher", repeatedHigherClaim);
        await expect(
          applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, supplierFirst.input),
            ),
        ).rejects.toThrow(/not authoritative/i);

        const staleSequential = await seedLockOrder(true);
        await recordActualSupplierOutcome(
          staleSequential,
          "0",
          "delivered",
          "sequential-stale",
        );
        const [staleEvent] = await observerDb<
          {
            event_id: string;
            source_version: string;
            processing_status: string;
            processing_reason: string;
          }[]
        >`
        select event_id,source_version,processing_status,processing_reason
        from provisioning_events where provider_namespace='supplier'
          and operation_id=${staleSequential.supplierId}::uuid and source_version='0'
      `;
        expect(staleEvent).toMatchObject({
          event_id: `${staleSequential.supplierId}:0`,
          source_version: "0",
          processing_status: "quarantined",
          processing_reason:
            "supplier source version is stale or not monotonic",
        });

        const digestSequential = await prepareRaceCandidate(
          await seedLockOrder(false),
          "digest",
        );
        const digestClaim = await claimActualSupplierOutcome(
          digestSequential,
          "sequential-digest",
        );
        await recordClaimedSupplierOutcome(
          digestSequential,
          digestClaim,
          "2",
          "rejected",
        );
        await assertRaceOutcome(digestSequential, "digest", digestClaim);

        const supplierRaceCases = ["higher", "stale", "digest"] as const;
        const supplierRaceSchedules = ["R1", "R2", "R3"] as const;
        let supplierRaceOrdinal = 0;
        for (const profile of supplierRaceCases) {
          for (const schedule of supplierRaceSchedules) {
            const candidate = await seedLockOrder(
              supplierRaceOrdinal % 2 === 1,
            );
            supplierRaceOrdinal += 1;
            await runRatifiedSupplierRace(candidate, profile, schedule);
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
        type CancellationFixture = {
          workspaceId: string;
          creatorId: string;
          orderId: string;
          paymentId: string;
          supplierId: string;
          eventId: string;
          unitId: string;
          evidenceRef: string;
          sessionId: string;
          expiresAt: string;
        };
        const cancellationFixture: CancellationFixture = {
          workspaceId: cancellationWorkspaceId,
          creatorId: cancellationCreatorId,
          orderId: cancellationOrderId,
          paymentId: cancellationPaymentId,
          supplierId: cancellationSupplierId,
          eventId: cancellationEventId,
          unitId: cancellationUnitId,
          evidenceRef: cancellationEvidenceRef,
          sessionId: cancellationSessionId,
          expiresAt: cancellationExpiry,
        };
        const seedIndependentCancellationFixture =
          async (): Promise<CancellationFixture> => {
            const target: CancellationFixture = {
              workspaceId: randomUUID(),
              creatorId: randomUUID(),
              orderId: randomUUID(),
              paymentId: randomUUID(),
              supplierId: randomUUID(),
              eventId: randomUUID(),
              unitId: randomUUID(),
              evidenceRef: `cancel-reservation-${randomUUID()}`,
              sessionId: "",
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
            };
            target.sessionId = `cs_test_${target.paymentId.replaceAll("-", "")}`;
            await applicationDb.getDb().transaction(async (tx) => {
              await tx.insert(users).values({
                id: target.creatorId,
                email: `delivery-${target.creatorId}@example.invalid`,
              });
              await tx.insert(identityWorkspaces).values({
                id: target.workspaceId,
                name: "Delivery cancellation first integration",
                ownerUserId: target.creatorId,
              });
              await tx.insert(identityMemberships).values({
                workspaceId: target.workspaceId,
                userId: target.creatorId,
              });
              await tx.insert(provisioningOrders).values({
                id: target.orderId,
                workspaceId: target.workspaceId,
                creatorActorId: target.creatorId,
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
                billingAuthorizationRef: target.sessionId,
                billingAuthorizationExpiresAt: new Date(target.expiresAt),
                fulfillment: "pending",
                payment: "pending",
                recovery: "clear",
                version: 1,
              });
              await tx.insert(provisioningOperations).values([
                {
                  workspaceId: target.workspaceId,
                  orderId: target.orderId,
                  kind: "checkout",
                  operationId: target.paymentId,
                  generation: 1,
                  providerNamespace: "purchase-payment",
                  requestHash: `checkout-${target.orderId}`,
                  dispatchStatus: "queued",
                },
                {
                  workspaceId: target.workspaceId,
                  orderId: target.orderId,
                  kind: "submit",
                  operationId: target.supplierId,
                  generation: 1,
                  providerNamespace: "supplier",
                  requestHash: `supplier-${target.orderId}`,
                  dispatchStatus: "queued",
                },
              ]);
              const [unit] = await tx
                .insert(provisioningUnits)
                .values({
                  id: target.unitId,
                  supplierId: "delivery-verifier-supplier",
                  externalUnitId: `reserved-${target.orderId}`,
                  offerId: fixture.offerId,
                  platform: "tiktok",
                  state: "reserved",
                  sourceEvidenceRef: target.evidenceRef,
                  originWorkspaceId: target.workspaceId,
                  originOrderId: target.orderId,
                })
                .returning();
              if (!unit)
                throw new Error(
                  "Independent cancellation Unit was not inserted",
                );
              await tx.insert(provisioningReservations).values({
                workspaceId: target.workspaceId,
                orderId: target.orderId,
                unitId: unit.id,
                expiresAt: new Date(Date.now() + 60_000),
              });
              await tx.insert(provisioningEvents).values({
                id: target.eventId,
                providerNamespace: "supplier",
                eventId: `supplier-event-${target.supplierId}`,
                payloadDigest: createHash("sha256")
                  .update(target.eventId)
                  .digest("hex"),
                sanitizedPayload: {
                  status: "delivered",
                  evidenceRef: target.evidenceRef,
                  sourceVersion: "1",
                  unitId: unit.externalUnitId,
                  platform: "tiktok",
                },
                evidenceRef: target.evidenceRef,
                authenticationMetadata: {
                  transport: "https",
                  authentication: "supplier_api_bearer",
                },
                operationId: target.supplierId,
                sourceVersion: "1",
                processingStatus: "processed",
              });
              await tx.execute(sql`
            insert into billing_purchase_payments
              (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,
               currency,state,authorized_minor,authorization_expires_at,
               provider,provider_payment_id,evidence_version,checkout_intent_key)
            values(${target.paymentId}::uuid,${target.workspaceId},
              ${target.creatorId}::uuid,${target.orderId}::uuid,1200,
              'USD','authorized',1200,${target.expiresAt},
              'stripe',${target.sessionId},1,${`delivery:${target.paymentId}`})
          `);
            });
            return target;
          };
        const { createDrizzleProvisioningRepository } = await import(
          "./drizzle-provisioning-repository"
        );
        const provisioningRepository = createDrizzleProvisioningRepository(
          applicationDb.getDb() as never,
        );
        let cancellationWriterPid = 0;
        const actualRequestCancellation = async (
          target: CancellationFixture = cancellationFixture,
          pauseAfterWrites?: {
            ready: () => void;
            gate: Promise<void>;
          },
        ) =>
          withServiceWorkspaceMutation(
            serviceCapabilityForCli("provisioning.jobs.run"),
            {
              workspaceId: target.workspaceId,
              initiatorUserId: target.creatorId,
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
                orderId: target.orderId,
                expectedVersion: 1,
                idempotencyKey: `cancel-${target.orderId}-${randomUUID()}`,
                requestHash: `cancel-hash-${target.orderId}`,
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
        registerOwnedTasks(verifierFirst);
        let cancellationWaitsForVerifier:
          | Promise<
              | {
                  result: Awaited<
                    ReturnType<
                      typeof provisioningRepository.requestCancellation
                    >
                  >;
                }
              | { error: unknown }
            >
          | undefined;
        try {
          await awaitSignalOrTaskFailure(
            verifierReady,
            verifierFirst,
            "verifierReady barrier",
          );
          cancellationWaitsForVerifier = actualRequestCancellation().then(
            (result) => ({ result }),
            (error: unknown) => ({ error }),
          );
          registerOwnedTasks(cancellationWaitsForVerifier);
          let cancellationWaitObserved = false;
          const cancelWaitDeadline = workPollDeadline(2_500);
          while (
            performance.now() < cancelWaitDeadline &&
            !cancellationWaitObserved
          ) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[]; query: string }[]
            >`
          select pid,pg_blocking_pids(pid) as blockers,query from pg_stat_activity
          where application_name=${appName} and wait_event_type='Lock'
            and query ilike '%provisioning_orders%'
        `;
            if (activity) await assertRegisteredSession(activity.pid);
            cancellationWaitObserved = Boolean(
              activity?.blockers.some(
                (pid: number | string) => Number(pid) === verifierPid,
              ),
            );
            if (cancellationWaitObserved)
              await assertRegisteredSession(verifierPid);
            if (!cancellationWaitObserved)
              await new Promise((resolve) => setTimeout(resolve, 10));
          }
          try {
            expect(cancellationWaitObserved).toBe(true);
          } finally {
            releaseVerifier();
            barrierReleases.delete(releaseVerifier);
          }
          expect(
            "error" in
              (await awaitWork(
                verifierFirst,
                "cancellation verifier completion",
              )),
          ).toBe(true);
          const cancellationResult = await awaitWork(
            cancellationWaitsForVerifier,
            "requestCancellation completion",
          );
          if ("error" in cancellationResult) throw cancellationResult.error;
          expect(cancellationResult.result.dispatched).toBe(false);
        } finally {
          releaseVerifier();
          barrierReleases.delete(releaseVerifier);
          await awaitWork(verifierFirst, "cancellation verifier cleanup");
          if (cancellationWaitsForVerifier)
            await awaitWork(
              cancellationWaitsForVerifier,
              "requestCancellation cleanup",
            );
        }

        const cancellationFirstFixture =
          await seedIndependentCancellationFixture();
        let signalCancellation!: () => void;
        let releaseCancellation!: () => void;
        const cancellationStaged = new Promise<void>((resolve) => {
          signalCancellation = resolve;
        });
        const cancellationGate = new Promise<void>((resolve) => {
          releaseCancellation = resolve;
        });
        barrierReleases.add(releaseCancellation);
        const actualCancellationFirst = actualRequestCancellation(
          cancellationFirstFixture,
          {
            ready: signalCancellation,
            gate: cancellationGate,
          },
        ).then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
        registerOwnedTasks(actualCancellationFirst);
        let cancellationVerifier:
          | Promise<{ value: unknown } | { error: unknown }>
          | undefined;
        try {
          await awaitSignalOrTaskFailure(
            cancellationStaged,
            actualCancellationFirst,
            "actual requestCancellation staged readiness",
          );
          cancellationVerifier = applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, {
                operationId: cancellationFirstFixture.paymentId,
                workspaceId: cancellationFirstFixture.workspaceId,
                orderId: cancellationFirstFixture.orderId,
                initiatorUserId: cancellationFirstFixture.creatorId,
                supplierEvidenceId: cancellationFirstFixture.eventId,
              }),
            )
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(cancellationVerifier);
          let verifierWaitObserved = false;
          const verifierWaitDeadline = workPollDeadline(2_500);
          while (
            performance.now() < verifierWaitDeadline &&
            !verifierWaitObserved
          ) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[]; query: string }[]
            >`
          select pid,pg_blocking_pids(pid) as blockers,query from pg_stat_activity
          where application_name=${appName} and wait_event_type='Lock'
            and query ilike '%provisioning_orders%'
        `;
            if (activity) await assertRegisteredSession(activity.pid);
            verifierWaitObserved = Boolean(
              activity?.blockers.some(
                (pid: number | string) => Number(pid) === cancellationWriterPid,
              ),
            );
            if (verifierWaitObserved)
              await assertRegisteredSession(cancellationWriterPid);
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
            await awaitWork(
              Promise.all([actualCancellationFirst, cancellationVerifier]),
              "cancellation writer and verifier completion",
            );
          if ("error" in cancellationWriteResult)
            throw cancellationWriteResult.error;
          expect(cancellationWriteResult.result.dispatched).toBe(false);
          expect("error" in cancellationVerifierResult).toBe(true);
        } finally {
          releaseCancellation();
          barrierReleases.delete(releaseCancellation);
          await awaitWork(
            actualCancellationFirst,
            "actual cancellation writer cleanup",
          );
          if (cancellationVerifier)
            await awaitWork(
              cancellationVerifier,
              "actual cancellation verifier cleanup",
            );
        }
        const [cancellationFirstState] = await observerDb<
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
        where orders.id=${cancellationFirstFixture.orderId}::uuid
      `;
        expect(cancellationFirstState).toMatchObject({
          fulfillment_state: "cancelled",
          release_evidence_ref: "local_cancel_before_dispatch",
          unit_state: "available",
          unit_origin_order_id: null,
        });
        expect(cancellationFirstState?.cancel_requested_at).toBeTruthy();
        expect(cancellationFirstState?.reservation_released_at).toBeTruthy();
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
        const collisionForeign = await seedLockOrder(false);
        let pauseCollisionCommit = false;
        let signalCollisionStaged!: () => void;
        let releaseCollision!: () => void;
        let collisionWriterPid = 0;
        let collisionWriterBackendStart = "";
        const collisionStaged = new Promise<void>((resolve) => {
          signalCollisionStaged = resolve;
        });
        const collisionGate = new Promise<void>((resolve) => {
          releaseCollision = resolve;
        });
        barrierReleases.add(releaseCollision);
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
                  const identities = await tx.execute(sql`
                    select pg_backend_pid() as pid,backend_start::text as backend_start
                    from pg_stat_activity where pid=pg_backend_pid()
                  `);
                  collisionWriterPid = Number(identities[0]?.pid);
                  collisionWriterBackendStart = String(
                    identities[0]?.backend_start ?? "",
                  );
                  signalCollisionStaged();
                  await collisionGate;
                }
                return result;
              },
            ),
        );
        const collisionOutboxId = randomUUID();
        const collisionIdempotencyKey = `collision-writer:${collisionForeign.input.orderId}:${collisionOutboxId}`;
        // The real runner claims eligible rows FIFO by created_at. This
        // schema-valid fixture timestamp prioritizes this new tuple ahead of
        // still-pending cancellation work without changing or consuming it.
        await observerDb`
        insert into provisioning_outbox
          (id,event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
        values(${collisionOutboxId}::uuid,${randomUUID()}::uuid,
          ${collisionForeign.input.workspaceId}::uuid,${collisionForeign.input.orderId}::uuid,
          'provisioning.supplier.lookup',${collisionIdempotencyKey},
          ${observerDb.json({ operationId: collisionForeign.supplierId, orderId: collisionForeign.input.orderId })}::jsonb,
          'pending',timestamp with time zone '2000-01-01 00:00:00+00')
      `;
        const [collisionOutboxBeforeClaim] = await observerDb<
          {
            id: string;
            workspace_id: string;
            order_id: string;
            topic: string;
            status: string;
            operation_id: string;
            constructor_priority: boolean;
          }[]
        >`
        select id,workspace_id,order_id,topic,status,payload->>'operationId' as operation_id,
          created_at < now()-interval '1 year' as constructor_priority
        from provisioning_outbox where id=${collisionOutboxId}::uuid
          and idempotency_key=${collisionIdempotencyKey}
      `;
        expect(collisionOutboxBeforeClaim).toEqual({
          id: collisionOutboxId,
          workspace_id: collisionForeign.input.workspaceId,
          order_id: collisionForeign.input.orderId,
          topic: "provisioning.supplier.lookup",
          status: "pending",
          operation_id: collisionForeign.supplierId,
          constructor_priority: true,
        });
        const collisionJob = await collisionRunner.claimNext({
          workerId: `collision-claim-${randomUUID()}`,
          leaseMilliseconds: 30_000,
        });
        expect(collisionJob).toMatchObject({
          kind: "supplier.lookup",
          workspaceId: collisionForeign.input.workspaceId,
          orderId: collisionForeign.input.orderId,
          operationId: collisionForeign.supplierId,
          initiatorUserId: collisionForeign.input.initiatorUserId,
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
        expect(collisionSupplierJob.id).toBe(collisionOutboxId);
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
        registerOwnedTasks(collisionWriter);
        try {
          await awaitSignalOrTaskFailure(
            collisionStaged,
            collisionWriter,
            "cross-workspace writer pre-commit readiness",
          );
          const collisionBlockedB = applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, collisionOrigin.input),
            )
            .then(
              () => ({ accepted: true as const }),
              (error: unknown) => ({ accepted: false as const, error }),
            );
          registerOwnedTasks(collisionBlockedB);
          let collisionWaitObserved = false;
          const collisionWaitDeadline = workPollDeadline(2_500);
          try {
            while (performance.now() < collisionWaitDeadline) {
              const [activity] = await observerDb<
                {
                  pid: number;
                  backend_start: string;
                  application_name: string;
                  blockers: number[];
                  query: string;
                }[]
              >`
            select pid,backend_start::text as backend_start,application_name,
              pg_blocking_pids(pid) as blockers,query
            from pg_stat_activity
            where application_name=${appName} and wait_event_type='Lock'
              and pid<>pg_backend_pid()
            order by query_start desc limit 1
          `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (
                activity &&
                activity.application_name === appName &&
                activity.query.includes("provisioning_units") &&
                activity.blockers.includes(collisionWriterPid)
              ) {
                await assertRegisteredSession(activity.pid);
                await assertRegisteredSession(collisionWriterPid);
                expect(
                  ownedSessions.get(collisionWriterPid)?.backendStart,
                ).toBe(collisionWriterBackendStart);
                collisionWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(collisionWaitObserved).toBe(true);
          } finally {
            releaseCollision();
            barrierReleases.delete(releaseCollision);
            pauseCollisionCommit = false;
          }
          const collisionResult = await awaitWork(
            collisionWriter,
            "cross-workspace writer completion",
          );
          if (!collisionResult.committed) throw collisionResult.error;
          expect(
            (await awaitWork(collisionBlockedB, "cross-workspace B completion"))
              .accepted,
          ).toBe(false);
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
        } finally {
          releaseCollision();
          barrierReleases.delete(releaseCollision);
          pauseCollisionCommit = false;
        }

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
            'provisioning_outbox', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_outbox row where workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid),
            'events', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_events row where operation_id=${supplierOperationId}::uuid),
            'reservations', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_reservations row where order_id=${orderId}::uuid),
            'units', (select jsonb_agg(to_jsonb(row) order by id) from provisioning_units row where origin_order_id=${orderId}::uuid),
            'audit', (select jsonb_agg(to_jsonb(row) order by id) from identity_audit_events row where workspace_id=${workspaceId}::uuid)
          ) as state
        `;
          return snapshot.state;
        };
        const billingBeforeRollback = await wholeBillingSnapshot();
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
        expect(rejectingFetch).toHaveBeenCalledTimes(0);

        const providerFetch = vi.fn(
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            const method = init?.method ?? "GET";
            const requestLabel = `${method} ${url.pathname}`;
            providerCallTrace.push(requestLabel);
            try {
              if (url.origin !== "https://api.stripe.com")
                throw new Error("Unexpected external request origin");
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
                    id: "ch_deliveryverifier",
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
                const registeredApplicationPids = [...ownedSessions]
                  .filter(
                    ([, identity]) => identity.applicationName === appName,
                  )
                  .map(([pid]) => pid);
                if (registeredApplicationPids.length === 0)
                  throw new Error(
                    "No exact application backends were registered",
                  );
                for (const pid of registeredApplicationPids)
                  await assertRegisteredSession(pid);
                const activeProofLocks = await observerDb<{ count: number }[]>`
              select count(*)::int as count
              from pg_locks lock
              join pg_stat_activity activity on activity.pid=lock.pid
              where activity.pid=any(${registeredApplicationPids}::int[])
                and activity.application_name=${appName}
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
                  throw new Error(
                    "Refund targeted an unexpected payment intent",
                  );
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
            } catch (error) {
              providerStubFailures.push(
                `${requestLabel}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
              );
              throw error;
            }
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
          const [c1aStartState] = await observerDb<
            {
              payment_state: string;
              evidence_version: number;
              order_payment_state: string;
              recovery_state: string;
              fulfillment_state: string;
              checkout_dispatch: string;
              submit_dispatch: string;
              event_status: string;
              unit_state: string;
            }[]
          >`
          select payment.state as payment_state,payment.evidence_version,
            orders.payment_state as order_payment_state,orders.recovery_state,
            orders.fulfillment_state,checkout.dispatch_status as checkout_dispatch,
            submit.dispatch_status as submit_dispatch,event.processing_status as event_status,
            unit.state as unit_state
          from billing_purchase_payments payment
          join provisioning_orders orders on orders.id=payment.order_id
          join provisioning_operations checkout on checkout.order_id=orders.id
            and checkout.kind='checkout' and checkout.generation=1
          join provisioning_operations submit on submit.order_id=orders.id
            and submit.kind='submit' and submit.generation=1
          join provisioning_events event on event.id=${eventId}::uuid
          join provisioning_units unit on unit.origin_order_id=orders.id
            and unit.origin_workspace_id=orders.workspace_id
          where payment.operation_id=${paymentId}::uuid and orders.id=${orderId}::uuid
        `;
          expect(c1aStartState).toEqual({
            payment_state: "authorized",
            evidence_version: 4,
            order_payment_state: "pending",
            recovery_state: "clear",
            fulfillment_state: "fulfilled",
            checkout_dispatch: "confirmed",
            submit_dispatch: "confirmed",
            event_status: "processed",
            unit_state: "delivered",
          });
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
          let c1aAttempt: unknown;
          const c1aProviderTraceOffset = providerCallTrace.length;
          const c1aStubFailureOffset = providerStubFailures.length;
          try {
            c1aAttempt = await holdPaymentAndObserve(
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
          if (!c1aFailureCount?.is_called) {
            const diagnostic = new Error(
              `C1a capture stopped before its expected paid-state trigger; POST count=${capturePostCount}; action result=${c1aAttempt instanceof Error ? `${c1aAttempt.name}: ${c1aAttempt.message}` : String(c1aAttempt)}; provider requests=${JSON.stringify(providerCallTrace.slice(c1aProviderTraceOffset))}; provider stub failures=${JSON.stringify(providerStubFailures.slice(c1aStubFailureOffset))}; initial tuple=${JSON.stringify(c1aStartState)}`,
            );
            throw new Error(diagnostic.message, {
              cause: c1aAttempt instanceof Error ? c1aAttempt : diagnostic,
            });
          }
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
          barrierReleases.add(releaseC1bUnit);
          let c1bUnitHolderPid = 0;
          const c1bUnitReached = new Promise<void>((resolve) => {
            signalC1bUnit = resolve;
          });
          const c1bUnitHolder = barrierDb.begin(async (tx) => {
            const [unit] = await tx<{ id: string; pid: number }[]>`
            select id,pg_backend_pid() as pid from provisioning_units where id=${c1bUnit.id}::uuid
            for update
          `;
            c1bUnitHolderPid = Number(unit?.pid);
            if (!unit)
              throw new Error("C1b Unit lock holder missed its exact Unit");
            signalC1bUnit();
            await c1bUnitGate;
          });
          registerOwnedTasks(c1bUnitHolder);
          await awaitSignalOrTaskFailure(
            c1bUnitReached,
            c1bUnitHolder,
            "c1bUnitReached barrier",
          );
          const c1bVerifier = applicationDb
            .getDb()
            .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(c1bVerifier);
          let c1bVerifierPid: number | undefined;
          let c1bVerifierBlockers: number[] = [];
          const c1bVerifierDeadline = workPollDeadline(3_000);
          while (performance.now() < c1bVerifierDeadline) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[] }[]
            >`
            select pid,pg_blocking_pids(pid) as blockers from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
            if (activity) {
              await assertRegisteredSession(activity.pid);
              c1bVerifierPid = activity.pid;
              c1bVerifierBlockers = activity.blockers;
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
            registerOwnedTasks(c1bRun);
            const c1bWaitDeadline = workPollDeadline(3_000);
            while (performance.now() < c1bWaitDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (activity?.blockers.includes(c1bVerifierPid ?? -1)) {
                await assertRegisteredSession(c1bVerifierPid ?? -1);
                expect(c1bVerifierBlockers).toContain(c1bUnitHolderPid);
                await assertRegisteredSession(c1bUnitHolderPid);
                c1bPaymentWait = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(c1bPaymentWait).toBe(true);
          } finally {
            releaseC1bUnit();
            barrierReleases.delete(releaseC1bUnit);
            await awaitWork(c1bUnitHolder, "C1b Unit holder settlement");
          }
          expect(
            await awaitWork(c1bVerifier, "C1b verifier completion"),
          ).toMatchObject({
            result: {
              verified: true,
              operationId: paymentId,
              orderId,
            },
          });
          const c1bResult = await awaitWork(
            c1bRun!,
            "C1b reconciliation completion",
          );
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
          const c1bProviderIntent = `pi_test${c1bProviderSuffix}`;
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
            registerOwnedTasks(c1bFirstRun);
            let c1bFirstPid: number | undefined;
            const c1bFirstDeadline = workPollDeadline(3_000);
            while (performance.now() < c1bFirstDeadline) {
              const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity where application_name=${appName}
                and query ilike '%update billing_purchase_payments set state%'
              order by query_start desc limit 1
            `;
              if (activity) {
                await assertRegisteredSession(activity.pid);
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
            registerOwnedTasks(c1bFirstVerifier);
            let c1bFirstWaitObserved = false;
            const c1bFirstWaitDeadline = workPollDeadline(1_500);
            while (performance.now() < c1bFirstWaitDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (activity?.blockers.includes(c1bFirstPid ?? -1)) {
                await assertRegisteredSession(c1bFirstPid ?? -1);
                c1bFirstWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(c1bFirstWaitObserved).toBe(true);
            expect(
              "error" in
                (await awaitWork(
                  c1bFirstVerifier,
                  "C1b-first verifier completion",
                )),
            ).toBe(true);
            const c1bFirstOutcome = await awaitWork(
              c1bFirstRun!,
              "C1b-first reconciliation completion",
            );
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
            if (c1bFirstRun) await awaitWork(c1bFirstRun, "C1b-first cleanup");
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
          const successfulC1aIntent = `pi_test${successfulC1aSuffix}`;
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
          // The capture-lookup handoff carries the capture effect's request ID;
          // the projection reader matches that ID against the persisted effect.
          const projectionOperationId = captureRequestId;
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
          // Fixture-only replay for the two immediate projection-race schedules,
          // while the capture is paid and no refund or quarantine hold exists.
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
            const [paymentBeforeReset] = await observerDb<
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
            from billing_purchase_payments
            where operation_id=${paymentId}::uuid and order_id=${orderId}::uuid
          `;
            expect(orderBeforeReset?.payment_state).toBe("confirmed");
            expect(orderBeforeReset?.recovery_state).toBe("clear");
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
            expect(paymentBeforeReset).toEqual({
              state: "paid",
              paid_minor: "1200",
              refunded_minor: "0",
              pending_refund_minor: "0",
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
          // Replay the lookup after supplier digest quarantine. Requeue only the
          // handoff/outbox; keep the resulting order hold and Billing evidence.
          const requeueProjectionPreservingHold = async () => {
            const readReplayState = async () => {
              const [state] = await observerDb<
                {
                  order_payment_state: string;
                  order_recovery_state: string;
                  order_version: number;
                  payment_state: string;
                  paid_minor: string;
                  refunded_minor: string;
                  pending_refund_minor: string;
                  evidence_version: number;
                  event_status: string;
                  operation_status: string;
                  operation_lease_owner: string | null;
                  operation_lease_until: Date | null;
                  operation_attempts: number;
                  operation_fence: number;
                  outbox_status: string;
                  outbox_event_id: string;
                  outbox_lease_owner: string | null;
                  outbox_lease_until: Date | null;
                  outbox_delivered_at: Date | null;
                  outbox_next_attempt_at: Date | null;
                  payload_operation_id: string;
                }[]
              >`
              select orders.payment_state as order_payment_state,
                orders.recovery_state as order_recovery_state,
                orders.version as order_version,
                payment.state as payment_state,
                payment.paid_minor::text as paid_minor,
                payment.refunded_minor::text as refunded_minor,
                payment.pending_refund_minor::text as pending_refund_minor,
                payment.evidence_version,event.processing_status as event_status,
                operation.dispatch_status as operation_status,
                operation.lease_owner as operation_lease_owner,
                operation.lease_until as operation_lease_until,
                operation.attempts as operation_attempts,
                operation.fence_version as operation_fence,
                outbox.status as outbox_status,
                outbox.event_id::text as outbox_event_id,
                outbox.lease_owner as outbox_lease_owner,
                outbox.lease_until as outbox_lease_until,
                outbox.delivered_at as outbox_delivered_at,
                outbox.next_attempt_at as outbox_next_attempt_at,
                outbox.payload->>'operationId' as payload_operation_id
              from provisioning_orders orders
              join billing_purchase_payments payment
                on payment.order_id=orders.id
                -- billing_purchase_payments.workspace_id is text in 0010_billing.sql.
                and payment.workspace_id=orders.workspace_id::text
              join provisioning_events event
                on event.id=${eventId}::uuid
                and event.operation_id=${supplierOperationId}::uuid
                and event.provider_namespace='supplier'
              join provisioning_operations operation
                on operation.operation_id=${projectionOperationId}::uuid
                and operation.workspace_id=orders.workspace_id
                and operation.order_id=orders.id
              join provisioning_outbox outbox
                on outbox.id=${projectionOutboxId}::uuid
                and outbox.workspace_id=orders.workspace_id
                and outbox.order_id=orders.id
              where orders.id=${orderId}::uuid
                and orders.workspace_id=${workspaceId}::uuid
                and payment.operation_id=${paymentId}::uuid
                and payment.workspace_id=${workspaceId}
            `;
              if (!state)
                throw new Error(
                  "Historical capture hold replay tuple disappeared",
                );
              return state;
            };
            const before = await readReplayState();
            expect(before).toMatchObject({
              order_payment_state: "pending",
              order_recovery_state: "reconciliation_required",
              payment_state: "partially_refunded",
              paid_minor: "1200",
              refunded_minor: "500",
              pending_refund_minor: "0",
              event_status: "quarantined",
              operation_status: "confirmed",
              operation_lease_owner: null,
              operation_lease_until: null,
              outbox_status: "delivered",
              outbox_lease_owner: null,
              outbox_lease_until: null,
              outbox_delivered_at: expect.any(Date),
              payload_operation_id: projectionOperationId,
            });
            await observerDb.begin(async (tx) => {
              const [operationReset] = await tx<{ operation_id: string }[]>`
              update provisioning_operations set dispatch_status='unknown',
                lease_owner=null,lease_until=null,attempts=0
              where operation_id=${projectionOperationId}::uuid
                and workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid
                and kind='handoff' and provider_namespace='purchase-payment'
                and dispatch_status='confirmed'
              returning operation_id::text as operation_id
            `;
              expect(operationReset?.operation_id).toBe(projectionOperationId);
              const [outboxReset] = await tx<{ id: string }[]>`
              update provisioning_outbox set status='pending',delivered_at=null,
                lease_owner=null,lease_until=null,next_attempt_at=null
              where id=${projectionOutboxId}::uuid
                and idempotency_key=${projectionOutboxKey}
                and workspace_id=${workspaceId}::uuid and order_id=${orderId}::uuid
                and topic='provisioning.payment.capture_lookup' and status='delivered'
                and payload->>'operationId'=${projectionOperationId}
              returning id::text as id
            `;
              expect(outboxReset?.id).toBe(projectionOutboxId);
            });
            const after = await readReplayState();
            expect(after).toEqual({
              ...before,
              operation_status: "unknown",
              operation_lease_owner: null,
              operation_lease_until: null,
              operation_attempts: 0,
              outbox_status: "pending",
              outbox_lease_owner: null,
              outbox_lease_until: null,
              outbox_delivered_at: null,
              outbox_next_attempt_at: null,
            });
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
          barrierReleases.add(releaseVerifierUnit);
          let verifierUnitHolderPid = 0;
          const verifierUnitReached = new Promise<void>((resolve) => {
            signalVerifierUnit = resolve;
          });
          const verifierUnitHolder = barrierDb.begin(async (tx) => {
            const [unit] = await tx<{ id: string; pid: number }[]>`
            select id,pg_backend_pid() as pid from provisioning_units where id=${projectionUnit.id}::uuid
            for update
          `;
            verifierUnitHolderPid = Number(unit?.pid);
            if (!unit)
              throw new Error("Projection Unit holder missed its exact Unit");
            signalVerifierUnit();
            await verifierUnitGate;
          });
          registerOwnedTasks(verifierUnitHolder);
          await awaitSignalOrTaskFailure(
            verifierUnitReached,
            verifierUnitHolder,
            "verifierUnitReached barrier",
          );
          const verifierFirst = applicationDb
            .getDb()
            .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(verifierFirst);
          let verifierUnitWaiter:
            | { pid: number; blockers: number[] }
            | undefined;
          const verifierUnitDeadline = workPollDeadline(3_000);
          try {
            while (performance.now() < verifierUnitDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock' and query ilike '%provisioning_units%'
              order by query_start desc limit 1
            `;
              if (activity) {
                await assertRegisteredSession(activity.pid);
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
            registerOwnedTasks(projectionBehindVerifier);
            let projectionWaitObserved = false;
            const projectionWaitDeadline = workPollDeadline(3_000);
            try {
              while (performance.now() < projectionWaitDeadline) {
                const [activity] = await observerDb<
                  { pid: number; blockers: number[] }[]
                >`
                select pid,pg_blocking_pids(pid) as blockers
                from pg_stat_activity where application_name=${appName}
                  and wait_event_type='Lock'
                  and query ilike '%from billing_purchase_payments%'
                order by query_start desc limit 1
              `;
                if (activity) await assertRegisteredSession(activity.pid);
                if (
                  activity?.blockers.includes(verifierUnitWaiter?.pid ?? -1) &&
                  verifierUnitWaiter?.blockers.includes(verifierUnitHolderPid)
                ) {
                  await assertRegisteredSession(verifierUnitWaiter?.pid ?? -1);
                  await assertRegisteredSession(verifierUnitHolderPid);
                  projectionWaitObserved = true;
                  break;
                }
                await new Promise((resolve) => setTimeout(resolve, 10));
              }
              expect(projectionWaitObserved).toBe(true);
            } finally {
              releaseVerifierUnit();
              await awaitWork(
                verifierUnitHolder,
                "projection Unit holder settlement",
              );
            }
            expect(
              "error" in
                (await awaitWork(
                  verifierFirst,
                  "projection verifier completion",
                )),
            ).toBe(true);
            expect(
              await awaitWork(
                projectionBehindVerifier,
                "projection behind verifier completion",
              ),
            ).toEqual({
              result: { disposition: "completed", outcome: "paid" },
            });
            expect(providerFetch).toHaveBeenCalledTimes(
              projectionRequestOffset,
            );
          } finally {
            releaseVerifierUnit();
            barrierReleases.delete(releaseVerifierUnit);
            await awaitWork(
              verifierUnitHolder,
              "projection Unit holder cleanup",
            );
            await awaitWork(verifierFirst, "projection verifier cleanup");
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
            registerOwnedTasks(projectionFirstOutcome);
            let projectionBackendPid: number | undefined;
            const projectionBackendDeadline = workPollDeadline(3_000);
            while (performance.now() < projectionBackendDeadline) {
              const [activity] = await observerDb<
                { pid: number; backend_start: string; query: string }[]
              >`
              select activity.pid,activity.backend_start::text as backend_start,
                activity.query
              from pg_stat_activity activity
              join pg_database db on db.oid=activity.datid
              where activity.application_name=${appName}
                and db.datname=${TARGET}
                and activity.state='active'
                and activity.query ~* '^[[:space:]]*update[[:space:]]+provisioning_orders[[:space:]]+set[[:space:]]+payment_state[[:space:]]*='
              order by query_start desc limit 1
            `;
              if (activity) {
                await assertRegisteredSession(activity.pid);
                expect(activity.backend_start).toBe(
                  ownedSessions.get(activity.pid)?.backendStart,
                );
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
            registerOwnedTasks(blockedVerifier);
            let verifierWaitObserved = false;
            const verifierWaitDeadline = workPollDeadline(1_500);
            while (performance.now() < verifierWaitDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (activity?.blockers.includes(projectionBackendPid ?? -1)) {
                await assertRegisteredSession(projectionBackendPid ?? -1);
                verifierWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(verifierWaitObserved).toBe(true);
            expect(
              "error" in
                (await awaitWork(
                  blockedVerifier,
                  "projection-first verifier completion",
                )),
            ).toBe(true);
            expect(
              await awaitWork(
                projectionFirstOutcome!,
                "projection-first result completion",
              ),
            ).toEqual({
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
            if (projectionFirstOutcome)
              await awaitWork(
                projectionFirstOutcome,
                "projection-first cleanup",
              );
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

          // Synthetic pending-order replay for the refund/verifier lock race;
          // keep the paid Billing evidence authoritative and verify the prior
          // projected tuple before applying this fixture-only state setup.
          const [beforeRefundReplayOrder] = await observerDb<
            { payment_state: string; recovery_state: string }[]
          >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}::uuid and workspace_id=${workspaceId}::uuid
        `;
          expect(beforeRefundReplayOrder).toEqual({
            payment_state: "confirmed",
            recovery_state: "clear",
          });
          await observerDb`
          update provisioning_orders set payment_state='pending',recovery_state='clear'
          where id=${orderId}::uuid
        `;
          const [refundReplayOrder] = await observerDb<
            { payment_state: string; recovery_state: string }[]
          >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}::uuid and workspace_id=${workspaceId}::uuid
        `;
          expect(refundReplayOrder).toEqual({
            payment_state: "pending",
            recovery_state: "clear",
          });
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
          barrierReleases.add(releaseRefundVerifier);
          const refundVerifierReached = new Promise<void>((resolve) => {
            signalRefundVerifier = resolve;
          });
          let refundVerifierUnitPid = 0;
          const refundVerifierUnitHolder = barrierDb.begin(async (tx) => {
            const [pid] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid
          `;
            refundVerifierUnitPid = Number(pid?.pid);
            await tx`
            select id from provisioning_units where id=${refundUnit.id}::uuid
            for update
          `;
            signalRefundVerifier();
            await refundVerifierGate;
            return pid.pid;
          });
          registerOwnedTasks(refundVerifierUnitHolder);
          await awaitSignalOrTaskFailure(
            refundVerifierReached,
            refundVerifierUnitHolder,
            "refundVerifierReached barrier",
          );
          const refundVerifier = applicationDb
            .getDb()
            .transaction((tx) => verifyProvisioningDeliveryOnAppTx(tx, input))
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(refundVerifier);
          let refundVerifierPid: number | undefined;
          let refundVerifierBlockers: number[] = [];
          const refundVerifierDeadline = workPollDeadline(3_000);
          while (performance.now() < refundVerifierDeadline) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[] }[]
            >`
            select pid,pg_blocking_pids(pid) as blockers from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_units%'
            order by query_start desc limit 1
          `;
            if (activity) {
              await assertRegisteredSession(activity.pid);
              refundVerifierPid = activity.pid;
              refundVerifierBlockers = activity.blockers;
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
          registerOwnedTasks(refundWaitingBehindVerifier);
          let refundPaymentWaitObserved = false;
          const refundPaymentDeadline = workPollDeadline(3_000);
          try {
            while (performance.now() < refundPaymentDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (
                activity?.blockers.includes(refundVerifierPid ?? -1) &&
                refundVerifierBlockers.includes(refundVerifierUnitPid)
              ) {
                await assertRegisteredSession(refundVerifierPid ?? -1);
                await assertRegisteredSession(refundVerifierUnitPid);
                refundPaymentWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(refundPaymentWaitObserved).toBe(true);
          } finally {
            releaseRefundVerifier();
            barrierReleases.delete(releaseRefundVerifier);
            await awaitWork(
              refundVerifierUnitHolder,
              "refund Unit holder settlement",
            );
          }
          const refundVerifierResult = await awaitWork(
            refundVerifier,
            "refund verifier completion",
          );
          expect("error" in refundVerifierResult).toBe(true);
          const partialRefund = await awaitWork(
            refundWaitingBehindVerifier,
            "partial refund behind verifier completion",
          );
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
          // Keep the later real global claimNext focused on this explicitly
          // constructed quarantine tuple; older pending cancellation work stays
          // intact and is neither marked complete nor treated as executed.
          await observerDb`
          update provisioning_operations set dispatch_status='unknown',
            lease_owner=null,lease_until=null
          where operation_id=${supplierOperationId}::uuid
        `;
          await observerDb`
          insert into provisioning_outbox
            (id,event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
          values(${mainQuarantineOutboxId}::uuid,${randomUUID()}::uuid,
            ${workspaceId}::uuid,${orderId}::uuid,'provisioning.supplier.lookup',
            ${`delivery-verifier-main-quarantine:${mainQuarantineOutboxId}`},
            ${observerDb.json({ operationId: supplierOperationId, orderId })}::jsonb,
            'pending',timestamp with time zone '1999-01-01 00:00:00+00')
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

          await requeueProjectionPreservingHold();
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
            registerOwnedTasks(fullRefundAttempt);
            let refundReservationPid: number | undefined;
            const refundReservationDeadline = workPollDeadline(3_000);
            while (performance.now() < refundReservationDeadline) {
              const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity
              where application_name=${appName}
                and query ilike '%update billing_purchase_payments set pending_refund_minor%'
              order by query_start desc limit 1
            `;
              if (activity) {
                await assertRegisteredSession(activity.pid);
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
            registerOwnedTasks(refundFirstVerifier);
            let refundFirstVerifierWait = false;
            const refundFirstVerifierDeadline = workPollDeadline(1_500);
            while (performance.now() < refundFirstVerifierDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (activity?.blockers.includes(refundReservationPid ?? -1)) {
                await assertRegisteredSession(refundReservationPid ?? -1);
                refundFirstVerifierWait = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(refundFirstVerifierWait).toBe(true);
            expect(
              "error" in
                (await awaitWork(
                  refundFirstVerifier,
                  "refund-first verifier completion",
                )),
            ).toBe(true);
            const fullRefund = await awaitWork(
              fullRefundAttempt,
              "full refund after refund-first verifier rejection",
            );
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
            if (fullRefundAttempt)
              await awaitWork(fullRefundAttempt, "full refund cleanup drain");
            await observerDb.unsafe(
              "drop trigger pause_delivery_refund_reservation_trigger on billing_purchase_payments",
            );
            await observerDb.unsafe(
              "drop function pause_delivery_refund_reservation()",
            );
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
          const [heldAfterFullRefund] = await observerDb<
            { payment_state: string; recovery_state: string }[]
          >`
          select payment_state,recovery_state from provisioning_orders
          where id=${orderId}::uuid and workspace_id=${workspaceId}::uuid
        `;
          expect(heldAfterFullRefund).toEqual({
            payment_state: "pending",
            recovery_state: "reconciliation_required",
          });

          const cancelBFirst = await seedLockOrder(false);
          const cancelFirst = await seedLockOrder(true);
          const registerProviderPayment = (operationId: string) => {
            const suffix = operationId.replaceAll("-", "");
            const session = `cs_test_${suffix}`;
            const intent = `pi_test${suffix}`;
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
          const issueCandidateContext = async (candidate: RaceCandidate) =>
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
          barrierReleases.add(releaseCancelOrder);
          const cancelOrderReached = new Promise<void>((resolve) => {
            signalCancelOrder = resolve;
          });
          let cancelOrderHolderPid = 0;
          const cancelOrderHolder = barrierDb.begin(async (tx) => {
            const [pid] = await tx<{ pid: number }[]>`
            select pg_backend_pid() as pid from provisioning_orders
            where id=${cancelBFirst.input.orderId}::uuid for update
          `;
            cancelOrderHolderPid = Number(pid?.pid);
            signalCancelOrder();
            await cancelOrderGate;
            return pid.pid;
          });
          registerOwnedTasks(cancelOrderHolder);
          await awaitSignalOrTaskFailure(
            cancelOrderReached,
            cancelOrderHolder,
            "cancelOrderReached barrier",
          );
          const cancelBVerifier = applicationDb
            .getDb()
            .transaction((tx) =>
              verifyProvisioningDeliveryOnAppTx(tx, cancelBFirst.input),
            )
            .then(
              (result) => ({ result }),
              (error: unknown) => ({ error }),
            );
          registerOwnedTasks(cancelBVerifier);
          let cancelBVerifierPid: number | undefined;
          let cancelBVerifierBlockers: number[] = [];
          const cancelBVerifierDeadline = workPollDeadline(3_000);
          while (performance.now() < cancelBVerifierDeadline) {
            const [activity] = await observerDb<
              { pid: number; blockers: number[] }[]
            >`
            select pid,pg_blocking_pids(pid) as blockers from pg_stat_activity where application_name=${appName}
              and wait_event_type='Lock' and query ilike '%provisioning_orders%'
            order by query_start desc limit 1
          `;
            if (activity) {
              await assertRegisteredSession(activity.pid);
              cancelBVerifierPid = activity.pid;
              cancelBVerifierBlockers = activity.blockers;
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
          registerOwnedTasks(cancelWaitingBehindVerifier);
          let cancellationPaymentWaitObserved = false;
          const cancellationPaymentDeadline = workPollDeadline(3_000);
          try {
            while (performance.now() < cancellationPaymentDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (
                activity?.blockers.includes(cancelBVerifierPid ?? -1) &&
                cancelBVerifierBlockers.includes(cancelOrderHolderPid)
              ) {
                await assertRegisteredSession(cancelBVerifierPid ?? -1);
                await assertRegisteredSession(cancelOrderHolderPid);
                cancellationPaymentWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(cancellationPaymentWaitObserved).toBe(true);
          } finally {
            releaseCancelOrder();
            barrierReleases.delete(releaseCancelOrder);
            await awaitWork(
              cancelOrderHolder,
              "cancel Order holder settlement",
            );
          }
          const cancelBProof = await awaitWork(
            cancelBVerifier,
            "cancel B verifier completion",
          );
          expect(cancelBProof).toMatchObject({
            result: {
              verified: true,
              operationId: cancelBFirst.paymentId,
              orderId: cancelBFirst.input.orderId,
            },
          });
          expect(
            await awaitWork(
              cancelWaitingBehindVerifier,
              "cancel behind verifier completion",
            ),
          ).toMatchObject({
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
            registerOwnedTasks(cancelFirstAttempt);
            let cancelPaymentUpdatePid: number | undefined;
            const cancelPaymentUpdateDeadline = workPollDeadline(3_000);
            while (performance.now() < cancelPaymentUpdateDeadline) {
              const [activity] = await observerDb<{ pid: number }[]>`
              select pid from pg_stat_activity where application_name=${appName}
                and query ilike '%update billing_purchase_payments set state%'
              order by query_start desc limit 1
            `;
              if (activity) {
                await assertRegisteredSession(activity.pid);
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
            registerOwnedTasks(cancelFirstVerifier);
            let cancelFirstWaitObserved = false;
            const cancelFirstWaitDeadline = workPollDeadline(1_500);
            while (performance.now() < cancelFirstWaitDeadline) {
              const [activity] = await observerDb<
                { pid: number; blockers: number[] }[]
              >`
              select pid,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where application_name=${appName}
                and wait_event_type='Lock'
                and query ilike '%from billing_purchase_payments%'
              order by query_start desc limit 1
            `;
              if (activity) await assertRegisteredSession(activity.pid);
              if (activity?.blockers.includes(cancelPaymentUpdatePid ?? -1)) {
                await assertRegisteredSession(cancelPaymentUpdatePid ?? -1);
                cancelFirstWaitObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(cancelFirstWaitObserved).toBe(true);
            expect(
              "error" in
                (await awaitWork(
                  cancelFirstVerifier,
                  "cancel-first verifier completion",
                )),
            ).toBe(true);
            const canceled = await awaitWork(
              cancelFirstAttempt!,
              "cancel-first action completion",
            );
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
            if (cancelFirstAttempt)
              await awaitWork(cancelFirstAttempt, "cancel-first cleanup");
          }
          expect(cancelPostCount - cancelFirstPostOffset).toBe(1);
          expect(cancelPostCount).toBe(2);
          expect(cancelBFirstProvider.session).toMatch(/^cs_test_/);
          expect(cancelFirstProvider.intent).toMatch(/^pi_test/);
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
