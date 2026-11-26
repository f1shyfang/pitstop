import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  migrationNamePattern,
  registeredMigrationTagPattern,
} from "./schema-parity-contracts";
import {
  assertGenerationBaseline,
  attachHistoricalGenerationProof,
  createGenerationBaselineReceipt,
  validateGenerationArguments,
} from "./schema-parity-generation-guard";

function fixture(count = 1) {
  const sql = Array.from(
    { length: count },
    (_, index) => `CREATE TABLE rows_${index}(id uuid);`,
  );
  const journal = {
    version: "7",
    dialect: "postgresql",
    entries: sql.map((_, index) => ({
      idx: index,
      tag: `${String(index).padStart(4, "0")}_rows`,
      when: index + 1,
    })),
  };
  const snapshots = sql.map((_, index) => ({
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    prevId: index
      ? `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`
      : "00000000-0000-0000-0000-000000000000",
    tables: Object.fromEntries(
      sql
        .slice(0, index + 1)
        .map((_, table) => [
          `public.rows_${table}`,
          { columns: { id: { type: "uuid" } } },
        ]),
    ),
  }));
  const report = {
    source: {
      inputManifestVerifiedAfterProof: true,
      inputManifest: {
        version: 1,
        schemas: ["/fixture/schema.ts"],
        tools: [],
        files: [
          { path: "/fixture/schema.ts", sha256: "a".repeat(64), bytes: 1 },
        ],
        sha256: "b".repeat(64),
      },
    },
    status: "representable-catalog-parity",
    semanticDifferences: [],
    failedStatements: [],
    nativeParserPreconditions: {
      identicalVerifiedServerAndRole: true,
      identicalColumnsTypesDefaultsCollationsEnums: true,
      planningRoutineDefinitionAndVolatilityVerified: true,
    },
    negativeControls: [
      { kind: "check-bound", detected: true },
      { kind: "index-predicate", detected: true },
    ],
    nativeParserReceipts: [],
    canonicalSql: journal.entries.map((entry, index) => ({
      tag: entry.tag,
      when: entry.when,
      sha256: createHash("sha256").update(sql[index]).digest("hex"),
    })),
    canonical: {
      catalog: { relations: sql },
      unsupported: { routines: [], triggers: [], deferredConstraints: [] },
    },
    model: { catalog: { relations: sql } },
  };
  const latest = snapshots[snapshots.length - 1];
  const receipt = createGenerationBaselineReceipt(
    JSON.stringify(report),
    latest,
    latest,
  );
  return { sql, journal, snapshots, report, latest, receipt };
}

function historicalReceipt(f: ReturnType<typeof fixture>) {
  const snapshotTexts = f.snapshots.map((snapshot) => JSON.stringify(snapshot));
  const prefixes = f.journal.entries.map((entry, index) => ({
    index,
    tag: entry.tag,
    sourceSha256: f.receipt.canonicalSql[index].sha256,
    status: "representable-prefix-parity",
    failedStatements: 0,
    semanticDifferences: 0,
    snapshotSha256: createHash("sha256")
      .update(snapshotTexts[index])
      .digest("hex"),
    originalSnapshotSha256: index
      ? "replaced-history"
      : createHash("sha256").update(snapshotTexts[index]).digest("hex"),
  }));
  return attachHistoricalGenerationProof(f.receipt, f.snapshots, {
    summaryText: JSON.stringify({
      status: "all-registered-prefixes-native-parity",
      prefixes,
    }),
    snapshotTexts,
    nativeReportTexts: prefixes.map((prefix, index) =>
      JSON.stringify({
        status: "representable-prefix-parity",
        sourceSha256: prefix.sourceSha256,
        snapshotSha256: prefix.snapshotSha256,
        failures: [],
        semanticDifferences: [],
        applied: f.journal.entries
          .slice(0, index + 1)
          .map((entry) => ({ created_at: String(entry.when) })),
      }),
    ),
  });
}

