#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createR2GeneratedOutputStorageFromEnv } from "../src/modules/creative/infrastructure/media/r2-generated-output-storage.ts";
import { createR2PrivateMediaStorageFromEnv } from "../src/modules/creative/infrastructure/media/r2-private-storage.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const PRIVATE_READ_TIMEOUT_MS = 10_000;
const [sourceArg, expectedShaArg, ...extraArgs] = process.argv.slice(2);
let durableStatePath;
let durableState;
let durableStateDirectory;
let requestMayHaveOccurred = false;

function fail(message) {
  throw new Error(message);
}

function safeDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sniffImage(bytes) {
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((value, index) => bytes[index] === value)) return "image/png";
  return null;
}

async function persistState(statePath, state) {
  const tempPath = `${statePath}.${randomUUID()}.tmp`;
  const file = await open(tempPath, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  await chmod(tempPath, 0o600);
  await rename(tempPath, statePath);
  const directory = await open(dirname(statePath), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function syncDirectory(directoryPath) {
  const directory = await open(directoryPath, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function writeRecoveryKey(keyPath, keyBytes) {
  const file = await open(keyPath, "wx", 0o600);
  try {
    await file.writeFile(keyBytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await chmod(keyPath, 0o600);
  await syncDirectory(dirname(keyPath));
}

function r2AdapterEnvironment(sessionSecret) {
  return {
    NODE_ENV: "production",
    CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
    CREATIVE_MEDIA_R2_ACCOUNT_ID: process.env.CREATIVE_MEDIA_R2_ACCOUNT_ID,
    CREATIVE_MEDIA_R2_BUCKET: process.env.CREATIVE_MEDIA_R2_BUCKET,
    CREATIVE_MEDIA_R2_ACCESS_KEY_ID:
      process.env.CREATIVE_MEDIA_R2_ACCESS_KEY_ID,
    CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY:
      process.env.CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY,
    CREATIVE_MEDIA_SESSION_SECRET: sessionSecret,
  };
}

function requireR2Environment() {
  const names = [
    "CREATIVE_MEDIA_R2_ACCOUNT_ID",
    "CREATIVE_MEDIA_R2_BUCKET",
    "CREATIVE_MEDIA_R2_ACCESS_KEY_ID",
    "CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY",
  ];
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length)
    fail(`Missing required R2 configuration variables: ${missing.join(", ")}`);
}

async function readBoundedResponse(response, expectedMaxBytes) {
  if (!response.body) fail("Private signed read had no response body.");
  const declaredSize = Number(response.headers.get("content-length"));
  if (
    !Number.isSafeInteger(declaredSize) ||
    declaredSize < 1 ||
    declaredSize > expectedMaxBytes
  )
    fail("Private signed read returned an invalid content length.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let timer;
  try {
    const read = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > expectedMaxBytes)
          fail("Private signed read exceeded the image byte limit.");
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, size);
    };
    return await Promise.race([
      read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            void reader.cancel().catch(() => undefined);
          } catch {
            // Preserve the read timeout even when cancellation is unavailable.
          }
          reject(new Error("Private signed read timed out."));
        }, PRIVATE_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      // The read may still be unwinding after cancellation.
    }
  }
}

async function recover(stateFileArg, expectedSha256) {
  if (process.env.R2_GENERATED_OUTPUT_LIVE !== "1")
    fail("Set R2_GENERATED_OUTPUT_LIVE=1 to opt into live R2 recovery.");
  if (!stateFileArg || !expectedSha256 || extraArgs.length !== 1)
    fail(
      "Usage: smoke-r2-generated-output-live.mjs --recover <intent.json> <expected-sha256>",
    );
  if (!/^[0-9a-f]{64}$/.test(expectedSha256))
    fail("Expected SHA-256 must be 64 lowercase hexadecimal characters.");
  requireR2Environment();

  const statePath = await realpath(resolve(stateFileArg));
  const stateDirectory = dirname(statePath);
  if (
    !statePath.endsWith("/intent.json") ||
    !stateDirectory.split("/").at(-1)?.startsWith("creative-r2-smoke-")
  )
    fail(
      "Recovery state must be the intent file in an owned R2 smoke directory.",
    );
  const directoryInfo = await lstat(stateDirectory);
  const stateInfo = await lstat(statePath);
  if (
    directoryInfo.isSymbolicLink() ||
    !directoryInfo.isDirectory() ||
    (directoryInfo.mode & 0o777) !== 0o700 ||
    stateInfo.isSymbolicLink() ||
    !stateInfo.isFile() ||
    (stateInfo.mode & 0o777) !== 0o600
  )
    fail("Recovery state directory and file must retain private owned modes.");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const recoveryKeyPath = join(stateDirectory, "recovery.key");
  if (
    state.schema !== "creative-r2-generated-output-smoke-v1" ||
    state.recoveryKeyFile !== recoveryKeyPath ||
    state.putAcknowledged !== true ||
    state.deleteDispatched !== false ||
    ![
      "put_acknowledged",
      "private_read_verified",
      "private_presigned_read_verified",
      "cleanup_required_acknowledged_object",
    ].includes(state.phase) ||
    state.checksumSha256 !== expectedSha256 ||
    !/^[0-9a-f-]{36}$/i.test(state.workspaceId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(state.jobId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(state.writeAttemptKey) ||
    !Number.isSafeInteger(state.byteSize) ||
    state.byteSize < 1 ||
    state.byteSize > MAX_IMAGE_BYTES ||
    !["image/jpeg", "image/png"].includes(state.mime) ||
    typeof state.objectVersion !== "string" ||
    state.objectVersion.length < 1
  )
    fail(
      "Recovery state is unresolved, unacknowledged, or outside its own scope.",
    );

  const keyInfo = await lstat(recoveryKeyPath);
  if (
    keyInfo.isSymbolicLink() ||
    !keyInfo.isFile() ||
    (keyInfo.mode & 0o777) !== 0o600 ||
    keyInfo.size !== 32
  )
    fail("Private recovery key file is missing or has an unsafe mode.");
  const sessionSecret = (await readFile(recoveryKeyPath)).toString("base64url");
  const adapterEnv = r2AdapterEnvironment(sessionSecret);
  const outputStorage = createR2GeneratedOutputStorageFromEnv(adapterEnv);
  const privateStorage = createR2PrivateMediaStorageFromEnv(adapterEnv);
  if (!outputStorage || !privateStorage)
    fail("R2 adapters could not be configured from the four R2 values.");
  const objectKey = outputStorage.keyForAttempt({
    workspaceId: state.workspaceId,
    jobId: state.jobId,
    writeAttemptKey: state.writeAttemptKey,
  });
  if (state.objectKey !== objectKey)
    fail(
      "Recovery state object key does not match its scoped attempt identity.",
    );

  durableStatePath = statePath;
  durableStateDirectory = stateDirectory;
  durableState = state;
  requestMayHaveOccurred = true;
  let failureName;
  let cleanupSucceeded = false;
  let recoveryKeyRemoved = false;
  try {
    const stored = await privateStorage.readImmutable({
      workspaceId: state.workspaceId,
      objectKey,
      objectVersion: state.objectVersion,
      maxBytes: MAX_IMAGE_BYTES,
    });
    if (
      stored.byteLength !== state.byteSize ||
      safeDigest(stored) !== state.checksumSha256
    )
      fail("Recovery read did not match the acknowledged source bytes.");
    state.phase = "recovery_read_verified";
    state.observations.push({
      operation: "recovery_authenticated_private_read",
      outcome: "verified",
    });
    await persistState(statePath, state);

    state.deleteDispatched = true;
    state.phase = "delete_intent";
    state.observations.push({
      operation: "delete_intent",
      outcome: "persisted",
    });
    await persistState(statePath, state);
    const deleted = await outputStorage.delete({
      workspaceId: state.workspaceId,
      jobId: state.jobId,
      writeAttemptKey: state.writeAttemptKey,
      objectKey,
      objectVersion: state.objectVersion,
    });
    state.phase = "cleaned";
    state.deleteRequestIdPresent = Boolean(deleted.requestId);
    state.observations.push({
      operation: "recovery_exact_delete",
      outcome: "confirmed",
    });
    await persistState(statePath, state);
    cleanupSucceeded = true;
    await unlink(recoveryKeyPath);
    await syncDirectory(stateDirectory);
    recoveryKeyRemoved = true;
    state.observations.push({
      operation: "recovery_key_removal",
      outcome: "confirmed",
    });
    await persistState(statePath, state);
  } catch (error) {
    failureName = error?.name || "Error";
    state.phase = state.deleteDispatched
      ? "cleanup_required_delete_unknown"
      : "cleanup_required_acknowledged_object";
    state.observations.push({ operation: "recovery", outcome: "failed" });
    await persistState(statePath, state).catch(() => undefined);
  }

  const result =
    cleanupSucceeded && recoveryKeyRemoved
      ? "recovered"
      : cleanupSucceeded
        ? "recovered_key_cleanup_failed"
        : state.deleteDispatched
          ? "cleanup_required_delete_unknown"
          : "cleanup_required_acknowledged_object";
  process.stdout.write(
    `${JSON.stringify(
      {
        result,
        failureName: failureName ?? null,
        provider: "cloudflare-r2",
        stateFile: statePath,
        cleanupConfirmed: cleanupSucceeded,
        recoveryKeyRemoved,
        operations: state.observations,
      },
      null,
      2,
    )}\n`,
  );
  if (!cleanupSucceeded || !recoveryKeyRemoved) process.exitCode = 1;
}

async function main() {
  if (process.env.R2_GENERATED_OUTPUT_LIVE !== "1")
    fail("Set R2_GENERATED_OUTPUT_LIVE=1 to opt into the live R2 smoke.");
  if (!sourceArg || !expectedShaArg || extraArgs.length > 0)
    fail(
      "Usage: smoke-r2-generated-output-live.mjs <image-path> <expected-sha256>",
    );
  if (!/^[0-9a-f]{64}$/.test(expectedShaArg))
    fail("Expected SHA-256 must be 64 lowercase hexadecimal characters.");

  const sourcePath = await realpath(resolve(sourceArg));
  const sourceInfo = await stat(sourcePath);
  if (
    !sourceInfo.isFile() ||
    sourceInfo.size < 1 ||
    sourceInfo.size > MAX_IMAGE_BYTES
  )
    fail("Input image must be a regular file between 1 byte and 10 MiB.");
  const sourceBytes = await readFile(sourcePath);
  if (sourceBytes.byteLength < 1 || sourceBytes.byteLength > MAX_IMAGE_BYTES)
    fail("Input image must be between 1 byte and 10 MiB.");
  const mime = sniffImage(sourceBytes);
  if (!mime) fail("Input must have JPEG or PNG magic bytes.");
  const checksumSha256 = safeDigest(sourceBytes);
  if (checksumSha256 !== expectedShaArg)
    fail("Input SHA-256 does not match the supplied expected digest.");

  requireR2Environment();

  // This per-run HMAC capability is generated for this smoke only. Its raw
  // bytes live in a private mode-600 recovery sidecar so an acknowledged
  // object can be exactly verified/deleted after process interruption. It is
  // never an app-session key, provider credential, or retained log/evidence.
  const stateDirectory = await mkdtemp(join(tmpdir(), "creative-r2-smoke-"));
  await chmod(stateDirectory, 0o700);
  durableStateDirectory = stateDirectory;
  const recoveryKeyPath = join(stateDirectory, "recovery.key");
  const recoveryKeyBytes = randomBytes(32);
  await writeRecoveryKey(recoveryKeyPath, recoveryKeyBytes);
  const adapterEnv = r2AdapterEnvironment(
    recoveryKeyBytes.toString("base64url"),
  );
  let outputStorage;
  let privateStorage;
  try {
    outputStorage = createR2GeneratedOutputStorageFromEnv(adapterEnv);
    privateStorage = createR2PrivateMediaStorageFromEnv(adapterEnv);
    if (!outputStorage || !privateStorage)
      fail("R2 adapters could not be configured from the four R2 values.");
  } catch (error) {
    await rm(stateDirectory, { recursive: true, force: true });
    throw error;
  }

  const runId = randomUUID();
  const workspaceId = randomUUID();
  const jobId = `r2smoke_${runId.replaceAll("-", "")}`;
  const writeAttemptKey = `attempt_${runId.replaceAll("-", "")}`;
  const objectKey = outputStorage.keyForAttempt({
    workspaceId,
    jobId,
    writeAttemptKey,
  });
  const statePath = join(stateDirectory, "intent.json");
  const state = {
    schema: "creative-r2-generated-output-smoke-v1",
    runId,
    workspaceId,
    jobId,
    writeAttemptKey,
    objectKey,
    recoveryKeyFile: recoveryKeyPath,
    mime,
    byteSize: sourceBytes.byteLength,
    checksumSha256,
    phase: "put_intent",
    putAcknowledged: false,
    deleteDispatched: false,
    observations: [{ operation: "intent_persisted", outcome: "success" }],
  };
  durableStatePath = statePath;
  durableState = state;
  await persistState(statePath, state);

  let receipt;
  let processSucceeded = false;
  let cleanupSucceeded = false;
  let recoveryKeyRemoved = false;
  let failureName;

  try {
    requestMayHaveOccurred = true;
    receipt = await outputStorage.put({
      workspaceId,
      jobId,
      writeAttemptKey,
      bytes: sourceBytes,
      mime,
      checksumSha256,
    });
    state.putAcknowledged = true;
    state.objectVersion = receipt.objectVersion;
    state.putRequestIdPresent = Boolean(receipt.requestId);
    state.phase = "put_acknowledged";
    state.observations.push({ operation: "put", outcome: "acknowledged" });
    await persistState(statePath, state);

    const readBytes = await privateStorage.readImmutable({
      workspaceId,
      objectKey,
      objectVersion: receipt.objectVersion,
      maxBytes: MAX_IMAGE_BYTES,
    });
    if (safeDigest(readBytes) !== checksumSha256)
      fail("Authenticated private read checksum did not match the source.");
    state.observations.push({
      operation: "authenticated_private_read",
      outcome: "verified",
    });
    state.phase = "private_read_verified";
    await persistState(statePath, state);

    const signedUrl = await privateStorage.issueRead({
      workspaceId,
      objectKey,
      objectVersion: receipt.objectVersion,
      ttlSeconds: 60,
    });
    const signedOrigin = `https://${adapterEnv.CREATIVE_MEDIA_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    const signed = new URL(signedUrl);
    if (
      signed.origin !== signedOrigin ||
      !signed.pathname.startsWith(
        `/${adapterEnv.CREATIVE_MEDIA_R2_BUCKET}/${objectKey}`,
      )
    )
      fail("Private signed URL escaped the configured R2 account or object.");
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("Private signed read timed out.")),
      PRIVATE_READ_TIMEOUT_MS,
    );
    let signedResponse;
    try {
      // Do not print, persist, or include the signed URL in an error message.
      signedResponse = await fetch(signedUrl, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!signedResponse.ok)
      fail(`Private signed GET returned HTTP ${signedResponse.status}.`);
    const signedBytes = await readBoundedResponse(
      signedResponse,
      MAX_IMAGE_BYTES,
    );
    if (safeDigest(signedBytes) !== checksumSha256)
      fail("Private signed GET checksum did not match the source.");
    state.observations.push({
      operation: "private_presigned_get",
      outcome: "verified",
      status: signedResponse.status,
    });
    state.phase = "private_presigned_read_verified";
    await persistState(statePath, state);
    processSucceeded = true;
  } catch (error) {
    failureName = error?.name || "Error";
    state.phase = state.putAcknowledged
      ? "cleanup_required_acknowledged_object"
      : "cleanup_required_unknown_put";
    state.observations.push({ operation: "smoke", outcome: "failed" });
    await persistState(statePath, state);
  } finally {
    if (state.putAcknowledged && !state.deleteDispatched) {
      state.deleteDispatched = true;
      requestMayHaveOccurred = true;
      state.phase = "delete_intent";
      state.observations.push({
        operation: "delete_intent",
        outcome: "persisted",
      });
      await persistState(statePath, state);
      try {
        const deleted = await outputStorage.delete({
          workspaceId,
          jobId,
          writeAttemptKey,
          objectKey,
          objectVersion: receipt.objectVersion,
        });
        state.phase = "cleaned";
        state.deleteRequestIdPresent = Boolean(deleted.requestId);
        state.observations.push({
          operation: "exact_delete",
          outcome: "confirmed",
        });
        cleanupSucceeded = true;
      } catch (error) {
        failureName ??= error?.name || "Error";
        state.phase = "cleanup_required_delete_unknown";
        state.observations.push({
          operation: "exact_delete",
          outcome: "unknown",
        });
      }
      await persistState(statePath, state);
      if (cleanupSucceeded) {
        try {
          await unlink(recoveryKeyPath);
          await syncDirectory(stateDirectory);
          recoveryKeyRemoved = true;
          state.observations.push({
            operation: "recovery_key_removal",
            outcome: "confirmed",
          });
          await persistState(statePath, state);
        } catch (error) {
          failureName ??= error?.name || "Error";
          state.observations.push({
            operation: "recovery_key_removal",
            outcome: "failed",
          });
          await persistState(statePath, state);
        }
      }
    }
  }

  const summary = {
    result:
      processSucceeded && cleanupSucceeded && recoveryKeyRemoved
        ? "passed"
        : cleanupSucceeded
          ? recoveryKeyRemoved
            ? "failed_but_cleaned"
            : "failed_key_cleanup"
          : "failed_cleanup_required",
    failureName: failureName ?? null,
    sourceBytes: sourceBytes.byteLength,
    sourceMime: mime,
    sourceSha256: checksumSha256,
    provider: "cloudflare-r2",
    operations: state.observations,
    stateFile: statePath,
    cleanupConfirmed: cleanupSucceeded,
    recoveryKeyRemoved,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (!processSucceeded || !cleanupSucceeded || !recoveryKeyRemoved)
    process.exitCode = 1;
}

const task =
  sourceArg === "--recover" ? recover(expectedShaArg, extraArgs[0]) : main();

task.catch(async (error) => {
  // Never print provider SDK messages: they can include request URLs or keys.
  const result = !requestMayHaveOccurred
    ? "not_started"
    : durableState?.deleteDispatched
      ? "cleanup_required_delete_unknown"
      : durableState?.putAcknowledged
        ? "cleanup_required_acknowledged_object"
        : "cleanup_required_unknown_put";
  if (durableState && durableStatePath && requestMayHaveOccurred) {
    durableState.phase = result;
    durableState.observations.push({
      operation: "script_state_persistence",
      outcome: "failed",
    });
    await persistState(durableStatePath, durableState).catch(() => undefined);
  }
  if (!requestMayHaveOccurred && durableStateDirectory)
    await rm(durableStateDirectory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  process.stderr.write(
    `${JSON.stringify({
      result,
      failureName: error?.name || "Error",
      stateFile: durableStatePath ?? null,
    })}\n`,
  );
  process.exitCode = 1;
});
