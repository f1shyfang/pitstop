import { createHash, createHmac } from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectVersionsCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { MediaValidationError } from "../../application/media-service";
import { createS3PrivateMediaStorage } from "./s3-private-storage";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const uploadId = "00000000-0000-4000-8000-000000000002";
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const etag = "0123456789abcdef0123456789abcdef";
const stream = (value: Uint8Array) => ({
  async *[Symbol.asyncIterator]() {
    yield value;
  },
});

function setup(provider: "s3" | "r2" = "s3") {
  let objectExists = false;
  let uploadExists = true;
  let completeUnknown = false;
  let putExists = false;
  let objectMetadata: Record<string, string> = {
    workspace: workspaceId,
    upload: uploadId,
    sha256: "checksum",
  };
  let objectLength = bytes.length;
  let objectContentType = "application/octet-stream";
  let versionEntries: Array<{
    Key: string;
    VersionId: string;
    DeleteMarker?: boolean;
  }> = [];
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "https://storage.example.test",
    credentials: { accessKeyId: "test", secretAccessKey: "secret" },
    forcePathStyle: true,
  });
  const send = vi.fn(
    async (command: unknown): Promise<Record<string, unknown>> => {
      if (command instanceof CreateMultipartUploadCommand)
        return { UploadId: "multipart-1" };
      if (command instanceof ListPartsCommand) {
        if (!uploadExists)
          throw Object.assign(new Error("NoSuchUpload"), {
            name: "NoSuchUpload",
            $metadata: { httpStatusCode: 404 },
          });
        return {
          Parts: [{ PartNumber: 1, ETag: `"${etag}"`, Size: bytes.length }],
          IsTruncated: false,
        };
      }
      if (command instanceof CompleteMultipartUploadCommand) {
        const key = (command.input as { Key: string }).Key;
        if (completeUnknown) {
          objectExists = true;
          uploadExists = false;
          versionEntries.push({ Key: key, VersionId: "v1" });
          throw new Error("connection lost after completion");
        }
        objectExists = true;
        uploadExists = false;
        versionEntries.push({ Key: key, VersionId: "v1" });
        return provider === "s3" ? { VersionId: "v1" } : {};
      }
      if (command instanceof HeadObjectCommand) {
        if (!objectExists)
          throw Object.assign(new Error("NotFound"), {
            name: "NotFound",
            $metadata: { httpStatusCode: 404 },
          });
        return {
          ContentLength: objectLength,
          ContentType: objectContentType,
          ETag: '"r2-object-etag"',
          Metadata: objectMetadata,
          ...(provider === "s3" ? { VersionId: "v1" } : {}),
        };
      }
      if (command instanceof GetObjectCommand) {
        const input = command.input as { Range?: string };
        if (!input.Range)
          return {
            Body: stream(bytes),
            ContentLength: objectLength,
            ContentType: objectContentType,
            ETag: '"r2-object-etag"',
            Metadata: objectMetadata,
          };
        const match = /^bytes=(\d+)-(\d+)$/.exec(input.Range)!;
        const start = Number(match[1]);
        const end = Number(match[2]);
        return {
          Body: stream(bytes.slice(start, end + 1)),
          ContentRange: `bytes ${start}-${end}/${objectLength}`,
          ContentLength: end - start + 1,
          ...(provider === "s3" ? { VersionId: "v1" } : {}),
        };
      }
      if (command instanceof PutObjectCommand) {
        if (putExists)
          throw Object.assign(new Error("PreconditionFailed"), {
            name: "PreconditionFailed",
            $metadata: { httpStatusCode: 412 },
          });
        putExists = true;
        objectExists = true;
        versionEntries.push({
          Key: (command.input as { Key: string }).Key,
          VersionId: "v1",
        });
        objectMetadata = (command.input as { Metadata: Record<string, string> })
          .Metadata;
        objectContentType = (command.input as { ContentType: string })
          .ContentType;
        objectLength = Number(
          (command.input as { ContentLength: number }).ContentLength,
        );
        return provider === "s3" ? { VersionId: "v1" } : {};
      }
      if (command instanceof ListMultipartUploadsCommand)
        return {
          Uploads: uploadExists
            ? [
                {
                  Key: (command.input as { Prefix: string }).Prefix,
                  UploadId: "multipart-1",
                },
              ]
            : [],
          IsTruncated: false,
        };
      if (command instanceof AbortMultipartUploadCommand) {
        uploadExists = false;
        return {};
      }
      if (command instanceof ListObjectVersionsCommand) {
        const key = (command.input as { Prefix: string }).Prefix;
        const entries = versionEntries.filter((entry) => entry.Key === key);
        return {
          Versions: entries.filter((entry) => !entry.DeleteMarker),
          DeleteMarkers: entries.filter((entry) => entry.DeleteMarker),
          IsTruncated: false,
        };
      }
      if (command instanceof DeleteObjectsCommand) {
        const objects = (
          command.input as {
            Delete: { Objects: Array<{ Key: string; VersionId?: string }> };
          }
        ).Delete.Objects;
        versionEntries = versionEntries.filter(
          (entry) =>
            !objects.some(
              (item) =>
                item.Key === entry.Key && item.VersionId === entry.VersionId,
            ),
        );
        objectExists = versionEntries.some((entry) => !entry.DeleteMarker);
        return { $metadata: { requestId: "s3-delete-request-1" } };
      }
      if (command instanceof DeleteObjectCommand) {
        objectExists = false;
        return { $metadata: { requestId: "r2-delete-request-1" } };
      }
      throw new Error(
        `Unexpected S3 command: ${(command as { constructor?: { name?: string } }).constructor?.name}`,
      );
    },
  );
  Object.assign(client, { send });
  const storage = createS3PrivateMediaStorage({
    provider,
    ...(provider === "r2" ? { endpoint: "https://storage.example.test" } : {}),
    bucket: "private-bucket",
    region: "us-east-1",
    sessionSecret: "s".repeat(32),
    client,
  });
  return {
    storage,
    send,
    setCompleteUnknown(value: boolean) {
      completeUnknown = value;
    },
  };
}

