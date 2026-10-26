import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { runCatalogControls } from "./catalog-controls";
import { generateNextPrefix } from "./generate";
import { loadGrant } from "./grant";
import { initializeReconstruction, verifyInheritedHistory } from "./history";
import { verifyManifest } from "./manifest";
import { pullCurrentPrefix } from "./pull";
import { registeredFresh, registeredUpgrade } from "./registered";
import { replayCanonicalPrefix } from "./replay";
import {
  assertExpectedUnion,
  collectSchemaUnion,
  EXPLICIT_SCHEMA_FILES,
} from "./schema-union";
import { runFileOnlyKitSmoke } from "./smoke";
import {
  checkFullSourceNoChange,
  serializeCompleteSourceUnion,
} from "./source-snapshot";
import { assertToolchain } from "./toolchain";

const webRoot = resolve(import.meta.dirname, "../..");
const workRoot = resolve(webRoot, "scripts/recovery/.work");

function options(args: string[]): Map<string, string | true> {
  const parsed = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument '${arg}'`);
    if (arg === "--custom-zero-delta") {
      parsed.set(arg, true);
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`Missing value for ${arg}`);
    parsed.set(arg, value);
    index += 1;
  }
  return parsed;
}

function requiredString(
  parsed: Map<string, string | true>,
  name: string,
): string {
  const value = parsed.get(name);
  if (typeof value !== "string") throw new Error(`Required ${name}`);
  return value;
}

function integerOption(
  parsed: Map<string, string | true>,
  name: string,
  fallback?: number,
): number {
  const value = parsed.get(name);
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value))
    throw new Error(`${name} must be a nonnegative integer`);
  return Number(value);
}

async function findCompletedReconstruction(
  runRoot: string,
  completedIndex: number,
): Promise<string> {
  const attemptsRoot = resolve(runRoot, "reconstruction-attempts");
  const attempts = await readdir(attemptsRoot, { withFileTypes: true });
  const completed: Array<{ path: string; modified: number }> = [];
  for (const attempt of attempts) {
    if (!attempt.isDirectory()) continue;
    const attemptRoot = resolve(attemptsRoot, attempt.name);
    try {
      const marker = JSON.parse(
        await readFile(resolve(attemptRoot, "completed.json"), "utf8"),
      ) as { completedIndex?: number };
      if (marker.completedIndex === completedIndex) {
        completed.push({
          path: resolve(attemptRoot, "drizzle"),
          modified: (await stat(resolve(attemptRoot, "completed.json")))
            .mtimeMs,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  completed.sort((left, right) => right.modified - left.modified);
  const latest = completed[0];
  if (!latest)
    throw new Error(
      `No successful reconstruction attempt for prefix ${String(completedIndex).padStart(4, "0")}; failed attempts are preserved`,
    );
  return latest.path;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") {
    console.log(
      "Commands: verify-inputs | kit-smoke | catalog-controls --grant-file PATH | replay-prefix --through N --grant-file PATH | generate-prefix --index N --grant-file PATH --run-root DIR [--custom-zero-delta] | source-serialize --grant-file PATH | source-noop --grant-file PATH --run-root DIR | registered-fresh --grant-file PATH --catalog-root DIR | registered-upgrade --base-index N --grant-file PATH --catalog-root DIR",
    );
    return;
  }
  const parsed = options(args);
  if (command === "verify-inputs") {
    const [manifest, inherited, toolchain] = await Promise.all([
      verifyManifest(webRoot),
      verifyInheritedHistory(resolve(webRoot, "drizzle")),
      assertToolchain(webRoot),
    ]);
    const union = collectSchemaUnion();
    assertExpectedUnion(union);
    console.log(
      JSON.stringify(
        {
          sourceFiles: EXPLICIT_SCHEMA_FILES.length,
          tables: union.tables.length,
          enums: union.enums.length,
          manifest,
          toolchain,
          inheritedMetadata: inherited.length,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "kit-smoke") {
    const receipt = await runFileOnlyKitSmoke(webRoot);
    console.log(`File-only installed Kit smoke passed; receipt: ${receipt}`);
    return;
  }
  if (command === "catalog-controls") {
    const grantFile = requiredString(parsed, "--grant-file");
    await mkdir(workRoot, { recursive: true });
    const outputRoot = await mkdtemp(resolve(workRoot, "catalog-controls-"));
    const receipt = await runCatalogControls({
      grantFile,
      webRoot,
      outputRoot,
    });
    console.log(`Catalog controls completed; diagnostic receipt: ${receipt}`);
    return;
  }
  if (command === "replay-prefix") {
    const through = integerOption(parsed, "--through");
    const grantFile = requiredString(parsed, "--grant-file");
    await mkdir(workRoot, { recursive: true });
    const runRoot = await mkdtemp(resolve(workRoot, "prefix-run-"));
    await replayCanonicalPrefix({
      prefixCount: through + 1,
      grantFile,
      webRoot,
      outputRoot: runRoot,
      afterCatalog: (index) =>
        pullCurrentPrefix({ index, grantFile, webRoot, outputRoot: runRoot }),
    });
    console.log(`Prefix replay and fresh pulls recorded under ${runRoot}`);
    return;
  }
  if (command === "generate-prefix") {
    const index = integerOption(parsed, "--index");
    const grantFile = requiredString(parsed, "--grant-file");
    const runRoot = requiredString(parsed, "--run-root");
    if (!resolve(runRoot).startsWith(`${workRoot}/`))
      throw new Error("Run root must be under scripts/recovery/.work");
    const attemptsRoot = resolve(runRoot, "reconstruction-attempts");
    await mkdir(attemptsRoot, { recursive: true });
    const attemptRoot = await mkdtemp(resolve(attemptsRoot, "attempt-"));
    const drizzleRoot = resolve(attemptRoot, "drizzle");
    if (index === 3) {
      await initializeReconstruction(resolve(webRoot, "drizzle"), drizzleRoot);
    } else {
      const prior = await findCompletedReconstruction(runRoot, index - 1);
      await cp(prior, drizzleRoot, {
        recursive: true,
        errorOnExist: true,
      });
    }
    await generateNextPrefix({
      index,
      grantFile,
      webRoot,
      drizzleRoot,
      pullRoot: runRoot,
      catalogRoot: runRoot,
      proposalRoot: resolve(attemptRoot, "proposals"),
      attemptRoot,
      customOnlyAfterNoDelta: parsed.has("--custom-zero-delta"),
    });
    await writeFile(
      resolve(attemptRoot, "completed.json"),
      `${JSON.stringify({ completedIndex: index, runRoot }, null, 2)}\n`,
      { flag: "wx" },
    );
    console.log(
      `Unreviewed candidate prefix ${index} recorded in ${attemptRoot}; earlier failed attempts remain preserved. Catalog and migration review remain required.`,
    );
    return;
  }
  if (command === "source-serialize") {
    await loadGrant(requiredString(parsed, "--grant-file"), "kit-generate");
    await mkdir(workRoot, { recursive: true });
    await serializeCompleteSourceUnion(
      webRoot,
      resolve(workRoot, "complete-source-union.snapshot.json"),
    );
    console.log(
      "Complete reviewed-source union snapshot serialized to the ignored recovery work area.",
    );
    return;
  }
  if (command === "source-noop") {
    const grantFile = requiredString(parsed, "--grant-file");
    const runRoot = requiredString(parsed, "--run-root");
    if (!resolve(runRoot).startsWith(`${workRoot}/`))
      throw new Error("Run root must be under scripts/recovery/.work");
    await loadGrant(grantFile, "kit-generate");
    await checkFullSourceNoChange({
      webRoot,
      grantFile,
      acceptedDrizzleRoot: await findCompletedReconstruction(runRoot, 12),
      outputRoot: workRoot,
    });
    console.log(
      "Full-source normal generate emitted no metadata change in its isolated scratch copy.",
    );
    return;
  }
  if (command === "registered-fresh" || command === "registered-upgrade") {
    const grantFile = requiredString(parsed, "--grant-file");
    const catalogRoot = requiredString(parsed, "--catalog-root");
    const registeredRoot = resolve(workRoot, "registered");
    await mkdir(registeredRoot, { recursive: true });
    const common = {
      grantFile,
      webRoot,
      drizzleRoot: await findCompletedReconstruction(catalogRoot, 12),
      catalogRoot,
      finalPrefixCatalogFile: resolve(catalogRoot, "0012-catalog.json"),
      outputRoot: registeredRoot,
    };
    if (command === "registered-fresh") await registeredFresh(common);
    else await registeredUpgrade(integerOption(parsed, "--base-index"), common);
    console.log(
      `${command} completed with an independent final catalog and ledger receipt.`,
    );
    return;
  }
  throw new Error(`Unknown command '${command}'`);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
});
