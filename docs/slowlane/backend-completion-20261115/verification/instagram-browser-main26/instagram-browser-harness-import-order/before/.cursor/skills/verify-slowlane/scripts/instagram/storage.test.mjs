import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import {
  fixtureR2Transport,
  fixtureR2PresignedPut,
} from "./fixture-r2-transport.mjs";
import { fixtureR2GetSignedUrl } from "./fixture-r2-presigner.mjs";
import {
  fixtureR2Origin,
  fixtureR2Bucket,
  fixtureR2Paths,
  fixtureSha256,
  readFixtureObjects,
  readFixtureObject,
} from "./fixture-r2-state.mjs";
import {
  installFixtureR2Browser,
  fixtureR2BrowserArgs,
} from "./fixture-r2-browser.mjs";

const require = createRequire(
  process.env.VERIFY_CONTROLLED_APP_PACKAGE ??
    new URL("../../../../../apps/web/package.json", import.meta.url),
);
const evidence =
  process.env.VERIFY_STORAGE_TEST_EVIDENCE_DIR ??
  mkdtempSync(path.join(tmpdir(), "slowlane-storage-evidence-"));
mkdirSync(evidence, { recursive: true });
after(() => {
  if (!process.env.VERIFY_STORAGE_TEST_EVIDENCE_DIR)
    rmSync(evidence, { recursive: true, force: true });
});
const sdk = require("@aws-sdk/client-s3"),
  presigner = require("@aws-sdk/s3-request-presigner");
