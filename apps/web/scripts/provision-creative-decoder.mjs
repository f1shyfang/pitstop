import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import decoderPolicy from "../src/modules/creative/infrastructure/media/decoded-media-policy-id.json" with {
  type: "json",
};

const { policyId } = decoderPolicy;

const image = process.env.CREATIVE_DECODER_BASE_IMAGE;
if (!image || !/@sha256:[a-f0-9]{64}$/.test(image))
  throw new Error(
    "Set a reviewed clean managed or custom base image pinned by sha256 digest.",
  );

// Reject invalid images before loading the sandbox SDK and its dependencies.
const { Sandbox } = await import("@vercel/sandbox");
let credentials = {};
if (process.argv.includes("--local-cli-auth")) {
  if (process.env.VERCEL || process.env.NODE_ENV === "production")
    throw new Error("Local CLI authentication is unavailable in production.");
  let token;
  try {
    ({ token } = JSON.parse(
      await readFile(
        join(homedir(), "Library/Application Support/com.vercel.cli/auth.json"),
        "utf8",
      ),
    ));
  } catch {
    throw new Error("Local Vercel authentication could not be read.");
  }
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
const name = `creative-decoder-build-${randomUUID()}`;
console.log(JSON.stringify({ phase: "create", name, image }));
const sandbox = await Sandbox.create({
  ...credentials,
  name,
  image,
  persistent: false,
  resources: { vcpus: 1 },
  timeout: 600_000,
  ports: [],
  networkPolicy: {
    allow: ["archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com"],
  },
});
let snapshotted = false;
try {
  const prepareTransfer = await sandbox.runCommand({
    cmd: "/bin/mkdir",
    args: ["-p", "/vercel/sandbox"],
    sudo: true,
    timeoutMs: 5000,
  });
  if (prepareTransfer.exitCode !== 0)
    throw new Error("Trusted decoder transfer directory setup failed.");
  await sandbox.writeFiles([
    {
      path: "/vercel/sandbox/stage-apt-packages.mjs",
      content: await readFile(
        new URL("creative-decoder/stage-apt-packages.mjs", import.meta.url),
      ),
      mode: 0o500,
    },
  ]);
  const preflight = await sandbox.runCommand({
    cmd: "/bin/bash",
    args: [
      "-ceu",
      `
    if test -e /input/media; then echo '{"phase":"preflight","code":"unexpected-input-state"}'; exit 31; fi
    if getent passwd 1001 >/dev/null || getent group 1001 >/dev/null; then echo '{"phase":"preflight","code":"decoder-uid-gid-conflict"}'; exit 32; fi
    if ! test -x /usr/local/bin/node; then echo '{"phase":"preflight","code":"node-binary-unavailable"}'; exit 33; fi
    if test "$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')" != 24; then echo '{"phase":"preflight","code":"node-major-version-mismatch"}'; exit 34; fi
    for tool in apt-get apt-cache getent groupadd useradd; do
      if ! command -v "$tool" >/dev/null; then echo '{"phase":"preflight","code":"required-base-tool-unavailable"}'; exit 35; fi
    done
    echo '{"phase":"preflight","code":"ready"}'
  `,
    ],
    sudo: true,
    timeoutMs: 5_000,
  });
  if (preflight.exitCode !== 0) {
    console.log(
      JSON.stringify({
        phase: "preflight-failed",
        exitCode: preflight.exitCode,
        stdout: (await preflight.stdout()).slice(-2_000),
        stderr: (await preflight.stderr()).slice(-2_000),
      }),
    );
    throw new Error("Decoder base preflight failed.");
  }
  console.log(
    JSON.stringify({
      phase: "preflight",
      result: (await preflight.stdout()).trim().slice(-300),
    }),
  );
  const installation = await sandbox.runCommand({
    cmd: "/bin/bash",
    args: [
      "-ceu",
      `
    /usr/local/bin/node - <<'CHECK_REPOSITORIES'
    const fs = require("node:fs");
    const allowed = new Set(["archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com"]);
    const files = ["/etc/apt/sources.list", ...fs.readdirSync("/etc/apt/sources.list.d").filter(p => /\\.(list|sources)$/.test(p)).map(p => "/etc/apt/sources.list.d/" + p)].filter(p => fs.existsSync(p));
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8").split("\\n").map(line => line.trimStart().startsWith("#") ? line : line.replace(/https?:\\/\\/[^\\s#]+/g, value => {
        const url = new URL(value);
        if (!allowed.has(url.hostname) || url.username || url.password) throw new Error("Unexpected decoder package repository.");
        url.protocol = "https:";
        return url.toString();
      })).join("\\n");
      fs.writeFileSync(file, text);
    }
CHECK_REPOSITORIES
    echo 'DECODER_PHASE:apt-update:start'
    apt-get update -qq
    echo 'DECODER_PHASE:apt-update:complete'
    echo 'DECODER_PHASE:verified-package-staging:start'
    /usr/local/bin/node /vercel/sandbox/stage-apt-packages.mjs ffmpeg=7:8.0.1-3ubuntu2 imagemagick=8:7.1.2.18+dfsg1-1 util-linux=2.41.3-3ubuntu2.2 libseccomp-dev=2.6.0-2ubuntu5 gcc=4:15.2.0-5ubuntu1 libc6-dev=2.43-2ubuntu2.4
    echo 'DECODER_PHASE:verified-package-staging:complete'
    echo 'DECODER_PHASE:pinned-package-install:start'
    DEBIAN_FRONTEND=noninteractive apt-get --no-download install -y --no-install-recommends ffmpeg=7:8.0.1-3ubuntu2 imagemagick=8:7.1.2.18+dfsg1-1 util-linux=2.41.3-3ubuntu2.2 libseccomp-dev=2.6.0-2ubuntu5 gcc=4:15.2.0-5ubuntu1 libc6-dev=2.43-2ubuntu2.4
    echo 'DECODER_PHASE:pinned-package-install:complete'
    echo 'DECODER_PHASE:decoder-identity-create:start'
    groupadd -g 1001 creative-decoder
    useradd -u 1001 -g 1001 -M -s /usr/sbin/nologin creative-decoder
    echo 'DECODER_PHASE:decoder-identity-create:complete'
    install -d -o root -g root -m 0755 /opt/creative-decoder /input
    install -d -o 1001 -g 1001 -m 0700 /tmp/creative-decoder
    echo 'DECODER_PHASE:workspace-permissions:complete'
    rm -rf /var/lib/apt/lists/* /root/.cache /root/.npm
    echo 'DECODER_PHASE:apt-installation:complete'
  `,
    ],
    sudo: true,
    timeoutMs: 300_000,
  });
  if (installation.exitCode !== 0) {
    console.log(
      JSON.stringify({
        phase: "installation-failed",
        exitCode: installation.exitCode,
        stdout: (await installation.stdout()).slice(-8_000),
        stderr: (await installation.stderr()).slice(-8_000),
      }),
    );
    throw new Error("Pinned decoder installation failed.");
  }
  const packages = await sandbox.runCommand({
    cmd: "/usr/bin/dpkg-query",
    args: [
      "-W",
      "ffmpeg",
      "imagemagick",
      "util-linux",
      "libseccomp-dev",
      "gcc",
      "libc6-dev",
    ],
    timeoutMs: 5000,
  });
  if (packages.exitCode !== 0)
    throw new Error("Decoder package inventory failed.");
  console.log(
    JSON.stringify({
      phase: "packages",
      packages: (await packages.stdout()).slice(0, 16000),
    }),
  );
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
    rm /vercel/sandbox/worker.cjs /vercel/sandbox/launcher.c /vercel/sandbox/stage-apt-packages.mjs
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
  snapshotted = true;
  console.log(
    JSON.stringify({ snapshotId: snapshot.snapshotId, policyId, name, image }),
  );
} finally {
  if (!snapshotted) await sandbox.stop({ signal: AbortSignal.timeout(10_000) });
}
