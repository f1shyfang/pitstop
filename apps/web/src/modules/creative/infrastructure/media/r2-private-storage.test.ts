import { Readable } from "node:stream";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createS3PrivateMediaStorage,
  createS3PrivateMediaStorageFromEnv,
} from "./s3-private-storage";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const uploadId = "00000000-0000-4000-8000-000000000002";
const accountId = "a".repeat(32);
const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
const sessionSecret = "s".repeat(32);
const credentials = { accessKeyId: "r2-test", secretAccessKey: "r2-secret" };

function transport(
  options: {
    receipt?: Record<string, string>;
    loseDeleteResponse?: boolean;
    keepObject?: boolean;
    pendingAfterAbort?: boolean;
    deleteStatus?: number;
  } = {},
) {
  const requests: Array<{
    method: string;
    path: string;
    query?: Record<string, unknown>;
  }> = [];
  let objectExists = true;
  let deleted = false;
  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials,
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: {
      async handle(request: {
        method: string;
        path: string;
        query?: Record<string, unknown>;
      }) {
        requests.push(request);
        let statusCode = 200;
        let headers: Record<string, string> = {};
        let body = "";
        if (
          request.method === "GET" &&
          request.query &&
          "uploads" in request.query
        ) {
          body = `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>${options.pendingAfterAbort ? `<Upload><Key>creative/private/${workspaceId}/uploads/${uploadId}</Key><UploadId>pending</UploadId></Upload>` : ""}</ListMultipartUploadsResult>`;
        } else if (
          request.method === "DELETE" &&
          request.query &&
          "uploadId" in request.query
        ) {
          statusCode = 204;
          headers = { "cf-ray": "abort-receipt-must-not-be-borrowed" };
        } else if (request.method === "DELETE") {
          objectExists = Boolean(options.keepObject);
          if (options.loseDeleteResponse && !deleted) {
            deleted = true;
            throw new Error("connection lost after delete");
          }
          statusCode = options.deleteStatus ?? 204;
          headers = options.receipt ?? {
            "cf-ray": `ray-${request.path.split("/").at(-1)}`,
          };
        } else if (request.method === "HEAD") {
          statusCode = objectExists ? 200 : 404;
          headers = { "cf-ray": "head-receipt-must-not-be-borrowed" };
        } else {
          throw new Error(`Unexpected request ${request.method}`);
        }
        return {
          response: {
            statusCode,
            headers,
            body: Readable.from([Buffer.from(body)]),
          },
        };
      },
    },
  });
  const storage = createS3PrivateMediaStorage({
    provider: "r2",
    bucket: "private-bucket",
    region: "auto",
    endpoint,
    sessionSecret,
    client,
  });
  return { storage, requests };
}

function key(storage: ReturnType<typeof createS3PrivateMediaStorage>) {
  return storage.uploadKey({ workspaceId, uploadId });
}

afterEach(() => vi.restoreAllMocks());

