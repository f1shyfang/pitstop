import { type CanonicalCliRuntime, runCanonicalCli } from "./canonical-cli";
import {
  createPreflightedRuntime,
  runtimeCliEntrypointMatches,
  validateRuntimePreflight,
} from "./canonical-runtime";

export type CanonicalRuntimeCliOptions = {
  mode: string;
  grantPath: string;
  grantSha256: string;
  envelopePath: string;
  envelopeSha256: string;
};

function fail(message: string): never {
  throw new Error(`canonical runtime CLI stopped: ${message}`);
}

export function parseCanonicalRuntimeCliArgs(
  argv: string[],
): CanonicalRuntimeCliOptions {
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
  const allowed = new Set([
    "--mode",
    "--grant",
    "--grant-sha256",
    "--runtime-envelope",
    "--runtime-envelope-sha256",
  ]);
  if ([...parsed.keys()].some((key) => !allowed.has(key)))
    fail("unknown CLI option");
  if (parsed.size !== allowed.size)
    fail("all five explicit mode/grant/envelope options are required");
  const mode = parsed.get("--mode");
  const grantPath = parsed.get("--grant");
  const grantSha256 = parsed.get("--grant-sha256");
  const envelopePath = parsed.get("--runtime-envelope");
  const envelopeSha256 = parsed.get("--runtime-envelope-sha256");
  if (!mode || !grantPath || !grantSha256 || !envelopePath || !envelopeSha256)
    fail("runtime arguments are incomplete");
  if (
    !/^[a-f0-9]{64}$/.test(grantSha256) ||
    !/^[a-f0-9]{64}$/.test(envelopeSha256)
  )
    fail("grant and runtime-envelope SHA-256 values are required");
  return { mode, grantPath, grantSha256, envelopePath, envelopeSha256 };
}

export async function runCanonicalRuntimeCli(
  argv: string[],
  context: {
    cwd: string;
    webRoot: string;
    environment: Record<string, string | undefined>;
    now?: number;
    runtimeFactory?: typeof createPreflightedRuntime;
    cliRunner?: typeof runCanonicalCli;
  },
): Promise<unknown> {
  const options = parseCanonicalRuntimeCliArgs(argv);
  const preflight = await validateRuntimePreflight({
    repoRoot: context.cwd,
    webRoot: context.webRoot,
    grantPath: options.grantPath,
    grantSha256: options.grantSha256,
    envelopePath: options.envelopePath,
    envelopeSha256: options.envelopeSha256,
    now: context.now,
  });
  if (preflight.grant.mode !== options.mode)
    fail("CLI mode differs from root grant");
  const databaseUrl = context.environment.SLOWLANE_METADATA_DATABASE_URL;
  if (!databaseUrl)
    fail(
      "SLOWLANE_METADATA_DATABASE_URL is required; no environment fallback is used",
    );
  const factory = context.runtimeFactory ?? createPreflightedRuntime;
  const runtime: CanonicalCliRuntime = await factory({
    repoRoot: context.cwd,
    webRoot: context.webRoot,
    databaseUrl,
    preflight,
  });
  const runner = context.cliRunner ?? runCanonicalCli;
  return runner(
    [
      "--mode",
      options.mode,
      "--grant",
      options.grantPath,
      "--grant-sha256",
      options.grantSha256,
    ],
    runtime,
    context.environment,
    context.now,
  );
}

async function main(): Promise<void> {
  try {
    const cwd = process.cwd();
    const webRoot = `${cwd}/apps/web`;
    await runCanonicalRuntimeCli(process.argv.slice(2), {
      cwd,
      webRoot,
      environment: {
        SLOWLANE_METADATA_DATABASE_URL:
          process.env.SLOWLANE_METADATA_DATABASE_URL,
      },
    });
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "canonical runtime CLI failed"}\n`,
    );
    process.exitCode = 1;
  }
}

if (runtimeCliEntrypointMatches(process.argv[1], import.meta.url)) void main();
