import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

export const PLAN_SHA256 =
  "ce27803555a95affeaf13cd3a4e4b88f7fb5b5f2b2ad976fdd90b5ebde10fd26";
export const PLAN_COMMIT = "92cc9c13f683d7095a3df1dabb68b1be5f40bab8";
export const SOURCE_BASE_COMMIT = "3e315a53d65dcd17addef5d2551b5226a2949881";
export const TARGET = Object.freeze({
  host: "127.0.0.1",
  port: 55432,
  database: "slowlane_test_mvp_pilot_fresh_20261029",
  role: "slowlane_test",
});

export const CANONICAL_SQL = Object.freeze([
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
] as const);

export const INHERITED_METADATA = Object.freeze([
  [
    "meta/0000_snapshot.json",
    "1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb",
  ],
  [
    "meta/0001_snapshot.json",
    "b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602",
  ],
  [
    "meta/0002_snapshot.json",
    "ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e",
  ],
  [
    "meta/_journal.json",
    "a497cd30c33f01914c9e5e87e483cb6e6833a0c0888012f2c7a7cf22d8d90a1b",
  ],
] as const);

const supportPaths = [
  "apps/web/scripts/recovery/mvp-pilot-test-authority.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-catalog.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.test.ts",
  "apps/web/scripts/recovery/vitest.mvp-pilot-native.config.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-schema.sql",
  "apps/web/src/modules/billing/infrastructure/pilot-schema.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-repository.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-runtime.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-runtime.test.ts",
  "apps/web/src/modules/billing/infrastructure/pilot.postgres.integration.test.ts",
  "apps/web/src/modules/billing/application/pilot-service.ts",
  "apps/web/src/modules/billing/application/pilot-enrollment-lock.ts",
  "apps/web/src/modules/billing/application/pilot-ports.ts",
  "apps/web/src/modules/billing/presentation/pilot-summary.ts",
  "apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/route.ts",
  "apps/web/src/lib/db/schema.ts",
  "apps/web/src/lib/db/index.ts",
  "apps/web/src/lib/audit.ts",
  "apps/web/package.json",
  "package.json",
  "pnpm-lock.yaml",
  "apps/web/src/modules/users/infrastructure/schema.ts",
  "apps/web/src/modules/identity/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/media-schema.ts",
  "apps/web/src/modules/intelligence/infrastructure/schema.ts",
  "apps/web/src/modules/planning/infrastructure/schema.ts",
  "apps/web/src/modules/creative/infrastructure/schema.ts",
  "apps/web/src/modules/publishing/infrastructure/schema.ts",
  "apps/web/src/modules/advertising/infrastructure/schema.ts",
  "apps/web/src/modules/performance/infrastructure/schema.ts",
  "apps/web/src/modules/provisioning/infrastructure/schema.ts",
] as const;
const b2Paths = [
  "apps/web/src/modules/identity/application/core.ts",
  "apps/web/src/modules/identity/application/pilot-enrollment.ts",
  "apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/enroll/route.ts",
  "apps/web/src/modules/identity/application/pilot-enrollment.postgres.integration.test.ts",
] as const;
const readOnlyClosurePaths = [
  "apps/web/src/lib/api/contracts.ts",
  "apps/web/src/lib/api/errors.ts",
  "apps/web/src/lib/auth/actor.ts",
  "apps/web/src/lib/auth/workspace.ts",
  "apps/web/src/lib/jobs/service.ts",
  "apps/web/src/modules/billing/domain/pilot-accounting.ts",
  "apps/web/src/modules/billing/domain/pilot-policy.ts",
  "apps/web/src/modules/identity/domain/ids.ts",
  "packages/env/src/server-env.ts",
] as const;