describe("R2 multipart session resume", () => {
  it("signs fresh part URLs for the same persisted MPU without storage requests", async () => {
    const { storage, requests } = transport();
    const expiresAt = new Date(Date.now() + 60_000);
    const uploadId = "00000000-0000-4000-8000-000000000204";
    const objectKey = storage.uploadKey({ workspaceId, uploadId });
    const resume = storage.resume;
    const resumed = await resume({
      workspaceId,
      uploadId,
      objectKey,
      multipartUploadId: "known-r2-multipart",
      context: "library",
      declaredBytes: 9,
      expiresAt,
      partSize: 8_388_608,
      expectedParts: 1,
    });

    expect(requests).toHaveLength(0);
    expect(resumed.objectKey).toBe(objectKey);
    expect(resumed.multipartUploadId).toBe("known-r2-multipart");
    expect(resumed.parts).toHaveLength(1);
    const [part] = resumed.parts;
    if (!part) throw new Error("Expected a resumed upload part.");
    expect(part.headers).toEqual({
      "Content-Type": "application/octet-stream",
    });
    const partUrl = new URL(part.url);
    expect(partUrl.origin).toBe(endpoint);
    expect(partUrl.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;host",
    );
    expect(partUrl.searchParams.get("partNumber")).toBe("1");
    expect(partUrl.searchParams.get("uploadId")).toBe("known-r2-multipart");
    expect(resumed.uploadTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("R2 real SDK delete receipts", () => {
  it("captures cf-ray through the real SDK deserializer and obtains a fresh receipt on absent-key retry", async () => {
    const { storage, requests } = transport();
    const input = { workspaceId, objectKey: key(storage) };
    await expect(storage.remove(input)).resolves.toEqual({
      providerRequestId: `ray-${uploadId}`,
    });
    await expect(storage.remove(input)).resolves.toEqual({
      providerRequestId: `ray-${uploadId}`,
    });
    expect(requests.filter((r) => r.method === "DELETE")).toHaveLength(2);
    expect(
      requests.every(
        (r) => !(r.query && ("versions" in r.query || "versionId" in r.query)),
      ),
    ).toBe(true);
  });

  it("keeps concurrent command receipts bound to their actual delete", async () => {
    const { storage } = transport();
    const firstKey = key(storage);
    const results = await Promise.all(
      [firstKey, `${firstKey}-second`].map((objectKey) =>
        storage.remove({ workspaceId, objectKey }),
      ),
    );
    expect(results.map((r) => r.providerRequestId)).toEqual([
      `ray-${uploadId}`,
      `ray-${uploadId}-second`,
    ]);
  });

  it("prefers the actual AWS request-id header when R2 supplies one", async () => {
    const { storage } = transport({
      receipt: {
        "x-amz-request-id": "provider-request",
        "cf-ray": "provider-ray",
      },
    });
    await expect(
      storage.remove({ workspaceId, objectKey: key(storage) }),
    ).resolves.toEqual({ providerRequestId: "provider-request" });
  });

  it("rejects absent receipt instead of borrowing HEAD or abort evidence", async () => {
    const { storage } = transport({ receipt: {} });
    await expect(
      storage.remove({
        workspaceId,
        objectKey: key(storage),
        multipartUploadId: "known-upload",
      }),
    ).rejects.toThrow("provider request receipt");
  });

  it("retries safely after a successful delete whose response was lost", async () => {
    const { storage, requests } = transport({ loseDeleteResponse: true });
    const input = { workspaceId, objectKey: key(storage) };
    await expect(storage.remove(input)).rejects.toThrow("connection lost");
    await expect(storage.remove(input)).resolves.toHaveProperty(
      "providerRequestId",
    );
    expect(requests.filter((r) => r.method === "DELETE")).toHaveLength(2);
  });

  it("does not confirm deletion while an object remains", async () => {
    const { storage } = transport({ keepObject: true });
    await expect(
      storage.remove({ workspaceId, objectKey: key(storage) }),
    ).rejects.toThrow("cleanup could not be confirmed");
  });

  it.each([403, 500])(
    "does not accept correlation headers from a failed DELETE (%i)",
    async (deleteStatus) => {
      const { storage, requests } = transport({
        deleteStatus,
        receipt: { "cf-ray": "failed-request" },
      });
      await expect(
        storage.remove({ workspaceId, objectKey: key(storage) }),
      ).rejects.toThrow();
      expect(requests.some((request) => request.method === "HEAD")).toBe(false);
    },
  );

  it("does not delete objects while exact-key multipart sessions remain", async () => {
    const { storage, requests } = transport({ pendingAfterAbort: true });
    await expect(
      storage.remove({ workspaceId, objectKey: key(storage) }),
    ).rejects.toThrow("Multipart upload cleanup");
    expect(
      requests.some((r) => r.method === "DELETE" && !r.query?.uploadId),
    ).toBe(false);
  });
});

describe("R2 environment selection", () => {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
    CREATIVE_MEDIA_R2_ACCOUNT_ID: accountId,
    CREATIVE_MEDIA_R2_BUCKET: "r2-bucket",
    CREATIVE_MEDIA_R2_ACCESS_KEY_ID: credentials.accessKeyId,
    CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: credentials.secretAccessKey,
    CREATIVE_MEDIA_SESSION_SECRET: sessionSecret,
  };

  it("signs for the R2 account and auto region without AWS configuration", async () => {
    vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
      UploadId: "multipart-1",
    } as never);
    const storage = createS3PrivateMediaStorageFromEnv(env);
    if (!storage) throw new Error("R2 storage was not configured.");
    const upload = await storage.begin({
      workspaceId,
      uploadId,
      context: "persona_base",
      declaredBytes: 9,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const part = upload.parts[0];
    if (!part) throw new Error("Multipart URL was not created.");
    const url = new URL(part.url);
    expect(url.origin).toBe(endpoint);
    expect(url.pathname).toContain("/r2-bucket/");
    expect(url.searchParams.get("X-Amz-Credential")).toContain(
      "/auto/s3/aws4_request",
    );
    expect(url.searchParams.get("X-Amz-Credential")).toContain("r2-test/");
    expect(url.searchParams.has("x-amz-checksum-crc32")).toBe(false);
  });

  it("never falls back to AWS when R2 configuration is incomplete", () => {
    expect(
      createS3PrivateMediaStorageFromEnv({
        ...env,
        CREATIVE_MEDIA_R2_ACCESS_KEY_ID: undefined,
        CREATIVE_MEDIA_S3_BUCKET: "aws-bucket",
        AWS_REGION: "us-east-1",
        AWS_ACCESS_KEY_ID: "aws",
        AWS_SECRET_ACCESS_KEY: "aws",
      }),
    ).toBeNull();
  });

  it("preserves the default S3 configuration and rejects unknown providers", () => {
    expect(
      createS3PrivateMediaStorageFromEnv({
        NODE_ENV: "test",
        CREATIVE_MEDIA_S3_BUCKET: "aws-bucket",
        AWS_REGION: "us-east-1",
        CREATIVE_MEDIA_SESSION_SECRET: sessionSecret,
      }),
    ).not.toBeNull();
    expect(() =>
      createS3PrivateMediaStorageFromEnv({
        ...env,
        CREATIVE_MEDIA_STORAGE_PROVIDER: "unknown",
      }),
    ).toThrow("Unknown");
    expect(() =>
      createS3PrivateMediaStorageFromEnv({
        ...env,
        CREATIVE_MEDIA_R2_ACCOUNT_ID: "bad/account",
      }),
    ).toThrow("Invalid R2 account");
  });
});

describe("R2 response generation normalization", () => {
  function versionedResponse(versionId: string, provider: "s3" | "r2" = "r2") {
    const bytes = Buffer.from("private media");
    const requests: Array<{ method: string; query?: Record<string, unknown> }> =
      [];
    const client = new S3Client({
      region: "auto",
      endpoint,
      credentials,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: {
        async handle(request: {
          method: string;
          query?: Record<string, unknown>;
        }) {
          requests.push(request);
          return {
            response: {
              statusCode: 200,
              headers: {
                "x-amz-version-id": versionId,
                "x-amz-meta-workspace": workspaceId,
                "content-length": String(bytes.length),
              },
              body: Readable.from(request.method === "GET" ? [bytes] : []),
            },
          };
        },
      },
    });
    return {
      bytes,
      requests,
      storage: createS3PrivateMediaStorage({
        provider,
        bucket: "private-bucket",
        region: "auto",
        endpoint,
        sessionSecret,
        client,
      }),
    };
  }

  it.each(["null", "arbitrary-r2-generation"])(
    "omits response generation %s from R2 claims, signed reads and verified read requests",
    async (versionId) => {
      const { storage, bytes, requests } = versionedResponse(versionId);
      const stored = await storage.putImmutable({
        workspaceId,
        bytes,
        contentType: "image/png",
      });
      const claim = JSON.parse(
        Buffer.from(stored.objectVersion, "base64url").toString("utf8"),
      );
      expect(claim).not.toHaveProperty("versionId");
      const url = new URL(
        await storage.issueRead({ workspaceId, ...stored, ttlSeconds: 60 }),
      );
      expect(url.searchParams.has("versionId")).toBe(false);
      await expect(
        storage.readImmutable({ workspaceId, ...stored, maxBytes: 100 }),
      ).resolves.toEqual(new Uint8Array(bytes));
      expect(requests.map((request) => request.method)).toEqual([
        "PUT",
        "HEAD",
        "GET",
      ]);
      expect(
        requests.every(
          (request) => !request.query || !("versionId" in request.query),
        ),
      ).toBe(true);
    },
  );

  it("preserves the existing S3 null-version behavior", async () => {
    const { storage, bytes } = versionedResponse("null", "s3");
    const stored = await storage.putImmutable({
      workspaceId,
      bytes,
      contentType: "image/png",
    });
    const claim = JSON.parse(
      Buffer.from(stored.objectVersion, "base64url").toString("utf8"),
    );
    expect(claim.versionId).toBe("null");
    const url = new URL(
      await storage.issueRead({ workspaceId, ...stored, ttlSeconds: 60 }),
    );
    expect(url.searchParams.get("versionId")).toBe("null");
  });
});
