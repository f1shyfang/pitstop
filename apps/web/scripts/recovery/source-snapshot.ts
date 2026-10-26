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
import {
  type DrizzleSnapshotJSON,
  generateDrizzleJson,
  generateMigration,
} from "drizzle-kit/api";
import { loadGrant } from "./grant";
import { assertKitNoChangeEvidence } from "./kit-evidence";
import { RECOVERY_SOURCE, sha256, verifyManifest } from "./manifest";
import { assertCandidateHistory } from "./registered";
import {
  assertExpectedUnion,
  collectSchemaUnion,
  EXPLICIT_SCHEMA_FILES,
} from "./schema-union";
import { localToolEnv } from "./tool-env";
import { assertToolchain } from "./toolchain";

const execFileAsync = promisify(execFile);

export async function serializeCompleteSourceUnion(
  webRoot: string,
  outputFile: string,
): Promise<void> {
  await assertToolchain(webRoot);
  const union = collectSchemaUnion();
  assertExpectedUnion(union);
  const snapshot = generateDrizzleJson(union.imports);
  const out = resolve(outputFile);
  if (!out.startsWith(`${resolve(webRoot, "scripts/recovery/.work")}/`)) {
    throw new Error(
      "Source serialization output must stay under scripts/recovery/.work",
    );
  }
  await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`, {
    flag: "wx",
  });
}

async function treeHashes(
  root: string,
): Promise<Array<{ path: string; sha256: string }>> {
  const files: string[] = [];
  async function visit(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const fullPath = join(path, entry.name);
      if (entry.isDirectory()) await visit(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  await visit(root);
  const result = [];
  for (const path of files.sort())
    result.push({
      path: path.slice(root.length + 1),
      sha256: sha256(await readFile(path)),
    });
  return result;
}

export async function checkFullSourceNoChange(options: {
  webRoot: string;
  grantFile: string;
  acceptedDrizzleRoot: string;
  outputRoot: string;
}): Promise<void> {
  await loadGrant(options.grantFile, "kit-generate");
  await assertToolchain(options.webRoot);
  await verifyManifest(options.webRoot);
  const union = collectSchemaUnion();
  assertExpectedUnion(union);
  const entries = await assertCandidateHistory(options.acceptedDrizzleRoot);
  if (entries.length !== 13)
    throw new Error(
      "Full source no-change check requires all 13 registered entries",
    );
  const lastIndex = entries.length - 1;
  const acceptedSnapshot = JSON.parse(
    await readFile(
      join(
        options.acceptedDrizzleRoot,
        "meta",
        `${String(lastIndex).padStart(4, "0")}_snapshot.json`,
      ),
      "utf8",
    ),
  ) as DrizzleSnapshotJSON;
  const sourceSnapshot = generateDrizzleJson(
    union.imports,
    acceptedSnapshot.id,
  );
  const apiDiff = await generateMigration(acceptedSnapshot, sourceSnapshot);
  if (apiDiff.length !== 0)
    throw new Error(
      `Full source API serialization found ${apiDiff.length} structural migration statements; no-change check is not admitted`,
    );
  const scratchRoot = resolve(options.outputRoot, "source-noop");
  const scratchDrizzle = join(scratchRoot, "drizzle");
  try {
    await stat(scratchRoot);
    throw new Error(
      `No-change scratch already exists; refusing to reuse ${scratchRoot}`,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(scratchRoot, { recursive: true });
  await cp(options.acceptedDrizzleRoot, scratchDrizzle, {
    recursive: true,
    errorOnExist: true,
  });
  const before = await treeHashes(scratchDrizzle);
  const sourceSnapshotPath = join(
    scratchRoot,
    "complete-source-union.snapshot.json",
  );
  await writeFile(
    sourceSnapshotPath,
    `${JSON.stringify(sourceSnapshot, null, 2)}\n`,
    { flag: "wx" },
  );
  const configPath = join(scratchRoot, "source-noop.config.ts");
  const outRel = `./${scratchDrizzle.slice(options.webRoot.length + 1)}`;
  await writeFile(
    configPath,
    [
      'import { defineConfig } from "drizzle-kit";',
      "export default defineConfig({",
      `  schema: ${JSON.stringify(EXPLICIT_SCHEMA_FILES.map((file) => `./${file}`))},`,
      `  out: ${JSON.stringify(outRel)},`,
      '  dialect: "postgresql",',
      "});",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  const result = await execFileAsync(
    "pnpm",
    [
      "exec",
      "drizzle-kit",
      "generate",
      "--config",
      configPath.slice(options.webRoot.length + 1),
    ],
    {
      cwd: options.webRoot,
      env: localToolEnv(),
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const after = await treeHashes(scratchDrizzle);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  assertKitNoChangeEvidence(result.stdout, result.stderr);
  const receipt = {
    source: RECOVERY_SOURCE,
    command: [
      "pnpm",
      "exec",
      "drizzle-kit",
      "generate",
      "--config",
      configPath.slice(options.webRoot.length + 1),
    ],
    stdout: result.stdout,
    stderr: result.stderr,
    before,
    after,
    apiGeneratedMigrationStatementCount: apiDiff.length,
    sourceSnapshotSha256: sha256(await readFile(sourceSnapshotPath)),
    kitNoChangeMarker: true,
    noChange: !changed,
    status: changed
      ? "STOP: full source generated or modified scratch metadata"
      : "PASS: full source normal generate emitted no change",
  };
  await writeFile(
    join(scratchRoot, "source-noop-receipt.json"),
    `${JSON.stringify(receipt, null, 2)}\n`,
    { flag: "wx" },
  );
  if (changed)
    throw new Error(
      "Full-source no-change gate failed; inspect the isolated scratch receipt and generated candidate",
    );
}
