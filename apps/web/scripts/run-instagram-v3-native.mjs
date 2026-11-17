#!/usr/bin/env node
/** Explicit native suite only. Actual allocation fixture validates DB identity. */
import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot =
  process.env.INSTAGRAM_NATIVE_WEB_ROOT ??
  fileURLToPath(new URL("../", import.meta.url));
const mutex = process.env.NATIVE_TEST_MUTEX_PATH;
for (const name of [
  "PILOT_CREATIVE_TEST_DATABASE_URL",
  "NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST",
  "INSTAGRAM_NATIVE_EVIDENCE_DIR",
])
  if (!process.env[name])
    throw new Error(`explicit_native_environment_required:${name}`);
if (
  !mutex ||
  !isAbsolute(mutex) ||
  !isAbsolute(webRoot) ||
  !isAbsolute(process.env.INSTAGRAM_NATIVE_EVIDENCE_DIR)
)
  throw new Error("explicit_absolute_native_mutex_webroot_evidence_required");
const config = fileURLToPath(
  new URL("../vitest.instagram-v3-native.config.mts", import.meta.url),
);
const result = spawnSync(
  "flock",
  [
    "-w",
    "60",
    mutex,
    process.execPath,
    join(webRoot, "node_modules/vitest/vitest.mjs"),
    "run",
    "--config",
    config,
    ...process.argv.slice(2),
  ],
  {
    cwd: webRoot,
    env: {
      ...process.env,
      INSTAGRAM_V3_NATIVE: "1",
      INSTAGRAM_NATIVE_WEB_ROOT: webRoot,
    },
    stdio: "inherit",
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
