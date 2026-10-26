import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { SupplementalCatalogInventory } from "./canonical-catalog-binding";
import type {
  CancelableQuery,
  CanonicalSession,
  PostgresJsFactory,
} from "./canonical-driver";
import { CANONICAL_FILE_MANIFEST, stableJson } from "./canonical-protocol";
import {
  CANONICAL_UNIT_COUNT,
  CANONICAL_UNIT_COUNTS_BY_FILE,
  CANONICAL_UNIT_INVENTORY_SHA256,
  type CanonicalInputBytes,
  canonicalStatementUnits,
  canonicalUnitInventorySha256,
  executeCanonicalFileTransaction,
  FIXTURE_DEPENDENCY_PATHS,
  FIXTURE_SOURCE_PATHS,
  REFERENCE_FIXTURE_BUDGET_CAPS,
  REFERENCE_FIXTURE_PLAN_SHA256,
  REFERENCE_FIXTURE_PURPOSE,
  REFERENCE_NATIVE_COLLECTOR_COMMIT,
  REFERENCE_NATIVE_RECEIPT_SHA256,
  REFERENCE_TARGET,
  type ReferenceFixtureGrant,
  runCanonicalReferenceFixture,
  validateReferenceFixtureGrant,
  writeReferenceArtifactOnce,
} from "./canonical-reference-fixture";
import {
  CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES,
  type CanonicalReferenceRelationshipInventory,
} from "./canonical-reference-relationships";
import { P2_SOURCE_COMMIT } from "./canonical-runtime-evidence";
import type { CompleteCatalogInventoryV2 } from "./catalog";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

