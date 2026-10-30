import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "@vercel/sandbox";
import decoderPolicy from "../src/modules/creative/infrastructure/media/decoded-media-policy-id.json" with {
  type: "json",
};

const { policyId } = decoderPolicy;

const image = process.env.CREATIVE_DECODER_BASE_IMAGE;
if (!image || !/@sha256:[a-f0-9]{64}$/.test(image))
  throw new Error(
    "Set a reviewed clean managed or custom base image pinned by sha256 digest.",
  );
let credentials = {};
if (process.argv.includes("--local-cli-auth")) {
  if (process.env.VERCEL || process.env.NODE_ENV === "production")
    throw new Error("Local CLI authentication is unavailable in production.");
  const { token } = JSON.parse(
    await readFile(
      join(homedir(), "Library/Application Support/com.vercel.cli/auth.json"),
      "utf8",
    ),
  );
  const teamId = process.env.VERCEL_TEAM_ID;
  const projectId = process.env.VERCEL_PROJECT_ID;
  if (typeof token !== "string" || !teamId || !projectId)
    throw new Error(
      "Local CLI session and explicit team/project IDs are required.",
    );
  credentials = { token, teamId, projectId };
} else if (!process.env.VERCEL && !process.env.VERCEL_OIDC_TOKEN) {
  throw new Error("Host OIDC authentication is required.");
}
const sandbox = await Sandbox.create({
  ...credentials,
  image,
  persistent: false,
  resources: { vcpus: 1 },
  timeout: 600_000,
  ports: [],
  networkPolicy: "allow-all",
});
try {
  const installation = await sandbox.runCommand({
    cmd: "/bin/bash",
    args: [
      "-ceu",
      `
    test ! -e /input/media
    apt-get update -qq
    apt-get install -y --no-install-recommends ffmpeg=7:8.0.1-3ubuntu2 imagemagick=8:7.1.2.18+dfsg1-1 util-linux=2.41.3-3ubuntu2.2 libseccomp-dev=2.6.0-2ubuntu5 gcc=4:15.2.0-5ubuntu1 libc6-dev
    getent passwd 1001 >/dev/null && exit 1
    groupadd -g 1001 creative-decoder
    useradd -u 1001 -g 1001 -M -s /usr/sbin/nologin creative-decoder
    install -d -o root -g root -m 0755 /opt/creative-decoder /input
    install -d -o 1001 -g 1001 -m 0700 /tmp/creative-decoder
    command -v node >/dev/null
    test -x /usr/local/bin/node
    test "$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')" = 24
    rm -rf /var/lib/apt/lists/* /root/.cache /root/.npm
  `,
    ],
    sudo: true,
    timeoutMs: 300_000,
  });
  if (installation.exitCode !== 0)
    throw new Error("Pinned decoder installation failed.");
  await sandbox.writeFiles(
    await Promise.all(
      ["worker.cjs", "launcher.c"].map(async (name) => ({
        path: `/vercel/sandbox/${name}`,
        content: await readFile(
          new URL(`creative-decoder/${name}`, import.meta.url),
        ),
        mode: 0o600,
      })),
    ),
  );
  const setup = await sandbox.runCommand({
    cmd: "/bin/bash",
    args: [
      "-ceu",
      `
    test ! -e /input/media
    install -o root -g root -m 0444 /vercel/sandbox/worker.cjs /opt/creative-decoder/worker.cjs
    install -o root -g root -m 0444 /vercel/sandbox/launcher.c /opt/creative-decoder/launcher.c
    gcc -O2 -Wall -Wextra -Werror /opt/creative-decoder/launcher.c -lseccomp -o /opt/creative-decoder/launcher
    chown root:root /opt/creative-decoder/launcher
    chmod 0555 /opt/creative-decoder/launcher
    /usr/local/bin/node -e 'const fs=require("fs"),c=require("crypto"); const files={}; for(const f of ["worker.cjs","launcher.c","launcher"])files[f]=c.createHash("sha256").update(fs.readFileSync("/opt/creative-decoder/"+f)).digest("hex");fs.writeFileSync("/opt/creative-decoder/manifest.json",JSON.stringify({policyId:"${policyId}",files}),{mode:0o444});'
    rm /vercel/sandbox/worker.cjs /vercel/sandbox/launcher.c
    test -z "$(ls -A /input)"
  `,
    ],
    sudo: true,
    timeoutMs: 30_000,
  });
  if (setup.exitCode !== 0) throw new Error("Trusted decoder build failed.");
  await sandbox.update({ networkPolicy: "deny-all" });
  const verify = await sandbox.runCommand({
    cmd: "/usr/local/bin/node",
    args: ["/opt/creative-decoder/worker.cjs", "--attest", policyId],
    sudo: true,
    timeoutMs: 5_000,
  });
  if (verify.exitCode !== 0)
    throw new Error("Trusted decoder attestation failed.");
  const snapshot = await sandbox.snapshot();
  console.log(JSON.stringify({ snapshotId: snapshot.snapshotId, policyId }));
} finally {
  await sandbox.stop({ signal: AbortSignal.timeout(10_000) });
}
