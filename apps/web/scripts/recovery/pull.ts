import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  assertUnsupportedSemanticsThrough,
  type CatalogInventory,
  captureCatalog,
  catalogsMatchApplicationObjects,
} from "./catalog";
import {
  assertUrlMatchesGrant,
  loadGrant,
  verifyHarnessCheckout,
} from "./grant";
import { assertKitNoErrorEvidence } from "./kit-evidence";
import {
  assertDisposableOwnedDatabase,
  assertLocalConnectionUrl,
  assertPostgresServerVersion,
  connectWithKitDriver,
  isExpectedPostgresServerVersion,
  type LocalDatabaseIdentity,
} from "./local-guard";
import {
  CANONICAL_MIGRATIONS,
  RECOVERY_SOURCE,
  sha256,
  validateOrderedPrefix,
  verifyManifest,
} from "./manifest";
import { webRelativeWorkPath } from "./paths";
import { localToolEnv } from "./tool-env";
import { assertToolchain } from "./toolchain";

const execFileAsync = promisify(execFile);

async function fileHashes(
  directory: string,
): Promise<Array<{ path: string; sha256: string }>> {
  const files: string[] = [];
  async function visit(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const fullPath = join(path, entry.name);
      if (entry.isDirectory()) await visit(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  await visit(directory);
  const hashes = [];
  for (const path of files.sort())
    hashes.push({
      path: path.slice(directory.length + 1),
      sha256: sha256(await readFile(path)),
    });
  return hashes;
}

export function sanitizeDiagnosticText(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[redacted PostgreSQL URL]")
    .replace(/\b(password|pass|secret|token)=([^\s"']+)/gi, "$1=[redacted]");
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function validateFreshPullArtifacts(
  files: Array<{ path: string; sha256: string }>,
  snapshotValue: unknown,
  journalValue: unknown,
  schemaText: string,
  relationsText: string,
): void {
  const names = new Set(files.map(({ path }) => path));
  for (const required of [
    "schema.ts",
    "relations.ts",
    "meta/_journal.json",
    "meta/0000_snapshot.json",
  ]) {
    if (!names.has(required))
      throw new Error(`Installed Kit pull is missing ${required}`);
  }
  if (!schemaText.trim())
    throw new Error("Installed Kit pull emitted an empty schema declaration");
  if (!relationsText.trim())
    throw new Error(
      "Installed Kit pull emitted an empty relations declaration",
    );
  if (!isObjectRecord(snapshotValue))
    throw new Error("Installed Kit pull snapshot is not an object");
  const snapshot = snapshotValue;
  if (
    snapshot.version !== "7" ||
    snapshot.dialect !== "postgresql" ||
    typeof snapshot.id !== "string" ||
    snapshot.id.length === 0 ||
    typeof snapshot.prevId !== "string" ||
    !isObjectRecord(snapshot.tables) ||
    !isObjectRecord(snapshot.enums)
  ) {
    throw new Error(
      "Installed Kit pull snapshot has an invalid PostgreSQL v7 shape",
    );
  }
  for (const category of [
    "schemas",
    "sequences",
    "roles",
    "policies",
    "views",
    "_meta",
  ]) {
    if (!isObjectRecord(snapshot[category]))
      throw new Error(
        `Installed Kit pull snapshot has invalid ${category} objects`,
      );
  }
  const meta = snapshot._meta as Record<string, unknown>;
  for (const category of ["columns", "schemas", "tables"])
    if (!isObjectRecord(meta[category]))
      throw new Error(
        "Installed Kit pull snapshot has malformed _meta contents",
      );
  if (Object.keys(snapshot.tables).length === 0)
    throw new Error("Installed Kit pull snapshot contains no tables");
  for (const [identity, table] of Object.entries(snapshot.tables)) {
    if (!identity.includes(".") || !isObjectRecord(table))
      throw new Error(
        "Installed Kit pull snapshot contains a malformed table object",
      );
    if (
      typeof table.name !== "string" ||
      typeof table.schema !== "string" ||
      !isObjectRecord(table.columns) ||
      Object.keys(table.columns).length === 0 ||
      typeof table.isRLSEnabled !== "boolean"
    ) {
      throw new Error(
        `Installed Kit pull snapshot table ${identity} is malformed`,
      );
    }
    for (const category of [
      "indexes",
      "foreignKeys",
      "compositePrimaryKeys",
      "uniqueConstraints",
      "policies",
      "checkConstraints",
    ]) {
      if (!isObjectRecord(table[category]))
        throw new Error(
          `Installed Kit pull snapshot table ${identity} has malformed ${category}`,
        );
    }
    for (const [columnName, column] of Object.entries(table.columns)) {
      if (
        !isObjectRecord(column) ||
        column.name !== columnName ||
        typeof column.type !== "string" ||
        typeof column.primaryKey !== "boolean" ||
        typeof column.notNull !== "boolean"
      ) {
        throw new Error(
          `Installed Kit pull snapshot table ${identity} has malformed column ${columnName}`,
        );
      }
    }
  }
  for (const enumValue of Object.values(snapshot.enums)) {
    if (
      !isObjectRecord(enumValue) ||
      typeof enumValue.name !== "string" ||
      typeof enumValue.schema !== "string" ||
      !Array.isArray(enumValue.values) ||
      enumValue.values.some((value) => typeof value !== "string")
    ) {
      throw new Error(
        "Installed Kit pull snapshot contains a malformed enum object",
      );
    }
  }
  if (!isObjectRecord(journalValue))
    throw new Error("Installed Kit pull journal is not an object");
  const journal = journalValue;
  if (
    journal.version !== "7" ||
    journal.dialect !== "postgresql" ||
    !Array.isArray(journal.entries) ||
    journal.entries.length !== 1
  ) {
    throw new Error(
      "Installed Kit pull journal is not a standalone PostgreSQL v7 entry",
    );
  }
  const [entry] = journal.entries;
  if (
    !isObjectRecord(entry) ||
    entry.idx !== 0 ||
    entry.version !== "7" ||
    typeof entry.when !== "number" ||
    !Number.isSafeInteger(entry.when) ||
    entry.when <= 0 ||
    typeof entry.tag !== "string" ||
    !/^0000_[A-Za-z0-9_-]+$/.test(entry.tag) ||
    typeof entry.breakpoints !== "boolean"
  ) {
    throw new Error("Installed Kit pull journal entry is malformed");
  }
  if (
    !names.has(`${entry.tag}.sql`) ||
    !names.has(`meta/${entry.tag.slice(0, 4)}_snapshot.json`)
  )
    throw new Error(
      "Installed Kit pull journal does not refer to its emitted artifacts",
    );
  const expectedFiles = new Set([
    "schema.ts",
    "relations.ts",
    "meta/_journal.json",
    "meta/0000_snapshot.json",
    `${entry.tag}.sql`,
  ]);
  if (
    names.size !== expectedFiles.size ||
    [...names].some((name) => !expectedFiles.has(name))
  ) {
    throw new Error("Installed Kit pull emitted unexpected output paths");
  }
}

async function writePullCommandReceipt(
  output: string,
  receipt: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    join(output, "recovery-pull-command.json"),
    `${JSON.stringify(receipt, null, 2)}\n`,
    { flag: "wx" },
  );
}

export async function pullCurrentPrefix(options: {
  index: number;
  grantFile: string;
  webRoot: string;
  outputRoot: string;
}): Promise<void> {
  validateOrderedPrefix(options.index + 1);
  const grant = await loadGrant(options.grantFile, "drizzle-pull");
  await verifyHarnessCheckout(options.webRoot, grant.harnessCommit);
  const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
  if (!url)
    throw new Error(
      "Set only SLOWLANE_METADATA_DATABASE_URL from the root grant; DATABASE_URL fallback is forbidden",
    );
  assertUrlMatchesGrant(url, grant);
  assertLocalConnectionUrl(
    url,
    grant.database.name,
    grant.database.host,
    grant.database.port,
    grant.database.role,
  );
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const prefix = String(options.index).padStart(4, "0");
  const output = resolve(options.outputRoot, "pulls", prefix);
  const relativeOutput = webRelativeWorkPath(options.webRoot, output);
  try {
    await stat(output);
    throw new Error(
      "Pull output already exists; refusing to reuse the directory",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const replayReceipt = JSON.parse(
    await readFile(
      resolve(options.outputRoot, `${prefix}-catalog.json`),
      "utf8",
    ),
  ) as {
    source?: string;
    harnessCommit?: string;
    connectionTarget?: { host?: string; port?: number; role?: string };
    prefix?: string;
    migrationSha256?: string;
    database?: LocalDatabaseIdentity;
    driver?: "pg" | "postgres";
    serverVersion?: string;
    catalog?: CatalogInventory;
  };
  if (
    replayReceipt.source !== RECOVERY_SOURCE ||
    replayReceipt.harnessCommit !== grant.harnessCommit ||
    replayReceipt.connectionTarget?.host !== grant.database.host ||
    replayReceipt.connectionTarget?.port !== grant.database.port ||
    replayReceipt.connectionTarget?.role !== grant.database.role ||
    replayReceipt.prefix !== CANONICAL_MIGRATIONS[options.index][0] ||
    replayReceipt.migrationSha256 !== CANONICAL_MIGRATIONS[options.index][1] ||
    replayReceipt.driver !== toolchain.driverResolution ||
    !isExpectedPostgresServerVersion(
      replayReceipt.serverVersion ?? "",
      "18.6",
    ) ||
    replayReceipt.database?.name !== grant.database.name ||
    replayReceipt.database?.oid !== grant.database.expectedOid ||
    replayReceipt.database?.currentUser !== grant.database.role ||
    replayReceipt.database?.owner !== grant.database.role
  ) {
    throw new Error(
      `No matching immutable replay receipt for prefix ${prefix}`,
    );
  }

  const connection = await connectWithKitDriver(url);
  let database: LocalDatabaseIdentity;
  let serverVersion: string;
  let currentCatalog: CatalogInventory;
  try {
    if (connection.driver !== toolchain.driverResolution)
      throw new Error("Connected driver differs from installed Kit resolution");
    database = await assertDisposableOwnedDatabase(
      connection.query,
      grant.database.expectedOid,
      grant.database.name,
      grant.database.role,
    );
    serverVersion = await assertPostgresServerVersion(connection.query, "18.6");
    currentCatalog = await captureCatalog(connection.query);
  } finally {
    await connection.close();
  }
  if (
    JSON.stringify(replayReceipt.database) !== JSON.stringify(database) ||
    replayReceipt.serverVersion !== serverVersion ||
    !replayReceipt.catalog ||
    !catalogsMatchApplicationObjects(replayReceipt.catalog, currentCatalog)
  ) {
    throw new Error(
      `Current database catalog no longer matches replayed prefix ${prefix}`,
    );
  }
  assertUnsupportedSemanticsThrough(currentCatalog, options.index);

  await mkdir(output, { recursive: true });
  const env = localToolEnv({
    SLOWLANE_METADATA_DATABASE_URL: url,
    SLOWLANE_METADATA_OUTPUT_DIR: relativeOutput,
  });
  const command = [
    "pnpm",
    "exec",
    "drizzle-kit",
    "pull",
    "--config",
    "scripts/recovery/drizzle.local.config.ts",
  ];
  const baseReceipt = {
    source: RECOVERY_SOURCE,
    harnessCommit: grant.harnessCommit,
    connectionTarget: {
      host: grant.database.host,
      port: grant.database.port,
      role: grant.database.role,
    },
    prefix: CANONICAL_MIGRATIONS[options.index][0],
    migrationSha256: CANONICAL_MIGRATIONS[options.index][1],
    database,
    driver: toolchain.driverResolution,
    drizzleKit: toolchain.drizzleKit,
    drizzleOrm: toolchain.drizzleOrm,
    serverVersion,
    command,
    manifest,
    replayReceiptSha256: sha256(JSON.stringify(replayReceipt)),
  };
  let result: { stdout: string; stderr: string };
  try {
    result = await execFileAsync(command[0], command.slice(1), {
      cwd: options.webRoot,
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const captured = error as { stdout?: string; stderr?: string };
    await writePullCommandReceipt(output, {
      ...baseReceipt,
      status: "failed",
      stdout: sanitizeDiagnosticText(captured.stdout ?? ""),
      stderr: sanitizeDiagnosticText(captured.stderr ?? ""),
    });
    throw new Error(
      "Installed Kit pull failed; sanitized diagnostics were retained",
    );
  }
  const stdout = sanitizeDiagnosticText(result.stdout);
  const stderr = sanitizeDiagnosticText(result.stderr);
  try {
    assertKitNoErrorEvidence(stdout, stderr);
  } catch {
    await writePullCommandReceipt(output, {
      ...baseReceipt,
      status: "rejected-error-output",
      stdout,
      stderr,
    });
    throw new Error(
      "Installed Kit pull output contained error evidence; diagnostics were retained",
    );
  }

  let hashes: Array<{ path: string; sha256: string }> = [];
  let snapshotText = "";
  let journalText = "";
  let snapshotValue: unknown;
  let journalValue: unknown;
  try {
    hashes = await fileHashes(output);
    const schemaText = await readFile(join(output, "schema.ts"), "utf8").catch(
      () => "",
    );
    const relationsText = await readFile(
      join(output, "relations.ts"),
      "utf8",
    ).catch(() => "");
    snapshotText = await readFile(
      join(output, "meta/0000_snapshot.json"),
      "utf8",
    ).catch(() => "");
    journalText = await readFile(
      join(output, "meta/_journal.json"),
      "utf8",
    ).catch(() => "");
    snapshotValue = JSON.parse(snapshotText);
    journalValue = JSON.parse(journalText);
    validateFreshPullArtifacts(
      hashes,
      snapshotValue,
      journalValue,
      schemaText,
      relationsText,
    );
  } catch (error) {
    await writePullCommandReceipt(output, {
      ...baseReceipt,
      status: "rejected-artifact-validation",
      stdout,
      stderr,
      outputHashes: hashes,
      failure:
        error instanceof Error
          ? sanitizeDiagnosticText(error.message)
          : "Unknown emitted-artifact validation failure",
    });
    throw new Error(
      "Installed Kit pull emitted invalid artifacts; sanitized diagnostics were retained",
    );
  }
  const snapshot = snapshotValue as { tables: unknown; enums: unknown };
  await writePullCommandReceipt(output, {
    ...baseReceipt,
    status: "passed-output-checks",
    stdout,
    stderr,
    snapshotSha256: sha256(snapshotText),
    journalSha256: sha256(journalText),
    relationCount: Object.keys(snapshot.tables as Record<string, unknown>)
      .length,
    enumCount: Object.keys(snapshot.enums as Record<string, unknown>).length,
  });
  const finalHashes = await fileHashes(output);
  await writeFile(
    join(output, "recovery-pull-output-hashes.json"),
    `${JSON.stringify(finalHashes, null, 2)}\n`,
    { flag: "wx" },
  );
}