describe("safe generation from an admitted native model baseline", () => {
  it("rejects historical metadata tampering even when latest metadata and ancestry are unchanged", () => {
    const f = fixture(2);
    const receipt = historicalReceipt(f);
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, receipt),
    ).not.toThrow();
    expect(receipt.historicalSnapshotAuthenticity).toBe(
      "reconstructed-and-native-prefix-verified",
    );
    f.snapshots[0].tables["public.rows_0"].columns.id.type = "text";
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, receipt),
    ).toThrow("historical snapshot differs");
  });
  it("accepts CLI names that both guards can read as registered tags", () => {
    for (const name of ["next_change", "Mixed-case", "version2"])
      for (const args of [
        ["--name", name],
        [`--name=${name}`],
        ["--prefix=index", "--name", name],
      ]) {
        expect(() => validateGenerationArguments(args)).not.toThrow();
        expect(migrationNamePattern.test(name)).toBe(true);
        expect(registeredMigrationTagPattern.test(`0000_${name}`)).toBe(true);
        expect(registeredMigrationTagPattern.test(`10000_${name}`)).toBe(true);
      }
    for (const args of [
      ["--config", "other.ts"],
      ["--out=/tmp/other"],
      ["--schema", "other.ts"],
      ["--name", "../escape"],
      ["--name="],
      ["--prefix=none"],
    ])
      expect(() => validateGenerationArguments(args)).toThrow();
  });
  it("accepts complete baseline receipts independently of future source changes", () => {
    for (const count of [1, 2, 3]) {
      const f = fixture(count);
      expect(() =>
        assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
      ).not.toThrow();
    }
  });

  it("rejects registered SQL changes and journal timestamp changes", () => {
    const f = fixture();
    expect(() =>
      assertGenerationBaseline(
        f.journal,
        f.snapshots,
        ["DROP TABLE rows_0;"],
        f.receipt,
      ),
    ).toThrow("registered SQL/journal differs");
    f.journal.entries[0].when++;
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
    ).toThrow("registered SQL/journal differs");
  });

  it("rejects stale or manually changed latest model metadata", () => {
    const f = fixture();
    f.latest.tables["public.rows_0"].columns.id.type = "text";
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
    ).toThrow("unsafe generation refused");
  });

  it("requires a new native receipt when a legitimate candidate becomes registered", () => {
    const previous = fixture();
    const next = fixture(2);
    expect(() =>
      assertGenerationBaseline(
        next.journal,
        next.snapshots,
        next.sql,
        previous.receipt,
      ),
    ).toThrow("registered SQL/journal differs");
    expect(() =>
      assertGenerationBaseline(
        next.journal,
        next.snapshots,
        next.sql,
        next.receipt,
      ),
    ).not.toThrow();
  });

  it("retains real parent ancestry and rejects duplicates", () => {
    const f = fixture(2);
    f.snapshots[1].prevId = "00000000-0000-0000-0000-000000000000";
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
    ).toThrow("broken snapshot ancestry");
    f.snapshots[1].id = f.snapshots[0].id;
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
    ).toThrow("duplicate snapshot identity");
  });

  it("rejects missing native preconditions, semantic drift and missing negative proof", () => {
    const f = fixture();
    f.receipt.native.preconditions.identicalColumnsTypesDefaultsCollationsEnums = false;
    expect(() =>
      assertGenerationBaseline(f.journal, f.snapshots, f.sql, f.receipt),
    ).toThrow();
    f.report.negativeControls = [];
    expect(() =>
      createGenerationBaselineReceipt(
        JSON.stringify(f.report),
        f.latest,
        f.latest,
      ),
    ).toThrow("missing native negative control");
    f.report.status = "drift";
    expect(() =>
      createGenerationBaselineReceipt(
        JSON.stringify(f.report),
        f.latest,
        f.latest,
      ),
    ).toThrow();
  });

  it("refuses a native receipt whose actual generation inputs were not verified after the proof", () => {
    const f = fixture();
    f.report.source.inputManifestVerifiedAfterProof = false;
    expect(() =>
      createGenerationBaselineReceipt(
        JSON.stringify(f.report),
        f.latest,
        f.latest,
      ),
    ).toThrow("source inputs were not pinned");
  });

  it("refuses to record a snapshot that differs from the native-tested CLI model", () => {
    const f = fixture();
    const changed = structuredClone(f.latest);
    changed.tables["public.rows_0"].columns.id.type = "text";
    expect(() =>
      createGenerationBaselineReceipt(
        JSON.stringify(f.report),
        f.latest,
        changed,
      ),
    ).toThrow("registered snapshot differs");
  });
});