async function actualCanonicalInputs(): Promise<CanonicalInputBytes[]> {
  const webRoot = process.cwd();
  return await Promise.all(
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
}

function syntheticGrant(now = Date.now()): ReferenceFixtureGrant {
  return {
    protocol: 1,
    purpose: REFERENCE_FIXTURE_PURPOSE,
    issuedBy: "root",
    runId: "synthetic-prefix-run-0001",
    issuedAt: new Date(now - 1_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    cleanupExpiresAt: new Date(now + 80_000).toISOString(),
    sourceCommit: "a".repeat(40),
    sourceFiles: FIXTURE_SOURCE_PATHS.map((path) => ({
      path,
      sha256: "b".repeat(64),
    })),
    dependencyFiles: FIXTURE_DEPENDENCY_PATHS.map((path) => ({
      path,
      sha256: "d".repeat(64),
    })),
    relationshipQueryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES.map(
      (row) => ({ ...row }),
    ),
    planSha256: REFERENCE_FIXTURE_PLAN_SHA256,
    p2CollectorCommit: P2_SOURCE_COMMIT,
    nativeCollectorCommit: REFERENCE_NATIVE_COLLECTOR_COMMIT,
    nativeReceiptSha256: REFERENCE_NATIVE_RECEIPT_SHA256,
    canonicalInputs: CANONICAL_FILE_MANIFEST.map((file) => ({ ...file })),
    budgets: { ...REFERENCE_FIXTURE_BUDGET_CAPS },
    target: {
      host: REFERENCE_TARGET.host,
      port: REFERENCE_TARGET.port,
      databaseName: REFERENCE_TARGET.databaseName,
      databaseOid: "337779",
      role: REFERENCE_TARGET.role,
      databaseOwner: REFERENCE_TARGET.databaseOwner,
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      serverVersionNum: REFERENCE_TARGET.serverVersionNum,
      postmasterStart: new Date(now - 5_000).toISOString(),
      serverIdentityAttestationSha256: "c".repeat(64),
      emptyBaselineInventorySha256: "d".repeat(64),
      emptyBaselineSupplementalSha256: "e".repeat(64),
      emptyBaselineRelationshipsSha256: "f".repeat(64),
      pgcryptoAvailableVersion: REFERENCE_TARGET.pgcryptoAvailableVersion,
      plpgsqlVersion: REFERENCE_TARGET.plpgsqlVersion,
    },
  };
}

function syntheticRelationships(): CanonicalReferenceRelationshipInventory {
  return {
    protocol: 1,
    formatVersion: 1,
    queryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES.map((row) => ({
      ...row,
    })),
    triggers: [],
    foreignKeys: [],
    dependencies: [],
  };
}

function syntheticRoutine(input: {
  oid: string;
  schema: string;
  name: string;
}): Record<string, unknown> {
  return {
    routine_oid: input.oid,
    schema: input.schema,
    name: input.name,
    kind: "f",
    identity_arguments: "",
    arguments_declaration: "",
    input_argument_count: 0,
    default_argument_count: 0,
    argument_defaults: null,
    argument_types: "[]",
    return_type: JSON.stringify({
      schema: "pg_catalog",
      name: "language_handler",
      formatted: "language_handler",
    }),
    returns_set: false,
    language: "c",
    definition: `CREATE FUNCTION ${input.schema}.${input.name}() RETURNS language_handler`,
    source: input.name,
    volatility: "v",
    strict: false,
    security_definer: false,
    leakproof: false,
    parallel_safety: "u",
    cost: 1,
    estimated_rows: 0,
    owner: "postgres",
    acl: null,
    configuration: null,
    coverage_gaps: [],
  };
}

function syntheticMembership(
  input: { oid: string; schema: string; name: string },
  extensionName: "plpgsql" | "pgcrypto",
): Record<string, unknown> {
  const extensionSchema = extensionName === "plpgsql" ? "pg_catalog" : "public";
  return {
    extension_name: extensionName,
    extension_version: extensionName === "plpgsql" ? "1.0" : "1.4",
    extension_schema: extensionSchema,
    object_class: "pg_proc",
    object_oid: input.oid,
    object_subid: 0,
    object_type: "function",
    object_schema: input.schema,
    object_name: input.name,
    object_identity: `function ${input.schema}.${input.name}()`,
  };
}

function syntheticCatalog(
  pgcryptoInstalled = false,
): CompleteCatalogInventoryV2 {
  const plpgsqlRoutine = syntheticRoutine({
    oid: "16384",
    schema: "pg_catalog",
    name: "plpgsql_call_handler",
  });
  const routines = [plpgsqlRoutine];
  const extensionMembership = [
    syntheticMembership(
      { oid: "16384", schema: "pg_catalog", name: "plpgsql_call_handler" },
      "plpgsql",
    ),
  ];
  const extensions = [
    { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
  ];
  if (pgcryptoInstalled) {
    const pgcryptoRoutine = syntheticRoutine({
      oid: "16385",
      schema: "public",
      name: "digest",
    });
    routines.push(pgcryptoRoutine);
    extensionMembership.push(
      syntheticMembership(
        { oid: "16385", schema: "public", name: "digest" },
        "pgcrypto",
      ),
    );
    extensions.push({ name: "pgcrypto", version: "1.4", schema: "public" });
  }
  extensions.sort((left, right) => left.name.localeCompare(right.name));
  extensionMembership.sort((left, right) =>
    String(left.extension_name).localeCompare(String(right.extension_name)),
  );
  return {
    formatVersion: 2,
    sections: {
      schemas: [{ name: "public", owner: "slowlane_test" }],
      drizzleInfrastructure: [],
      tablesAndColumns: [],
      enums: [],
      userTypes: [],
      constraints: [],
      indexes: [],
      sequences: [],
      views: [],
      policies: [],
      triggers: [],
      extensions,
      routines: routines as CompleteCatalogInventoryV2["sections"]["routines"],
      extensionMembership:
        extensionMembership as CompleteCatalogInventoryV2["sections"]["extensionMembership"],
    },
  };
}

function syntheticSupplemental(
  grant: ReferenceFixtureGrant,
): SupplementalCatalogInventory {
  return {
    protocol: 1,
    target: {
      databaseName: grant.target.databaseName,
      databaseOid: grant.target.databaseOid,
      sessionUser: grant.target.role,
      role: grant.target.role,
      databaseOwner: grant.target.databaseOwner,
      serverAddress: grant.target.serverAddress,
      serverPort: grant.target.serverPort,
      serverVersionNum: grant.target.serverVersionNum,
    },
    namespaces: [
      {
        namespace_oid: "2200",
        name: "public",
        owner: grant.target.databaseOwner,
        acl: null,
      },
    ],
    relations: [],
    types: [],
    routines: [],
    triggers: [],
    policies: [],
    constraints: [],
    collations: [],
    operators: [],
    operatorClasses: [],
    operatorFamilies: [],
    dependencies: [],
  };
}

function bindGrantToCurrentSource(grant: ReferenceFixtureGrant): void {
  const repoRoot = resolve(process.cwd(), "../..");
  grant.sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  grant.sourceFiles = FIXTURE_SOURCE_PATHS.map((path) => ({
    path,
    sha256: sha256(
      execFileSync("git", ["show", `HEAD:${path}`], { cwd: repoRoot }).toString(
        "utf8",
      ),
    ),
  }));
  grant.dependencyFiles = FIXTURE_DEPENDENCY_PATHS.map((path) => ({
    path,
    sha256: sha256(
      execFileSync("git", ["show", `HEAD:${path}`], { cwd: repoRoot }).toString(
        "utf8",
      ),
    ),
  }));
}

function prepareRootAttestedSyntheticGrant(
  runId: string,
): ReferenceFixtureGrant {
  const grant = syntheticGrant();
  grant.runId = runId;
  bindGrantToCurrentSource(grant);
  grant.target.emptyBaselineInventorySha256 = sha256(
    stableJson(syntheticCatalog(false)),
  );
  grant.target.emptyBaselineSupplementalSha256 = sha256(
    stableJson(syntheticSupplemental(grant)),
  );
  grant.target.emptyBaselineRelationshipsSha256 = sha256(
    stableJson(syntheticRelationships()),
  );
  return grant;
}

const P2_SECTIONS = [
  "schemas",
  "drizzleInfrastructure",
  "tablesAndColumns",
  "enums",
  "userTypes",
  "constraints",
  "indexes",
  "sequences",
  "views",
  "policies",
  "triggers",
  "extensions",
  "routines",
  "extensionMembership",
  "triggers",
] as const;
const SUPPLEMENTAL_SECTIONS = [
  "namespaces",
  "relations",
  "types",
  "routines",
  "triggers",
  "policies",
  "constraints",
  "collations",
  "operators",
  "operatorClasses",
  "operatorFamilies",
  "dependencies",
] as const;

function syntheticFactory(
  options: {
    failUnit?: boolean;
    uncertainSecondCommit?: boolean;
    expireWorkOnFirstSchemaQuery?: () => void;
    advanceClockOnDiscard?: () => void;
  } = {},
): PostgresJsFactory {
  const repoRoot = resolve(process.cwd(), "../..");
  const webRoot = process.cwd();
  const inputs = CANONICAL_MIGRATIONS.map(
    ([filename, fileSha256], ordinal) => ({
      ordinal,
      filename,
      sql: execFileSync("git", ["show", `HEAD:apps/web/drizzle/${filename}`], {
        cwd: repoRoot,
        encoding: "utf8",
      }),
      fileSha256,
    }),
  );
  const units = new Set(
    canonicalStatementUnits(
      inputs.map(({ ordinal, filename, sql, fileSha256 }) => ({
        ordinal,
        filename,
        path: `apps/web/drizzle/${filename}`,
        sql,
        sha256: fileSha256,
      })),
    ).map(({ sql }) => sql),
  );
  return () => {
    let profileExtensionPending = false;
    let p2Index = 0;
    let supplementalIndex = -1;
    let committedFiles = 0;
    let fileUnits = 0;
    let commitCount = 0;
    let discardCount = 0;
    let currentTransaction = false;
    const catalogRows = (pgcrypto = committedFiles >= 10) => {
      const inventory = syntheticCatalog(pgcrypto);
      return P2_SECTIONS.map((section) => inventory.sections[section]);
    };
    const supplementalRows = (grant: ReferenceFixtureGrant) => {
      const value = syntheticSupplemental(grant);
      return SUPPLEMENTAL_SECTIONS.map((section) => value[section]);
    };
    const grant = activeSyntheticGrant;
    const unsafe = (sql: string, _parameters: readonly unknown[] = []) => {
      const normalized = sql.trim();
      let rows: Array<Record<string, unknown>> = [];
      if (/^SELECT pg_backend_pid\(\) AS pid$/i.test(normalized)) {
        rows = [{ pid: 42_424 }];
      } else if (/^BEGIN$/i.test(normalized)) {
        currentTransaction = true;
        fileUnits = 0;
      } else if (/^ROLLBACK$/i.test(normalized)) {
        currentTransaction = false;
        fileUnits = 0;
      } else if (/^COMMIT$/i.test(normalized)) {
        commitCount += 1;
        if (options.uncertainSecondCommit && commitCount === 2) {
          committedFiles += 1;
          currentTransaction = false;
          return Promise.reject(
            new Error("synthetic lost COMMIT acknowledgement"),
          ) as CancelableQuery;
        }
        if (fileUnits > 0) committedFiles += 1;
        currentTransaction = false;
        fileUnits = 0;
      } else if (units.has(normalized)) {
        if (options.failUnit && committedFiles === 0)
          return Promise.reject(
            new Error("synthetic unit rejection"),
          ) as CancelableQuery;
        fileUnits += 1;
      } else if (normalized.includes("pg_postmaster_start_time()")) {
        profileExtensionPending = false;
        p2Index = 0;
        supplementalIndex = -1;
        rows = [
          {
            database_oid: grant.target.databaseOid,
            database_name: grant.target.databaseName,
            session_user: grant.target.role,
            role: grant.target.role,
            database_owner: grant.target.databaseOwner,
            server_address: grant.target.serverAddress,
            server_port: grant.target.serverPort,
            server_version_num: grant.target.serverVersionNum,
            postmaster_start: grant.target.postmasterStart,
          },
        ];
      } else if (normalized.includes("FROM pg_available_extensions")) {
        profileExtensionPending = true;
        rows = [
          {
            name: "pgcrypto",
            default_version: "1.4",
            installed_version: committedFiles >= 10 ? "1.4" : null,
          },
        ];
      } else if (
        profileExtensionPending &&
        normalized.includes("FROM pg_extension e JOIN pg_namespace n")
      ) {
        profileExtensionPending = false;
        rows = syntheticCatalog(committedFiles >= 10).sections.extensions;
      } else if (
        normalized.includes("recovery:canonical-reference-relationships:")
      ) {
        rows = [];
      } else if (p2Index < P2_SECTIONS.length) {
        const index = p2Index++;
        if (index === 0 && options.expireWorkOnFirstSchemaQuery)
          options.expireWorkOnFirstSchemaQuery();
        rows = catalogRows()[index];
      } else if (
        normalized.includes("SELECT d.oid::text AS database_oid") &&
        !normalized.includes("pg_postmaster_start_time()")
      ) {
        supplementalIndex = 0;
        rows = [
          {
            database_oid: grant.target.databaseOid,
            database_name: grant.target.databaseName,
            session_user: grant.target.role,
            role: grant.target.role,
            database_owner: grant.target.databaseOwner,
            server_address: grant.target.serverAddress,
            server_port: grant.target.serverPort,
            server_version_num: grant.target.serverVersionNum,
          },
        ];
      } else if (
        supplementalIndex >= 0 &&
        supplementalIndex < SUPPLEMENTAL_SECTIONS.length
      ) {
        const index = supplementalIndex++;
        rows = supplementalRows(grant)[index];
      } else if (normalized.includes("WHERE n.nspname = $1")) {
        rows = [];
      } else if (normalized.includes("set_config(")) {
        rows = [];
      } else {
        throw new Error(
          `unrouted synthetic query: ${normalized.slice(0, 100)}`,
        );
      }
      return Promise.resolve(rows) as CancelableQuery;
    };
    const session: CanonicalSession = {
      query: unsafe,
      async release() {},
      async discard() {
        discardCount += 1;
        currentTransaction = false;
        options.advanceClockOnDiscard?.();
      },
      cancelCurrent() {},
    };
    void webRoot;
    void currentTransaction;
    void discardCount;
    return {
      reserve: async () => ({ unsafe, release: async () => undefined }),
      end: async () => session.discard(),
    };
  };
}

let activeSyntheticGrant: ReferenceFixtureGrant;

async function runSyntheticFixture(
  runId: string,
  options: Parameters<typeof syntheticFactory>[0] = {},
  clock?: () => number,
): Promise<{
  grant: ReferenceFixtureGrant;
  evidenceRoot: string;
}> {
  const webRoot = process.cwd();
  const repoRoot = resolve(webRoot, "../..");
  const grant = prepareRootAttestedSyntheticGrant(runId);
  activeSyntheticGrant = grant;
  const grantBytes = stableJson(grant);
  const summary = await runCanonicalReferenceFixture({
    repoRoot,
    webRoot,
    grant,
    grantBytes,
    grantSha256: sha256(grantBytes),
    connectionString: `postgres://${grant.target.role}@${REFERENCE_TARGET.host}:${REFERENCE_TARGET.port}/${grant.target.databaseName}`,
    factory: syntheticFactory(options),
    ...(clock ? { clock } : {}),
  });
  return { grant, evidenceRoot: summary.evidenceRoot };
}

describe("canonical prefix reference fixture source guards", () => {
  it("derives the exact 63 hash-bound units from the fixed 13 inputs", async () => {
    const inputs = await actualCanonicalInputs();
    const units = canonicalStatementUnits(inputs);

    expect(CANONICAL_UNIT_COUNTS_BY_FILE).toEqual([
      1, 1, 51, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
    expect(units).toHaveLength(CANONICAL_UNIT_COUNT);
    expect(canonicalUnitInventorySha256(units)).toBe(
      CANONICAL_UNIT_INVENTORY_SHA256,
    );
    expect(units.map((unit) => unit.globalOrdinal)).toEqual(
      Array.from({ length: 63 }, (_, index) => index + 1),
    );
    for (const unit of units) {
      const input = inputs[unit.fileOrdinal];
      const expectedUnits = input.sql
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0);
      expect(unit.fileSha256).toBe(input.sha256);
      expect(unit.unitSha256).toBe(sha256(expectedUnits[unit.unitOrdinal - 1]));
    }
    expect(units.at(-1)).toMatchObject({
      globalOrdinal: 63,
      fileOrdinal: 12,
      unitOrdinal: 1,
    });
  });

  it("fails closed when a pinned input is missing, reordered, or changed", async () => {
    const inputs = await actualCanonicalInputs();
    expect(() => canonicalStatementUnits(inputs.slice(0, -1))).toThrow(
      /exactly 13 immutable canonical inputs/,
    );
    const reordered = [...inputs];
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    expect(() => canonicalStatementUnits(reordered)).toThrow(
      /not the exact hash-pinned file/,
    );
    const changed = [...inputs];
    changed[0] = { ...changed[0], sql: `${changed[0].sql} SELECT 1;` };
    expect(() => canonicalStatementUnits(changed)).toThrow(
      /not the exact hash-pinned file/,
    );
  });

  it("accepts only an exact root grant bound to the source, 13 inputs, fixed target, and finite caps", () => {
    const grant = syntheticGrant();
    const input = {
      now: Date.now(),
      currentSourceCommit: grant.sourceCommit,
      currentSourceFiles: grant.sourceFiles,
      currentDependencyFiles: grant.dependencyFiles,
    };
    expect(() => validateReferenceFixtureGrant(grant, input)).not.toThrow();
    expect(grant).not.toHaveProperty("reviewId");
    expect(grant).not.toHaveProperty("rootRatified");
  });

  it("accepts a separately attested server address and port without changing the client endpoint", () => {
    const grant = syntheticGrant();
    grant.target.serverAddress = "10.42.8.19/24";
    grant.target.serverPort = 6432;
    const input = {
      now: Date.now(),
      currentSourceCommit: grant.sourceCommit,
      currentSourceFiles: grant.sourceFiles,
      currentDependencyFiles: grant.dependencyFiles,
    };
    expect(() => validateReferenceFixtureGrant(grant, input)).not.toThrow();
    expect(grant.target.host).toBe("127.0.0.1");
    expect(grant.target.port).toBe(55432);
    const invalidAddress = structuredClone(grant);
    invalidAddress.target.serverAddress = "10.42.8.19/33";
    expect(() => validateReferenceFixtureGrant(invalidAddress, input)).toThrow(
      /fixed local PG18 profile/,
    );
    const invalidPort = structuredClone(grant);
    invalidPort.target.serverPort = 65_536;
    expect(() => validateReferenceFixtureGrant(invalidPort, input)).toThrow(
      /fixed local PG18 profile/,
    );
  });

  it("rejects issuer, target, source, input, approval-field, and budget tampering", () => {
    const source = syntheticGrant();
    const input = {
      currentSourceCommit: source.sourceCommit,
      currentSourceFiles: source.sourceFiles,
      currentDependencyFiles: source.dependencyFiles,
    };
    const changedIssuer = structuredClone(source);
    (changedIssuer as unknown as Record<string, unknown>).issuedBy = "caller";
    expect(() => validateReferenceFixtureGrant(changedIssuer, input)).toThrow(
      /purpose, plan, or reviewed source prerequisites/,
    );
    const changedTarget = structuredClone(source);
    changedTarget.target.databaseName = "other_database" as never;
    expect(() => validateReferenceFixtureGrant(changedTarget, input)).toThrow(
      /fixed local PG18 profile/,
    );
    const changedSource = structuredClone(source);
    changedSource.sourceFiles[0].sha256 = "d".repeat(64);
    expect(() => validateReferenceFixtureGrant(changedSource, input)).toThrow(
      /clean exact source checkout/,
    );
    const changedDependency = structuredClone(source);
    changedDependency.dependencyFiles[0]!.sha256 = "e".repeat(64);
    expect(() =>
      validateReferenceFixtureGrant(changedDependency, input),
    ).toThrow(/inherited dependency hashes differ/);
    const changedInput = structuredClone(source);
    [changedInput.canonicalInputs[0], changedInput.canonicalInputs[1]] = [
      changedInput.canonicalInputs[1],
      changedInput.canonicalInputs[0],
    ];
    expect(() => validateReferenceFixtureGrant(changedInput, input)).toThrow(
      /immutable 13-file manifest/,
    );
    const approvalField = structuredClone(source) as ReferenceFixtureGrant & {
      reviewId: string;
    };
    approvalField.reviewId = "self-issued";
    expect(() => validateReferenceFixtureGrant(approvalField, input)).toThrow(
      /unknown or missing properties/,
    );
    const overBudget = structuredClone(source);
    overBudget.budgets.overallMs = REFERENCE_FIXTURE_BUDGET_CAPS.overallMs + 1;
    expect(() => validateReferenceFixtureGrant(overBudget, input)).toThrow(
      /hard cap/,
    );
  });

  it("rejects expired execution authority and a missing cleanup window", () => {
    const expired = syntheticGrant(Date.now() - 120_000);
    expect(() =>
      validateReferenceFixtureGrant(expired, {
        currentSourceCommit: expired.sourceCommit,
        currentSourceFiles: expired.sourceFiles,
        currentDependencyFiles: expired.dependencyFiles,
      }),
    ).toThrow(/expired or has an invalid cleanup window/);
    const cleanup = syntheticGrant();
    cleanup.cleanupExpiresAt = cleanup.expiresAt;
    expect(() =>
      validateReferenceFixtureGrant(cleanup, {
        currentSourceCommit: cleanup.sourceCommit,
        currentSourceFiles: cleanup.sourceFiles,
        currentDependencyFiles: cleanup.dependencyFiles,
      }),
    ).toThrow(/expired or has an invalid cleanup window/);
  });

  it("routes every SQL unit through one acknowledged physical transaction", async () => {
    const inputs = await actualCanonicalInputs();
    const units = canonicalStatementUnits(inputs).filter(
      (unit) => unit.fileOrdinal === 2,
    );
    const statements: string[] = [];
    const session: CanonicalSession = {
      query(sql) {
        statements.push(sql);
        const rows = sql.includes("pg_backend_pid() AS pid")
          ? [{ pid: 42_424 }]
          : [];
        return Promise.resolve(rows) as ReturnType<CanonicalSession["query"]>;
      },
      async release() {},
      async discard() {},
      cancelCurrent() {},
    };
    const grant = syntheticGrant();
    const transaction = await executeCanonicalFileTransaction({
      session,
      grant,
      expectedBackendPid: 42_424,
      file: inputs[2],
      units,
      deadlineAt: performance.now() + 20_000,
    });
    expect(statements.filter((sql) => sql === "BEGIN")).toHaveLength(1);
    expect(statements.filter((sql) => sql === "COMMIT")).toHaveLength(1);
    expect(statements.filter((sql) => sql === "ROLLBACK")).toHaveLength(0);
    expect(
      statements.filter((sql) => units.some((unit) => unit.sql === sql)),
    ).toEqual(units.map((unit) => unit.sql));
    expect(transaction.backendPids).toEqual(Array(56).fill(42_424));
    expect(transaction.unitAcknowledgements).toHaveLength(51);
    expect(transaction).not.toHaveProperty("reviewId");
    expect(transaction).not.toHaveProperty("rootRatified");
  });

  it("runs the full synthetic PG18 collector profile from empty through prefix 12", async () => {
    const runId = "synthetic-full-run-0001";
    const evidenceRoot = resolve(
      process.cwd(),
      "scripts/recovery/.work/canonical-runtime-relationship-evidence",
      runId,
    );
    try {
      const { evidenceRoot: actualRoot } = await runSyntheticFixture(runId);
      expect(actualRoot).toBe(evidenceRoot);
      const initial = JSON.parse(
        await readFile(
          resolve(evidenceRoot, "catalog/-1/inventory.json"),
          "utf8",
        ),
      ) as CompleteCatalogInventoryV2;
      expect(initial.sections.extensions).toEqual([
        { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ]);
      expect(initial.sections.routines).toHaveLength(1);
      expect(initial.sections.extensionMembership).toHaveLength(1);
      const relationships = JSON.parse(
        await readFile(
          resolve(evidenceRoot, "catalog/-1/relationships.json"),
          "utf8",
        ),
      ) as CanonicalReferenceRelationshipInventory;
      expect(relationships).toMatchObject({
        protocol: 1,
        formatVersion: 1,
        triggers: [],
        foreignKeys: [],
        dependencies: [],
      });
      for (const ordinal of [
        -1,
        ...Array.from({ length: 13 }, (_, index) => index),
      ]) {
        const prefix = String(ordinal);
        const prefixRelationships = JSON.parse(
          await readFile(
            resolve(evidenceRoot, `catalog/${prefix}/relationships.json`),
            "utf8",
          ),
        ) as CanonicalReferenceRelationshipInventory;
        const receipt = JSON.parse(
          await readFile(
            resolve(evidenceRoot, `catalog/${prefix}/receipt.json`),
            "utf8",
          ),
        ) as Record<string, unknown>;
        expect(receipt.relationshipsSha256).toBe(
          sha256(stableJson(prefixRelationships)),
        );
      }
      const performancePrefix = JSON.parse(
        await readFile(
          resolve(evidenceRoot, "catalog/9/inventory.json"),
          "utf8",
        ),
      ) as CompleteCatalogInventoryV2;
      expect(performancePrefix.sections.extensions).toEqual([
        { name: "pgcrypto", version: "1.4", schema: "public" },
        { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ]);
      const emptyCaptureReceipt = JSON.parse(
        await readFile(
          resolve(evidenceRoot, "catalog/-1/receipt.json"),
          "utf8",
        ),
      ) as Record<string, unknown>;
      expect(emptyCaptureReceipt.profile).toMatchObject({
        serverAddress: "172.17.0.2/32",
        serverPort: 5432,
      });
      expect(emptyCaptureReceipt.emptyBaselinePrerequisite).toMatchObject({
        binding: "root-grant-provided-raw-catalog-hashes",
        collection:
          "separate-read-only-P2-and-supplemental-capture-before-grant-issuance",
      });
      const terminal = JSON.parse(
        await readFile(resolve(evidenceRoot, "terminal.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(terminal).toMatchObject({
        completedThroughOrdinal: 12,
        captures: 14,
        executedUnits: 63,
        cleanupConfirmed: true,
        reviewed: false,
        rootRatified: false,
      });
      const transactions = terminal.transactions as Array<
        Record<string, unknown>
      >;
      expect(transactions).toHaveLength(27);
      expect(
        transactions.every(
          (transaction) =>
            Array.isArray(transaction.boundaryAttempts) &&
            (
              transaction.boundaryAttempts as Array<Record<string, unknown>>
            ).some(
              (attempt) =>
                attempt.boundary === "BEGIN" &&
                attempt.status === "acknowledged",
            ) &&
            (
              transaction.boundaryAttempts as Array<Record<string, unknown>>
            ).some(
              (attempt) =>
                attempt.boundary === "COMMIT" &&
                attempt.status === "acknowledged",
            ),
        ),
      ).toBe(true);
    } finally {
      await rm(evidenceRoot, { recursive: true, force: true });
    }
  });

  it("writes incremental unit and rollback HOLD state after a SQL rejection", async () => {
    const runId = "synthetic-unit-failure-0001";
    const evidenceRoot = resolve(
      process.cwd(),
      "scripts/recovery/.work/canonical-runtime-relationship-evidence",
      runId,
    );
    try {
      await expect(
        runSyntheticFixture(runId, { failUnit: true }),
      ).rejects.toThrow(/no blind retry is permitted/);
      const failure = JSON.parse(
        await readFile(resolve(evidenceRoot, "failure.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(failure).toMatchObject({
        outcome: "HOLD",
        completedThroughOrdinal: -1,
        executedUnits: 0,
        cleanupConfirmed: true,
      });
      const transactions = failure.transactions as Array<
        Record<string, unknown>
      >;
      const attemptedFile = transactions.find(
        (transaction) => transaction.purpose === "canonical-file-execution",
      );
      expect(attemptedFile).toBeDefined();
      expect(attemptedFile?.executionAttempts).toMatchObject([
        { globalOrdinal: 1, status: "rejected-or-outcome-uncertain" },
      ]);
      const failedTransaction = attemptedFile as Record<string, unknown>;
      expect(
        (
          failedTransaction.boundaryAttempts as Array<Record<string, unknown>>
        ).some(
          (attempt) =>
            attempt.boundary === "ROLLBACK" &&
            attempt.status === "acknowledged",
        ),
      ).toBe(true);
    } finally {
      await rm(evidenceRoot, { recursive: true, force: true });
    }
  });

  it("records an uncertain COMMIT without inferring the file or prefix succeeded", async () => {
    const runId = "synthetic-uncertain-commit-0001";
    const evidenceRoot = resolve(
      process.cwd(),
      "scripts/recovery/.work/canonical-runtime-relationship-evidence",
      runId,
    );
    try {
      await expect(
        runSyntheticFixture(runId, { uncertainSecondCommit: true }),
      ).rejects.toThrow(/no blind retry is permitted/);
      const failure = JSON.parse(
        await readFile(resolve(evidenceRoot, "failure.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(failure).toMatchObject({
        outcome: "HOLD",
        completedThroughOrdinal: -1,
        executedUnits: 0,
      });
      const transactions = failure.transactions as Array<
        Record<string, unknown>
      >;
      const attemptedFile = transactions.find(
        (transaction) => transaction.purpose === "canonical-file-execution",
      );
      expect(attemptedFile).toBeDefined();
      const uncertainTransaction = attemptedFile as Record<string, unknown>;
      expect(
        (
          uncertainTransaction.executionAttempts as Array<
            Record<string, unknown>
          >
        ).every((attempt) => attempt.status === "acknowledged"),
      ).toBe(true);
      expect(
        (
          uncertainTransaction.boundaryAttempts as Array<
            Record<string, unknown>
          >
        ).find((attempt) => attempt.boundary === "COMMIT"),
      ).toMatchObject({ status: "rejected-or-outcome-uncertain" });
      expect(
        await readFile(
          resolve(evidenceRoot, "executions/0/receipt.json"),
          "utf8",
        ).catch(() => null),
      ).toBeNull();
    } finally {
      await rm(evidenceRoot, { recursive: true, force: true });
    }
  });

  it("keeps the cleanup deadline available for HOLD artifacts after work timeout", async () => {
    const runId = "synthetic-expired-work-0001";
    const evidenceRoot = resolve(
      process.cwd(),
      "scripts/recovery/.work/canonical-runtime-relationship-evidence",
      runId,
    );
    let monotonic = performance.now();
    try {
      await expect(
        runSyntheticFixture(
          runId,
          {
            expireWorkOnFirstSchemaQuery: () => {
              monotonic += REFERENCE_FIXTURE_BUDGET_CAPS.overallMs + 1;
            },
          },
          () => monotonic,
        ),
      ).rejects.toThrow(/no blind retry is permitted/);
      const failure = JSON.parse(
        await readFile(resolve(evidenceRoot, "failure.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(failure).toMatchObject({
        outcome: "HOLD",
        cleanupConfirmed: true,
      });
      expect(failure.transactions).toBeDefined();
    } finally {
      await rm(evidenceRoot, { recursive: true, force: true });
    }
  });

  it("uses one cleanup deadline across discard and failure artifact writes", async () => {
    const runId = "synthetic-shared-cleanup-0001";
    const evidenceRoot = resolve(
      process.cwd(),
      "scripts/recovery/.work/canonical-runtime-relationship-evidence",
      runId,
    );
    let monotonic = performance.now();
    try {
      await expect(
        runSyntheticFixture(
          runId,
          {
            failUnit: true,
            advanceClockOnDiscard: () => {
              monotonic += REFERENCE_FIXTURE_BUDGET_CAPS.cleanupMs - 4_000;
            },
          },
          () => monotonic,
        ),
      ).rejects.toThrow(/cleanup is uncertain/);
      const failure = JSON.parse(
        await readFile(resolve(evidenceRoot, "failure.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(failure).toMatchObject({
        outcome: "HOLD",
        cleanupConfirmed: false,
      });
      expect(failure.transactions).toBeDefined();
    } finally {
      await rm(evidenceRoot, { recursive: true, force: true });
    }
  });

  it("rejects changed unit hashes before opening a transaction", async () => {
    const inputs = await actualCanonicalInputs();
    const units = canonicalStatementUnits(inputs).filter(
      (unit) => unit.fileOrdinal === 0,
    );
    const statements: string[] = [];
    const session: CanonicalSession = {
      query(sql) {
        statements.push(sql);
        return Promise.resolve([{ pid: 5 }]) as ReturnType<
          CanonicalSession["query"]
        >;
      },
      async release() {},
      async discard() {},
      cancelCurrent() {},
    };
    const changedUnit = { ...units[0], unitSha256: "0".repeat(64) };
    await expect(
      executeCanonicalFileTransaction({
        session,
        grant: syntheticGrant(),
        expectedBackendPid: 5,
        file: inputs[0],
        units: [changedUnit],
        deadlineAt: performance.now() + 20_000,
      }),
    ).rejects.toThrow(/SQL hash differs/);
    expect(statements).toEqual([]);
  });

  it("propagates write-once collisions and preserves the first synthetic artifact", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "canonical-reference-"));
    const deadlineAt = performance.now() + 5_000;
    try {
      const first = await writeReferenceArtifactOnce(
        root,
        "capture.json",
        "first-observation",
        deadlineAt,
        () => performance.now(),
      );
      await expect(
        writeReferenceArtifactOnce(
          root,
          "capture.json",
          "replacement-observation",
          deadlineAt,
          () => performance.now(),
        ),
      ).rejects.toThrow(/collision is forbidden/);
      expect(first.sha256).toBe(sha256("first-observation"));
      expect(await readFile(resolve(root, "capture.json"), "utf8")).toBe(
        "first-observation",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