const canonicalPaths = CANONICAL_SQL.map(
  ([name]) => `apps/web/drizzle/${name}`,
);
const metadataPaths = INHERITED_METADATA.map(
  ([name]) => `apps/web/drizzle/${name}`,
);
const modelPaths = [
  "apps/web/src/modules/users/infrastructure/schema.ts",
  "apps/web/src/modules/identity/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/media-schema.ts",
  "apps/web/src/modules/intelligence/infrastructure/schema.ts",
  "apps/web/src/modules/planning/infrastructure/schema.ts",
  "apps/web/src/modules/creative/infrastructure/schema.ts",
  "apps/web/src/modules/publishing/infrastructure/schema.ts",
  "apps/web/src/modules/advertising/infrastructure/schema.ts",
  "apps/web/src/modules/performance/infrastructure/schema.ts",
  "apps/web/src/modules/billing/infrastructure/schema.ts",
  "apps/web/src/modules/provisioning/infrastructure/schema.ts",
] as const;
export const ALLOWED_SOURCE_PATHS = Object.freeze(
  [
    ...new Set([
      ...canonicalPaths,
      ...metadataPaths,
      ...modelPaths,
      ...supportPaths,
      ...b2Paths,
      ...readOnlyClosurePaths,
    ]),
  ].sort(),
);
export const PURPOSES = Object.freeze([
  "mvp-pilot-test-bootstrap",
  "mvp-pilot-native-b1",
  "mvp-pilot-native-b2",
] as const);
export type Purpose = (typeof PURPOSES)[number];

export type FilePin = { path: string; bytes: number; sha256: string };
export type SourceManifest = {
  version: 1;
  planSha256: string;
  planCommit: string;
  sourceCommit: string;
  files: FilePin[];
  runtime: {
    nodeVersion: string;
    nodeBinarySha256: string;
    postgresVersion: string;
    vitestVersion: string;
    pnpmVersion: string;
    cwd: "apps/web";
    argv: string[];
    environmentNames: string[];
  };
};

export type FixtureTarget = {
  host: string;
  port: number;
  database: string;
  role: string;
  owner: string;
  expectedOid: string;
  serverVersionNum: number;
  observedServerAddress: string;
  observedServerPort: number;
  postmasterStart: string;
  pgcryptoVersion: string;
  pgcryptoOwner: string;
  pgcryptoSchema: string;
  plpgsqlVersion: string;
  plpgsqlOwner: string;
  plpgsqlSchema: string;
};

export type FixtureGrant = {
  version: 1;
  purpose: Purpose;
  planSha256: string;
  planCommit: string;
  sourceCommit: string;
  manifestSha256: string;
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  target: FixtureTarget;
  sourceManifest: SourceManifest;
};

export const BOOTSTRAP_BUDGETS = Object.freeze({
  totalMs: 600_000,
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 90_000,
  captureMs: 30_000,
  artifactMs: 10_000,
  cleanupMs: 20_000,
});
export const NATIVE_BUDGETS = Object.freeze({
  totalMs: 300_000,
  connectMs: 10_000,
  lockMs: 5_000,
  statementMs: 10_000,
  assertionMs: 15_000,
  contentionMs: 45_000,
  cleanupMs: 20_000,
});
export const NATIVE_CONNECTION_CAP = 6;
export const NATIVE_POOL_MAX = 5;
export const NATIVE_OBSERVER_CONNECTIONS = 1;
export const ALLOWED_ENVIRONMENT_NAMES = Object.freeze([
  "HOME",
  "PATH",
  "PGPASSWORD",
  "MVP_PILOT_TEST_GRANT_FILE",
  "NODE_ENV",
  "VITEST",
  "VITEST_POOL_ID",
  "VITEST_WORKER_ID",
] as const);

export class AuthorityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorityError";
  }
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashSourceManifest(manifest: SourceManifest): string {
  return sha256(stableJson(manifest));
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
) {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (
    keys.length !== wanted.length ||
    keys.some((key, i) => key !== wanted[i])
  ) {
    throw new AuthorityError(`${label} has unknown or missing fields`);
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthorityError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function validDigest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new AuthorityError(`${label} must be a lowercase SHA256`);
  }
}

function validTimestamp(value: unknown, label: string): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  ) {
    throw new AuthorityError(`${label} must be a UTC timestamp`);
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new AuthorityError(`${label} is invalid`);
  return time;
}

function validatePin(value: unknown): FilePin {
  const pin = asRecord(value, "source file pin");
  exactKeys(pin, ["path", "bytes", "sha256"], "source file pin");
  if (
    typeof pin.path !== "string" ||
    !ALLOWED_SOURCE_PATHS.includes(pin.path)
  ) {
    throw new AuthorityError("source manifest contains an unapproved path");
  }
  if (!Number.isSafeInteger(pin.bytes) || (pin.bytes as number) < 0) {
    throw new AuthorityError(`invalid byte length for ${pin.path}`);
  }
  validDigest(pin.sha256, `sha256 for ${pin.path}`);
  return { path: pin.path, bytes: pin.bytes as number, sha256: pin.sha256 };
}

