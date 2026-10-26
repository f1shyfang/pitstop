import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { DrizzleSnapshotJSON } from "drizzle-kit/api";
import { generateMigration } from "drizzle-kit/api";
import { loadGrant } from "./grant";
import {
  archiveAndRestoreCanonicalSql,
  assertSingleJournalAppend,
  verifyInheritedHistory,
} from "./history";
import {
  CANONICAL_MIGRATIONS,
  RECOVERY_SOURCE,
  sha256,
  verifyManifest,
} from "./manifest";
import { migrationTagParts } from "./naming";
import { webRelativeWorkPath } from "./paths";
import { localToolEnv } from "./tool-env";
import { assertToolchain } from "./toolchain";

const execFileAsync = promisify(execFile);

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function isSnapshot(value: unknown): value is DrizzleSnapshotJSON {
  return Boolean(
    value &&
      typeof value === "object" &&
      "id" in value &&
      "prevId" in value &&
      "tables" in value,
  );
}

async function assertOnlyRegisteredSql(drizzleRoot: string): Promise<void> {
  const journal = JSON.parse(
    await readFile(join(drizzleRoot, "meta/_journal.json"), "utf8"),
  ) as {
    entries: Array<{ tag: string }>;
  };
  const expected = new Set(journal.entries.map(({ tag }) => `${tag}.sql`));
  const actual = new Set(
    (await readdir(drizzleRoot)).filter((file) => file.endsWith(".sql")),
  );
  if (
    actual.size !== expected.size ||
    [...actual].some((file) => !expected.has(file))
  ) {
    throw new Error(
      "Recovery history contains SQL without exactly one matching registered journal entry",
    );
  }
}

async function proveZeroDelta(
  drizzleRoot: string,
  pullRoot: string,
  previousCatalogFile: string,
  currentCatalogFile: string,
): Promise<void> {
  const journal = JSON.parse(
    await readFile(join(drizzleRoot, "meta/_journal.json"), "utf8"),
  ) as { entries: Array<{ idx: number }> };
  const previousIndex = journal.entries.length - 1;
  const [previousSnapshot, pulledSnapshot, previousCatalog, currentCatalog] =
    await Promise.all([
      readFile(
        join(
          drizzleRoot,
          "meta",
          `${String(previousIndex).padStart(4, "0")}_snapshot.json`,
        ),
        "utf8",
      ),
      readFile(join(pullRoot, "meta/0000_snapshot.json"), "utf8"),
      readFile(previousCatalogFile, "utf8"),
      readFile(currentCatalogFile, "utf8"),
    ]);
  const previousJSON = JSON.parse(previousSnapshot) as unknown;
  const pullJSON = JSON.parse(pulledSnapshot) as unknown;
  if (!isSnapshot(previousJSON) || !isSnapshot(pullJSON))
    throw new Error("No-op proof requires real installed-tool snapshots");
  const [forward, reverse] = await Promise.all([
    generateMigration(previousJSON, pullJSON),
    generateMigration(pullJSON, previousJSON),
  ]);
  if (forward.length !== 0 || reverse.length !== 0) {
    throw new Error(
      "Custom migration is forbidden: ordinary generated metadata has a structural delta",
    );
  }
  const previous = JSON.parse(previousCatalog) as {
    catalog?: unknown;
    prefix?: string;
  };
  const current = JSON.parse(currentCatalog) as {
    catalog?: unknown;
    prefix?: string;
  };
  if (JSON.stringify(previous.catalog) !== JSON.stringify(current.catalog)) {
    throw new Error(
      "Custom migration is forbidden: independent PostgreSQL catalogs differ across this prefix",
    );
  }
}

