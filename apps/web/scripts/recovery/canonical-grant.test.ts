import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCanonicalCliArgs, runCanonicalCli } from "./canonical-cli";
import {
  CANONICAL_BUDGET_CAPS,
  type CanonicalGrant,
  canonicalGrantAllowedPaths,
  validateCanonicalGrant,
} from "./canonical-grant";
import { CANONICAL_MANIFEST_SHA256, stableJson } from "./canonical-protocol";
import { RECOVERY_SOURCE, sha256 } from "./manifest";

const treeSha256 = "a".repeat(64);
const databaseIdentitySha256 = "b".repeat(64);
const temporaryDirectories: string[] = [];
const baseGrant = (): CanonicalGrant => ({
  protocol: 1,
  grantId: "grant-2026-10-26-001",
  issuedBy: "root",
  issuedAt: "2026-10-26T00:00:00.000Z",
  expiresAt: "2026-10-27T00:00:00.000Z",
  mode: "fresh",
  source: {
    commit: RECOVERY_SOURCE,
    treeSha256,
    manifestSha256: CANONICAL_MANIFEST_SHA256,
    allowedPaths: [...canonicalGrantAllowedPaths()],
  },
  target: {
    databaseIdentitySha256,
    role: "slowlane_test",
    databaseName: "slowlane_master_test_20261026",
    host: "127.0.0.1:55432",
  },
  budgets: {
    connectMs: 5_000,
    lockMs: 2_000,
    statementMs: 10_000,
    inspectionMs: 5_000,
    fileMs: 60_000,
    runMs: 300_000,
    postFailureInspectionMs: 15_000,
    cleanupMs: 5_000,
  },
  adoptionAttestationSha256: null,
});

function expected(grant: CanonicalGrant) {
  return {
    grantSha256: sha256(stableJson(grant)),
    sourceCommit: RECOVERY_SOURCE,
    sourceTreeSha256: treeSha256,
    mode: grant.mode,
    databaseIdentitySha256,
    now: Date.parse("2026-10-26T12:00:00.000Z"),
  };
}

describe("canonical root grant validator", () => {
  it("accepts an exact live grant bound to source, paths, target, mode, and finite budgets", () => {
    const grant = baseGrant();
    expect(() => validateCanonicalGrant(grant, expected(grant))).not.toThrow();
  });

  it.each([
    [
      "old grant issuer",
      (grant: CanonicalGrant) => {
        grant.issuedBy = "legacy" as "root";
      },
    ],
    [
      "wrong source commit",
      (grant: CanonicalGrant) => {
        grant.source.commit = "f".repeat(40);
      },
    ],
    [
      "wrong source tree",
      (grant: CanonicalGrant) => {
        grant.source.treeSha256 = "c".repeat(64);
      },
    ],
    [
      "changed allowlist",
      (grant: CanonicalGrant) => {
        grant.source.allowedPaths.pop();
      },
    ],
    [
      "missing statement budget",
      (grant: CanonicalGrant) => {
        grant.budgets.statementMs = 0;
      },
    ],
    [
      "budget over cap",
      (grant: CanonicalGrant) => {
        grant.budgets.fileMs = CANONICAL_BUDGET_CAPS.fileMs + 1;
      },
    ],
    [
      "adoption self-grant",
      (grant: CanonicalGrant) => {
        grant.mode = "adopt";
        grant.adoptionAttestationSha256 = null;
      },
    ],
  ])("rejects %s", (_name, mutate) => {
    const grant = baseGrant();
    mutate(grant);
    expect(() => validateCanonicalGrant(grant, expected(grant))).toThrow();
  });

  it("rejects a digest that does not match the immutable root grant body", () => {
    const grant = baseGrant();
    const authorized = expected(grant);
    grant.target.databaseName = "other_database";
    expect(() => validateCanonicalGrant(grant, authorized)).toThrow(
      /exact root-granted digest/,
    );
  });

  it("rejects expired grants and a mode mismatch", () => {
    const grant = baseGrant();
    expect(() =>
      validateCanonicalGrant(grant, {
        ...expected(grant),
        now: Date.parse("2026-10-28T00:00:00Z"),
      }),
    ).toThrow(/not currently valid/);
    expect(() =>
      validateCanonicalGrant(grant, { ...expected(grant), mode: "resume" }),
    ).toThrow(/mode/);
  });
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("explicit canonical CLI modes", () => {
  it("requires one explicit mode and exact grant digest arguments", () => {
    expect(() => parseCanonicalCliArgs([])).toThrow(/--mode/);
    expect(() =>
      parseCanonicalCliArgs(["--mode", "fresh", "--grant", "/tmp/grant.json"]),
    ).toThrow(/SHA-256/);
    expect(() =>
      parseCanonicalCliArgs([
        "--mode",
        "fresh",
        "--force",
        "yes",
        "--grant",
        "/tmp/grant.json",
        "--grant-sha256",
        "0".repeat(64),
      ]),
    ).toThrow(/unknown/);
  });

  it("fails before reading the URL or grant when no reviewed runtime binding exists", async () => {
    await expect(
      runCanonicalCli(
        [
          "--mode",
          "fresh",
          "--grant",
          "/does/not/exist.json",
          "--grant-sha256",
          "0".repeat(64),
        ],
        null,
        {
          SLOWLANE_METADATA_DATABASE_URL:
            "postgres://slowlane_test@127.0.0.1:55432/local_test",
        },
      ),
    ).rejects.toThrow(/no reviewed P2 catalog\/driver runtime binding/);
  });

  it("dispatches proposal to read-only inventory and never the write-mode handler", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "canonical-cli-test-"));
    temporaryDirectories.push(dir);
    const grant = baseGrant();
    grant.mode = "proposal";
    const grantPath = resolve(dir, "root-grant.json");
    await writeFile(grantPath, JSON.stringify(grant), {
      flag: "wx",
      mode: 0o600,
    });
    let proposalCalls = 0;
    let executeCalls = 0;
    const localUrl =
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_master_test_20261026";
    const result = await runCanonicalCli(
      [
        "--mode",
        "proposal",
        "--grant",
        grantPath,
        "--grant-sha256",
        sha256(stableJson(grant)),
      ],
      {
        async sourceIdentity() {
          return { commit: RECOVERY_SOURCE, treeSha256 };
        },
        async proposal(input) {
          proposalCalls += 1;
          expect(input.databaseUrl).toBe(localUrl);
          return { readonly: true };
        },
        async execute() {
          executeCalls += 1;
          throw new Error("write path must not run");
        },
      },
      { SLOWLANE_METADATA_DATABASE_URL: localUrl },
      Date.parse("2026-10-26T12:00:00Z"),
    );
    expect(result).toEqual({ readonly: true });
    expect(proposalCalls).toBe(1);
    expect(executeCalls).toBe(0);
  });
});
