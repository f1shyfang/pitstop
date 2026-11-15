import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  migrationNamePattern,
  registeredMigrationTagPattern,
} from "./schema-parity-contracts";
import type { SchemaInputManifest } from "./schema-parity-inputs";

interface Entry {
  idx: number;
  tag: string;
  when: number;
}
interface Journal {
  version: string;
  dialect: string;
  entries: Entry[];
}
interface Snapshot {
  id: string;
  prevId: string;
  tables: Record<string, unknown>;
  [key: string]: unknown;
}
interface NativeReport {
  status: string;
  semanticDifferences: unknown[];
  failedStatements: unknown[];
  negativeControls: Array<{ kind: string; detected: boolean }>;
  nativeParserPreconditions: Record<string, boolean>;
  nativeParserReceipts: unknown[];
  canonicalSql: Array<{ tag: string; when: number; sha256: string }>;
  canonical: {
    catalog: { relations: unknown[] };
    unsupported: Record<string, unknown[]>;
  };
  model: { catalog: { relations: unknown[] } };
  source: {
    inputManifest: SchemaInputManifest;
    inputManifestVerifiedAfterProof: boolean;
  };
}
export interface GenerationBaselineReceipt {
  version: 1;
  scope: "current-registered-prefix";
  modelSnapshotFingerprint: string;
  canonicalSql: Array<{ tag: string; when: number; sha256: string }>;
  native: {
    reportSha256: string;
    inputManifestSha256: string;
    semanticDifferenceCount: number;
    failedStatementCount: number;
    relations: number;
    preconditions: Record<string, boolean>;
    negativeControls: Array<{ kind: string; detected: boolean }>;
    parserReceiptsSha256: string;
    unsupportedLedgerSha256: string;
    unsupportedCounts: Record<string, number>;
  };
  historicalSnapshotAuthenticity:
    | "not-established-by-current-prefix-repair"
    | "reconstructed-and-native-prefix-verified";
  historicalProof?: {
    allPrefixReportSha256: string;
    preservedOriginalSnapshots: number[];
    reconstructedSnapshots: number[];
    prefixes: Array<{
      index: number;
      tag: string;
      when: number;
      sqlSha256: string;
      snapshotFingerprint: string;
      id: string;
      prevId: string;
      snapshotArtifactSha256: string;
      nativeReportSha256: string;
    }>;
  };
}
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}
export function modelSnapshotFingerprint(snapshot: Snapshot) {
  const { id: _id, prevId: _prevId, ...model } = snapshot;
  return sha256(JSON.stringify(stable(model)));
}

