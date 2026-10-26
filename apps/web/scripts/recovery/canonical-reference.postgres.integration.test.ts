import { execFileSync } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import * as net from "node:net";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertLocalTargetUrl,
  type PostgresJsFactory,
} from "./canonical-driver";
import {
  CANONICAL_UNIT_COUNT,
  type CanonicalInputBytes,
  canonicalStatementUnits,
  FIXTURE_SOURCE_PATHS,
  REFERENCE_TARGET,
  type ReferenceFixtureGrant,
  type ReferenceFixtureSummary,
  referenceFixtureGrantPath,
  runCanonicalReferenceFixture,
  validateReferenceFixturePreflight,
} from "./canonical-reference-fixture";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

const EXPLICIT_RUN_VALUE = "execute-on-fresh-root-grant";
const enabled =
  process.env.SLOWLANE_METADATA_RELATIONSHIP_FIXTURE_ENABLE ===
  EXPLICIT_RUN_VALUE;

async function readGrantFile(
  path: string,
  expectedRoot: string,
): Promise<string> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw new Error("root fixture grant must be a private regular file");
  if (typeof process.getuid === "function" && stat.uid !== process.getuid())
    throw new Error(
      "root fixture grant must be owned by the invoking local user",
    );
  const root = await realpath(expectedRoot);
  if (root !== resolve(expectedRoot))
    throw new Error("root fixture grant directory must not traverse a symlink");
  const actual = await realpath(path);
  if (actual !== resolve(root, path.slice(root.length + 1)))
    throw new Error("root fixture grant path traverses a symlink");
  return readFile(actual, "utf8");
}

function installOutboundSentinel(target: { host: string; port: number }): {
  restore: () => void;
  assertQuiet: () => void;
} {
  const originalConnect = net.Socket.prototype.connect;
  const originalFetch = globalThis.fetch;
  let rejectedSocketAttempts = 0;
  let providerAttempts = 0;
  let localConnections = 0;
  net.Socket.prototype.connect = function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const first = args[0] as
      | { host?: unknown; port?: unknown }
      | number
      | string
      | undefined;
    let host: string | undefined;
    let port: number | undefined;
    if (typeof first === "object" && first !== null) {
      host = "host" in first ? String(first.host) : undefined;
      port = "port" in first ? Number(first.port) : undefined;
    } else if (typeof first === "number") {
      port = first;
      host = typeof args[1] === "string" ? args[1] : undefined;
    }
    if (host !== target.host || port !== target.port) {
      rejectedSocketAttempts += 1;
      throw new Error(
        "reference fixture outbound sentinel rejected a non-target socket",
      );
    }
    localConnections += 1;
    return (originalConnect as (...items: unknown[]) => net.Socket).apply(
      this,
      args,
    );
  } as typeof originalConnect;
  globalThis.fetch = (async () => {
    providerAttempts += 1;
    throw new Error(
      "reference fixture outbound sentinel rejected provider fetch",
    );
  }) as typeof globalThis.fetch;
  return {
    restore() {
      net.Socket.prototype.connect = originalConnect;
      globalThis.fetch = originalFetch;
    },
    assertQuiet() {
      if (rejectedSocketAttempts !== 0 || providerAttempts !== 0)
        throw new Error(
          "reference fixture made a rejected outbound/provider call",
        );
      if (localConnections < 1)
        throw new Error(
          "reference fixture did not use the dedicated loopback socket",
        );
    },
  };
}

async function verifyCanonicalInputs(
  webRoot: string,
): Promise<CanonicalInputBytes[]> {
  const result = await Promise.all(
    CANONICAL_MIGRATIONS.map(async ([filename, expectedSha256], ordinal) => {
      const sql = await readFile(resolve(webRoot, "drizzle", filename), "utf8");
      return {
        ordinal,
        filename,
        path: `apps/web/drizzle/${filename}`,
        sha256: expectedSha256,
        sql,
      };
    }),
  );
  canonicalStatementUnits(result);
  return result;
}

async function installedPostgresJsVersion(): Promise<string> {
  const require = createRequire(import.meta.url);
  let directory = dirname(require.resolve("postgres"));
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = resolve(directory, "package.json");
    try {
      const pkg = JSON.parse(await readFile(candidate, "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (pkg.name === "postgres" && typeof pkg.version === "string")
        return pkg.version;
    } catch {
      // Continue to the next physical package directory.
    }
    directory = dirname(directory);
  }
  throw new Error(
    "installed postgres-js package version could not be verified",
  );
}

describe.skipIf(!enabled)(
  "canonical prefix reference PostgreSQL integration",
  () => {
    it("collects a fresh empty state and each committed canonical prefix once", async () => {
      if (process.version !== "v24.22.1")
        throw new Error("reference fixture requires pinned Node v24.22.1");
      if (
        execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim() !==
        "12.14.0"
      )
        throw new Error("reference fixture requires pinned pnpm 12.14.0");
      const webRoot = process.cwd();
      const repoRoot = resolve(webRoot, "../..");
      const runId = process.env.SLOWLANE_METADATA_RELATIONSHIP_FIXTURE_RUN_ID;
      if (!runId) throw new Error("root fixture run ID is required");
      const grantPath = referenceFixtureGrantPath(webRoot, runId);
      const grantRoot = resolve(
        webRoot,
        "scripts/recovery/.work/canonical-reference-relationship-grants",
      );
      const grantBytes = await readGrantFile(grantPath, grantRoot);
      const grant = JSON.parse(grantBytes) as ReferenceFixtureGrant;
      const grantSha256 = sha256(grantBytes);
      validateReferenceFixturePreflight({
        repoRoot,
        grant,
        grantBytes,
        grantSha256,
      });
      await verifyCanonicalInputs(webRoot);

      const connectionString =
        process.env.SLOWLANE_METADATA_RELATIONSHIP_FIXTURE_DATABASE_URL;
      if (!connectionString)
        throw new Error(
          "explicit local reference-fixture connection URL is required",
        );
      assertLocalTargetUrl({
        connectionString,
        role: REFERENCE_TARGET.role,
        databaseName: REFERENCE_TARGET.databaseName,
        host: `${REFERENCE_TARGET.host}:${REFERENCE_TARGET.port}`,
      });
      if ((await installedPostgresJsVersion()) !== "3.4.9")
        throw new Error("reference fixture requires postgres-js 3.4.9");
      const outboundSentinel = installOutboundSentinel({
        host: REFERENCE_TARGET.host,
        port: REFERENCE_TARGET.port,
      });
      let summary: ReferenceFixtureSummary;
      try {
        const postgresModule = await import("postgres");
        const factory = postgresModule.default as PostgresJsFactory;

        summary = await runCanonicalReferenceFixture({
          repoRoot,
          webRoot,
          grant,
          grantBytes,
          grantSha256,
          connectionString,
          factory,
        });
      } finally {
        outboundSentinel.restore();
      }
      outboundSentinel.assertQuiet();
      expect(summary).toMatchObject({
        runId,
        outcome: "observed-unreviewed",
        completedThroughOrdinal: 12,
        captures: 14,
        executedUnits: CANONICAL_UNIT_COUNT,
      });
      expect(summary.evidenceRoot).toContain(
        "apps/web/scripts/recovery/.work/canonical-runtime-relationship-evidence/",
      );
      expect(FIXTURE_SOURCE_PATHS).toHaveLength(6);
    }, 260_000);
  },
);
