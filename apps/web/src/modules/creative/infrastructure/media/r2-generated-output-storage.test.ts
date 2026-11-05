import { Readable } from "node:stream";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import {
  GeneratedOutputStorageUnknownError,
  GeneratedOutputStorageValidationError,
} from "../../application/generated-output-storage";
import {
  createR2GeneratedOutputStorage,
  createR2GeneratedOutputStorageFromEnv,
} from "./r2-generated-output-storage";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const jobId = "job_01";
const writeAttemptKey = "attempt_01";
const bytes = new Uint8Array([1, 2, 3, 4]);
const checksumSha256 =
  "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a";
const config = {
  accountId: "a".repeat(32),
  bucket: "private-media-test",
  accessKeyId: "controlled-r2-access-key",
  secretAccessKey: "controlled-r2-secret-key",
  sessionSecret: "0123456789abcdef0123456789abcdef",
};

type Request = {
  method?: string;
  path?: string;
  headers: Record<string, string>;
};
type Reply =
  | {
      statusCode: number;
      headers?: Record<string, string>;
      body?: Uint8Array;
      stallBody?: boolean;
    }
  | Error;

function transport(replies: Reply[]) {
  const requests: Request[] = [];
  const requestHandler = {
    async handle(request: Request) {
      requests.push({ ...request, headers: { ...request.headers } });
      const reply = replies.shift();
      if (!reply) throw new Error(`No R2 response for ${request.method}.`);
      if (reply instanceof Error) throw reply;
      return {
        response: {
          statusCode: reply.statusCode,
          headers: reply.headers ?? {},
          body: reply.stallBody
            ? new Readable({ read() {} })
            : Readable.from(reply.body ? [reply.body] : []),
        },
      };
    },
    destroy() {},
  };
  return {
    requests,
    storage: createR2GeneratedOutputStorage({
      ...config,
      requestHandler: requestHandler as S3ClientConfig["requestHandler"],
    }),
  };
}

const putInput = () => ({
  workspaceId,
  jobId,
  bytes,
  mime: "image/png" as const,
  checksumSha256,
  writeAttemptKey,
});

function objectReply(statusCode = 200) {
  return {
    statusCode,
    headers: {
      "x-amz-request-id": "r2-request-1",
      etag: '"etag-1"',
      "content-length": String(bytes.byteLength),
      "content-type": "image/png",
      "x-amz-meta-workspace": workspaceId,
      "x-amz-meta-job": jobId,
      "x-amz-meta-attempt": writeAttemptKey,
      "x-amz-meta-sha256": checksumSha256,
    },
    body: bytes,
  };
}

function putReply() {
  return {
    statusCode: 200,
    headers: { "cf-ray": "put-ray", etag: '"etag-1"' },
  };
}

