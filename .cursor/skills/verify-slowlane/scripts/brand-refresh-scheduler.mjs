#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const runnerPath = process.argv[2];
const endpoint = process.env.BRAND_REFRESH_RUNNER_URL;
const token = process.env.INTERNAL_JOB_TOKEN;
if (
  !runnerPath ||
  !path.isAbsolute(runnerPath) ||
  !endpoint ||
  !token ||
  token.length < 32
) {
  process.stderr.write("Local Brand scheduler configuration is incomplete.\n");
  process.exit(2);
}
let url;
try {
  url = new URL(endpoint);
} catch {
  process.stderr.write("Local Brand scheduler endpoint is invalid.\n");
  process.exit(2);
}
if (
  url.protocol !== "http:" ||
  !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname.toLowerCase()) ||
  url.pathname !== "/api/internal/brand/refresh-jobs" ||
  url.username ||
  url.password ||
  url.search ||
  url.hash
) {
  process.stderr.write(
    "Local Brand scheduler requires the isolated loopback endpoint.\n",
  );
  process.exit(2);
}

let running = true;
process.on("SIGTERM", () => {
  running = false;
});
process.on("SIGINT", () => {
  running = false;
});
process.stdout.write("Owned local Brand refresh scheduler started.\n");
while (running) {
  const child = spawn(process.execPath, [runnerPath, "--once"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
  });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  }).catch(() => 1);
  if (exitCode !== 0)
    process.stderr.write(
      "Local Brand refresh invocation did not complete successfully.\n",
    );
  await delay(10_000);
}
