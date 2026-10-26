import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CANONICAL_MIGRATIONS,
  INHERITED_METADATA_SHA256,
  RECOVERY_SOURCE,
  sha256,
} from "./manifest";
import { compareSnapshotToCatalog } from "./snapshot-parity";
import {
  assessUnsupportedSemantics,
  buildUnsupportedSemanticsSpec,
  type CanonicalFileEvidence,
} from "./unsupported-semantics";

export const A2_HARNESS_COMMIT = "ab6ffa51b9960de98124d1fa72997f611d85edb6";
export const PREFIX_SUMMARY_SHA256 =
  "c1a229ad2093fe7299ffcda4d4e00eeb02716c50f02ae5d882d13137fe2a3bf3";
export const CONTROLS_SUMMARY_SHA256 =
  "39935942968310f89dd577c57543d35d76d4c1fef5752ba01614fcf2cb604874";

const EXPECTED_DATABASE = {
  host: "127.0.0.1",
  port: 55432,
  name: "slowlane_metadata_prefix_20261026",
  oid: "50821",
  role: "slowlane_test",
};
const EXPECTED_SERVER = "18.6 (Debian 18.6-1.pgdg12+2)";
const EXPECTED_DRIVER = "postgres";
const EXPECTED_FILES = [
  ...CANONICAL_MIGRATIONS.map(([file]) => `drizzle/${file}`),
  ...Object.keys(INHERITED_METADATA_SHA256).map((file) => `drizzle/${file}`),
];

type JsonObject = Record<string, unknown>;
type HashEntry = { path: string; sha256: string };

export type ParityReportOptions = {
  webRoot: string;
  a2Root: string;
  prefixSummaryPath: string;
  controlsSummaryPath: string;
  controlsReceiptPath: string;
  reporterCommit: string;
  outputParent: string;
};

function object(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function parseJson(bytes: Uint8Array, label: string): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
}