export function parseSourceManifest(
  input: unknown,
  purpose: Purpose,
): SourceManifest {
  const value = asRecord(input, "source manifest");
  exactKeys(
    value,
    ["version", "planSha256", "planCommit", "sourceCommit", "files", "runtime"],
    "source manifest",
  );
  if (
    value.version !== 1 ||
    value.planSha256 !== PLAN_SHA256 ||
    value.planCommit !== PLAN_COMMIT
  ) {
    throw new AuthorityError(
      "source manifest is not bound to the reviewed plan",
    );
  }
  if (
    typeof value.sourceCommit !== "string" ||
    !/^[a-f0-9]{40}$/.test(value.sourceCommit)
  ) {
    throw new AuthorityError("source manifest commit is invalid");
  }
  if (!Array.isArray(value.files))
    throw new AuthorityError("source manifest files must be an array");
  const files = value.files
    .map(validatePin)
    .sort((a, b) => a.path.localeCompare(b.path));
  const requiredPaths = [
    ...new Set([
      ...canonicalPaths,
      ...metadataPaths,
      ...modelPaths,
      ...supportPaths,
      ...readOnlyClosurePaths,
      ...(purpose === "mvp-pilot-native-b2" ? b2Paths : []),
    ]),
  ].sort();
  if (
    files.length !== requiredPaths.length ||
    files.some((file, i) => file.path !== requiredPaths[i])
  ) {
    throw new AuthorityError(
      "source manifest is incomplete or contains duplicate paths",
    );
  }
  const canonical = new Map(
    CANONICAL_SQL.map(([name, hash]) => [`apps/web/drizzle/${name}`, hash]),
  );
  const metadata = new Map(
    INHERITED_METADATA.map(([name, hash]) => [
      `apps/web/drizzle/${name}`,
      hash,
    ]),
  );
  for (const file of files) {
    const expected = canonical.get(file.path) ?? metadata.get(file.path);
    if (expected && file.sha256 !== expected)
      throw new AuthorityError(`pinned source hash differs for ${file.path}`);
  }
  const runtime = asRecord(value.runtime, "source manifest runtime");
  exactKeys(
    runtime,
    [
      "nodeVersion",
      "nodeBinarySha256",
      "postgresVersion",
      "vitestVersion",
      "pnpmVersion",
      "cwd",
      "argv",
      "environmentNames",
    ],
    "source manifest runtime",
  );
  if (
    runtime.cwd !== "apps/web" ||
    !Array.isArray(runtime.argv) ||
    !runtime.argv.length ||
    runtime.argv.some((arg) => typeof arg !== "string")
  ) {
    throw new AuthorityError("runtime cwd/argv is invalid");
  }
  if (
    !Array.isArray(runtime.environmentNames) ||
    runtime.environmentNames.some(
      (name) =>
        typeof name !== "string" ||
        !ALLOWED_ENVIRONMENT_NAMES.includes(
          name as (typeof ALLOWED_ENVIRONMENT_NAMES)[number],
        ),
    )
  ) {
    throw new AuthorityError(
      "runtime environment names exceed the fixed allowlist",
    );
  }
  if (
    new Set(runtime.environmentNames).size !==
      runtime.environmentNames.length ||
    runtime.environmentNames.some(
      (name, index) => index > 0 && runtime.environmentNames[index - 1] >= name,
    )
  ) {
    throw new AuthorityError(
      "runtime environment names must be unique and sorted",
    );
  }
  const requiredEnv = [
    "HOME",
    "PATH",
    ...(purpose === "mvp-pilot-native-b2" || purpose === "mvp-pilot-native-b1"
      ? [
          "MVP_PILOT_TEST_GRANT_FILE",
          "NODE_ENV",
          "VITEST",
          "VITEST_POOL_ID",
          "VITEST_WORKER_ID",
        ]
      : []),
  ];
  if (requiredEnv.some((name) => !runtime.environmentNames.includes(name)))
    throw new AuthorityError(
      "runtime environment allowlist omits a required fixed input",
    );
  for (const key of [
    "nodeVersion",
    "postgresVersion",
    "vitestVersion",
    "pnpmVersion",
  ] as const) {
    if (typeof runtime[key] !== "string" || !(runtime[key] as string).length)
      throw new AuthorityError(`runtime ${key} is required`);
  }
  validDigest(runtime.nodeBinarySha256, "Node binary hash");
  return value as unknown as SourceManifest;
}

