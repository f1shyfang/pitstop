import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { assertSingleJournalAppend, initializeReconstruction } from "./history";
import {
  assertKitNoChangeEvidence,
  assertKitNoErrorEvidence,
} from "./kit-evidence";
import { RECOVERY_SOURCE, sha256, verifyManifest } from "./manifest";
import { webRelativeWorkPath } from "./paths";
import { localToolEnv } from "./tool-env";
import { assertToolchain } from "./toolchain";

const execFileAsync = promisify(execFile);

type MetadataSnapshot = {
  tables: Record<string, unknown>;
  enums: Record<string, unknown>;
};

export function assertAdditiveSmokeSnapshot(
  seed: MetadataSnapshot,
  generated: MetadataSnapshot,
): void {
  const seedTables = Object.keys(seed.tables).sort();
  const generatedTables = Object.keys(generated.tables).sort();
  const added = generatedTables.filter((name) => !seedTables.includes(name));
  const missing = seedTables.filter((name) => !generatedTables.includes(name));
  if (
    missing.length !== 0 ||
    added.length !== 1 ||
    added[0] !== "public.recovery_smoke_rows"
  ) {
    throw new Error(
      `Smoke fixture must retain all seeded tables and add only recovery_smoke_rows; missing=${JSON.stringify(missing)} added=${JSON.stringify(added)}`,
    );
  }
  for (const name of seedTables) {
    if (
      JSON.stringify(seed.tables[name]) !==
      JSON.stringify(generated.tables[name])
    ) {
      throw new Error(`Smoke generation rewrote seeded table metadata ${name}`);
    }
  }
  if (JSON.stringify(seed.enums) !== JSON.stringify(generated.enums)) {
    throw new Error("Smoke generation changed seeded enum metadata");
  }
}

async function treeHashes(
  root: string,
): Promise<Array<{ path: string; sha256: string }>> {
  const files: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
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

export async function runFileOnlyKitSmoke(webRoot: string): Promise<string> {
  const workRoot = resolve(webRoot, "scripts/recovery/.work");
  await mkdir(workRoot, { recursive: true });
  const smokeRoot = await mkdtemp(join(workRoot, "kit-smoke-"));
  const drizzleRoot = join(smokeRoot, "drizzle");
  const seedCopy = join(smokeRoot, "seed-before");
  const fixturePath = join(smokeRoot, "schema.ts");
  const configPath = join(smokeRoot, "smoke.config.ts");
  const manifestBefore = await verifyManifest(webRoot);
  const toolchain = await assertToolchain(webRoot);

  await initializeReconstruction(resolve(webRoot, "drizzle"), drizzleRoot);
  await cp(drizzleRoot, seedCopy, { recursive: true, errorOnExist: true });
  const usersSchema = relative(
    dirname(fixturePath),
    resolve(webRoot, "src/modules/users/infrastructure/schema.ts"),
  )
    .split("\\")
    .join("/");
  const identitySchema = relative(
    dirname(fixturePath),
    resolve(webRoot, "src/modules/identity/infrastructure/schema.ts"),
  )
    .split("\\")
    .join("/");
  await writeFile(
    fixturePath,
    [
      `export * from ${JSON.stringify(usersSchema.startsWith(".") ? usersSchema : `./${usersSchema}`)};`,
      `export * from ${JSON.stringify(identitySchema.startsWith(".") ? identitySchema : `./${identitySchema}`)};`,
      'import { pgTable, uuid, varchar } from "drizzle-orm/pg-core";',
      'export const recoverySmokeRows = pgTable("recovery_smoke_rows", {',
      '  id: uuid("id").defaultRandom().primaryKey(),',
      '  label: varchar("label", { length: 80 }).notNull(),',
      "});",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  const schemaRel = webRelativeWorkPath(webRoot, fixturePath);
  const outRel = webRelativeWorkPath(webRoot, drizzleRoot);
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
  const configArg = webRelativeWorkPath(webRoot, configPath);
  const command = [
    "exec",
    "drizzle-kit",
    "generate",
    "--config",
    configArg,
    "--name",
    "smoke",
  ];
  const first = await execFileAsync("pnpm", command, {
    cwd: webRoot,
    env: localToolEnv(),
    maxBuffer: 16 * 1024 * 1024,
  });
  assertKitNoErrorEvidence(first.stdout, first.stderr);
  const emittedTag = "0003_smoke";
  await assertSingleJournalAppend(seedCopy, drizzleRoot, 3, emittedTag);
  const [seedSnapshot, generatedSnapshot] = await Promise.all([
    readFile(join(seedCopy, "meta/0002_snapshot.json"), "utf8"),
    readFile(join(drizzleRoot, "meta/0003_snapshot.json"), "utf8"),
  ]);
  assertAdditiveSmokeSnapshot(
    JSON.parse(seedSnapshot) as MetadataSnapshot,
    JSON.parse(generatedSnapshot) as MetadataSnapshot,
  );
  const proposalPath = join(drizzleRoot, `${emittedTag}.sql`);
  const proposalHash = sha256(await readFile(proposalPath));
  const afterFirst = await treeHashes(drizzleRoot);

  const second = await execFileAsync("pnpm", command, {
    cwd: webRoot,
    env: localToolEnv(),
    maxBuffer: 16 * 1024 * 1024,
  });
  assertKitNoChangeEvidence(second.stdout, second.stderr);
  const afterNoop = await treeHashes(drizzleRoot);
  if (JSON.stringify(afterFirst) !== JSON.stringify(afterNoop))
    throw new Error(
      "File-only Kit smoke no-op changed seeded or generated metadata",
    );
  const manifestAfter = await verifyManifest(webRoot);
  if (JSON.stringify(manifestBefore) !== JSON.stringify(manifestAfter))
    throw new Error(
      "File-only Kit smoke changed canonical SQL or inherited metadata",
    );

  const receipt = {
    source: RECOVERY_SOURCE,
    toolchain,
    databaseConnection: false,
    proposedSqlExecuted: false,
    configPath,
    schemaPath: fixturePath,
    outputPath: drizzleRoot,
    command: ["pnpm", ...command],
    firstRun: { stdout: first.stdout, stderr: first.stderr },
    emittedTag,
    proposedSqlSha256: proposalHash,
    noOpRun: { stdout: second.stdout, stderr: second.stderr },
    noOpMarker: true,
    outputHashes: afterNoop,
    frozenManifestUnchanged: true,
  };
  const receiptPath = join(smokeRoot, "smoke-receipt.json");
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
    flag: "wx",
  });
  return receiptPath;
}
