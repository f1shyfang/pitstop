import { accessSync, constants, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function isSet(env, key) {
  return typeof env[key] === "string" && env[key].trim().length > 0;
}

function executable(name, env, overrideName) {
  const override = env[overrideName];
  const candidates = [override ?? `/usr/bin/${name}`];
  return candidates.some((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export function inspectCreativeProviderReadiness(
  env = process.env,
  options = {},
) {
  const checkExecutable =
    options.isExecutable ??
    ((name, override) => executable(name, env, override));
  const hasToken = isSet(env, "REPLICATE_API_TOKEN");
  const hasBrandOptIn =
    env.CREATIVE_REPLICATE_BRAND_REFERENCE_ENABLED === "enabled";
  const hasUncertaintyGate =
    env.CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled";

  const providerChecks = [
    ["REPLICATE_API_TOKEN", hasToken],
    ["CREATIVE_REPLICATE_BRAND_REFERENCE_ENABLED=enabled", hasBrandOptIn],
    [
      "CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION=enabled",
      hasUncertaintyGate,
    ],
  ];

  const storageProvider = env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "s3";
  const bucket = isSet(env, "CREATIVE_MEDIA_S3_BUCKET");
  const region = isSet(env, "AWS_REGION") || isSet(env, "AWS_DEFAULT_REGION");
  const sessionSecret = (env.CREATIVE_MEDIA_SESSION_SECRET ?? "").length >= 32;
  const storageChecks = [
    [
      "CREATIVE_MEDIA_STORAGE_PROVIDER=s3 (R2 output versioning is unsupported)",
      storageProvider === "s3",
    ],
    ["CREATIVE_MEDIA_S3_BUCKET", bucket],
    ["AWS_REGION or AWS_DEFAULT_REGION", region],
    ["CREATIVE_MEDIA_SESSION_SECRET (at least 32 characters)", sessionSecret],
  ];

  const decoderProvider = env.CREATIVE_MEDIA_DECODER_PROVIDER ?? "bwrap";
  const sandboxSnapshot = /^[A-Za-z0-9_-]{8,160}$/.test(
    env.CREATIVE_MEDIA_DECODER_SNAPSHOT_ID ?? "",
  );
  const sandboxAuthorization =
    env.VERCEL === "1" || isSet(env, "VERCEL_OIDC_TOKEN");
  const decoderChecks =
    decoderProvider === "sandbox"
      ? [
          [
            "CREATIVE_MEDIA_DECODER_SNAPSHOT_ID (valid snapshot ID)",
            sandboxSnapshot,
          ],
          [
            "VERCEL=1 or VERCEL_OIDC_TOKEN (sandbox runtime authorization)",
            sandboxAuthorization,
          ],
        ]
      : decoderProvider === "bwrap"
        ? [
            [
              "bwrap executable",
              checkExecutable("bwrap", "CREATIVE_BWRAP_PATH"),
            ],
            [
              "prlimit executable",
              checkExecutable("prlimit", "CREATIVE_PRLIMIT_PATH"),
            ],
            [
              "ImageMagick identify executable",
              checkExecutable("identify", "CREATIVE_IDENTIFY_PATH"),
            ],
            [
              "ImageMagick convert executable",
              checkExecutable("convert", "CREATIVE_CONVERT_PATH"),
            ],
            [
              "ffprobe executable",
              checkExecutable("ffprobe", "CREATIVE_FFPROBE_PATH"),
            ],
            [
              "ffmpeg executable",
              checkExecutable("ffmpeg", "CREATIVE_FFMPEG_PATH"),
            ],
          ]
        : [["CREATIVE_MEDIA_DECODER_PROVIDER must be bwrap or sandbox", false]];

  const groups = [
    { name: "replicate-brand-image configuration", checks: providerChecks },
    {
      name: "immutable generated-output storage configuration",
      checks: storageChecks,
    },
    { name: "bounded decoder configuration", checks: decoderChecks },
  ];
  const configured = groups.every((group) =>
    group.checks.every(([, ok]) => ok),
  );
  return {
    configured,
    groups: groups.map(({ name, checks }) => ({
      name,
      ready: checks.every(([, ok]) => ok),
      checks: checks.map(([label, ok]) => ({
        label,
        status: ok ? "present" : "missing",
      })),
    })),
    note: "Local preflight only: it does not contact Replicate, S3, Vercel Sandbox, or the database; presence does not validate credentials, bucket versioning, worker composition, quota readiness, or provider acceptance. It never prints configured values.",
  };
}

function loadLocalEnvironment() {
  if (typeof process.loadEnvFile !== "function") return;
  // Node does not overwrite existing shell values when loading files, so load
  // local first to give it precedence over the shared example .env file.
  for (const file of [".env.local", ".env"]) {
    const path = resolve(webRoot, file);
    if (existsSync(path)) process.loadEnvFile(path);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  loadLocalEnvironment();
  const report = inspectCreativeProviderReadiness();
  for (const group of report.groups) {
    console.log(`${group.ready ? "READY" : "BLOCKED"} ${group.name}`);
    for (const check of group.checks)
      console.log(`  ${check.status.padEnd(7)} ${check.label}`);
  }
  console.log(report.note);
  if (!report.configured) process.exitCode = 1;
}