export function parseGrant(input: unknown, now = Date.now()): FixtureGrant {
  const grant = asRecord(input, "fixture grant");
  exactKeys(
    grant,
    [
      "version",
      "purpose",
      "planSha256",
      "planCommit",
      "sourceCommit",
      "manifestSha256",
      "runId",
      "issuedAt",
      "expiresAt",
      "cleanupExpiresAt",
      "target",
      "sourceManifest",
    ],
    "fixture grant",
  );
  if (grant.version !== 1 || !PURPOSES.includes(grant.purpose as Purpose))
    throw new AuthorityError("grant version or purpose is invalid");
  if (grant.planSha256 !== PLAN_SHA256 || grant.planCommit !== PLAN_COMMIT)
    throw new AuthorityError("grant is not bound to the ratified plan");
  if (
    typeof grant.sourceCommit !== "string" ||
    !/^[a-f0-9]{40}$/.test(grant.sourceCommit)
  )
    throw new AuthorityError("grant source commit is invalid");
  validDigest(grant.manifestSha256, "manifest hash");
  if (
    typeof grant.runId !== "string" ||
    !/^pilot-[a-z0-9][a-z0-9-]{0,47}$/.test(grant.runId)
  )
    throw new AuthorityError("run ID is invalid");
  const issued = validTimestamp(grant.issuedAt, "issuedAt");
  const expires = validTimestamp(grant.expiresAt, "expiresAt");
  const cleanup = validTimestamp(grant.cleanupExpiresAt, "cleanupExpiresAt");
  if (
    issued > now ||
    expires <= now ||
    expires <= issued ||
    cleanup < expires ||
    cleanup - expires > BOOTSTRAP_BUDGETS.cleanupMs
  ) {
    throw new AuthorityError("grant time window is expired or inconsistent");
  }
  const target = asRecord(grant.target, "grant target");
  exactKeys(
    target,
    [
      "host",
      "port",
      "database",
      "role",
      "owner",
      "expectedOid",
      "serverVersionNum",
      "observedServerAddress",
      "observedServerPort",
      "postmasterStart",
      "pgcryptoVersion",
      "pgcryptoOwner",
      "pgcryptoSchema",
      "plpgsqlVersion",
      "plpgsqlOwner",
      "plpgsqlSchema",
    ],
    "grant target",
  );
  if (
    target.host !== TARGET.host ||
    target.port !== TARGET.port ||
    target.database !== TARGET.database ||
    target.role !== TARGET.role ||
    target.observedServerAddress !== TARGET.host ||
    target.observedServerPort !== TARGET.port
  ) {
    throw new AuthorityError(
      "grant target does not match the fixed loopback tuple",
    );
  }
  if (
    typeof target.owner !== "string" ||
    target.owner !== TARGET.role ||
    typeof target.expectedOid !== "string" ||
    !/^[1-9][0-9]{0,9}$/.test(target.expectedOid) ||
    !Number.isSafeInteger(target.serverVersionNum) ||
    !/^[0-9.]+$/.test(String(target.pgcryptoVersion)) ||
    typeof target.pgcryptoOwner !== "string" ||
    typeof target.pgcryptoSchema !== "string" ||
    target.plpgsqlVersion !== "1.0" ||
    typeof target.plpgsqlOwner !== "string" ||
    target.plpgsqlSchema !== "pg_catalog"
  ) {
    throw new AuthorityError("grant target identity/profile is invalid");
  }
  validTimestamp(target.postmasterStart, "postmasterStart");
  const sourceManifest = parseSourceManifest(
    grant.sourceManifest,
    grant.purpose as Purpose,
  );
  if (
    sourceManifest.sourceCommit !== grant.sourceCommit ||
    hashSourceManifest(sourceManifest) !== grant.manifestSha256
  ) {
    throw new AuthorityError("grant source manifest hash or commit differs");
  }
  return grant as unknown as FixtureGrant;
}

