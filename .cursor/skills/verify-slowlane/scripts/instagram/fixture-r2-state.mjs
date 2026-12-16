import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

export const fixtureR2Hostname = `${"0".repeat(32)}.r2.cloudflarestorage.com`;
export const fixtureR2Origin = `https://${fixtureR2Hostname}`;
export const fixtureR2Bucket = "slowlane-verify-fixture";
export const fixtureR2MaxBytes = 50 * 1024 * 1024;
export const fixtureR2PartBytes = 5 * 1024 * 1024;
const uuid =
  "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const uploadKey = new RegExp(
  `^creative/private/(${uuid})/uploads/(${uuid})$`,
  "i",
);
export const fixtureSha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
export function fixtureR2Paths(manifest = process.env.VERIFY_R2_OBJECTS_PATH) {
  if (!manifest || !path.isAbsolute(manifest))
    throw Error("Owned absolute R2 manifest required.");
  const actual = realpathSync(manifest),
    directory = realpathSync(
      path.join(path.dirname(actual), "producer-fixtures"),
    );
  return {
    manifest: actual,
    directory,
    state: path.join(directory, "controlled-r2-multipart.json"),
    lock: path.join(directory, "controlled-r2-multipart.lock"),
  };
}
export function fixtureUploadIdentity(bucket, key) {
  const match = typeof key === "string" && uploadKey.exec(key);
  if (bucket !== fixtureR2Bucket || !match)
    throw Error("Unowned fixture multipart key.");
  return { workspaceId: match[1], uploadId: match[2] };
}
export function readFixtureObjects(paths) {
  const rows = JSON.parse(readFileSync(paths.manifest, "utf8"));
  if (!Array.isArray(rows) || rows.length > 128)
    throw Error("Invalid owned R2 object manifest.");
  return rows;
}
export function atomicFixtureJson(file, value) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(value) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, file);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}
export async function withFixtureState(paths, signal, run) {
  const deadline = performance.now() + 5000;
  let lock;
  while (lock === undefined) {
    if (signal?.aborted || performance.now() >= deadline)
      throw Error("Owned R2 state lock unavailable.");
    try {
      lock = openSync(paths.lock, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  try {
    if (signal?.aborted) throw Error("Aborted owned R2 operation.");
    const state = existsSync(paths.state)
      ? JSON.parse(readFileSync(paths.state, "utf8"))
      : { protocol: "controlled_r2_multipart_v1", uploads: {}, finished: {} };
    if (
      state.protocol !== "controlled_r2_multipart_v1" ||
      !state.uploads ||
      !state.finished ||
      Object.keys(state.uploads).length > 64 ||
      Object.keys(state.finished).length > 256
    )
      throw Error("Invalid owned multipart state.");
    const result = run(state);
    if (result && typeof result.then === "function")
      throw Error("Fixture state mutation must be synchronous.");
    atomicFixtureJson(paths.state, state);
    return result;
  } finally {
    closeSync(lock);
    unlinkSync(paths.lock);
  }
}
export function readFixtureObject(paths, key, versionId) {
  const matches = readFixtureObjects(paths).filter(
    (row) => row.bucket === fixtureR2Bucket && row.objectKey === key,
  );
  if (matches.length !== 1)
    throw Error("Unknown or ambiguous committed R2 object.");
  const object = matches[0];
  if (
    !Number.isSafeInteger(object.byteSize) ||
    object.byteSize < 1 ||
    object.byteSize > fixtureR2MaxBytes ||
    !/^[a-f0-9]{64}$/.test(object.sha256) ||
    versionId !== undefined
  )
    throw Error("Invalid owned immutable R2 identity.");
  if (object.sourceKind === "sdk_multipart" && object.committed !== true)
    throw Error("Uncommitted R2 upload is unavailable.");
  const filepath = realpathSync(object.filepath);
  if (!filepath.startsWith(paths.directory + path.sep))
    throw Error("Controlled R2 bytes escaped owned fixture storage.");
  const descriptor = openSync(filepath, "r");
  let bytes;
  try {
    if (fstatSync(descriptor).size !== object.byteSize)
      throw Error("Controlled object size changed.");
    bytes = Buffer.alloc(object.byteSize);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(
        descriptor,
        bytes,
        offset,
        bytes.length - offset,
        null,
      );
      if (n === 0) throw Error("Controlled object shortened.");
      offset += n;
    }
    if (readSync(descriptor, Buffer.alloc(1), 0, 1, null) !== 0)
      throw Error("Controlled object grew.");
  } finally {
    closeSync(descriptor);
  }
  if (fixtureSha256(bytes) !== object.sha256)
    throw Error("Controlled immutable R2 bytes changed.");
  return { object, bytes, etag: `"${object.sha256}"` };
}
function data(record, key) {
  const d = Object.getOwnPropertyDescriptor(record, key);
  if (!d || !("value" in d))
    throw Error("Fixture presign inputs must be data properties.");
  return d.value;
}
export function captureFixturePartInput(command) {
  const input = data(command, "input");
  if (!input || typeof input !== "object")
    throw Error("Actual SDK multipart input required.");
  const value = {
    bucket: data(input, "Bucket"),
    key: data(input, "Key"),
    remoteUploadId: data(input, "UploadId"),
    partNumber: data(input, "PartNumber"),
    contentLength: data(input, "ContentLength"),
  };
  fixtureUploadIdentity(value.bucket, value.key);
  if (
    typeof value.remoteUploadId !== "string" ||
    !/^fixture-mpu-[0-9a-f-]{36}$/.test(value.remoteUploadId) ||
    !Number.isInteger(value.partNumber) ||
    value.partNumber < 1 ||
    value.partNumber > 20 ||
    !Number.isInteger(value.contentLength) ||
    value.contentLength < 1 ||
    value.contentLength > fixtureR2PartBytes
  )
    throw Error("Invalid actual SDK part plan.");
  return Object.freeze(value);
}
export async function registerFixturePartUrl(input, signedUrl) {
  const paths = fixtureR2Paths(),
    url = new URL(signedUrl);
  if (
    url.origin !== fixtureR2Origin ||
    url.username ||
    url.password ||
    url.hash ||
    decodeURIComponent(url.pathname) !== `/${input.bucket}/${input.key}` ||
    url.searchParams.getAll("uploadId").length !== 1 ||
    url.searchParams.get("uploadId") !== input.remoteUploadId ||
    url.searchParams.getAll("partNumber").length !== 1 ||
    url.searchParams.get("partNumber") !== String(input.partNumber) ||
    !url.searchParams.get("X-Amz-Signature")
  )
    throw Error("SDK presigned URL differs from its original part.");
  if (
    !/^slowlane-fixture-access\/[0-9]{8}\/auto\/s3\/aws4_request$/.test(
      url.searchParams.get("X-Amz-Credential") ?? "",
    )
  )
    throw Error("Only known dummy SDK credentials may be recorded.");
  const timestamp = url.searchParams.get("X-Amz-Date"),
    expires = Number(url.searchParams.get("X-Amz-Expires"));
  if (
    !/^[0-9]{8}T[0-9]{6}Z$/.test(timestamp ?? "") ||
    !Number.isInteger(expires) ||
    expires < 1 ||
    expires > 900
  )
    throw Error("Unbounded actual SDK signed URL.");
  const issuedAtMs = Date.parse(
      timestamp.slice(0, 4) +
        "-" +
        timestamp.slice(4, 6) +
        "-" +
        timestamp.slice(6, 8) +
        "T" +
        timestamp.slice(9, 11) +
        ":" +
        timestamp.slice(11, 13) +
        ":" +
        timestamp.slice(13, 15) +
        "Z",
    ),
    expiresAtMs = issuedAtMs + expires * 1000;
  if (
    !Number.isFinite(issuedAtMs) ||
    issuedAtMs > Date.now() + 1000 ||
    expiresAtMs <= Date.now()
  )
    throw Error("Expired actual SDK part URL.");
  await withFixtureState(paths, undefined, (state) => {
    const upload = state.uploads[input.remoteUploadId];
    if (!upload || upload.key !== input.key || upload.bucket !== input.bucket)
      throw Error("Unknown actual pending MPU.");
    const key = String(input.partNumber),
      prior = upload.plans[key];
    if (
      prior &&
      (prior.contentLength !== input.contentLength || prior.url !== url.href)
    )
      throw Error("Original fixture part plan changed.");
    upload.plans[key] = {
      method: "PUT",
      contentLength: input.contentLength,
      url: url.href,
      expiresAtMs,
    };
  });
}