export function createGenerationBaselineReceipt(
  reportText: string,
  generatedModel: Snapshot,
  registeredSnapshot: Snapshot,
): GenerationBaselineReceipt {
  const report = JSON.parse(reportText) as NativeReport;
  assert.equal(report.status, "representable-catalog-parity");
  assert.equal(report.semanticDifferences.length, 0);
  assert.equal(report.failedStatements.length, 0);
  assert.equal(
    report.source?.inputManifestVerifiedAfterProof,
    true,
    "native source inputs were not pinned through the proof",
  );
  assert(
    report.source.inputManifest.files.length > 0 &&
      report.source.inputManifest.schemas.length > 0,
    "empty native generation input manifest",
  );
  assert(
    /^[a-f0-9]{64}$/u.test(report.source.inputManifest.sha256),
    "invalid native generation input manifest digest",
  );
  for (const key of [
    "identicalVerifiedServerAndRole",
    "identicalColumnsTypesDefaultsCollationsEnums",
    "planningRoutineDefinitionAndVolatilityVerified",
  ])
    assert.equal(
      report.nativeParserPreconditions[key],
      true,
      `missing native parser precondition ${key}`,
    );
  assert(Object.values(report.nativeParserPreconditions).every(Boolean));
  for (const kind of ["check-bound", "index-predicate"])
    assert(
      report.negativeControls.some(
        (control) => control.kind === kind && control.detected,
      ),
      `missing native negative control ${kind}`,
    );
  const fingerprint = modelSnapshotFingerprint(generatedModel);
  assert.equal(
    modelSnapshotFingerprint(registeredSnapshot),
    fingerprint,
    "registered snapshot differs from the actual native-tested CLI model",
  );
  assert.equal(
    Object.keys(generatedModel.tables).length,
    report.canonical.catalog.relations.length,
  );
  assert.equal(
    report.model.catalog.relations.length,
    report.canonical.catalog.relations.length,
  );
  return {
    version: 1,
    scope: "current-registered-prefix",
    modelSnapshotFingerprint: fingerprint,
    canonicalSql: report.canonicalSql,
    native: {
      reportSha256: sha256(reportText),
      inputManifestSha256: report.source.inputManifest.sha256,
      semanticDifferenceCount: 0,
      failedStatementCount: 0,
      relations: report.canonical.catalog.relations.length,
      preconditions: report.nativeParserPreconditions,
      negativeControls: report.negativeControls,
      parserReceiptsSha256: sha256(
        JSON.stringify(stable(report.nativeParserReceipts)),
      ),
      unsupportedLedgerSha256: sha256(
        JSON.stringify(stable(report.canonical.unsupported)),
      ),
      unsupportedCounts: Object.fromEntries(
        Object.entries(report.canonical.unsupported).map(([key, rows]) => [
          key,
          rows.length,
        ]),
      ),
    },
    historicalSnapshotAuthenticity: "not-established-by-current-prefix-repair",
  };
}

export function attachHistoricalGenerationProof(
  receipt: GenerationBaselineReceipt,
  registeredSnapshots: Snapshot[],
  evidence: {
    summaryText: string;
    snapshotTexts: string[];
    nativeReportTexts: string[];
  },
): GenerationBaselineReceipt {
  const summary = JSON.parse(evidence.summaryText);
  assert.equal(summary.status, "all-registered-prefixes-native-parity");
  assert.equal(summary.prefixes.length, receipt.canonicalSql.length);
  assert.equal(registeredSnapshots.length, summary.prefixes.length);
  assert.equal(evidence.snapshotTexts.length, summary.prefixes.length);
  assert.equal(evidence.nativeReportTexts.length, summary.prefixes.length);
  const preserved: number[] = [];
  const reconstructed: number[] = [];
  const prefixes = receipt.canonicalSql.map((migration, index) => {
    const prefix = summary.prefixes[index];
    const snapshotText = evidence.snapshotTexts[index];
    const snapshot = JSON.parse(snapshotText) as Snapshot;
    const registered = registeredSnapshots[index];
    const nativeText = evidence.nativeReportTexts[index];
    const native = JSON.parse(nativeText);
    assert.equal(prefix.index, index);
    assert.equal(prefix.tag, migration.tag);
    assert.equal(prefix.sourceSha256, migration.sha256);
    assert.equal(prefix.status, "representable-prefix-parity");
    assert.equal(prefix.failedStatements, 0);
    assert.equal(prefix.semanticDifferences, 0);
    assert.equal(prefix.snapshotSha256, sha256(snapshotText));
    assert.equal(native.status, "representable-prefix-parity");
    assert.equal(native.sourceSha256, migration.sha256);
    assert.equal(native.snapshotSha256, prefix.snapshotSha256);
    assert.equal(native.failures.length, 0);
    assert.equal(native.semanticDifferences.length, 0);
    assert.equal(native.applied.length, index + 1);
    assert.equal(
      String(native.applied[index].created_at),
      String(migration.when),
    );
    assert.equal(
      modelSnapshotFingerprint(registered),
      modelSnapshotFingerprint(snapshot),
      "historical snapshot differs from its native-tested CLI artifact",
    );
    assert.equal(registered.id, snapshot.id);
    assert.equal(registered.prevId, snapshot.prevId);
    (prefix.snapshotSha256 === prefix.originalSnapshotSha256
      ? preserved
      : reconstructed
    ).push(index);
    return {
      index,
      tag: migration.tag,
      when: migration.when,
      sqlSha256: migration.sha256,
      snapshotFingerprint: modelSnapshotFingerprint(snapshot),
      id: snapshot.id,
      prevId: snapshot.prevId,
      snapshotArtifactSha256: prefix.snapshotSha256,
      nativeReportSha256: sha256(nativeText),
    };
  });
  return {
    ...receipt,
    historicalSnapshotAuthenticity: "reconstructed-and-native-prefix-verified",
    historicalProof: {
      allPrefixReportSha256: sha256(evidence.summaryText),
      preservedOriginalSnapshots: preserved,
      reconstructedSnapshots: reconstructed,
      prefixes,
    },
  };
}

