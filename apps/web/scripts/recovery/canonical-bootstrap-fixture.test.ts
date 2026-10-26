import { describe, expect, it } from "vitest";
import {
  BOOTSTRAP_FIXTURE_BASE_COMMIT,
  BOOTSTRAP_FIXTURE_BUDGET_CAPS,
  BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256,
  BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS,
  BOOTSTRAP_FIXTURE_PURPOSE,
  BOOTSTRAP_FIXTURE_SOURCE_PATHS,
  BOOTSTRAP_FIXTURE_TARGET,
  type BootstrapFixtureGrant,
  expectAppendOnlyError,
  fixtureOnlyRows,
  validateBootstrapFixtureGrant,
} from "./canonical-bootstrap-fixture";
import { assertLocalTargetUrl } from "./canonical-driver";
import { INSTALLER_BOOTSTRAP_DDL } from "./canonical-installer";
import { stableJson } from "./canonical-protocol";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

const NOW = Date.parse("2026-10-26T20:00:00.000Z");
const DIGEST = "a".repeat(64);
const sourceCommit = "b".repeat(40);

function validGrant(): BootstrapFixtureGrant {
  const sourceFiles = BOOTSTRAP_FIXTURE_SOURCE_PATHS.map((path) => ({
    path,
    sha256: DIGEST,
  }));
  const dependencyFiles = BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS.map((path) => ({
    path,
    sha256: DIGEST,
  }));
  return {
    protocol: 1,
    purpose: BOOTSTRAP_FIXTURE_PURPOSE,
    issuedBy: "root",
    runId: "pure-control-20261026",
    issuedAt: "2026-10-26T19:00:00.000Z",
    expiresAt: "2026-10-26T21:00:00.000Z",
    cleanupExpiresAt: "2026-10-26T21:01:00.000Z",
    sourceCommit,
    sourceFiles,
    dependencyCommits: {
      runtimeCommit: "a8c049a56552fcd388fa590eef567178251853ed",
      runtimeTreeSha256:
        "c21444c880cb7e8f9c55cd7a33acb447fb94ecdc0f960f2da89aae34a2f25637",
      collectorCommit: "4a6c5f6d690f967f17295c635b9b20a250b76150",
      collectorTreeSha256:
        "d3a8683dcd05ca22bacd5d2538ed567530531bfa39fe4ea2bb69433cb50b4271",
      files: dependencyFiles,
    },
    toolchain: {
      node: "24.22.1",
      pnpm: "12.14.0",
      postgresJs: "3.4.9",
      drizzleOrm: "0.44.7",
      drizzleKit: "0.31.11",
      lockfileSha256:
        "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd",
    },
    canonicalInputs: CANONICAL_MIGRATIONS.map(([filename, sha256]) => ({
      filename,
      sha256,
    })),
    bootstrapDdlSha256: sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)),
    controlProfileSha256: BOOTSTRAP_FIXTURE_CONTROL_PROFILE_SHA256,
    budgets: { ...BOOTSTRAP_FIXTURE_BUDGET_CAPS },
    target: {
      clientHost: BOOTSTRAP_FIXTURE_TARGET.clientHost,
      clientPort: BOOTSTRAP_FIXTURE_TARGET.clientPort,
      databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
      databaseOid: "346480",
      role: BOOTSTRAP_FIXTURE_TARGET.role,
      databaseOwner: BOOTSTRAP_FIXTURE_TARGET.databaseOwner,
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      serverVersionNum: BOOTSTRAP_FIXTURE_TARGET.serverVersionNum,
      postmasterStart: "2026-10-26T18:00:00.000Z",
      serverIdentityAttestationSha256: DIGEST,
      emptyInventorySha256: DIGEST,
      emptySupplementalSha256: DIGEST,
      emptyOriginalLedgerSha256: DIGEST,
    },
  };
}

function validate(
  grant: unknown,
  currentSourceFiles = validGrant().sourceFiles,
  currentDependencyFiles = validGrant().dependencyCommits.files,
) {
  validateBootstrapFixtureGrant(grant, {
    now: NOW,
    currentSourceCommit: sourceCommit,
    currentSourceFiles,
    currentDependencyFiles,
    currentToolchain: validGrant().toolchain,
  });
}