describe("R2 generation output adapter", () => {
  it("defaults to explicit R2 configuration and never reuses AWS credentials", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      CREATIVE_MEDIA_R2_ACCOUNT_ID: config.accountId,
      CREATIVE_MEDIA_R2_BUCKET: config.bucket,
      CREATIVE_MEDIA_R2_ACCESS_KEY_ID: config.accessKeyId,
      CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: config.secretAccessKey,
      CREATIVE_MEDIA_SESSION_SECRET: config.sessionSecret,
    };
    expect(createR2GeneratedOutputStorageFromEnv(env)).not.toBeNull();
    expect(
      createR2GeneratedOutputStorageFromEnv({
        ...env,
        CREATIVE_MEDIA_STORAGE_PROVIDER: "s3",
      }),
    ).toBeNull();
    expect(
      createR2GeneratedOutputStorageFromEnv({
        NODE_ENV: "test",
        CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
        AWS_ACCESS_KEY_ID: "aws-access",
        AWS_SECRET_ACCESS_KEY: "aws-secret",
        AWS_REGION: "us-east-1",
        CREATIVE_MEDIA_S3_BUCKET: "aws-bucket",
        CREATIVE_MEDIA_SESSION_SECRET: config.sessionSecret,
      }),
    ).toBeNull();
  });

  it("uses a scoped create-once key, verifies the exact bytes, and signs an identity claim without a fake VersionId", async () => {
    const { storage, requests } = transport([
      putReply(),
      objectReply(),
      objectReply(),
    ]);
    const receipt = await storage.put(putInput());
    const claim = JSON.parse(
      Buffer.from(receipt.objectVersion.split(".")[0]!, "base64url").toString(),
    );
    expect(requests.map((request) => request.method)).toEqual([
      "PUT",
      "HEAD",
      "GET",
    ]);
    expect(requests[0]?.path).toContain(
      "/private-media-test/creative/private/",
    );
    expect(requests[0]?.headers["if-none-match"]).toBe("*");
    expect(requests[0]?.headers["x-amz-meta-job"]).toBe(jobId);
    expect(requests[2]?.headers["if-match"]).toBe('"etag-1"');
    expect(receipt.requestId).toBe("put-ray");
    expect(claim).toEqual({
      purpose: "generated-output",
      workspaceId,
      jobId,
      writeAttemptKey,
      key: receipt.objectKey,
      mime: "image/png",
      byteSize: bytes.byteLength,
      checksumSha256,
      requestId: "put-ray",
    });
    expect(receipt.objectVersion.split(".")).toHaveLength(2);
    expect(receipt.objectVersion).not.toContain("versionId");
  });

  it("keeps a transport-lost conditional PUT unknown without reading, deleting, or retrying", async () => {
    const { storage, requests } = transport([new Error("socket closed")]);
    await expect(storage.put(putInput())).rejects.toBeInstanceOf(
      GeneratedOutputStorageUnknownError,
    );
    expect(requests.map((request) => request.method)).toEqual(["PUT"]);
  });

  it("holds a successful-looking PUT without its own provider receipt", async () => {
    const { storage, requests } = transport([
      { statusCode: 200, headers: { etag: '"etag-1"' } },
    ]);
    await expect(storage.put(putInput())).rejects.toBeInstanceOf(
      GeneratedOutputStorageUnknownError,
    );
    expect(requests).toHaveLength(1);
  });

  it("rejects MIME types outside the private media allowlist before PUT", async () => {
    const { storage, requests } = transport([]);
    await expect(
      storage.put({ ...putInput(), mime: "image/gif" as never }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageValidationError);
    expect(requests).toHaveLength(0);
  });

  it("requires exact object metadata and body digest before issuing a delete", async () => {
    const { storage, requests } = transport([
      putReply(),
      objectReply(),
      objectReply(),
      {
        ...objectReply(),
        headers: { ...objectReply().headers, "x-amz-meta-job": "other-job" },
      },
    ]);
    const put = await storage.put(putInput());
    await expect(
      storage.delete({
        workspaceId,
        jobId,
        writeAttemptKey,
        objectKey: put.objectKey,
        objectVersion: put.objectVersion,
      }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageUnknownError);
    expect(requests.map((request) => request.method)).toEqual([
      "PUT",
      "HEAD",
      "GET",
      "HEAD",
    ]);
    expect(requests.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("deletes only the acknowledged identity after a fresh byte check and confirms absence", async () => {
    const { storage, requests } = transport([
      putReply(),
      objectReply(),
      objectReply(),
      objectReply(),
      objectReply(),
      { statusCode: 204, headers: { "cf-ray": "delete-ray" } },
      { statusCode: 404 },
    ]);
    const put = await storage.put(putInput());
    await expect(
      storage.delete({
        workspaceId,
        jobId,
        writeAttemptKey,
        objectKey: put.objectKey,
        objectVersion: put.objectVersion,
      }),
    ).resolves.toEqual({ deleted: true, requestId: "delete-ray" });
    expect(requests.map((request) => request.method)).toEqual([
      "PUT",
      "HEAD",
      "GET",
      "HEAD",
      "GET",
      "DELETE",
      "HEAD",
    ]);
    expect(requests[5]?.headers["if-match"]).toBeUndefined();
  });

  it("rejects forged or cross-attempt identities before provider requests", async () => {
    const { storage, requests } = transport([]);
    await expect(
      storage.delete({
        workspaceId,
        jobId,
        writeAttemptKey,
        objectKey: "creative/private/other/generated-output/forged",
        objectVersion: "not-a-signed-claim",
      }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageValidationError);
    expect(requests).toHaveLength(0);
  });

  it("does not adopt a 404 or retry a failed identity read", async () => {
    const { storage, requests } = transport([putReply(), { statusCode: 404 }]);
    await expect(storage.put(putInput())).rejects.toBeInstanceOf(
      GeneratedOutputStorageUnknownError,
    );
    expect(requests.map((request) => request.method)).toEqual(["PUT", "HEAD"]);
  });

  it("bounds a stalled verification body and destroys the response stream", async () => {
    vi.useFakeTimers();
    try {
      const { storage, requests } = transport([
        putReply(),
        objectReply(),
        { ...objectReply(), stallBody: true },
      ]);
      const result = storage.put(putInput());
      const rejected = expect(result).rejects.toBeInstanceOf(
        GeneratedOutputStorageUnknownError,
      );
      await vi.advanceTimersByTimeAsync(10_001);
      await rejected;
      expect(requests.map((request) => request.method)).toEqual([
        "PUT",
        "HEAD",
        "GET",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use AWS credential or endpoint fallback", async () => {
    const { storage, requests } = transport([
      putReply(),
      objectReply(),
      objectReply(),
    ]);
    await storage.put(putInput());
    const put = requests[0];
    expect(put?.headers.host).toContain(
      `${config.accountId}.r2.cloudflarestorage.com`,
    );
    expect(put?.headers.authorization).toContain("/auto/s3/aws4_request");
  });
});