/** Validate the existing migration baseline, independently of prospective source edits. */
export function assertGenerationBaseline(
  journal: Journal,
  snapshots: Snapshot[],
  sql: string[],
  receipt: GenerationBaselineReceipt,
) {
  assert.equal(receipt.version, 1);
  assert.equal(receipt.scope, "current-registered-prefix");
  assert.equal(journal.dialect, "postgresql");
  assert(journal.entries.length > 0);
  assert.equal(snapshots.length, journal.entries.length);
  assert.equal(sql.length, journal.entries.length);
  const ids = new Set<string>();
  const tags = new Set<string>();
  journal.entries.forEach((entry, index) => {
    assert.equal(
      entry.idx,
      index,
      "migration journal indices are not contiguous",
    );
    assert(
      registeredMigrationTagPattern.test(entry.tag),
      "invalid migration tag",
    );
    assert(!tags.has(entry.tag), "duplicate migration tag");
    tags.add(entry.tag);
    assert(Number.isSafeInteger(entry.when));
    if (index)
      assert(
        entry.when > journal.entries[index - 1].when,
        "migration timestamps are not increasing",
      );
    assert(!ids.has(snapshots[index].id), "duplicate snapshot identity");
    assert(
      /^[a-f0-9-]{36}$/u.test(snapshots[index].id),
      "invalid snapshot identity",
    );
    ids.add(snapshots[index].id);
    if (index)
      assert.equal(
        snapshots[index].prevId,
        snapshots[index - 1].id,
        "broken snapshot ancestry",
      );
    else
      assert.equal(
        snapshots[index].prevId,
        "00000000-0000-0000-0000-000000000000",
        "invalid snapshot origin",
      );
  });
  assert.deepEqual(
    journal.entries.map((entry, index) => ({
      tag: entry.tag,
      when: entry.when,
      sha256: sha256(sql[index]),
    })),
    receipt.canonicalSql,
    "registered SQL/journal differs from the native-verified baseline; rehearse the current registered prefix before generating again",
  );
  assert.equal(receipt.native.semanticDifferenceCount, 0);
  assert.equal(receipt.native.failedStatementCount, 0);
  assert(
    /^[a-f0-9]{64}$/u.test(receipt.native.inputManifestSha256),
    "baseline lacks verified generation source inputs",
  );
  assert.equal(
    receipt.native.preconditions.identicalVerifiedServerAndRole,
    true,
  );
  assert.equal(
    receipt.native.preconditions.identicalColumnsTypesDefaultsCollationsEnums,
    true,
  );
  assert.equal(
    receipt.native.preconditions.planningRoutineDefinitionAndVolatilityVerified,
    true,
  );
  for (const kind of ["check-bound", "index-predicate"])
    assert(
      receipt.native.negativeControls.some(
        (control) => control.kind === kind && control.detected,
      ),
      `missing native negative control ${kind}`,
    );
  const latest = snapshots[snapshots.length - 1];
  assert.equal(Object.keys(latest.tables).length, receipt.native.relations);
  assert.equal(
    modelSnapshotFingerprint(latest),
    receipt.modelSnapshotFingerprint,
    "latest snapshot is not the native-tested CLI model; unsafe generation refused",
  );
  if (
    receipt.historicalSnapshotAuthenticity ===
    "reconstructed-and-native-prefix-verified"
  ) {
    assert(receipt.historicalProof, "missing historical native proof");
    assert.equal(receipt.historicalProof.prefixes.length, snapshots.length);
    receipt.historicalProof.prefixes.forEach((prefix, index) => {
      assert.equal(prefix.index, index);
      assert.equal(prefix.tag, journal.entries[index].tag);
      assert.equal(prefix.when, journal.entries[index].when);
      assert.equal(prefix.sqlSha256, receipt.canonicalSql[index].sha256);
      assert.equal(
        prefix.id,
        snapshots[index].id,
        "historical snapshot identity changed",
      );
      assert.equal(
        prefix.prevId,
        snapshots[index].prevId,
        "historical snapshot parent changed",
      );
      assert.equal(
        prefix.snapshotFingerprint,
        modelSnapshotFingerprint(snapshots[index]),
        "historical snapshot differs from its native-verified prefix; unsafe generation refused",
      );
    });
  } else {
    assert.equal(
      receipt.historicalSnapshotAuthenticity,
      "not-established-by-current-prefix-repair",
    );
    assert(
      !receipt.historicalProof,
      "historical proof status disagrees with its evidence",
    );
  }
}