describe("canonical bootstrap fixture grant and controls", () => {
  it("accepts only a complete root grant whose raw observed server CIDR is retained", () => {
    const grant = validGrant();
    expect(() => validate(grant)).not.toThrow();
    expect(grant.target.serverAddress).toBe("172.17.0.2/32");
  });

  it.each([
    [
      "client port",
      (grant: BootstrapFixtureGrant) => {
        (grant.target as unknown as Record<string, unknown>).clientPort = 55433;
      },
    ],
    [
      "server address",
      (grant: BootstrapFixtureGrant) => {
        grant.target.serverAddress = "172.17.0.2/33";
      },
    ],
    [
      "server port",
      (grant: BootstrapFixtureGrant) => {
        grant.target.serverPort = 0;
      },
    ],
    [
      "expired work window",
      (grant: BootstrapFixtureGrant) => {
        grant.expiresAt = "2026-10-26T19:59:59.000Z";
      },
    ],
    [
      "unknown grant field",
      (grant: BootstrapFixtureGrant) => {
        (grant as unknown as Record<string, unknown>).selfApproved = true;
      },
    ],
  ])("fails closed for a mutated %s", (_label, mutate) => {
    const grant = validGrant();
    mutate(grant);
    expect(() => validate(grant)).toThrow();
  });

  it("binds exact reviewed source and dependency bytes instead of trusting names", () => {
    const grant = validGrant();
    const drifted = [...grant.sourceFiles];
    const sourcePin = drifted[0];
    if (!sourcePin) throw new Error("source pin fixture is incomplete");
    drifted[0] = { ...sourcePin, sha256: "c".repeat(64) };
    expect(() => validate(grant, drifted)).toThrow(/source-file pins/);
    const dependencyDrift = [...grant.dependencyCommits.files];
    const dependencyPin = dependencyDrift[3];
    if (!dependencyPin) throw new Error("dependency pin fixture is incomplete");
    dependencyDrift[3] = { ...dependencyPin, sha256: "d".repeat(64) };
    expect(() => validate(grant, grant.sourceFiles, dependencyDrift)).toThrow(
      /dependency pins/,
    );
  });

  it("rejects non-loopback endpoints, query overrides and wrong DB or role before acquisition", () => {
    const common = {
      role: BOOTSTRAP_FIXTURE_TARGET.role,
      databaseName: BOOTSTRAP_FIXTURE_TARGET.databaseName,
      host: "127.0.0.1:55432",
    };
    const good =
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_bootstrap_fixture_20261026";
    expect(() =>
      assertLocalTargetUrl({ ...common, connectionString: good }),
    ).not.toThrow();
    for (const connectionString of [
      good.replace("127.0.0.1", "172.17.0.2"),
      `${good}?sslmode=require`,
      good.replace("slowlane_test@", "other@"),
      good.replace("slowlane_metadata_bootstrap_fixture_20261026", "postgres"),
      good.replace(":55432", ":55433"),
    ]) {
      expect(() =>
        assertLocalTargetUrl({ ...common, connectionString }),
      ).toThrow();
    }
  });

  it("creates fixture-only values that cannot be mistaken for a canonical migration record", () => {
    const values = fixtureOnlyRows({
      grant: validGrant(),
      backendPid: 14321,
      originalLedgerSha256: DIGEST,
      committedAt: "2026-10-26T20:00:00.000Z",
    });
    expect(values.installation).toMatchObject({
      installation_id: "fixture-only:pure-control-20261026",
      origin_kind: "fresh",
      origin_through_ordinal: -1,
      attestation_sha256: null,
      original_ledger_sha256: DIGEST,
    });
    expect(values.execution).toMatchObject({
      installation_id: values.installation.installation_id,
      ordinal: 0,
      filename: "fixture-only-not-a-migration.sql",
      backend_pid: 14321,
      previous_execution_sha256: null,
    });
    expect(values.execution.file_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(values.execution.execution_sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("recognizes only the exact append-only trigger error, not arbitrary SQL failures", () => {
    expect(
      expectAppendOnlyError(
        { code: "P0001", message: "canonical installer ledger is append-only" },
        "synthetic",
      ),
    ).toEqual({
      sqlState: "P0001",
      message: "canonical installer ledger is append-only",
    });
    expect(() =>
      expectAppendOnlyError(
        { code: "23503", message: "foreign key violation" },
        "synthetic",
      ),
    ).toThrow(/exact append-only trigger error/);
    expect(() =>
      expectAppendOnlyError(
        { code: "P0001", message: "other trigger" },
        "synthetic",
      ),
    ).toThrow(/exact append-only trigger error/);
  });

  it("keeps its Stage B source identity separate from the Stage A base", () => {
    expect(BOOTSTRAP_FIXTURE_BASE_COMMIT).toBe(
      "2cd585f953f0ece5a73b8095004550f55f396dfd",
    );
    expect(BOOTSTRAP_FIXTURE_SOURCE_PATHS).toHaveLength(4);
    expect(BOOTSTRAP_FIXTURE_DEPENDENCY_PATHS).toContain(
      "apps/web/scripts/recovery/catalog.ts",
    );
  });
});