export async function generateNextPrefix(options: {
  index: number;
  grantFile: string;
  webRoot: string;
  drizzleRoot: string;
  pullRoot: string;
  catalogRoot: string;
  proposalRoot: string;
  customOnlyAfterNoDelta?: boolean;
}): Promise<void> {
  const grant = await loadGrant(options.grantFile, "kit-generate");
  if (!grant.allowedModes.includes("kit-generate"))
    throw new Error("Root grant does not permit installed-kit generation");
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const journalPath = join(options.drizzleRoot, "meta/_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: Array<{ idx: number; tag: string }>;
  };
  if (
    options.index !== journal.entries.length ||
    options.index < 3 ||
    options.index > 12
  ) {
    throw new Error(
      `Expected next metadata index ${journal.entries.length}, requested ${options.index}`,
    );
  }
  if (options.index === 3)
    await verifyInheritedHistory(resolve(options.webRoot, "drizzle"));
  await assertOnlyRegisteredSql(options.drizzleRoot);
  const prefix = String(options.index).padStart(4, "0");
  const {
    tag: expectedTag,
    suffix: nameSuffix,
    index: filenameIndex,
  } = migrationTagParts(CANONICAL_MIGRATIONS[options.index][0]);
  if (filenameIndex !== options.index)
    throw new Error(`Canonical migration index disagrees with ${expectedTag}`);
  const pullRoot = resolve(options.pullRoot, "pulls", prefix);
  const extractedSchema = join(pullRoot, "schema.ts");
  if (
    !(await exists(extractedSchema)) ||
    !(await exists(join(pullRoot, "meta/0000_snapshot.json")))
  ) {
    throw new Error(`Missing fresh installed-tool pull for prefix ${prefix}`);
  }
  const output = join(options.drizzleRoot, `${expectedTag}.sql`);
  if (await exists(output))
    throw new Error(`Unregistered target migration already exists: ${output}`);

  let custom = false;
  if (options.customOnlyAfterNoDelta) {
    if (options.index < 1)
      throw new Error("Custom generation requires a preceding catalog prefix");
    await proveZeroDelta(
      options.drizzleRoot,
      pullRoot,
      join(
        options.catalogRoot,
        `${String(options.index - 1).padStart(4, "0")}-catalog.json`,
      ),
      join(options.catalogRoot, `${prefix}-catalog.json`),
    );
    custom = true;
  }

  const beforeDir = resolve(
    options.drizzleRoot,
    "..",
    "journal-checkpoints",
    `${prefix}-before`,
  );
  if (await exists(beforeDir))
    throw new Error(`Journal checkpoint already exists: ${beforeDir}`);
  await mkdir(resolve(beforeDir, ".."), { recursive: true });
  await cp(options.drizzleRoot, beforeDir, {
    recursive: true,
    errorOnExist: true,
  });
  const configPath = resolve(
    options.webRoot,
    "scripts/recovery/.work/configs",
    `${prefix}-generate.config.ts`,
  );
  await mkdir(resolve(configPath, ".."), { recursive: true });
  const schemaRel = webRelativeWorkPath(options.webRoot, extractedSchema);
  const outRel = webRelativeWorkPath(options.webRoot, options.drizzleRoot);
  await writeFile(
    configPath,
    [
      'import { defineConfig } from "drizzle-kit";',
      "export default defineConfig({",
      `  schema: ${JSON.stringify(schemaRel)},`,
      `  out: ${JSON.stringify(outRel)},`,
      '  dialect: "postgresql",',
      "});",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  const args = [
    "exec",
    "drizzle-kit",
    "generate",
    "--config",
    configPath.slice(options.webRoot.length + 1),
    "--name",
    nameSuffix,
  ];
  if (custom) args.push("--custom");
  const result = await execFileAsync("pnpm", args, {
    cwd: options.webRoot,
    env: localToolEnv(),
    maxBuffer: 16 * 1024 * 1024,
  });
  const afterDir = resolve(
    options.drizzleRoot,
    "..",
    "journal-checkpoints",
    `${prefix}-after`,
  );
  await cp(options.drizzleRoot, afterDir, {
    recursive: true,
    errorOnExist: true,
  });
  await assertSingleJournalAppend(
    beforeDir,
    afterDir,
    options.index,
    expectedTag,
  );
  await assertOnlyRegisteredSql(options.drizzleRoot);
  if (!(await exists(output)))
    throw new Error(
      `Installed Kit did not emit expected migration ${expectedTag}.sql`,
    );
  const proposal = resolve(options.proposalRoot, `${expectedTag}.proposed.sql`);
  await archiveAndRestoreCanonicalSql(
    output,
    resolve(options.webRoot, "drizzle", CANONICAL_MIGRATIONS[options.index][0]),
    output,
    proposal,
  );
  if (
    sha256(await readFile(output)) !== CANONICAL_MIGRATIONS[options.index][1]
  ) {
    throw new Error(`Canonical SQL restoration failed for ${expectedTag}.sql`);
  }
  await verifyManifest(options.webRoot);
  await writeFile(
    resolve(options.proposalRoot, `${prefix}-generation-receipt.json`),
    `${JSON.stringify(
      {
        source: RECOVERY_SOURCE,
        index: options.index,
        mode: custom ? "custom-after-proven-zero-delta" : "ordinary",
        tag: expectedTag,
        proposedSqlSha256: sha256(await readFile(proposal)),
        restoredCanonicalSha256: CANONICAL_MIGRATIONS[options.index][1],
        toolchain,
        manifest,
        stdout: result.stdout,
        stderr: result.stderr,
        warning:
          "This is an unreviewed recovery candidate until prefix catalog, pull snapshot, source union and migration gates pass.",
      },
      null,
      2,
    )}\n`,
    { flag: "wx" },
  );
}