export function validateGenerationArguments(args: string[]) {
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (["--custom", "--breakpoints", "--prefix=index"].includes(argument))
      continue;
    if (argument.startsWith("--name=")) {
      assert(
        migrationNamePattern.test(argument.slice("--name=".length)),
        "migration name must be a single safe filename component",
      );
      continue;
    }
    if (argument === "--name") {
      assert(
        migrationNamePattern.test(args[++index] ?? ""),
        "migration name must be a single safe filename component",
      );
      continue;
    }
    if (argument === "--prefix" && args[++index] === "index") continue;
    throw new Error(
      `Unsupported db:generate argument ${argument}; schema/config/output overrides bypass the admitted baseline.`,
    );
  }
}

function verifyGeneratedModel(web: string) {
  const folder = mkdtempSync(join(tmpdir(), "slowlane-generation-model-"));
  try {
    const configuration = join(folder, "config.ts");
    writeFileSync(
      configuration,
      `import config from ${JSON.stringify(join(web, "drizzle.config.ts"))};\nexport default {...config,out:${JSON.stringify(join(folder, "model"))}};\n`,
    );
    execFileSync(
      process.execPath,
      [
        "--require",
        join(web, "scripts/drizzle-bigint-json.cjs"),
        join(web, "node_modules/drizzle-kit/bin.cjs"),
        "generate",
        "--config",
        configuration,
      ],
      { cwd: web, env: process.env, encoding: "utf8" },
    );
    const generated = JSON.parse(
      readFileSync(join(folder, "model/meta/0000_snapshot.json"), "utf8"),
    ) as Snapshot;
    const journal = JSON.parse(
      readFileSync(join(web, "drizzle/meta/_journal.json"), "utf8"),
    ) as Journal;
    const entry = journal.entries[journal.entries.length - 1];
    const latest = JSON.parse(
      readFileSync(
        join(
          web,
          `drizzle/meta/${String(entry.idx).padStart(4, "0")}_snapshot.json`,
        ),
        "utf8",
      ),
    ) as Snapshot;
    assert.equal(
      modelSnapshotFingerprint(latest),
      modelSnapshotFingerprint(generated),
      "Drizzle CLI did not register the actual source model; unsafe or incomplete generation refused",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const web = fileURLToPath(new URL("../../../", import.meta.url));
  if (process.argv.includes("--record")) {
    assert.deepEqual(
      process.argv.slice(2),
      ["--record"],
      "record mode accepts no generator flags",
    );
    const report = process.env.SCHEMA_PARITY_NATIVE_REPORT;
    const model = process.env.SCHEMA_PARITY_GENERATED_SNAPSHOT;
    const registered = process.env.SCHEMA_PARITY_REGISTERED_SNAPSHOT;
    const output = process.env.SCHEMA_PARITY_BASELINE_OUTPUT;
    assert(
      report && model && registered && output,
      "explicit native artifacts and scratch receipt output required",
    );
    assert(
      resolve(output).startsWith("/tmp/") && !existsSync(output),
      "receipt output must be new disposable scratch space",
    );
    let receipt = createGenerationBaselineReceipt(
      readFileSync(report, "utf8"),
      JSON.parse(readFileSync(model, "utf8")),
      JSON.parse(readFileSync(registered, "utf8")),
    );
    const historicalSummary = process.env.SCHEMA_PARITY_HISTORY_AUDIT;
    if (historicalSummary) {
      const summaryText = readFileSync(historicalSummary, "utf8");
      const summary = JSON.parse(summaryText);
      const reportFolder =
        process.env.SCHEMA_PARITY_HISTORY_REPORT_DIRECTORY ??
        join(dirname(historicalSummary), "native-audit");
      receipt = attachHistoricalGenerationProof(
        receipt,
        summary.prefixes.map((_: unknown, index: number) =>
          JSON.parse(
            readFileSync(
              join(
                dirname(registered),
                `${String(index).padStart(4, "0")}_snapshot.json`,
              ),
              "utf8",
            ),
          ),
        ),
        {
          summaryText,
          snapshotTexts: summary.prefixes.map((_: unknown, index: number) =>
            readFileSync(
              join(
                reportFolder,
                `${String(index).padStart(4, "0")}-stored-snapshot.json`,
              ),
              "utf8",
            ),
          ),
          nativeReportTexts: summary.prefixes.map(
            (prefix: { report: string }) => {
              assert(
                /^\d{4,}-catalog-report\.json$/u.test(prefix.report),
                "invalid historical native report path",
              );
              return readFileSync(join(reportFolder, prefix.report), "utf8");
            },
          ),
        },
      );
    }
    writeFileSync(output, `${JSON.stringify(receipt, null, 2)}\n`);
    console.info(`Recorded current-prefix native model receipt: ${output}`);
  } else {
    const arguments_ = process.argv.slice(2);
    validateGenerationArguments(arguments_);
    const folder = join(web, "drizzle");
    const journal = JSON.parse(
      readFileSync(join(folder, "meta/_journal.json"), "utf8"),
    ) as Journal;
    const receiptPath =
      process.env.SCHEMA_PARITY_GENERATION_RECEIPT ??
      join(web, "drizzle-native-baseline.json");
    assert(
      existsSync(receiptPath),
      "Native schema baseline is not admitted; run the isolated parity rehearsal before db:generate.",
    );
    assertGenerationBaseline(
      journal,
      journal.entries.map((entry) =>
        JSON.parse(
          readFileSync(
            join(
              folder,
              `meta/${String(entry.idx).padStart(4, "0")}_snapshot.json`,
            ),
            "utf8",
          ),
        ),
      ),
      journal.entries.map((entry) =>
        readFileSync(join(folder, `${entry.tag}.sql`), "utf8"),
      ),
      JSON.parse(readFileSync(receiptPath, "utf8")),
    );
    console.info(
      "Current registered prefix matches its native-tested model baseline; prospective source changes may be generated.",
    );
    execFileSync(
      process.execPath,
      [
        "--require",
        join(web, "scripts/drizzle-bigint-json.cjs"),
        join(web, "node_modules/drizzle-kit/bin.cjs"),
        "generate",
        ...arguments_,
      ],
      { cwd: web, env: process.env, stdio: "inherit" },
    );
    verifyGeneratedModel(web);
  }
}
