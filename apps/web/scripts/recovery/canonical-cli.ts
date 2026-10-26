import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  type CanonicalGrant,
  type CanonicalMode,
  validateCanonicalGrant,
} from "./canonical-grant";

export type CanonicalCliOptions = {
  mode: CanonicalMode;
  grantPath: string;
  grantSha256: string;
};

export type CanonicalSourceIdentity = {
  commit: string;
  treeSha256: string;
};

export interface CanonicalCliRuntime {
  sourceIdentity(): Promise<CanonicalSourceIdentity>;
  proposal(input: {
    grant: CanonicalGrant;
    databaseUrl: string;
    connectTimeoutMs: number;
    targetIdentitySha256: string;
  }): Promise<unknown>;
  execute(input: {
    mode: Exclude<CanonicalMode, "proposal">;
    grant: CanonicalGrant;
    databaseUrl: string;
    connectTimeoutMs: number;
    targetIdentitySha256: string;
    adoptionAttestationSha256: string | null;
  }): Promise<unknown>;
}

function fail(message: string): never {
  throw new Error(`canonical CLI stopped: ${message}`);
}

export function parseCanonicalCliArgs(argv: string[]): CanonicalCliOptions {
  const parsed = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--") || parsed.has(key))
      fail("arguments must use unique named options");
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${key}`);
    parsed.set(key, value);
    index += 1;
  }
  const allowed = new Set(["--mode", "--grant", "--grant-sha256"]);
  if ([...parsed.keys()].some((key) => !allowed.has(key)))
    fail("unknown CLI option");
  const mode = parsed.get("--mode") as CanonicalMode | undefined;
  if (
    !mode ||
    !["proposal", "fresh", "upgrade", "resume", "adopt"].includes(mode)
  )
    fail("exact --mode proposal|fresh|upgrade|resume|adopt is required");
  const grantPath = parsed.get("--grant");
  const grantSha256 = parsed.get("--grant-sha256");
  if (!grantPath || !grantSha256)
    fail("an exact root grant path and SHA-256 are required for every mode");
  return { mode, grantPath, grantSha256 };
}

export async function runCanonicalCli(
  argv: string[],
  runtime: CanonicalCliRuntime | null,
  environment: Record<string, string | undefined>,
  now = Date.now(),
): Promise<unknown> {
  const options = parseCanonicalCliArgs(argv);
  if (!runtime)
    fail("no reviewed P2 catalog/driver runtime binding is installed");
  const [grantText, source] = await Promise.all([
    readFile(options.grantPath, "utf8"),
    runtime.sourceIdentity(),
  ]);
  let grant: CanonicalGrant;
  try {
    grant = JSON.parse(grantText) as CanonicalGrant;
  } catch {
    fail("grant file is not valid JSON");
  }
  const targetIdentitySha256 = grant.target?.databaseIdentitySha256;
  validateCanonicalGrant(grant, {
    grantSha256: options.grantSha256,
    sourceCommit: source.commit,
    sourceTreeSha256: source.treeSha256,
    mode: options.mode,
    databaseIdentitySha256: targetIdentitySha256,
    now,
  });
  const databaseUrl = environment.SLOWLANE_METADATA_DATABASE_URL;
  if (!databaseUrl)
    fail("SLOWLANE_METADATA_DATABASE_URL is required after grant validation");
  if (options.mode === "proposal") {
    return runtime.proposal({
      grant,
      databaseUrl,
      connectTimeoutMs: grant.budgets.connectMs,
      targetIdentitySha256,
    });
  }
  return runtime.execute({
    mode: options.mode,
    grant,
    databaseUrl,
    connectTimeoutMs: grant.budgets.connectMs,
    targetIdentitySha256,
    adoptionAttestationSha256:
      grant.mode === "adopt" ? grant.adoptionAttestationSha256 : null,
  });
}

async function main(): Promise<void> {
  try {
    // A deployment must bind a reviewed runtime explicitly; none is auto-discovered.
    await runCanonicalCli(process.argv.slice(2), null, {
      SLOWLANE_METADATA_DATABASE_URL:
        process.env.SLOWLANE_METADATA_DATABASE_URL,
    });
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "canonical CLI failed"}\n`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main();
}
