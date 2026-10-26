import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  assertCredentialFkSemantics,
  type CatalogInventory,
  captureCatalog,
} from "./catalog";
import { assertUrlMatchesGrant, loadGrant } from "./grant";
import {
  assertDisposableOwnedDatabase,
  assertLocalConnectionUrl,
  connectWithKitDriver,
  type LocalDatabaseIdentity,
} from "./local-guard";
import {
  CANONICAL_MIGRATIONS,
  RECOVERY_SOURCE,
  sha256,
  validateOrderedPrefix,
  verifyManifest,
} from "./manifest";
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

export async function pullCurrentPrefix(options: {
  index: number;
  grantFile: string;
  webRoot: string;
  outputRoot: string;
}): Promise<void> {
  validateOrderedPrefix(options.index + 1);
  const grant = await loadGrant(options.grantFile, "drizzle-pull");
  const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
  if (!url)
    throw new Error(
      "Set only SLOWLANE_METADATA_DATABASE_URL from the root grant; DATABASE_URL fallback is forbidden",
    );
  assertUrlMatchesGrant(url, grant);
  assertLocalConnectionUrl(url, grant.database.name);
  const manifest = await verifyManifest(options.webRoot);
  const toolchain = await assertToolchain(options.webRoot);
  const output = resolve(
    options.outputRoot,
    "pulls",
    String(options.index).padStart(4, "0"),
  );
  if (
    !output.startsWith(`${resolve(options.webRoot, "scripts/recovery/.work")}/`)
  ) {
    throw new Error("Pull output must stay under scripts/recovery/.work");
  }
  try {
    await stat(output);
    throw new Error(`Pull output already exists; refusing to reuse ${output}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const connection = await connectWithKitDriver(url);
  let database: LocalDatabaseIdentity;
  let currentCatalog: CatalogInventory;
  try {
    database = await assertDisposableOwnedDatabase(
      connection.query,
      grant.database.expectedOid,
      grant.database.name,
      grant.database.role,
    );
    currentCatalog = await captureCatalog(connection.query);
  } finally {
    await connection.close();
  }
  const prefix = String(options.index).padStart(4, "0");
  const replayReceipt = JSON.parse(
    await readFile(
      resolve(options.outputRoot, `${prefix}-catalog.json`),
      "utf8",
    ),
  ) as {
    prefix?: string;
    migrationSha256?: string;
    catalog?: unknown;
  };
  if (
    replayReceipt.prefix !== CANONICAL_MIGRATIONS[options.index][0] ||
    replayReceipt.migrationSha256 !== CANONICAL_MIGRATIONS[options.index][1]
  ) {
    throw new Error(
      `No matching immutable replay receipt for prefix ${prefix}`,
    );
  }
  if (
    JSON.stringify(replayReceipt.catalog) !== JSON.stringify(currentCatalog)
  ) {
    throw new Error(
      `Current database catalog no longer matches replayed prefix ${prefix}`,
    );
  }
  if (options.index >= 7) assertCredentialFkSemantics(currentCatalog);

  await mkdir(output, { recursive: true });
  const relativeOutput = `./scripts/recovery/.work/pulls/${String(options.index).padStart(4, "0")}`;
  const env = localToolEnv({
    SLOWLANE_METADATA_DATABASE_URL: url,
    SLOWLANE_METADATA_OUTPUT_DIR: relativeOutput,
  });
  const result = await execFileAsync(
    "pnpm",
    [
      "exec",
      "drizzle-kit",
      "pull",
      "--config",
      "scripts/recovery/drizzle.local.config.ts",
    ],
    { cwd: options.webRoot, env, maxBuffer: 16 * 1024 * 1024 },
  );
  await writeFile(
    join(output, "recovery-pull-command.json"),
    `${JSON.stringify(
      {
        source: RECOVERY_SOURCE,
        prefix: CANONICAL_MIGRATIONS[options.index][0],
        migrationSha256: CANONICAL_MIGRATIONS[options.index][1],
        database,
        driver: toolchain.driverResolution,
        drizzleKit: toolchain.drizzleKit,
        drizzleOrm: toolchain.drizzleOrm,
        command: [
          "pnpm",
          "exec",
          "drizzle-kit",
          "pull",
          "--config",
          "scripts/recovery/drizzle.local.config.ts",
        ],
        stdout: result.stdout,
        stderr: result.stderr,
        manifest,
      },
      null,
      2,
    )}\n`,
    { flag: "wx" },
  );
  const hashes = await fileHashes(output);
  if (
    !hashes.some(({ path }) => path.endsWith("schema.ts")) ||
    !hashes.some(({ path }) => path === "meta/0000_snapshot.json")
  ) {
    throw new Error(
      "Installed Drizzle pull did not emit schema.ts and its fresh standalone snapshot",
    );
  }
  await writeFile(
    join(output, "recovery-pull-output-hashes.json"),
    `${JSON.stringify(hashes, null, 2)}\n`,
    { flag: "wx" },
  );
}