export function assertEvidenceValue(
  actual: unknown,
  expected: unknown,
  label: string,
): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${label}: evidence binding mismatch`);
}

const assertEqual = assertEvidenceValue;

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
  );
}

export function validateRelativeArtifactPath(relativePath: string): string {
  if (
    isAbsolute(relativePath) ||
    relativePath.includes("\\") ||
    relativePath
      .split("/")
      .some((part) => part === ".." || part === "" || part === ".")
  ) {
    throw new Error(
      "Artifact path is absolute, malformed, or traverses its evidence root",
    );
  }
  return relativePath;
}

async function readContained(
  rootPath: string,
  relativePath: string,
): Promise<Buffer> {
  validateRelativeArtifactPath(relativePath);
  const root = await realpath(rootPath);
  const parts = relativePath.split("/");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink())
      throw new Error("Artifact paths may not traverse symbolic links");
  }
  const actual = await realpath(current);
  if (!isInside(root, actual))
    throw new Error("Artifact path escaped its evidence root");
  const info = await lstat(actual);
  if (!info.isFile()) throw new Error("Artifact path is not a regular file");
  return readFile(actual);
}

async function listFiles(rootPath: string): Promise<string[]> {
  const root = await realpath(rootPath);
  const files: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        throw new Error("Evidence tree contains a symbolic link");
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile())
        files.push(relative(root, full).split(sep).join("/"));
      else throw new Error("Evidence tree contains a non-file entry");
    }
  }
  await visit(root);
  return files.sort();
}

async function realInputFile(path: string, label: string): Promise<string> {
  const absolute = resolve(path);
  const info = await lstat(absolute);
  if (info.isSymbolicLink() || !info.isFile())
    throw new Error(`${label} must be a regular non-symlink file`);
  return realpath(absolute);
}

async function readPinnedInput(path: string, label: string): Promise<Buffer> {
  const canonical = await realInputFile(path, label);
  if (canonical !== resolve(path))
    throw new Error(`${label} path is not canonical`);
  return readFile(canonical);
}

async function realDirectory(path: string, label: string): Promise<string> {
  const absolute = resolve(path);
  const info = await lstat(absolute);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error(`${label} must be a non-symlink directory`);
  return realpath(absolute);
}

async function preflightReportPaths(
  options: ParityReportOptions,
): Promise<ParityReportOptions> {
  const webRoot = await realDirectory(options.webRoot, "Web root");
  const a2Root = await realDirectory(options.a2Root, "A2 evidence root");
  const outputParent = await realDirectory(
    options.outputParent,
    "Report output parent",
  );
  const expectedWork = resolve(webRoot, "scripts/recovery/.work");
  if (outputParent !== expectedWork)
    throw new Error("Report output must use the ignored recovery .work path");
  if (!isInside(webRoot, a2Root) || a2Root === outputParent)
    throw new Error(
      "A2 evidence root must be inside the web recovery worktree",
    );
  if (!isInside(outputParent, a2Root))
    throw new Error(
      "A2 evidence root must be inside the ignored recovery .work path",
    );
  if (isInside(a2Root, outputParent))
    throw new Error("Report output parent overlaps A2 evidence");
  const repoRoot = resolve(webRoot, "../..");
  const ignorePath = await realInputFile(
    join(repoRoot, ".gitignore"),
    "Repository ignore file",
  );
  const ignoreFile = await readFile(ignorePath, "utf8");
  if (!ignoreFile.split(/\r?\n/).includes("/apps/web/scripts/recovery/.work/"))
    throw new Error("Report output parent is not pinned as ignored work data");

  const prefixSummaryPath = await realInputFile(
    options.prefixSummaryPath,
    "Root prefix summary",
  );
  const controlsSummaryPath = await realInputFile(
    options.controlsSummaryPath,
    "Root controls summary",
  );
  const controlsReceiptPath = await realInputFile(
    options.controlsReceiptPath,
    "Catalog controls receipt",
  );
  const evidenceFiles = [
    prefixSummaryPath,
    controlsSummaryPath,
    controlsReceiptPath,
  ];
  if (new Set(evidenceFiles).size !== evidenceFiles.length)
    throw new Error("Report evidence file paths overlap");
  const sourceFiles = [
    ...CANONICAL_MIGRATIONS.map(([file]) => `drizzle/${file}`),
    ...Object.keys(INHERITED_METADATA_SHA256).map((file) => `drizzle/${file}`),
  ];
  const sourcePaths: string[] = [];
  for (const file of sourceFiles) {
    const path = await realInputFile(
      join(webRoot, file),
      `Pinned source ${file}`,
    );
    if (!isInside(webRoot, path))
      throw new Error(`Pinned source ${file} escaped the web root`);
    sourcePaths.push(path);
  }
  const a2Paths = (await listFiles(a2Root)).map((file) => join(a2Root, file));
  const allInputs = [...evidenceFiles, ...sourcePaths, ...a2Paths];
  if (new Set(allInputs).size !== allInputs.length)
    throw new Error("Report evidence files overlap across input roots");
  for (const file of evidenceFiles)
    if (isInside(a2Root, file))
      throw new Error(
        "Root summary and controls evidence must be outside A2 data",
      );
  for (const file of allInputs) {
    const relativeToWork = relative(outputParent, file);
    if (
      relativeToWork !== ".." &&
      !relativeToWork.startsWith(`..${sep}`) &&
      !isAbsolute(relativeToWork) &&
      relativeToWork.split(sep)[0]?.startsWith("parity-report-") &&
      relativeToWork.length > 0
    )
      throw new Error("Report evidence path collides with report output space");
  }
  return {
    ...options,
    webRoot,
    a2Root,
    prefixSummaryPath,
    controlsSummaryPath,
    controlsReceiptPath,
    outputParent,
  };
}

export async function assertFileHash(
  root: string,
  path: string,
  expected: string,
  label: string,
): Promise<Buffer> {
  const bytes = await readContained(root, path);
  if (sha256(bytes) !== expected)
    throw new Error(`${label}: raw file hash mismatch`);
  return bytes;
}

export function validateSummaryPrefixRow(
  summary: JsonObject,
  index: number,
  expectedFile: string,
  expectedHash: string,
): JsonObject {
  const rows = summary.prefixCatalogs;
  if (!Array.isArray(rows) || !object(rows[index]))
    throw new Error(`Root summary lacks catalog prefix ${index}`);
  const row = rows[index] as JsonObject;
  if (row.prefix !== index)
    throw new Error(`Root summary prefix order differs at ${index}`);
  assertEqual(row.canonicalFile, expectedFile, `summary prefix ${index} file`);
  assertEqual(
    row.canonicalSha256,
    expectedHash,
    `summary prefix ${index} SQL hash`,
  );
  if (
    typeof row.catalogSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(row.catalogSha256)
  )
    throw new Error(`Root summary prefix ${index} catalog hash is malformed`);
  return row;
}

const summaryPrefix = (summary: JsonObject, index: number) =>
  validateSummaryPrefixRow(
    summary,
    index,
    CANONICAL_MIGRATIONS[index]?.[0] ?? "",
    CANONICAL_MIGRATIONS[index]?.[1] ?? "",
  );

function summaryPull(summary: JsonObject, index: number): JsonObject {
  const rows = summary.pullReceipts;
  if (!Array.isArray(rows) || !object(rows[index]))
    throw new Error(`Root summary lacks pull receipt ${index}`);
  const row = rows[index] as JsonObject;
  if (row.prefix !== index || row.status !== "passed-output-checks")
    throw new Error(`Root summary pull status or prefix differs at ${index}`);
  return row;
}

export function validateRootSummaryBindings(
  summary: unknown,
): asserts summary is JsonObject {
  if (!object(summary)) throw new Error("Root prefix summary is malformed");
  assertEqual(
    summary.applicationInputCommit,
    RECOVERY_SOURCE,
    "root summary source",
  );
  assertEqual(
    summary.harnessCommit,
    A2_HARNESS_COMMIT,
    "root summary A2 harness",
  );
  assertEqual(
    summary.database,
    {
      name: EXPECTED_DATABASE.name,
      oid: EXPECTED_DATABASE.oid,
      role: EXPECTED_DATABASE.role,
      host: EXPECTED_DATABASE.host,
      port: EXPECTED_DATABASE.port,
    },
    "root summary database",
  );
  assertEqual(
    Array.isArray(summary.prefixCatalogs) ? summary.prefixCatalogs.length : -1,
    13,
    "root summary catalog count",
  );
  assertEqual(summary.pullReceiptCount, 13, "root summary pull count");
  assertEqual(
    Array.isArray(summary.pullReceipts) ? summary.pullReceipts.length : -1,
    13,
    "root summary receipt records",
  );
}

export function assertDatabaseBinding(value: unknown, label: string): void {
  if (!object(value)) throw new Error(`${label}: database identity is missing`);
  assertEqual(value.name, EXPECTED_DATABASE.name, `${label} database name`);
  assertEqual(value.oid, EXPECTED_DATABASE.oid, `${label} database OID`);
  assertEqual(
    value.currentUser,
    EXPECTED_DATABASE.role,
    `${label} database role`,
  );
  assertEqual(value.owner, EXPECTED_DATABASE.role, `${label} database owner`);
}

export function assertConnectionBinding(value: unknown, label: string): void {
  if (!object(value)) throw new Error(`${label}: connection target is missing`);
  assertEqual(value.host, EXPECTED_DATABASE.host, `${label} host`);
  assertEqual(value.port, EXPECTED_DATABASE.port, `${label} port`);
  assertEqual(value.role, EXPECTED_DATABASE.role, `${label} role`);
}

function assertToolBinding(value: JsonObject, label: string): void {
  assertEqual(value.source, RECOVERY_SOURCE, `${label} application source`);
  assertEqual(value.harnessCommit, A2_HARNESS_COMMIT, `${label} A2 harness`);
  assertEqual(value.driver, EXPECTED_DRIVER, `${label} driver`);
  assertEqual(value.drizzleKit, "0.31.11", `${label} Drizzle Kit`);
  assertEqual(value.drizzleOrm, "0.44.7", `${label} Drizzle ORM`);
  assertEqual(value.serverVersion, EXPECTED_SERVER, `${label} server version`);
  assertConnectionBinding(value.connectionTarget, label);
  assertDatabaseBinding(value.database, label);
}

export function parseSnapshotAndJournal(
  snapshotBytes: Buffer,
  journalBytes: Buffer,
  label: string,
): {
  snapshot: JsonObject;
  journal: JsonObject & { entries: JsonObject[] };
} {
  const snapshot = parseJson(snapshotBytes, `${label} snapshot`);
  const journal = parseJson(journalBytes, `${label} journal`);
  if (
    !object(snapshot) ||
    snapshot.version !== "7" ||
    snapshot.dialect !== "postgresql"
  )
    throw new Error(`${label}: snapshot is not PostgreSQL v7`);
  if (
    !object(journal) ||
    journal.version !== "7" ||
    journal.dialect !== "postgresql" ||
    !Array.isArray(journal.entries) ||
    journal.entries.length !== 1 ||
    !journal.entries.every(object)
  )
    throw new Error(
      `${label}: pull journal is not a standalone PostgreSQL v7 entry`,
    );
  const entry = journal.entries[0];
  if (
    !object(entry) ||
    entry.idx !== 0 ||
    entry.version !== "7" ||
    typeof entry.tag !== "string" ||
    !/^0000_[A-Za-z0-9_-]+$/.test(entry.tag)
  )
    throw new Error(`${label}: pull journal entry is malformed`);
  return {
    snapshot,
    journal: journal as JsonObject & { entries: JsonObject[] },
  };
}

async function validateA2Evidence(options: ParityReportOptions): Promise<{
  inputHashes: Record<string, string>;
  inputPaths: Record<string, string>;
  inherited: JsonObject[];
  prefixCatalogs: JsonObject[];
  pullSnapshots: JsonObject[];
  controls: JsonObject;
  canonicalFiles: Record<string, CanonicalFileEvidence>;
}> {
  if (!/^[0-9a-f]{40}$/.test(options.reporterCommit))
    throw new Error("Reporter source commit must be an exact full Git SHA");
  const webRoot = await realpath(options.webRoot);
  const a2Root = await realpath(options.a2Root);
  if (!isInside(webRoot, a2Root))
    throw new Error("A2 run root must be inside the supplied web root");

  const summaryBytes = await readPinnedInput(
    options.prefixSummaryPath,
    "Root prefix summary",
  );
  const controlsSummaryBytes = await readPinnedInput(
    options.controlsSummaryPath,
    "Root controls summary",
  );
  if (sha256(summaryBytes) !== PREFIX_SUMMARY_SHA256)
    throw new Error(
      "Root prefix summary raw hash differs from the reviewed A2 summary",
    );
  if (sha256(controlsSummaryBytes) !== CONTROLS_SUMMARY_SHA256)
    throw new Error(
      "Root controls summary raw hash differs from the reviewed A2 summary",
    );
  const summary = parseJson(summaryBytes, "Root prefix summary");
  const controlsSummary = parseJson(
    controlsSummaryBytes,
    "Root controls summary",
  );
  validateRootSummaryBindings(summary);
  if (!object(controlsSummary))
    throw new Error("Root controls summary is malformed");
  assertToolBinding(controlsSummary, "root controls summary");

  const controlsBytes = await readPinnedInput(
    options.controlsReceiptPath,
    "Catalog controls receipt",
  );
  const controlsReceiptHash = sha256(controlsBytes);
  const controlsSummaryRecord = parseJson(
    controlsSummaryBytes,
    "Root controls summary",
  ) as JsonObject;
  assertEqual(
    controlsSummaryRecord.originalReceiptSha256,
    controlsReceiptHash,
    "controls receipt raw hash",
  );
  const controls = parseJson(controlsBytes, "Catalog controls receipt");
  if (!object(controls))
    throw new Error("Catalog controls receipt is malformed");
  assertToolBinding(controls, "catalog controls");
  assertEqual(
    controls.status,
    "passed-diagnostic-controls",
    "catalog controls status",
  );
  assertEqual(controls.rollbackSucceeded, true, "catalog controls rollback");
  assertEqual(controls.baselineRestored, true, "catalog controls baseline");
  assertEqual(
    controls.extensionsInstalled,
    false,
    "catalog controls extension installation",
  );
  assertEqual(
    controls.canonicalSqlExecuted,
    false,
    "catalog controls canonical SQL execution",
  );
  if (
    !object(controls.catalogHashes) ||
    controls.catalogHashes.empty !== controls.catalogHashes.afterRollback
  )
    throw new Error(
      "Catalog controls did not restore the identical catalog hash",
    );
  if (controls.baselineBeforeSha256 !== controls.baselineAfterSha256)
    throw new Error(
      "Catalog controls did not restore the identical baseline hash",
    );

  const inherited: JsonObject[] = [];
  const canonicalFiles: Record<string, CanonicalFileEvidence> = {};
  const inputHashes: Record<string, string> = {
    prefixSummary: sha256(summaryBytes),
    controlsSummary: sha256(controlsSummaryBytes),
    controlsReceipt: controlsReceiptHash,
  };
  const inputPaths = {
    webRoot,
    a2RunRoot: a2Root,
    prefixSummary: await realpath(options.prefixSummaryPath),
    controlsSummary: await realpath(options.controlsSummaryPath),
    controlsReceipt: await realpath(options.controlsReceiptPath),
  };
  for (const [file, expected] of CANONICAL_MIGRATIONS) {
    const bytes = await assertFileHash(
      webRoot,
      `drizzle/${file}`,
      expected,
      file,
    );
    const contents = bytes.toString("utf8");
    canonicalFiles[file] = { contents, sha256: expected };
    inputHashes[`canonical:${file}`] = sha256(bytes);
  }
  const inheritedJournalBytes = await assertFileHash(
    webRoot,
    "drizzle/meta/_journal.json",
    INHERITED_METADATA_SHA256["meta/_journal.json"],
    "inherited journal",
  );
  const inheritedJournal = parseJson(
    inheritedJournalBytes,
    "inherited journal",
  );
  if (
    !object(inheritedJournal) ||
    inheritedJournal.version !== "7" ||
    inheritedJournal.dialect !== "postgresql" ||
    !Array.isArray(inheritedJournal.entries) ||
    inheritedJournal.entries.length !== 3
  )
    throw new Error("Frozen inherited journal is malformed");
  for (let i = 0; i < 3; i += 1) {
    const entry = inheritedJournal.entries[i];
    const expectedTag = CANONICAL_MIGRATIONS[i][0].replace(/\.sql$/, "");
    if (
      !object(entry) ||
      entry.idx !== i ||
      entry.version !== "7" ||
      entry.tag !== expectedTag
    )
      throw new Error(
        `Frozen inherited journal entry ${i} differs from canonical SQL`,
      );
  }
  for (const [file, expected] of Object.entries(INHERITED_METADATA_SHA256)) {
    const bytes = await assertFileHash(
      webRoot,
      `drizzle/${file}`,
      expected,
      file,
    );
    inputHashes[`inherited:${file}`] = sha256(bytes);
    if (file === "meta/_journal.json") continue;
    const value = parseJson(bytes, file);
    if (
      !object(value) ||
      value.version !== "7" ||
      value.dialect !== "postgresql"
    )
      throw new Error(`${file}: frozen snapshot is malformed`);
    inherited.push(value);
  }
  for (let i = 1; i < inherited.length; i += 1)
    if (inherited[i].prevId !== inherited[i - 1].id)
      throw new Error("Frozen inherited snapshot chain is broken");
  const inheritedByPrefix = inherited;

  const replayBytes = await readContained(a2Root, "replay-start-receipt.json");
  const replayReceipt = parseJson(replayBytes, "A2 replay start receipt");
  if (!object(replayReceipt))
    throw new Error("A2 replay start receipt is malformed");
  assertToolBinding(replayReceipt, "A2 replay start");
  const expectedManifest: HashEntry[] = EXPECTED_FILES.map((path) => {
    const file = path.slice("drizzle/".length);
    const expected =
      CANONICAL_MIGRATIONS.find(([name]) => name === file)?.[1] ??
      INHERITED_METADATA_SHA256[file as keyof typeof INHERITED_METADATA_SHA256];
    return { path, sha256: expected };
  }).sort((a, b) => a.path.localeCompare(b.path));
  const manifest = replayReceipt.manifest;
  if (!Array.isArray(manifest))
    throw new Error("A2 replay manifest is missing");
  assertEqual(
    [...manifest].sort((a, b) =>
      String((a as JsonObject).path).localeCompare(
        String((b as JsonObject).path),
      ),
    ),
    expectedManifest,
    "A2 replay manifest",
  );
  assertEqual(
    controls.canonicalManifestSha256,
    sha256(JSON.stringify(manifest)),
    "catalog controls canonical manifest",
  );
  inputHashes.replayStartReceipt = sha256(replayBytes);

  const prefixCatalogs: JsonObject[] = [];
  const pullSnapshots: JsonObject[] = [];
  let totalFiles = 0;
  for (let index = 0; index < CANONICAL_MIGRATIONS.length; index += 1) {
    const [canonicalFile, canonicalHash] = CANONICAL_MIGRATIONS[index];
    const prefix = String(index).padStart(4, "0");
    const catalogPath = `${prefix}-catalog.json`;
    const summaryCatalog = summaryPrefix(summary, index);
    assertEqual(
      summaryCatalog.canonicalFile,
      canonicalFile,
      `summary prefix ${prefix} file`,
    );
    assertEqual(
      summaryCatalog.canonicalSha256,
      canonicalHash,
      `summary prefix ${prefix} SQL hash`,
    );
    if (typeof summaryCatalog.catalogSha256 !== "string")
      throw new Error(`summary prefix ${prefix} catalog hash is missing`);
    const catalogBytes = await assertFileHash(
      a2Root,
      catalogPath,
      summaryCatalog.catalogSha256,
      `catalog ${prefix}`,
    );
    const replay = parseJson(catalogBytes, `catalog ${prefix}`);
    if (!object(replay) || !object(replay.catalog))
      throw new Error(`catalog ${prefix} is malformed`);
    assertToolBinding(replay, `catalog ${prefix}`);
    assertEqual(
      replay.prefix,
      canonicalFile,
      `catalog ${prefix} canonical file`,
    );
    assertEqual(
      replay.migrationSha256,
      canonicalHash,
      `catalog ${prefix} SQL hash`,
    );
    assertEqual(
      replay.catalog && Object.keys(replay.catalog).sort(),
      [
        "constraints",
        "drizzleInfrastructure",
        "enums",
        "extensions",
        "indexes",
        "policies",
        "schemas",
        "sequences",
        "tablesAndColumns",
        "triggers",
        "userTypes",
        "views",
      ],
      `catalog ${prefix} category coverage`,
    );
    const catalogObject = replay.catalog;
    for (const category of [
      "schemas",
      "drizzleInfrastructure",
      "tablesAndColumns",
      "enums",
      "constraints",
      "indexes",
      "sequences",
      "userTypes",
      "views",
      "policies",
      "triggers",
      "extensions",
    ])
      if (
        !Array.isArray(catalogObject[category]) ||
        !(catalogObject[category] as unknown[]).every(object)
      )
        throw new Error(`catalog ${prefix} category ${category} is malformed`);
    assertEqual(
      Array.isArray(replay.unsupportedSemantics),
      true,
      `catalog ${prefix} unsupported ledger`,
    );
    prefixCatalogs.push(replay);
    inputHashes[`catalog:${prefix}`] = sha256(catalogBytes);

    const pullSummaryRow = summaryPullRow(summary, index);
    const pullRoot = `pulls/${prefix}`;
    const commandPath = `${pullRoot}/recovery-pull-command.json`;
    const hashListPath = `${pullRoot}/recovery-pull-output-hashes.json`;
    const commandBytes = await assertFileHash(
      a2Root,
      commandPath,
      String(pullSummaryRow.commandReceiptSha256),
      `pull command ${prefix}`,
    );
    const hashListBytes = await assertFileHash(
      a2Root,
      hashListPath,
      String(pullSummaryRow.outputHashInventorySha256),
      `pull output inventory ${prefix}`,
    );
    const commandReceipt = parseJson(commandBytes, `pull command ${prefix}`);
    if (!object(commandReceipt))
      throw new Error(`pull command ${prefix} is malformed`);
    assertToolBinding(commandReceipt, `pull command ${prefix}`);
    assertEqual(
      commandReceipt.status,
      "passed-output-checks",
      `pull command ${prefix} status`,
    );
    assertEqual(
      commandReceipt.prefix,
      canonicalFile,
      `pull command ${prefix} canonical file`,
    );
    assertEqual(
      commandReceipt.migrationSha256,
      canonicalHash,
      `pull command ${prefix} SQL hash`,
    );
    assertEqual(
      commandReceipt.replayReceiptSha256,
      sha256(JSON.stringify(replay)),
      `pull command ${prefix} replay link`,
    );
    assertEqual(
      commandReceipt.manifest,
      replayReceipt.manifest,
      `pull command ${prefix} manifest`,
    );
    const hashes = parseJson(hashListBytes, `pull output inventory ${prefix}`);
    if (
      !Array.isArray(hashes) ||
      !hashes.every(
        (item) =>
          object(item) &&
          typeof item.path === "string" &&
          typeof item.sha256 === "string",
      )
    )
      throw new Error(`pull output inventory ${prefix} is malformed`);
    const actualPaths = await listFiles(resolve(a2Root, pullRoot));
    const inventoryPaths = hashes
      .map((item) => String((item as JsonObject).path))
      .sort();
    const expectedActualPaths = actualPaths.filter(
      (path) => path !== "recovery-pull-output-hashes.json",
    );
    assertEqual(
      inventoryPaths,
      expectedActualPaths,
      `pull output paths ${prefix}`,
    );
    totalFiles += inventoryPaths.length;
    for (const item of hashes as HashEntry[]) {
      if (item.path.includes("recovery-pull-output-hashes.json"))
        throw new Error("Pull output inventory may not hash itself");
      await assertFileHash(
        resolve(a2Root, pullRoot),
        item.path,
        item.sha256,
        `pull ${prefix}/${item.path}`,
      );
      inputHashes[`pull-output:${prefix}/${item.path}`] = item.sha256;
    }
    for (const declaration of ["schema.ts", "relations.ts"]) {
      const bytes = await readContained(resolve(a2Root, pullRoot), declaration);
      if (bytes.toString("utf8").trim().length === 0)
        throw new Error(`pull ${prefix} emitted an empty ${declaration}`);
    }
    const snapshotBytes = await readContained(
      resolve(a2Root, pullRoot),
      "meta/0000_snapshot.json",
    );
    const journalBytes = await readContained(
      resolve(a2Root, pullRoot),
      "meta/_journal.json",
    );
    assertEqual(
      commandReceipt.snapshotSha256,
      sha256(snapshotBytes),
      `pull snapshot ${prefix} link`,
    );
    assertEqual(
      commandReceipt.journalSha256,
      sha256(journalBytes),
      `pull journal ${prefix} link`,
    );
    const { snapshot, journal } = parseSnapshotAndJournal(
      snapshotBytes,
      journalBytes,
      `pull ${prefix}`,
    );
    const entry = journal.entries[0];
    if (!inventoryPaths.includes(`${String(entry.tag)}.sql`))
      throw new Error(`pull ${prefix} journal SQL artifact is missing`);
    const rootPullSummary = pullSummaryRow;
    assertEqual(
      rootPullSummary.commandReceiptSha256,
      sha256(commandBytes),
      `root pull command ${prefix} hash`,
    );
    assertEqual(
      rootPullSummary.outputHashInventorySha256,
      sha256(hashListBytes),
      `root pull inventory ${prefix} hash`,
    );
    pullSnapshots.push(snapshot);
    inputHashes[`pull-command:${prefix}`] = sha256(commandBytes);
    inputHashes[`pull-inventory:${prefix}`] = sha256(hashListBytes);
    inputHashes[`pull-snapshot:${prefix}`] = sha256(snapshotBytes);
  }
  assertEqual(
    summary.fileCount,
    totalFiles + 27,
    "root summary complete file count",
  );
  return {
    inputHashes,
    inputPaths,
    inherited: inheritedByPrefix,
    prefixCatalogs,
    pullSnapshots,
    controls,
    canonicalFiles,
  };
}

function summaryPullRow(summary: JsonObject, index: number): JsonObject {
  const value = summaryPull(summary, index);
  if (
    typeof value.commandReceiptSha256 !== "string" ||
    typeof value.outputHashInventorySha256 !== "string"
  )
    throw new Error(`Root summary pull hashes are missing for ${index}`);
  return value;
}

export async function runParityReport(
  options: ParityReportOptions,
): Promise<string> {
  const safeOptions = await preflightReportPaths(options);
  const reporterCommit = safeOptions.reporterCommit;
  if (!/^[0-9a-f]{40}$/.test(reporterCommit))
    throw new Error("Reporter commit must be an exact full Git SHA");
  const parent = safeOptions.outputParent;
  const root = await mkdtemp(join(parent, "parity-report-"));
  let report: JsonObject;
  try {
    if (isInside(safeOptions.a2Root, root))
      throw new Error("Report output overlaps A2 evidence");
    const evidence = await validateA2Evidence(safeOptions);
    const parity = [0, 1, 2].flatMap((index) => {
      const catalog = evidence.prefixCatalogs[index].catalog as JsonObject;
      return [
        {
          ...compareSnapshotToCatalog({
            prefix: index,
            snapshot: evidence.inherited[index],
            catalog,
          }),
          snapshotKind: "inherited",
        },
        {
          ...compareSnapshotToCatalog({
            prefix: index,
            snapshot: evidence.pullSnapshots[index],
            catalog,
          }),
          snapshotKind: "fresh-pull",
        },
      ];
    });
    const unsupportedSpec = buildUnsupportedSemanticsSpec(
      evidence.canonicalFiles,
    );
    const unsupported = assessUnsupportedSemantics(
      unsupportedSpec,
      evidence.prefixCatalogs.at(-1)?.catalog as JsonObject,
    );
    const anyFailure = parity.some((item) => item.verdict === "FAIL");
    const anyIncomplete = parity.some((item) => item.verdict === "INCOMPLETE");
    report = {
      reportVersion: 1,
      evidenceValidity: "VALID",
      parityVerdict: anyFailure
        ? "FAIL"
        : anyIncomplete
          ? "INCOMPLETE"
          : "PASS",
      admission: "NOT AN ADMISSION OR POLICY DECISION",
      reporterCommit,
      applicationInputCommit: RECOVERY_SOURCE,
      a2HarnessCommit: A2_HARNESS_COMMIT,
      databaseIdentity: EXPECTED_DATABASE,
      toolchain: {
        driver: EXPECTED_DRIVER,
        drizzleKit: "0.31.11",
        drizzleOrm: "0.44.7",
        serverVersion: EXPECTED_SERVER,
      },
      inputPaths: evidence.inputPaths,
      inputHashes: evidence.inputHashes,
      catalogControls: {
        receiptSha256: evidence.inputHashes.controlsReceipt,
        status: evidence.controls.status,
        rollbackSucceeded: evidence.controls.rollbackSucceeded,
        baselineRestored: evidence.controls.baselineRestored,
      },
      parity,
      unsupportedSemantics: unsupported,
      unsupportedSemanticsSpecification: unsupportedSpec,
      missingRoutineDefinitionEvidence: [
        "public.planning_canonical_jsonb(jsonb)",
        "public.advertising_reject_evidence_mutation()",
        "public.billing_reject_ledger_mutation()",
      ],
      missingExtensionMembershipEvidence: [
        "pgcrypto extension-owned object membership was not captured in A2 catalog",
      ],
      limitations: [
        "A2 catalog data has no routine definition or pg_depend extension-membership inventory.",
        "No behavioral proof was run.",
        "This report is offline diagnostic evidence only.",
      ],
    };
  } catch (error) {
    report = {
      reportVersion: 1,
      evidenceValidity: "INVALID_EVIDENCE",
      parityVerdict: "NOT_EVALUATED",
      admission: "NOT AN ADMISSION OR POLICY DECISION",
      reporterCommit,
      applicationInputCommit: RECOVERY_SOURCE,
      a2HarnessCommit: A2_HARNESS_COMMIT,
      failure:
        error instanceof Error
          ? error.message
          : "Unknown evidence validation failure",
    };
  }
  const reportJson = `${JSON.stringify(report, null, 2)}\n`;
  const reportHash = createHash("sha256").update(reportJson).digest("hex");
  await writeFile(join(root, "parity-report.json"), reportJson, { flag: "wx" });
  const markdown = renderParityMarkdown(report, reporterCommit, reportHash);
  await writeFile(join(root, "parity-report.md"), markdown, { flag: "wx" });
  return root;
}

export function renderParityMarkdown(
  report: JsonObject,
  reporterCommit: string,
  reportHash: string,
): string {
  const rows = Array.isArray(report.parity) ? report.parity.filter(object) : [];
  return [
    "# Offline metadata parity diagnostic",
    "",
    `Evidence validity: **${String(report.evidenceValidity)}**`,
    `Parity verdict: **${String(report.parityVerdict)}**`,
    "Admission: **not established**",
    `Reporter source commit: \`${reporterCommit}\``,
    `A2 harness source commit: \`${A2_HARNESS_COMMIT}\``,
    `JSON SHA-256: \`${reportHash}\``,
    "",
    ...(typeof report.failure === "string"
      ? [`Evidence failure: ${report.failure}`, ""]
      : []),
    ...rows.flatMap((row) => [
      `## Prefix ${String(row.prefix)} ${String(row.snapshotKind ?? "snapshot")}: ${String(row.verdict)}`,
      "",
      `Matches: ${Array.isArray(row.matches) ? row.matches.length : 0}; differences: ${Array.isArray(row.differences) ? row.differences.length : 0}; coverage gaps: ${Array.isArray(row.coverageGaps) ? row.coverageGaps.length : 0}.`,
      "",
    ]),
  ].join("\n");
}