export function assertAllowedEnvironment(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
) {
  const expected = new Set(names);
  for (const name of Object.keys(env)) {
    if (
      /(?:DATABASE_URL|POSTGRES_URL|NEON|SUPABASE|PGHOST|PGPORT|PGDATABASE|PGUSER|PGSERVICE|PGOPTIONS|PGPASSFILE|PGSSLMODE)/i.test(
        name,
      )
    ) {
      if (name !== "PGPASSWORD")
        throw new AuthorityError(
          `database override environment variable is forbidden: ${name}`,
        );
    }
    if (env[name] !== undefined && !expected.has(name))
      throw new AuthorityError(
        `environment variable is outside the grant allowlist: ${name}`,
      );
  }
  for (const name of expected)
    if (env[name] === undefined && name === "HOME")
      throw new AuthorityError("HOME must retain the actual process value");
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== "test")
    throw new AuthorityError(
      "NODE_ENV is accepted only as Vitest's fixed test value",
    );
  if (
    (env.VITEST !== undefined && env.VITEST !== "true") ||
    (env.VITEST_POOL_ID !== undefined && env.VITEST_POOL_ID !== "1") ||
    (env.VITEST_WORKER_ID !== undefined && env.VITEST_WORKER_ID !== "1")
  ) {
    throw new AuthorityError(
      "Vitest runner environment must identify its single granted worker",
    );
  }
}

export function assertTargetConnectionOptions(
  options: Record<string, unknown>,
) {
  const keys = [
    "host",
    "port",
    "database",
    "username",
    "password",
    "ssl",
    "prepare",
    "max",
    "connect_timeout",
    "connection",
  ];
  exactKeys(options, keys, "postgres connection options");
  if (
    options.host !== TARGET.host ||
    options.port !== TARGET.port ||
    options.database !== TARGET.database ||
    options.username !== TARGET.role ||
    options.ssl !== false ||
    options.prepare !== false ||
    options.max !== 1 ||
    options.connect_timeout !== 10
  ) {
    throw new AuthorityError(
      "connection options do not match the fixed local fixture profile",
    );
  }
  const connection = asRecord(
    options.connection,
    "postgres connection settings",
  );
  exactKeys(
    connection,
    ["lock_timeout", "statement_timeout", "application_name"],
    "postgres connection settings",
  );
  if (
    connection.lock_timeout !== BOOTSTRAP_BUDGETS.lockMs ||
    connection.statement_timeout !== BOOTSTRAP_BUDGETS.statementMs ||
    !["mvp-pilot-test-bootstrap", "mvp-pilot-test-bootstrap-observer"].includes(
      String(connection.application_name),
    )
  ) {
    throw new AuthorityError(
      "bootstrap timeout/application settings differ from the reviewed profile",
    );
  }
}

export async function verifySourceFiles(
  root: string,
  manifest: SourceManifest,
): Promise<void> {
  const canonicalRoot = await realpath(root);
  const included = new Set(manifest.files.map((file) => file.path));
  for (const pin of manifest.files) {
    const absolute = resolve(canonicalRoot, pin.path);
    const rel = relative(canonicalRoot, absolute);
    if (!rel || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new AuthorityError("source path escaped repository root");
    const info = await lstat(absolute);
    const resolved = await realpath(absolute);
    const realRel = relative(canonicalRoot, resolved);
    if (
      info.isSymbolicLink() ||
      !info.isFile() ||
      !realRel ||
      realRel.startsWith(`..${sep}`) ||
      isAbsolute(realRel)
    ) {
      throw new AuthorityError(
        `pinned source is not a regular in-root file: ${pin.path}`,
      );
    }
    const bytes = await readFile(absolute);
    if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
      throw new AuthorityError(`source bytes differ from grant: ${pin.path}`);
  }
  await verifySourceImportClosure(canonicalRoot, included);
}

async function verifySourceImportClosure(
  root: string,
  included: Set<string>,
): Promise<void> {
  const candidates = [
    "",
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".mjs",
    ".json",
    "/index.ts",
    "/index.tsx",
    "/index.js",
  ];
  const resolveLocal = async (
    importer: string,
    specifier: string,
  ): Promise<string | undefined> => {
    let base: string | undefined;
    if (specifier.startsWith("./") || specifier.startsWith("../"))
      base = resolve(root, importer, "..", specifier);
    else if (specifier.startsWith("@/"))
      base = resolve(root, "apps/web/src", specifier.slice(2));
    else if (specifier === "@repo/env" || specifier.startsWith("@repo/env/")) {
      base = resolve(
        root,
        "packages/env/src",
        specifier === "@repo/env"
          ? "index"
          : specifier.slice("@repo/env/".length),
      );
    } else return undefined;
    for (const suffix of candidates) {
      const candidate = `${base}${suffix}`;
      let info: Stats;
      try {
        info = await lstat(candidate);
      } catch {
        // The next explicit source extension may resolve this import.
        continue;
      }
      if (!info.isFile() || info.isSymbolicLink()) continue;
      const resolved = await realpath(candidate);
      const realRel = relative(root, resolved);
      if (!realRel || realRel.startsWith(`..${sep}`) || isAbsolute(realRel))
        throw new AuthorityError(
          `resolved source import escapes repository: ${specifier}`,
        );
      return relative(root, candidate).split(sep).join("/");
    }
    return undefined;
  };
  for (const importer of included) {
    if (!/\.(?:[cm]?tsx?|[cm]?js)$/.test(importer)) continue;
    const text = await readFile(resolve(root, importer), "utf8");
    const specs = new Set<string>();
    const patterns = [
      /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/g,
      /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
      /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
      /\bnew\s+URL\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
    ];
    for (const pattern of patterns)
      for (const match of text.matchAll(pattern)) specs.add(match[1]);
    for (const match of text.matchAll(/\bimport\s*\(([^)]*)\)/g)) {
      if (!/^\s*["'][^"']+["']\s*$/.test(match[1]))
        throw new AuthorityError(
          `non-literal dynamic import prevents a finite closure: ${importer}`,
        );
    }
    for (const specifier of specs) {
      const local = await resolveLocal(importer, specifier);
      if (
        !local &&
        (specifier.startsWith("./") ||
          specifier.startsWith("../") ||
          specifier.startsWith("@/") ||
          specifier === "@repo/env" ||
          specifier.startsWith("@repo/env/"))
      )
        throw new AuthorityError(
          `unresolved local source import ${specifier} from ${importer}`,
        );
      if (local && !included.has(local))
        throw new AuthorityError(
          `source import closure omits ${local} imported by ${importer}`,
        );
    }
  }
}

