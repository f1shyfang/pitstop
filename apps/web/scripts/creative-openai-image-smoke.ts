import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "../src/modules/creative/infrastructure/providers/openai-brand-image-reference";
import { OpenAIGenerationProvider } from "../src/modules/creative/infrastructure/providers/openai-provider";

const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 8;
const syntheticPng = makeSyntheticPng();
if (
  syntheticPng.byteLength > 750 * 1024 ||
  !isValidSyntheticPng(syntheticPng)
) {
  throw new Error("Synthetic PNG reference failed local validation.");
}

if (process.env.OPENAI_LIVE_SMOKE !== "1") {
  throw new Error(
    "Set OPENAI_LIVE_SMOKE=1 to permit the single paid image submission.",
  );
}
if (!process.env.OPENAI_API_KEY?.trim()) {
  throw new Error("OPENAI_API_KEY is required.");
}

const provider = new OpenAIGenerationProvider({
  apiKey: process.env.OPENAI_API_KEY,
  manualUncertaintyReconciliation: true,
  requestTimeoutMs: 15_000,
  maxArtifactBytes: 10 * 1024 * 1024,
});
const args = process.argv.slice(2);
const resumeIndex = args.indexOf("--resume");
const resumePath = resumeIndex >= 0 ? args[resumeIndex + 1] : undefined;
if (resumeIndex >= 0 && (!resumePath || args.length !== 2)) {
  throw new Error("Usage: --resume /absolute/path/to/evidence.json");
}
const resumed = resumePath !== undefined;
let evidencePath: string;
let evidence: Record<string, unknown>;
if (resumed) {
  if (!resumePath!.startsWith("/"))
    throw new Error("Resume evidence path must be absolute.");
  const file = statSync(resumePath!);
  if (!file.isFile() || (file.mode & 0o077) !== 0)
    throw new Error("Resume evidence must be a private mode-0600 file.");
  evidencePath = resumePath!;
  evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as Record<
    string,
    unknown
  >;
  if (
    evidence.schema !== "creative-openai-image-smoke/v1" ||
    evidence.createIntent !== true ||
    evidence.submitCount !== 1 ||
    typeof evidence.clientReference !== "string" ||
    typeof evidence.providerJobId !== "string" ||
    !/^resp_[A-Za-z0-9_-]{1,200}$/.test(evidence.providerJobId)
  )
    throw new Error(
      "Evidence does not contain a resumable known provider response.",
    );
} else {
  const evidenceDirectory = mkdtempSync(
    join(tmpdir(), "creative-openai-smoke-"),
  );
  chmodSync(evidenceDirectory, 0o700);
  evidencePath = join(evidenceDirectory, "evidence.json");
  evidence = {
    schema: "creative-openai-image-smoke/v1",
    scope: "one OpenAI Responses background image request, no retries",
    responsesModel: "gpt-6-astra",
    imageModelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
    reference: {
      synthetic: true,
      mime: "image/png",
      bytes: syntheticPng.byteLength,
    },
    clientReference: `smoke:${Date.now()}`,
    createIntent: false,
    submitCount: 0,
    status: "prepared",
    providerJobId: null,
    outputCount: null,
    downloadedBytes: null,
    imageMime: null,
    imageSha256: null,
    imageWidth: null,
    imageHeight: null,
    artifactPath: null,
    pollCount: 0,
    errorCode: null,
  };
}
const clientReference = String(evidence.clientReference);
const persistEvidence = () => {
  evidence.updatedAt = new Date().toISOString();
  const temporaryPath = `${evidencePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, evidencePath);
};
persistEvidence();
process.on("SIGINT", () => {
  evidence.status = "interrupted";
  persistEvidence();
  process.exit(130);
});
process.on("SIGTERM", () => {
  evidence.status = "interrupted";
  persistEvidence();
  process.exit(143);
});

const input = {
  operation: "image" as const,
  model: OPENAI_BRAND_IMAGE_MODEL_KEY,
  clientReference,
  prompt:
    "Edit the supplied image into a simple studio photograph of one red apple on a plain light gray background.",
  brandReferenceImage: {
    assetId: "synthetic-openai-smoke-reference",
    version: "1",
    mime: "image/png" as const,
    dataUri: `data:image/png;base64,${syntheticPng.toString("base64")}`,
  },
};
const preflight = provider.preflight(input);
if (
  !preflight.ok ||
  preflight.modelVersion !== OPENAI_BRAND_IMAGE_MODEL_VERSION
) {
  evidence.status = "preflight_failed";
  evidence.errorCode = preflight.errorCode ?? "MODEL_PIN_MISMATCH";
  persistEvidence();
  process.stdout.write(
    `${JSON.stringify({ status: evidence.status, evidencePath })}\n`,
  );
  process.exit(1);
}

let snapshot:
  | Awaited<ReturnType<OpenAIGenerationProvider["submit"]>>
  | undefined;
let downloaded = false;
let imageBytes = 0;
let aborted = false;
try {
  if (resumed) {
    snapshot = await provider.get(
      clientReference,
      String(evidence.providerJobId),
      15_000,
      {
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      },
    );
    evidence.status = snapshot.status;
    evidence.outputCount = snapshot.outputCount ?? null;
    evidence.errorCode = snapshot.errorCode ?? null;
    persistEvidence();
  } else {
    // Persist an irrevocable single-submit intent before the only create call.
    evidence.createIntent = true;
    evidence.submitCount = 1;
    evidence.status = "submit_intent";
    persistEvidence();
    snapshot = await provider.submit(input);
  }
  evidence.providerJobId = snapshot.providerJobId ?? evidence.providerJobId;
  evidence.status = snapshot.status;
  evidence.outputCount = snapshot.outputCount ?? null;
  evidence.errorCode = snapshot.errorCode ?? null;
  persistEvidence();

  let polls = Number(evidence.pollCount ?? 0);
  let pollsThisRun = 0;
  while (
    (snapshot.status === "accepted" || snapshot.status === "running") &&
    pollsThisRun < MAX_POLLS
  ) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    polls += 1;
    pollsThisRun += 1;
    snapshot = await provider.get(
      clientReference,
      snapshot.providerJobId,
      15_000,
      {
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      },
    );
    evidence.providerJobId = snapshot.providerJobId ?? evidence.providerJobId;
    evidence.status = snapshot.status;
    evidence.outputCount = snapshot.outputCount ?? null;
    evidence.pollCount = polls;
    evidence.errorCode = snapshot.errorCode ?? null;
    persistEvidence();
  }

  if (
    snapshot.status === "succeeded" &&
    snapshot.outputCount === 1 &&
    snapshot.outputUrls.length === 1
  ) {
    const artifact = await provider.downloadArtifact(
      snapshot.outputUrls[0]!,
      15_000,
    );
    imageBytes = artifact.bytes.byteLength;
    const dimensions = jpegDimensions(artifact.bytes);
    downloaded =
      artifact.contentType === "image/jpeg" &&
      imageBytes > 0 &&
      dimensions?.width === 1024 &&
      dimensions?.height === 1024;
    evidence.downloadedBytes = imageBytes;
    evidence.imageMime = artifact.contentType ?? null;
    evidence.imageSha256 = createHash("sha256")
      .update(artifact.bytes)
      .digest("hex");
    evidence.imageWidth = dimensions?.width ?? null;
    evidence.imageHeight = dimensions?.height ?? null;
    if (downloaded) {
      const artifactPath = join(dirname(evidencePath), "verified-image.jpg");
      writeFileSync(artifactPath, artifact.bytes, { mode: 0o600 });
      chmodSync(artifactPath, 0o600);
      evidence.artifactPath = artifactPath;
    }
    evidence.status = downloaded ? "verified" : "artifact_invalid";
    persistEvidence();
  }
} catch (error) {
  aborted = true;
  const code =
    error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)
      ? error.message
      : "SMOKE_ABORTED";
  evidence.status = "aborted";
  evidence.errorCode = code;
  persistEvidence();
  process.stdout.write(
    `${JSON.stringify({ status: evidence.status, errorCode: code, evidencePath })}\n`,
  );
  process.exitCode = 1;
}

if (snapshot && !aborted) {
  if (snapshot.status !== "succeeded" || !downloaded) process.exitCode = 1;
  evidence.providerJobId = snapshot.providerJobId ?? evidence.providerJobId;
  evidence.status = downloaded ? "verified" : snapshot.status;
  evidence.outputCount = snapshot.outputCount ?? null;
  evidence.downloadedBytes = downloaded ? imageBytes : null;
  evidence.errorCode = snapshot.errorCode ?? evidence.errorCode;
}
persistEvidence();
process.stdout.write(
  `${JSON.stringify({
    provider: snapshot?.provider ?? "openai",
    status: evidence.status,
    providerJobId: evidence.providerJobId,
    outputCount: evidence.outputCount,
    downloaded,
    imageBytes,
    pollCount: evidence.pollCount,
    errorCode: evidence.errorCode,
    evidencePath,
  })}\n`,
);

function makeSyntheticPng() {
  const width = 128;
  const height = 128;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const scanlines = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 4);
    scanlines[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      scanlines[offset] = 60;
      scanlines[offset + 1] = 110;
      scanlines[offset + 2] = 180;
      scanlines[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer) {
  const typeBuffer = Buffer.from(type, "ascii");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.byteLength);
  const crcData = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcData));
  return Buffer.concat([size, crcData, crc]);
}

function isValidSyntheticPng(bytes: Buffer) {
  try {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (!bytes.subarray(0, 8).equals(signature)) return false;
    let offset = 8;
    let imageData = Buffer.alloc(0);
    let sawEnd = false;
    while (offset < bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      const data = bytes.subarray(offset + 8, offset + 8 + length);
      const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
      if (
        crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== expectedCrc
      )
        return false;
      if (
        type === "IHDR" &&
        (data.readUInt32BE(0) !== 128 || data.readUInt32BE(4) !== 128)
      )
        return false;
      if (type === "IDAT") imageData = Buffer.concat([imageData, data]);
      if (type === "IEND") sawEnd = true;
      offset += 12 + length;
    }
    return sawEnd && inflateSync(imageData).byteLength === 128 * (1 + 128 * 4);
  } catch {
    return false;
  }
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function jpegDimensions(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
    return undefined;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff)
      markerOffset += 1;
    if (markerOffset >= bytes.length) return undefined;
    const marker = bytes[markerOffset]!;
    offset = markerOffset + 1;
    if (marker === 0xd9 || marker === 0xda) return undefined;
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    if (offset + 2 > bytes.length) return undefined;
    const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segmentLength < 2 || offset + segmentLength > bytes.length)
      return undefined;
    if (
      [
        0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
        0xcf,
      ].includes(marker)
    ) {
      if (segmentLength < 7) return undefined;
      return {
        height: (bytes[offset + 3]! << 8) | bytes[offset + 4]!,
        width: (bytes[offset + 5]! << 8) | bytes[offset + 6]!,
      };
    }
    offset += segmentLength;
  }
  return undefined;
}
