import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CanonicalSession } from "./canonical-driver";
import { CANONICAL_FILE_MANIFEST } from "./canonical-protocol";
import {
  CANONICAL_UNIT_COUNT,
  CANONICAL_UNIT_COUNTS_BY_FILE,
  CANONICAL_UNIT_INVENTORY_SHA256,
  type CanonicalInputBytes,
  canonicalStatementUnits,
  canonicalUnitInventorySha256,
  executeCanonicalFileTransaction,
  FIXTURE_SOURCE_PATHS,
  REFERENCE_FIXTURE_BUDGET_CAPS,
  REFERENCE_FIXTURE_PLAN_SHA256,
  REFERENCE_FIXTURE_PURPOSE,
  REFERENCE_NATIVE_COLLECTOR_COMMIT,
  REFERENCE_NATIVE_RECEIPT_SHA256,
  REFERENCE_TARGET,
  type ReferenceFixtureGrant,
  validateReferenceFixtureGrant,
  writeReferenceArtifactOnce,
} from "./canonical-reference-fixture";
import { P2_SOURCE_COMMIT } from "./canonical-runtime-evidence";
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
      serverAddress: "127.0.0.1",
      serverPort: REFERENCE_TARGET.port,
      serverVersionNum: REFERENCE_TARGET.serverVersionNum,
      postmasterStart: new Date(now - 5_000).toISOString(),
      serverIdentityAttestationSha256: "c".repeat(64),
      pgcryptoAvailableVersion: REFERENCE_TARGET.pgcryptoAvailableVersion,
      plpgsqlVersion: REFERENCE_TARGET.plpgsqlVersion,
    },
  };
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
    };
    expect(() => validateReferenceFixtureGrant(grant, input)).not.toThrow();
    expect(grant).not.toHaveProperty("reviewId");
    expect(grant).not.toHaveProperty("rootRatified");
  });

  it("rejects issuer, target, source, input, approval-field, and budget tampering", () => {
    const source = syntheticGrant();
    const input = {
      currentSourceCommit: source.sourceCommit,
      currentSourceFiles: source.sourceFiles,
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
      }),
    ).toThrow(/expired or has an invalid cleanup window/);
    const cleanup = syntheticGrant();
    cleanup.cleanupExpiresAt = cleanup.expiresAt;
    expect(() =>
      validateReferenceFixtureGrant(cleanup, {
        currentSourceCommit: cleanup.sourceCommit,
        currentSourceFiles: cleanup.sourceFiles,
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