function parseArgs(args: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--"))
      throw new Error(
        "Usage: parity-report.ts --web-root DIR --a2-root DIR --prefix-summary FILE --controls-summary FILE --controls-receipt FILE --reporter-commit SHA",
      );
    parsed[key.slice(2)] = value;
  }
  return parsed;
}

if (
  process.argv[1] &&
  basename(process.argv[1]) === basename(new URL(import.meta.url).pathname)
) {
  const args = parseArgs(process.argv.slice(2));
  const required = [
    "web-root",
    "a2-root",
    "prefix-summary",
    "controls-summary",
    "controls-receipt",
    "reporter-commit",
  ];
  for (const name of required)
    if (!args[name]) throw new Error(`Missing --${name}`);
  const webRoot = resolve(args["web-root"]);
  runParityReport({
    webRoot,
    a2Root: resolve(args["a2-root"]),
    prefixSummaryPath: resolve(args["prefix-summary"]),
    controlsSummaryPath: resolve(args["controls-summary"]),
    controlsReceiptPath: resolve(args["controls-receipt"]),
    reporterCommit: args["reporter-commit"],
    outputParent: resolve(webRoot, "scripts/recovery/.work"),
  })
    .then((root) => {
      console.log(
        `Offline diagnostic report created at ${root}; parity is diagnostic only.`,
      );
    })
    .catch((error: unknown) => {
      console.error(
        error instanceof Error ? error.message : "Offline report failed",
      );
      process.exitCode = 1;
    });
}
