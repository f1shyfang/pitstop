import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Sandbox } from "@vercel/sandbox";
import decoderPolicy from "../src/modules/creative/infrastructure/media/decoded-media-policy-id.json" with {
  type: "json",
};

const { policyId } = decoderPolicy;

const snapshotId = process.env.CREATIVE_MEDIA_DECODER_SNAPSHOT_ID;
if (!/^[A-Za-z0-9_-]{8,160}$/.test(snapshotId ?? ""))
  throw new Error("Set a valid development decoder snapshot ID.");
const teamId = process.env.VERCEL_TEAM_ID;
const projectId = process.env.VERCEL_PROJECT_ID;
if (!teamId || !projectId)
  throw new Error(
    "Explicit Vercel development team and project IDs are required.",
  );
if (process.env.VERCEL || process.env.NODE_ENV === "production")
  throw new Error("Local CLI authentication is unavailable in production.");

const authPath = join(
  homedir(),
  "Library/Application Support/com.vercel.cli/auth.json",
);
let token;
try {
  ({ token } = JSON.parse(await readFile(authPath, "utf8")));
} catch {
  throw new Error("The local Vercel CLI session is unavailable or invalid.");
}
if (typeof token !== "string" || token.length === 0)
  throw new Error("A local Vercel CLI session is required.");

const worker = "/opt/creative-decoder/worker.cjs";
const evidencePath = process.env.CREATIVE_DECODER_IMAGE_EVIDENCE_PATH;
if (!evidencePath)
  throw new Error("Set the retained OpenAI image evidence path.");
let evidence;
let jpeg;
try {
  evidence = JSON.parse(await readFile(evidencePath, "utf8"));
  jpeg = await readFile(join(dirname(evidencePath), "verified-image.jpg"));
} catch {
  throw new Error(
    "The retained OpenAI image evidence is unavailable or invalid.",
  );
}
const jpegSha256 = createHash("sha256").update(jpeg).digest("hex");
if (
  evidence.schema !== "creative-openai-image-smoke/v1" ||
  evidence.imageMime !== "image/jpeg" ||
  evidence.imageWidth !== 1024 ||
  evidence.imageHeight !== 1024 ||
  evidence.imageSha256 !== jpegSha256 ||
  jpeg.byteLength > 100 * 1024 * 1024
)
  throw new Error("The retained OpenAI JPEG failed evidence verification.");
const corrupt = Buffer.from("not a JPEG image");
const checks = [];

await inspectFreshClone("openai-jpeg", jpeg, "image/jpeg", true, 1024, 1024);
await inspectFreshClone("corrupt-jpeg", corrupt, "image/jpeg", false);
console.log(
  JSON.stringify({
    authBoundary: "local Vercel CLI token passed directly to SDK",
    snapshotId,
    policyId,
    openAiImageSha256: jpegSha256,
    checks,
    productionOidcTested: false,
    mediaCoverage:
      "retained 1024x1024 OpenAI JPEG acceptance and corrupt JPEG rejection; no full format, maximum-size, or app-route claim",
  }),
);

async function inspectFreshClone(
  name,
  bytes,
  mime,
  expectedSuccess,
  expectedWidth,
  expectedHeight,
) {
  let sandbox;
  const sandboxName = `creative-decoder-check-${randomUUID()}`;
  let failed = false;
  const signal = AbortSignal.timeout(45_000);
  try {
    sandbox = await Sandbox.create({
      token,
      teamId,
      projectId,
      name: sandboxName,
      source: { type: "snapshot", snapshotId },
      networkPolicy: "deny-all",
      persistent: false,
      resources: { vcpus: 1 },
      timeout: 45_000,
      ports: [],
      signal,
    });
    const attestation = await execute(sandbox, ["--attest", policyId], signal);
    const attested = parse(attestation.stdout);
    if (
      attestation.exitCode !== 0 ||
      attested.version !== 1 ||
      attested.policyId !== policyId
    )
      throw new Error("Decoder snapshot attestation failed.");

    const prepareTransfer = await sandbox.runCommand({
      cmd: "/bin/mkdir",
      args: ["-p", "/vercel/sandbox"],
      sudo: true,
      timeoutMs: 5_000,
      signal,
    });
    if (prepareTransfer.exitCode !== 0)
      throw new Error("Decoder media transfer setup failed.");

    await sandbox.writeFiles(
      [
        {
          path: "/vercel/sandbox/media-transfer",
          content: bytes,
          mode: 0o600,
        },
      ],
      { signal },
    );
    const output = await execute(
      sandbox,
      ["--inspect", policyId, mime],
      signal,
    );
    if (expectedSuccess) {
      const decoded = parse(output.stdout);
      if (
        output.exitCode !== 0 ||
        decoded.version !== 1 ||
        decoded.inspection?.kind !== "image" ||
        decoded.inspection?.mime !== mime ||
        decoded.inspection?.width !== expectedWidth ||
        decoded.inspection?.height !== expectedHeight
      )
        throw new Error("Valid JPEG decoder acceptance failed.");
    } else if (
      output.exitCode === 0 ||
      JSON.stringify(parse(output.stdout)) !==
        JSON.stringify({ version: 1, error: "MEDIA_REJECTED" })
    ) {
      throw new Error("Corrupt JPEG decoder rejection failed.");
    }
  } catch {
    failed = true;
  } finally {
    if (sandbox) {
      try {
        await sandbox.stop({ signal: AbortSignal.timeout(5_000) });
      } catch {
        failed = true;
      }
    }
  }
  if (failed) throw new Error(`Decoder sandbox check failed: ${name}.`);
  checks.push({
    name,
    sandboxName,
    result: expectedSuccess ? "accepted" : "rejected",
    stopped: true,
  });
}

async function execute(sandbox, args, signal) {
  const command = await sandbox.runCommand({
    cmd: "/usr/local/bin/node",
    args: [worker, ...args],
    sudo: true,
    detached: true,
    timeoutMs: 32_000,
    signal,
  });
  let stdout = "";
  let total = 0;
  const logs = command.logs({ signal });
  try {
    for await (const log of logs) {
      const size = Buffer.byteLength(log.data);
      total += size;
      if (total > 64 * 1024 || log.stream !== "stdout")
        throw new Error("Invalid decoder output.");
      stdout += log.data;
    }
  } finally {
    logs.close();
  }
  const finished = await command.wait({ signal });
  return { stdout, exitCode: finished.exitCode };
}

function parse(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Invalid decoder response.");
  }
}