async function session(
  storage: ReturnType<typeof createS3PrivateMediaStorage>,
) {
  return storage.begin({
    workspaceId,
    uploadId,
    context: "persona_base",
    declaredBytes: bytes.length,
    expiresAt: new Date(Date.now() + 60_000),
  });
}

describe.each(["s3", "r2"] as const)(
  "%s private multipart storage",
  (provider) => {
    it("creates server-owned multipart sessions and signs only the expected part lengths", async () => {
      const { storage, send } = setup(provider);
      const result = await session(storage);
      expect(send.mock.calls[0]?.[0]).toBeInstanceOf(
        CreateMultipartUploadCommand,
      );
      expect(result.expectedParts).toBe(1);
      expect(result.parts).toHaveLength(1);
      expect(result.storageOrigin).toBe("https://storage.example.test");
      expect(
        new URL(result.parts[0]!.url).searchParams.get("X-Amz-SignedHeaders"),
      ).toBe("content-length;host");
      expect(result.parts[0]?.headers).toEqual({
        "Content-Type": "application/octet-stream",
      });
      expect(result.uploadTokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("binds each multipart URL to its exact configured part length", async () => {
      const { storage } = setup(provider);
      const result = await storage.begin({
        workspaceId,
        uploadId,
        context: "library",
        declaredBytes: 8_388_609,
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(result.parts.map((part) => part.headers)).toEqual([
        { "Content-Type": "application/octet-stream" },
        { "Content-Type": "application/octet-stream" },
      ]);
      expect(
        result.parts.map((part) =>
          new URL(part.url).searchParams.get("X-Amz-SignedHeaders"),
        ),
      ).toEqual(["content-length;host", "content-length;host"]);
    });

    it("does not issue a session token beyond the browser contract", async () => {
      const client = new S3Client({
        region: "us-east-1",
        endpoint: "https://storage.example.test",
        credentials: { accessKeyId: "test", secretAccessKey: "secret" },
        forcePathStyle: true,
      });
      Object.assign(client, {
        send: vi.fn(async (command: unknown) => {
          if (command instanceof CreateMultipartUploadCommand)
            return { UploadId: "x".repeat(4_000) };
          if (command instanceof AbortMultipartUploadCommand) return {};
          throw new Error("Unexpected S3 request.");
        }),
      });
      const storage = createS3PrivateMediaStorage({
        provider,
        ...(provider === "r2"
          ? { endpoint: "https://storage.example.test" }
          : {}),
        bucket: "private-bucket",
        region: "us-east-1",
        sessionSecret: "s".repeat(32),
        client,
      });

      await expect(session(storage)).rejects.toThrow(
        "Multipart upload token exceeds the session limit.",
      );
    });

    it("reissues fresh URLs for the persisted MPU without creating another session", async () => {
      const { storage, send } = setup(provider);
      const expiresAt = new Date(Date.now() + 120_000);
      const declaredBytes = 8_388_609;
      const original = await storage.begin({
        workspaceId,
        uploadId,
        context: "library",
        declaredBytes,
        expiresAt,
      });
      const createdBeforeResume = send.mock.calls.filter(
        ([command]) => command instanceof CreateMultipartUploadCommand,
      ).length;
      const resume = storage.resume;
      const resumed = await resume({
        workspaceId,
        uploadId,
        objectKey: original.objectKey,
        multipartUploadId: original.multipartUploadId,
        context: "library",
        declaredBytes,
        expiresAt,
        partSize: original.partSize,
        expectedParts: original.expectedParts,
      });
      const originalClaim = JSON.parse(
        Buffer.from(original.uploadToken.split(".")[0]!, "base64url").toString(
          "utf8",
        ),
      ) as {
        workspaceId: string;
        uploadId: string;
        objectKey: string;
        multipartUploadId: string;
        context: string;
        declaredBytes: number;
        partSize: number;
        expectedParts: number;
        expiresAt: number;
        nonce: string;
      };
      const resumedClaim = JSON.parse(
        Buffer.from(resumed.uploadToken.split(".")[0]!, "base64url").toString(
          "utf8",
        ),
      ) as typeof originalClaim;

      expect(resumed.objectKey).toBe(original.objectKey);
      expect(resumed.multipartUploadId).toBe(original.multipartUploadId);
      expect(resumed.partSize).toBe(original.partSize);
      expect(resumed.expectedParts).toBe(2);
      expect(resumed.parts.map((part) => part.headers)).toEqual([
        { "Content-Type": "application/octet-stream" },
        { "Content-Type": "application/octet-stream" },
      ]);
      expect(
        resumed.parts.map((part) =>
          new URL(part.url).searchParams.get("uploadId"),
        ),
      ).toEqual([original.multipartUploadId, original.multipartUploadId]);
      expect(resumed.uploadToken).not.toBe(original.uploadToken);
      expect(resumedClaim.nonce).not.toBe(originalClaim.nonce);
      expect(resumedClaim).toMatchObject({
        workspaceId,
        uploadId,
        objectKey: original.objectKey,
        multipartUploadId: original.multipartUploadId,
        context: "library",
        declaredBytes,
        partSize: original.partSize,
        expectedParts: original.expectedParts,
        expiresAt: expiresAt.getTime(),
      });
      expect(resumed.uploadTokenHash).toBe(
        createHash("sha256").update(resumed.uploadToken).digest("hex"),
      );
      expect(
        send.mock.calls.filter(
          ([command]) => command instanceof CreateMultipartUploadCommand,
        ),
      ).toHaveLength(createdBeforeResume);
      expect(send).toHaveBeenCalledTimes(createdBeforeResume);
    });

    it("fails closed for missing or mismatched persisted MPU descriptors", async () => {
      const { storage, send } = setup(provider);
      const expiresAt = new Date(Date.now() + 60_000);
      const base = {
        workspaceId,
        uploadId,
        objectKey: storage.uploadKey({ workspaceId, uploadId }),
        multipartUploadId: "persisted-mpu",
        context: "library" as const,
        declaredBytes: bytes.length,
        expiresAt,
        partSize: 8_388_608,
        expectedParts: 1,
      };
      for (const invalid of [
        { multipartUploadId: "" },
        { objectKey: `${base.objectKey}-foreign` },
        { partSize: 1 },
        { expectedParts: 2 },
        { expiresAt: new Date(0) },
      ]) {
        await expect(
          storage.resume({ ...base, ...invalid }),
        ).rejects.toBeInstanceOf(MediaValidationError);
      }
      expect(send).not.toHaveBeenCalled();
    });

    it("binds each multipart URL to its exact configured part length", async () => {
      const { storage } = setup(provider);
      const result = await storage.begin({
        workspaceId,
        uploadId,
        context: "library",
        declaredBytes: 8_388_609,
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(result.parts.map((part) => part.headers)).toEqual([
        { "Content-Type": "application/octet-stream" },
        { "Content-Type": "application/octet-stream" },
      ]);
      expect(
        result.parts.map((part) =>
          new URL(part.url).searchParams.get("X-Amz-SignedHeaders"),
        ),
      ).toEqual(["content-length;host", "content-length;host"]);
    });

    it("validates ListParts ETags and exact aggregate bytes before server completion", async () => {
      const { storage, send } = setup(provider);
      const result = await session(storage);
      await expect(
        storage.sealAndReadForVerification({
          workspaceId,
          uploadId,
          objectKey: result.objectKey,
          multipartUploadId: result.multipartUploadId,
          uploadToken: result.uploadToken,
          parts: [{ partNumber: 1, etag: "wrongetag" }],
          maxBytes: 10_485_760,
        }),
      ).rejects.toBeInstanceOf(MediaValidationError);
      expect(
        send.mock.calls.some(
          ([command]) => command instanceof CompleteMultipartUploadCommand,
        ),
      ).toBe(false);
    });

    it("recovers a lost Complete response by verifying the deterministic object HEAD", async () => {
      const { storage, send, setCompleteUnknown } = setup(provider);
      const result = await session(storage);
      setCompleteUnknown(true);
      const completed = await storage.sealAndReadForVerification({
        workspaceId,
        uploadId,
        objectKey: result.objectKey,
        multipartUploadId: result.multipartUploadId,
        uploadToken: result.uploadToken,
        parts: [{ partNumber: 1, etag }],
        maxBytes: 10_485_760,
      });
      expect(completed.bytes).toEqual(bytes);
      expect(
        send.mock.calls.some(
          ([command]) => command instanceof HeadObjectCommand,
        ),
      ).toBe(true);
    });

    it("completes a verified manifest once and serves an existing object on retry", async () => {
      const { storage, send } = setup(provider);
      const result = await session(storage);
      const input = {
        workspaceId,
        uploadId,
        objectKey: result.objectKey,
        multipartUploadId: result.multipartUploadId,
        uploadToken: result.uploadToken,
        parts: [{ partNumber: 1, etag }],
        maxBytes: 10_485_760,
      };
      const first = await storage.sealAndReadForVerification(input);
      const second = await storage.sealAndReadForVerification(input);
      expect(first.bytes).toEqual(bytes);
      expect(second.bytes).toEqual(bytes);
      expect(
        send.mock.calls.filter(
          ([command]) => command instanceof CompleteMultipartUploadCommand,
        ),
      ).toHaveLength(1);
    });

    it("uses stable immutable object keys for retry after a write timeout", async () => {
      const { storage, send } = setup(provider);
      const first = await storage.putImmutable({
        workspaceId,
        bytes,
        contentType: "image/png",
        idempotencyKey: "creative:job-1:output:0",
      });
      const second = await storage.putImmutable({
        workspaceId,
        bytes,
        contentType: "image/png",
        idempotencyKey: "creative:job-1:output:0",
      });
      expect(second).toEqual(first);
      expect(first.objectKey).toBe(
        storage.immutableKey({
          workspaceId,
          idempotencyKey: "creative:job-1:output:0",
        }),
      );
      expect(
        send.mock.calls.filter(
          ([command]) => command instanceof PutObjectCommand,
        ),
      ).toHaveLength(2);
    });

    it("reads a bounded byte range from the exact private object version", async () => {
      const { storage, send } = setup(provider);
      const stored = await storage.putImmutable({
        workspaceId,
        bytes,
        contentType: "image/png",
        idempotencyKey: "creative:job-range:output:0",
      });
      const checksum = await import("node:crypto").then(({ createHash }) =>
        createHash("sha256").update(bytes).digest("hex"),
      );
      const result = await storage.readRangeImmutable({
        workspaceId,
        objectKey: stored.objectKey,
        objectVersion: stored.objectVersion,
        start: 2,
        endExclusive: 7,
        maxBytes: 8_388_608,
        expectedChecksumSha256: checksum,
      });
      expect(result).toMatchObject({
        start: 2,
        endInclusive: 6,
        totalBytes: bytes.length,
        objectVersion: stored.objectVersion,
        checksumSha256: checksum,
      });
      expect(result.bytes).toEqual(bytes.slice(2, 7));
      const rangedGet = send.mock.calls
        .map(([command]) => command)
        .find(
          (command) => command instanceof GetObjectCommand,
        ) as GetObjectCommand;
      expect(rangedGet.input.Range).toBe("bytes=2-6");
      expect(rangedGet.input.VersionId).toBe(
        provider === "s3" ? "v1" : undefined,
      );
      await expect(
        storage.readRangeImmutable({
          workspaceId,
          objectKey: stored.objectKey,
          objectVersion: stored.objectVersion,
          start: 0,
          endExclusive: 8_388_610,
          maxBytes: 8_388_608,
          expectedChecksumSha256: checksum,
        }),
      ).rejects.toThrow("Invalid private media range");
    });

    it("aborts multipart uploads and confirms cleanup before returning", async () => {
      const { storage, send } = setup(provider);
      const result = await session(storage);
      await storage.remove({ workspaceId, objectKey: result.objectKey });
      expect(
        send.mock.calls.some(
          ([command]) => command instanceof AbortMultipartUploadCommand,
        ),
      ).toBe(true);
      expect(
        send.mock.calls.some(
          ([command]) => command instanceof ListMultipartUploadsCommand,
        ),
      ).toBe(true);
    });

    it.runIf(provider === "s3")(
      "deletes explicit object versions without creating a fresh versioned-bucket delete marker",
      async () => {
        const { storage, send } = setup(provider);
        const upload = await session(storage);
        const result = await storage.sealAndReadForVerification({
          workspaceId,
          uploadId,
          objectKey: upload.objectKey,
          multipartUploadId: upload.multipartUploadId,
          uploadToken: upload.uploadToken,
          parts: [{ partNumber: 1, etag }],
          maxBytes: 10_485_760,
        });
        const removed = await storage.remove({
          workspaceId,
          objectKey: upload.objectKey,
          objectVersion: result.objectVersion,
        });
        expect(removed.providerRequestId).toBe("s3-delete-request-1");
        expect(
          send.mock.calls.some(
            ([command]) => command instanceof DeleteObjectsCommand,
          ),
        ).toBe(true);
        expect(
          send.mock.calls.some(
            ([command]) => command instanceof DeleteObjectCommand,
          ),
        ).toBe(false);
        const versionChecks = send.mock.calls.filter(
          ([command]) => command instanceof ListObjectVersionsCommand,
        );
        expect(versionChecks.length).toBeGreaterThanOrEqual(2);
      },
    );
  },
);

describe("R2 private multipart storage", () => {
  it("authenticates generated output claims and verifies the stored bytes and metadata", async () => {
    const { storage, send } = setup("r2");
    const checksumSha256 = createHash("sha256").update(bytes).digest("hex");
    const jobId = "job_01";
    const writeAttemptKey = "attempt_01";
    const identity = createHmac("sha256", "s".repeat(32))
      .update(JSON.stringify([workspaceId, jobId, writeAttemptKey]))
      .digest("hex");
    const objectKey = `creative/private/${workspaceId}/generated-output/${identity}`;
    const claim = {
      purpose: "generated-output",
      workspaceId,
      jobId,
      writeAttemptKey,
      key: objectKey,
      mime: "image/png",
      byteSize: bytes.byteLength,
      checksumSha256,
      requestId: "put-request-1",
    };
    const payload = Buffer.from(JSON.stringify(claim)).toString("base64url");
    const signature = createHmac("sha256", "s".repeat(32))
      .update(payload)
      .digest("base64url");
    const objectVersion = `${payload}.${signature}`;
    await send(
      new PutObjectCommand({
        Bucket: "private-bucket",
        Key: objectKey,
        Body: bytes,
        ContentLength: bytes.byteLength,
        ContentType: "image/png",
        Metadata: {
          workspace: workspaceId,
          job: jobId,
          attempt: writeAttemptKey,
          sha256: checksumSha256,
        },
      }),
    );

    await expect(
      storage.readImmutable({
        workspaceId,
        objectKey,
        objectVersion,
        maxBytes: 100,
      }),
    ).resolves.toEqual(bytes);
    await expect(
      storage.remove({ workspaceId, objectKey, objectVersion }),
    ).rejects.toThrow("fenced generation storage adapter");
    const get = send.mock.calls.find(
      ([command]) => command instanceof GetObjectCommand,
    )?.[0] as GetObjectCommand;
    expect(get.input.IfMatch).toBe('"r2-object-etag"');
    await expect(
      storage.readImmutable({
        workspaceId,
        objectKey,
        objectVersion: `${payload}.${"x".repeat(signature.length)}`,
        maxBytes: 100,
      }),
    ).rejects.toThrow("authenticated generated output identity");
  });

  it("verifies multipart bytes, recovers completion, and deletes unversioned objects", async () => {
    const { storage, send, setCompleteUnknown } = setup("r2");
    const upload = await session(storage);
    setCompleteUnknown(true);
    const sealed = await storage.sealAndReadForVerification({
      workspaceId,
      uploadId,
      objectKey: upload.objectKey,
      multipartUploadId: upload.multipartUploadId,
      uploadToken: upload.uploadToken,
      parts: [{ partNumber: 1, etag }],
      maxBytes: 100,
    });
    expect(sealed.bytes).toEqual(bytes);
    await expect(
      storage.readImmutable({
        workspaceId,
        objectKey: upload.objectKey,
        objectVersion: sealed.objectVersion,
        maxBytes: 100,
      }),
    ).resolves.toEqual(bytes);
    await storage.remove({
      workspaceId,
      objectKey: upload.objectKey,
      objectVersion: sealed.objectVersion,
    });
    await expect(
      storage.remove({
        workspaceId,
        objectKey: upload.objectKey,
        objectVersion: sealed.objectVersion,
      }),
    ).resolves.toEqual({ providerRequestId: "r2-delete-request-1" });
    expect(
      send.mock.calls.filter(([c]) => c instanceof DeleteObjectCommand),
    ).toHaveLength(2);
    expect(
      send.mock.calls.some(
        ([c]) =>
          c instanceof ListObjectVersionsCommand ||
          c instanceof DeleteObjectsCommand,
      ),
    ).toBe(false);
    expect(
      send.mock.calls.every(
        ([c]) => !("VersionId" in (c as { input: object }).input),
      ),
    ).toBe(true);
  });

  it("preserves conditional immutable writes and rejects different bytes on replay", async () => {
    const { storage, send } = setup("r2");
    const input = {
      workspaceId,
      bytes,
      contentType: "image/png",
      idempotencyKey: "same-effect",
    };
    const first = await storage.putImmutable(input);
    await expect(storage.putImmutable(input)).resolves.toEqual(first);
    await expect(
      storage.putImmutable({ ...input, bytes: new Uint8Array([1, 2]) }),
    ).rejects.toThrow("different bytes");
    expect(
      send.mock.calls
        .filter(([c]) => c instanceof PutObjectCommand)
        .every(([c]) => (c as PutObjectCommand).input.IfNoneMatch === "*"),
    ).toBe(true);
    const range = await storage.readRange({
      workspaceId,
      objectKey: first.objectKey,
      objectVersion: first.objectVersion,
      start: 0,
      endInclusive: 2,
      maxBytes: 3,
      expectedChecksumSha256: (await import("node:crypto"))
        .createHash("sha256")
        .update(bytes)
        .digest("hex"),
    });
    expect(range.bytes).toEqual(bytes.slice(0, 3));
    expect(
      send.mock.calls.every(
        ([c]) => !("VersionId" in (c as { input: object }).input),
      ),
    ).toBe(true);
  });

  it("rejects mismatched or versioned references before any storage I/O", async () => {
    const { storage, send } = setup("r2");
    const objectKey = storage.uploadKey({ workspaceId, uploadId });
    for (const claim of [
      { purpose: "object", workspaceId, key: `${objectKey}-other` },
      {
        purpose: "object",
        workspaceId,
        key: objectKey,
        versionId: "aws-version",
      },
    ]) {
      const objectVersion = Buffer.from(JSON.stringify(claim)).toString(
        "base64url",
      );
      await expect(
        storage.remove({
          workspaceId,
          objectKey,
          objectVersion,
          multipartUploadId: "multipart-1",
        }),
      ).rejects.toThrow();
      await expect(
        storage.issueRead({
          workspaceId,
          objectKey,
          objectVersion,
          ttlSeconds: 60,
        }),
      ).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("omits provider response generation metadata from R2 references", async () => {
    const { storage, send } = setup("r2");
    send.mockResolvedValueOnce({ VersionId: "unexpected" });
    const stored = await storage.putImmutable({
      workspaceId,
      bytes,
      contentType: "image/png",
    });
    expect(
      JSON.parse(
        Buffer.from(stored.objectVersion, "base64url").toString("utf8"),
      ),
    ).not.toHaveProperty("versionId");
  });

  it("completes R2 uploads when provider responses include generation metadata", async () => {
    const { storage, send } = setup("r2");
    const upload = await session(storage);
    const original = send.getMockImplementation();
    if (!original) throw new Error("Storage mock implementation is missing.");
    send.mockImplementation(async (command) => {
      const result = await original(command);
      return command instanceof CompleteMultipartUploadCommand ||
        command instanceof HeadObjectCommand ||
        command instanceof GetObjectCommand
        ? { ...result, VersionId: "r2-generation" }
        : result;
    });
    const sealed = await storage.sealAndReadForVerification({
      workspaceId,
      uploadId,
      objectKey: upload.objectKey,
      multipartUploadId: upload.multipartUploadId,
      uploadToken: upload.uploadToken,
      parts: [{ partNumber: 1, etag }],
      maxBytes: 100,
    });
    expect(sealed.bytes).toEqual(bytes);
    expect(
      JSON.parse(
        Buffer.from(sealed.objectVersion, "base64url").toString("utf8"),
      ),
    ).not.toHaveProperty("versionId");
    expect(
      send.mock.calls.every(
        ([command]) => !("VersionId" in (command as { input: object }).input),
      ),
    ).toBe(true);
  });
});