export function assertExactTargetIdentity(
  row: Record<string, unknown>,
  grant: FixtureGrant,
) {
  const expected = grant.target;
  const values: Record<string, unknown> = {
    database_oid: expected.expectedOid,
    database_name: expected.database,
    database_owner: expected.owner,
    current_role: expected.role,
    server_address: expected.observedServerAddress,
    server_port: expected.observedServerPort,
    server_version_num: expected.serverVersionNum,
    postmaster_start: expected.postmasterStart,
  };
  for (const [key, value] of Object.entries(values)) {
    if (String(row[key]) !== String(value))
      throw new AuthorityError(`connected target identity changed at ${key}`);
  }
}

export async function grantFileSha256(path: string): Promise<string> {
  return sha256(await readFile(path));
}

const execFileAsync = promisify(execFile);

async function installedPackageVersion(
  root: string,
  packageName: string,
): Promise<string | undefined> {
  const require = createRequire(resolve(root, "apps/web/package.json"));
  let directory = resolve(require.resolve(packageName), "..");
  while (directory !== resolve(directory, "..")) {
    try {
      const value = JSON.parse(
        await readFile(resolve(directory, "package.json"), "utf8"),
      ) as { name?: string; version?: string };
      if (value.name === packageName) return value.version;
    } catch {
      // Continue through the package parents; package manifests are never executed.
    }
    directory = resolve(directory, "..");
  }
  return undefined;
}

export function fixtureDatabaseUrl(
  grant: FixtureGrant,
  password?: string,
): string {
  const user = encodeURIComponent(grant.target.role);
  const credential =
    password === undefined ? "" : `:${encodeURIComponent(password)}`;
  return `postgresql://${user}${credential}@${TARGET.host}:${TARGET.port}/${encodeURIComponent(TARGET.database)}`;
}

export function assertFixtureDatabaseUrl(
  value: string,
  grant: FixtureGrant,
  password?: string,
): void {
  if (value !== fixtureDatabaseUrl(grant, password))
    throw new AuthorityError(
      "database URL differs from the canonical generated local fixture URL",
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthorityError("generated database URL is invalid");
  }
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== TARGET.host ||
    url.port !== String(TARGET.port) ||
    url.pathname !== `/${TARGET.database}` ||
    url.username !== grant.target.role ||
    url.password !==
      (password === undefined ? "" : encodeURIComponent(password)) ||
    url.search ||
    url.hash ||
    url.host.includes("%") ||
    url.hostname.includes("%")
  ) {
    throw new AuthorityError(
      "database URL does not round-trip to the fixed local fixture tuple",
    );
  }
}

