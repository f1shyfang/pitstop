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
  const hasToken = isSet(env, "OPENAI_API_KEY");
  const hasUncertaintyGate =
    env.CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled";

  const providerChecks = [
    ["OPENAI_API_KEY", hasToken],
    [
      "CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION=enabled",
      hasUncertaintyGate,
    ],
  ];

  const storageProvider = env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "r2";
  const bucket = isSet(env, "CREATIVE_MEDIA_R2_BUCKET");
  const account = /^[a-f0-9]{32}$/i.test(
    env.CREATIVE_MEDIA_R2_ACCOUNT_ID ?? "",
  );
  const sessionSecret =
    Buffer.byteLength(env.CREATIVE_MEDIA_SESSION_SECRET ?? "") >= 32;
  const storageChecks = [
    ["CREATIVE_MEDIA_STORAGE_PROVIDER=r2", storageProvider === "r2"],
    ["CREATIVE_MEDIA_R2_ACCOUNT_ID (valid account ID)", account],
    ["CREATIVE_MEDIA_R2_BUCKET", bucket],
    [
      "CREATIVE_MEDIA_R2_ACCESS_KEY_ID",
      isSet(env, "CREATIVE_MEDIA_R2_ACCESS_KEY_ID"),
    ],
    [
      "CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY",
      isSet(env, "CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY"),
    ],
    ["CREATIVE_MEDIA_SESSION_SECRET (at least 32 bytes)", sessionSecret],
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
    { name: "OpenAI Brand image configuration", checks: providerChecks },
    {
      name: "Cloudflare R2 generated-output configuration",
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
    note: "Local preflight only: it does not contact OpenAI, Cloudflare R2, Vercel Sandbox, or the database; presence does not validate credentials, the create-once storage protocol, worker composition, quota readiness, or provider acceptance. It never prints configured values.",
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