function fixture() {
  const directory = mkdtempSync(
    path.join(tmpdir(), "slowlane-storage-roundtrip-"),
  );
  mkdirSync(path.join(directory, "producer-fixtures"), { recursive: true });
  const manifest = path.join(directory, "producer-r2-objects.json");
  writeFileSync(manifest, "[]\n", { mode: 0o600 });
  process.env.VERIFY_R2_OBJECTS_PATH = manifest;
  const raw = fixtureR2Transport({ endpoint: fixtureR2Origin });
  const client = new sdk.S3Client({
    endpoint: fixtureR2Origin,
    region: "auto",
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: "slowlane-fixture-access",
      secretAccessKey: "slowlane-fixture-secret",
    },
    requestHandler: {
      ...raw,
      async handle(request, options) {
        if (
          request.method === "POST" &&
          request.query?.uploadId &&
          typeof request.body === "string"
        )
          writeFileSync(
            path.join(evidence, "actual-complete.xml"),
            request.body,
          );
        return raw.handle(request, options);
      },
    },
  });
  const workspaceId = randomUUID(),
    uploadId = randomUUID(),
    key = `creative/private/${workspaceId}/uploads/${uploadId}`;
  const begin = () =>
    client.send(
      new sdk.CreateMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: key,
        ContentType: "application/octet-stream",
        Metadata: {
          workspace: workspaceId,
          upload: uploadId,
          context: "library",
        },
      }),
    );
  return { directory, manifest, client, key, begin, workspaceId, uploadId };
}
test("real SDK multipart/presign/HTTP roundtrip commits actual bytes, then exact immutable reads and owned abort", async () => {
  const f = fixture();
  try {
    const opened = await f.begin();
    assert.match(opened.UploadId, /^fixture-mpu-/);
    assert.deepEqual(readFixtureObjects(fixtureR2Paths()), []);
    const bytes = Buffer.from("actual controlled multipart bytes"),
      signed = fixtureR2GetSignedUrl(
        presigner.getSignedUrl,
        sdk.UploadPartCommand,
      );
    const url = await signed(
      f.client,
      new sdk.UploadPartCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
        PartNumber: 1,
        ContentLength: bytes.length,
      }),
      { expiresIn: 60 },
    );
    const wrong = new URL(url);
    wrong.searchParams.set("partNumber", "2");
    await assert.rejects(
      fixtureR2PresignedPut(wrong, { method: "PUT", body: new Blob([bytes]) }),
      /not issued/,
    );
    const uploaded = await fixtureR2PresignedPut(new URL(url), {
      method: "PUT",
      body: new Blob([bytes]),
      headers: { "content-type": "application/octet-stream" },
    });
    assert.equal(uploaded.status, 200);
    const parts = await f.client.send(
      new sdk.ListPartsCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
      }),
    );
    assert.equal(parts.Parts.length, 1);
    assert.equal(parts.Parts[0].Size, bytes.length);
    await f.client.send(
      new sdk.CompleteMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
        MultipartUpload: {
          Parts: [{ ETag: uploaded.headers.get("etag"), PartNumber: 1 }],
        },
      }),
    );
    const [object] = readFixtureObjects(fixtureR2Paths());
    assert.equal(object.sourceKind, "sdk_multipart");
    assert.equal(object.committed, true);
    assert.equal(object.sha256, fixtureSha256(bytes));
    assert.equal(object.byteSize, bytes.length);
    assert.equal(object.jobId, undefined);
    const head = await f.client.send(
      new sdk.HeadObjectCommand({ Bucket: fixtureR2Bucket, Key: f.key }),
    );
    assert.equal(head.ContentLength, bytes.length);
    assert.equal(head.Metadata.upload, f.uploadId);
    assert.equal(head.Metadata.workspace, f.workspaceId);
    assert.equal(head.Metadata.job, undefined);
    const read = await f.client.send(
      new sdk.GetObjectCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        IfMatch: head.ETag,
      }),
    );
    assert.deepEqual(
      Buffer.from(await read.Body.transformToByteArray()),
      bytes,
    );
    await assert.rejects(
      f.client.send(
        new sdk.GetObjectCommand({
          Bucket: fixtureR2Bucket,
          Key: f.key,
          IfMatch: '"wrong"',
        }),
      ),
      (error) => error.$metadata.httpStatusCode === 412,
    );
    const ranged = await f.client.send(
      new sdk.GetObjectCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        Range: "bytes=0-3",
      }),
    );
    assert.deepEqual(
      Buffer.from(await ranged.Body.transformToByteArray()),
      bytes.subarray(0, 4),
    );
    const nextId = randomUUID(),
      nextKey = `creative/private/${f.workspaceId}/uploads/${nextId}`;
    const second = await f.client.send(
      new sdk.CreateMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: nextKey,
        ContentType: "application/octet-stream",
        Metadata: {
          workspace: f.workspaceId,
          upload: nextId,
          context: "library",
        },
      }),
    );
    await f.client.send(
      new sdk.AbortMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: nextKey,
        UploadId: second.UploadId,
      }),
    );
    const pending = await f.client.send(
      new sdk.ListMultipartUploadsCommand({
        Bucket: fixtureR2Bucket,
        Prefix: nextKey,
      }),
    );
    assert.equal(pending.Uploads?.length ?? 0, 0);
    assert.equal(
      readFileSync(f.manifest + ".clients.jsonl", "utf8")
        .trim()
        .split("\n").length,
      1,
    );
    writeFileSync(
      path.join(evidence, "roundtrip-result.json"),
      JSON.stringify({
        controlledProviderOnly: true,
        actualSdkMultipart: true,
        actualSdkPresigner: true,
        noAppRows: true,
        bytes: bytes.length,
        completed: 1,
        aborted: 1,
      }) + "\n",
    );
  } finally {
    f.client.destroy();
    rmSync(f.directory, { recursive: true });
  }
});
test("dynamic CDP guard serves only actual completed owned manifest objects and keeps DNS/proxy deny", async () => {
  const f = fixture();
  try {
    const opened = await f.begin(),
      bytes = Buffer.from("physical controlled object bytes"),
      part = await f.client.send(
        new sdk.UploadPartCommand({
          Bucket: fixtureR2Bucket,
          Key: f.key,
          UploadId: opened.UploadId,
          PartNumber: 1,
          Body: bytes,
          ContentLength: bytes.length,
        }),
      );
    await f.client.send(
      new sdk.CompleteMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
        MultipartUpload: { Parts: [{ ETag: part.ETag, PartNumber: 1 }] },
      }),
    );
    const [object] = readFixtureObjects(fixtureR2Paths()),
      handlers = new Map(),
      sent = [];
    const client = {
      on(name, run) {
        handlers.set(name, run);
      },
      async send(name, value) {
        sent.push({ name, value });
      },
    };
    const result = await installFixtureR2Browser({
      context: {
        async newCDPSession() {
          return client;
        },
      },
      page: {},
      producer: {
        filepath: object.filepath,
        media: {
          browserInterceptHost: new URL(fixtureR2Origin).hostname,
          objectKey: f.key,
          byteSize: bytes.length,
          checksumSha256: object.sha256,
        },
      },
      origin: "http://127.0.0.1:3000",
      objectManifestPath: f.manifest,
    });
    const pause = handlers.get("Fetch.requestPaused");
    await pause({
      requestId: "known",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + f.key,
        method: "GET",
        headers: { Range: "bytes=0-3" },
      },
      redirectedRequestId: "owned-parent",
    });
    assert.equal(result.records.at(-1).disposition, "fulfilled_owned_bytes");
    assert.equal(result.records.at(-1).responseCode, 206);
    await pause({
      requestId: "matched",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + f.key,
        method: "HEAD",
        headers: { "If-Match": '"' + object.sha256 + '"' },
      },
    });
    assert.equal(result.records.at(-1).disposition, "fulfilled_owned_bytes");
    await pause({
      requestId: "mismatched",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + f.key,
        method: "GET",
        headers: { "If-Match": '"wrong"' },
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    const newId = randomUUID(),
      newKey = `creative/private/${f.workspaceId}/uploads/${newId}`,
      newBytes = Buffer.from(
        "new actual completed physical object after CDP install",
      );
    const newUpload = await f.client.send(
      new sdk.CreateMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: newKey,
        ContentType: "application/octet-stream",
        Metadata: {
          workspace: f.workspaceId,
          upload: newId,
          context: "library",
        },
      }),
    );
    await pause({
      requestId: "pending",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + newKey,
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    const newPart = await f.client.send(
      new sdk.UploadPartCommand({
        Bucket: fixtureR2Bucket,
        Key: newKey,
        UploadId: newUpload.UploadId,
        PartNumber: 1,
        Body: newBytes,
        ContentLength: newBytes.length,
      }),
    );
    await f.client.send(
      new sdk.CompleteMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: newKey,
        UploadId: newUpload.UploadId,
        MultipartUpload: { Parts: [{ ETag: newPart.ETag, PartNumber: 1 }] },
      }),
    );
    await pause({
      requestId: "dynamic",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + newKey,
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "fulfilled_owned_bytes");
    assert.equal(result.records.at(-1).bytes, newBytes.length);
    await pause({
      requestId: "wrong-version",
      request: {
        url:
          fixtureR2Origin +
          "/" +
          fixtureR2Bucket +
          "/" +
          newKey +
          "?versionId=invented",
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    await f.client.send(
      new sdk.DeleteObjectCommand({ Bucket: fixtureR2Bucket, Key: newKey }),
    );
    await pause({
      requestId: "deleted",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + newKey,
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    await pause({
      requestId: "unknown",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/unknown",
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    assert.equal(sent.at(-1).name, "Fetch.failRequest");
    const altered = Buffer.from(bytes);
    altered[0] ^= 1;
    writeFileSync(object.filepath, altered);
    await pause({
      requestId: "changed",
      request: {
        url: fixtureR2Origin + "/" + fixtureR2Bucket + "/" + f.key,
        method: "GET",
        headers: {},
      },
    });
    assert.equal(result.records.at(-1).disposition, "blocked");
    writeFileSync(object.filepath, bytes);
    assert.deepEqual(fixtureR2BrowserArgs, [
      "--no-proxy-server",
      "--host-resolver-rules=MAP *.r2.cloudflarestorage.com ~NOTFOUND",
    ]);
    assert.equal(
      readFixtureObject(fixtureR2Paths(), f.key).object.sha256,
      fixtureSha256(bytes),
    );
  } finally {
    f.client.destroy();
    rmSync(f.directory, { recursive: true });
  }
});
test("preload allows only exact real-SDK-issued pending part PUT and never falls back to network", async () => {
  const f = fixture(),
    originalFetch = globalThis.fetch,
    originalHttps = https.request;
  let escaped = 0;
  try {
    const opened = await f.begin(),
      bytes = Buffer.from("owned signed pending part"),
      signed = fixtureR2GetSignedUrl(
        presigner.getSignedUrl,
        sdk.UploadPartCommand,
      );
    const url = await signed(
      f.client,
      new sdk.UploadPartCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
        PartNumber: 1,
        ContentLength: bytes.length,
      }),
      { expiresIn: 60 },
    );
    globalThis.fetch = async () => {
      escaped++;
      throw Error("Network fallback reached.");
    };
    https.request = () => {
      escaped++;
      throw Error("HTTPS fallback reached.");
    };
    syncBuiltinESMExports();
    await import("./fixture-r2-network-guard.mjs?control=" + randomUUID());
    const allowed = await fetch(url, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: new Blob([bytes]),
    });
    assert.equal(allowed.status, 200);
    await assert.rejects(async () => fetch(url, { method: "GET" }));
    const wrong = new URL(url);
    wrong.hostname = "1".repeat(32) + ".r2.cloudflarestorage.com";
    await assert.rejects(async () =>
      fetch(wrong, { method: "PUT", body: new Blob([bytes]) }),
    );
    await assert.rejects(async () =>
      fetch(url, { method: "PUT", body: new Blob([bytes.subarray(1)]) }),
    );
    assert.throws(
      () => https.request(fixtureR2Origin + "/anything"),
      /forbidden/,
    );
    assert.equal(escaped, 0);
    await f.client.send(
      new sdk.AbortMultipartUploadCommand({
        Bucket: fixtureR2Bucket,
        Key: f.key,
        UploadId: opened.UploadId,
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
    https.request = originalHttps;
    syncBuiltinESMExports();
    f.client.destroy();
    rmSync(f.directory, { recursive: true });
  }
});