export async function loadNativeAuthority(
  expectedPurpose: "mvp-pilot-native-b1" | "mvp-pilot-native-b2",
  options: { root?: string; env?: NodeJS.ProcessEnv; now?: number } = {},
): Promise<FixtureGrant> {
  const env = options.env ?? process.env;
  const grantPath = env.MVP_PILOT_TEST_GRANT_FILE;
  if (!grantPath)
    throw new AuthorityError(
      "native test is unrun: Root authority grant path is absent",
    );
  const root = await realpath(options.root ?? resolve(process.cwd(), "../.."));
  const absolute = resolve(root, grantPath);
  const rel = relative(root, absolute);
  if (
    !rel.startsWith(".work/mvp-pilot-test/authority/") ||
    rel.includes("..") ||
    isAbsolute(rel)
  ) {
    throw new AuthorityError(
      "native grant must be below the private ignored authority directory",
    );
  }
  const resolvedGrant = await realpath(absolute);
  const resolvedRel = relative(root, resolvedGrant);
  if (
    !resolvedRel.startsWith(".work/mvp-pilot-test/authority/") ||
    resolvedRel.startsWith(`..${sep}`) ||
    isAbsolute(resolvedRel)
  ) {
    throw new AuthorityError(
      "native grant path resolves outside the ignored authority directory",
    );
  }
  const ignored = await execFileAsync(
    "git",
    ["check-ignore", "-q", ".work/mvp-pilot-test/authority/fixture.json"],
    { cwd: root, timeout: 5_000 },
  ).then(
    () => true,
    () => false,
  );
  if (!ignored)
    throw new AuthorityError(
      "native authority directory is not ignored by Git",
    );
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
    throw new AuthorityError("native grant must be a private regular file");
  const grant = parseGrant(
    JSON.parse(await readFile(absolute, "utf8")),
    options.now ?? Date.now(),
  );
  if (grant.purpose !== expectedPurpose)
    throw new AuthorityError(
      `native test requires ${expectedPurpose} authority`,
    );
  assertAllowedEnvironment(env, grant.sourceManifest.runtime.environmentNames);
  if (env.HOME !== process.env.HOME)
    throw new AuthorityError(
      "native execution must retain the actual HOME value",
    );
  if (
    grant.sourceManifest.runtime.environmentNames.includes(
      "MVP_PILOT_TEST_GRANT_FILE",
    ) === false
  )
    throw new AuthorityError(
      "native manifest omits its grant path environment input",
    );
  const cwd = await realpath(process.cwd());
  if (cwd !== resolve(root, grant.sourceManifest.runtime.cwd))
    throw new AuthorityError("native runner cwd differs from the granted cwd");
  if (
    stableJson(process.argv.slice(1)) !==
    stableJson(grant.sourceManifest.runtime.argv)
  )
    throw new AuthorityError(
      "native runner argv differs from the granted argv",
    );
  if (
    process.version.slice(1) !== grant.sourceManifest.runtime.nodeVersion ||
    sha256(await readFile(process.execPath)) !==
      grant.sourceManifest.runtime.nodeBinarySha256
  ) {
    throw new AuthorityError("native Node runtime differs from the grant");
  }
  if (
    (await installedPackageVersion(root, "postgres")) !==
      grant.sourceManifest.runtime.postgresVersion ||
    (await installedPackageVersion(root, "vitest")) !==
      grant.sourceManifest.runtime.vitestVersion
  ) {
    throw new AuthorityError(
      "installed postgres or Vitest package differs from the grant",
    );
  }
  const workspacePackage = JSON.parse(
    await readFile(resolve(root, "package.json"), "utf8"),
  ) as { packageManager?: string };
  if (
    workspacePackage.packageManager !==
    `pnpm@${grant.sourceManifest.runtime.pnpmVersion}`
  )
    throw new AuthorityError("pnpm lock/tool manifest differs from the grant");
  const { stdout: commit } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    timeout: 5_000,
  });
  const { stdout: status } = await execFileAsync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: root, timeout: 5_000 },
  );
  if (commit.trim() !== grant.sourceCommit || status.trim())
    throw new AuthorityError(
      "native source commit or loaded tree differs from the grant",
    );
  await execFileAsync(
    "git",
    ["merge-base", "--is-ancestor", SOURCE_BASE_COMMIT, grant.sourceCommit],
    { cwd: root, timeout: 5_000 },
  );
  await verifySourceFiles(root, grant.sourceManifest);
  return grant;
}
