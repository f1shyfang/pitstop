import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import {
  GeneratedOutputStorageCapabilityError,
  GeneratedOutputStorageUnknownError,
  GeneratedOutputStorageValidationError,
} from "../../application/generated-output-storage";
import { createS3GeneratedOutputStorage } from "./generated-output-storage";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const jobId = "job_01";
const writeAttemptKey = "attempt_01";
const bytes = new Uint8Array([1, 2, 3, 4]);
const checksumSha256 = createHash("sha256").update(bytes).digest("hex");

type HttpReply = {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
};

function controlledHttp(replies: Array<HttpReply | Error>) {
  const requests: Array<{
    method?: string;
    path?: string;
    headers: Record<string, string>;
    query?: Record<string, string>;
  }> = [];
  const requestHandler = {
    async handle(request: {
      method?: string;
      path?: string;
      headers: Record<string, string>;
      query?: Record<string, string>;
    }) {
      requests.push({ ...request, headers: { ...request.headers } });
      const reply = replies.shift();
      if (!reply) throw new Error("No controlled SDK response remains.");
      if (reply instanceof Error) throw reply;
      return {
        response: {
          statusCode: reply.statusCode,
          headers: reply.headers ?? {},
          body: Readable.from(reply.body ? [reply.body] : []),
        },
      };
    },
    destroy() {},
  };
  return {
    requestHandler: requestHandler as S3ClientConfig["requestHandler"],
    requests,
  };
}

function createStorage(replies: Array<HttpReply | Error>) {
  const transport = controlledHttp(replies);
  return {
    storage: createS3GeneratedOutputStorage({
      bucket: "private-media-test",
      region: "us-east-1",
      sessionSecret: "0123456789abcdef0123456789abcdef",
      endpoint: "https://s3.test.invalid",
      accessKeyId: "controlled-test-access-key",
      secretAccessKey: "controlled-test-secret-key",
      requestHandler: transport.requestHandler,
    }),
    requests: transport.requests,
  };
}

function putInput() {
  return {
    workspaceId,
    jobId,
    bytes,
    mime: "image/png" as const,
    checksumSha256,
    writeAttemptKey,
  };
}

function versionToken(
  claim: Record<string, string> = {
    purpose: "object",
    workspaceId,
    key: "",
    versionId: "s3-version-7",
  },
) {
  return Buffer.from(JSON.stringify(claim)).toString("base64url");
}

const putSuccess = (headers: Record<string, string> = {}) => ({
  statusCode: 200,
  headers: {
    "x-amz-request-id": "request-put-7",
    "x-amz-version-id": "s3-version-7",
    ...headers,
  },
});

describe("generation-specific S3 output storage", () => {
  it("derives stable, private, attempt-specific keys without exposing source identities", () => {
    const { storage } = createStorage([]);
    const key = storage.keyForAttempt({ workspaceId, jobId, writeAttemptKey });
    expect(key).toMatch(
      /^creative\/private\/[0-9a-f-]+\/generated-output\/[0-9a-f]{64}$/,
    );
    expect(key).toBe(
      storage.keyForAttempt({ workspaceId, jobId, writeAttemptKey }),
    );
    expect(key).not.toContain(jobId);
    expect(key).not.toContain(writeAttemptKey);
    expect(
      storage.keyForAttempt({ workspaceId, jobId: "job_02", writeAttemptKey }),
    ).not.toBe(key);
    expect(
      storage.keyForAttempt({
        workspaceId,
        jobId,
        writeAttemptKey: "attempt_02",
      }),
    ).not.toBe(key);
  });

  it("serializes a conditional PUT and returns the acknowledged version receipt", async () => {
    const { storage, requests } = createStorage([putSuccess()]);
    const receipt = await storage.put(putInput());
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "PUT" });
    expect(requests[0]?.headers["if-none-match"]).toBe("*");
    expect(requests[0]?.headers["content-type"]).toBe("image/png");
    expect(requests[0]?.headers["x-amz-meta-workspace"]).toBe(workspaceId);
    expect(requests[0]?.headers["x-amz-meta-sha256"]).toBe(checksumSha256);
    expect(receipt).toMatchObject({
      objectKey: storage.keyForAttempt({ workspaceId, jobId, writeAttemptKey }),
      byteSize: bytes.byteLength,
      checksumSha256,
      requestId: "request-put-7",
    });
    expect(
      JSON.parse(Buffer.from(receipt.objectVersion, "base64url").toString()),
    ).toEqual({
      purpose: "object",
      workspaceId,
      key: receipt.objectKey,
      versionId: "s3-version-7",
    });
  });

  it("does not retry a provider 503 and preserves the ambiguous outcome", async () => {
    const { storage, requests } = createStorage([
      {
        statusCode: 503,
        headers: { "x-amz-request-id": "request-503" },
        body: "<Error><Code>SlowDown</Code><Message>retry later</Message></Error>",
      },
    ]);
    await expect(storage.put(putInput())).rejects.toMatchObject({
      name: "GeneratedOutputStorageUnknownError",
      kind: "unknown",
      details: { operation: "put", requestId: "request-503" },
    });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["missing request ID", { "x-amz-version-id": "s3-version-7" }],
    ["missing version ID", { "x-amz-request-id": "request-no-version" }],
    [
      "null version ID",
      {
        "x-amz-request-id": "request-null-version",
        "x-amz-version-id": "null",
      },
    ],
  ])(
    "holds a successful-looking PUT with %s as unknown",
    async (_label, headers) => {
      const { storage, requests } = createStorage([
        { statusCode: 200, headers },
      ]);
      await expect(storage.put(putInput())).rejects.toBeInstanceOf(
        GeneratedOutputStorageUnknownError,
      );
      expect(requests).toHaveLength(1);
    },
  );

  it("treats a conditional 412 as unknown rather than proof of no write", async () => {
    const { storage, requests } = createStorage([
      {
        statusCode: 412,
        headers: { "x-amz-request-id": "request-412" },
        body: "<Error><Code>PreconditionFailed</Code></Error>",
      },
    ]);
    await expect(storage.put(putInput())).rejects.toMatchObject({
      name: "GeneratedOutputStorageUnknownError",
      kind: "unknown",
      details: { operation: "put", requestId: "request-412" },
    });
    expect(requests).toHaveLength(1);
  });

  it("sends a version-specific DELETE and acknowledges the exact command", async () => {
    const { storage, requests } = createStorage([
      putSuccess(),
      { statusCode: 204, headers: { "x-amz-request-id": "request-delete-7" } },
    ]);
    const put = await storage.put(putInput());
    const receipt = await storage.delete({
      workspaceId,
      jobId,
      writeAttemptKey,
      objectKey: put.objectKey,
      objectVersion: put.objectVersion,
    });
    expect(receipt).toEqual({ deleted: true, requestId: "request-delete-7" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ method: "DELETE" });
    expect(requests[1]?.query?.versionId).toBe("s3-version-7");
    expect(requests[1]?.path).toContain(put.objectKey);
  });

  it("keeps an unacknowledged or missing-version DELETE unknown", async () => {
    const { storage, requests } = createStorage([
      putSuccess(),
      { statusCode: 204 },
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
    expect(requests).toHaveLength(2);
  });

  it("rejects forged version tokens and mismatched workspace/key/attempt before sending DELETE", async () => {
    const { storage, requests } = createStorage([putSuccess()]);
    const put = await storage.put(putInput());
    const deleteInput = {
      workspaceId,
      jobId,
      writeAttemptKey,
      objectKey: put.objectKey,
      objectVersion: put.objectVersion,
    };
    const badClaims = [
      versionToken({
        purpose: "object",
        workspaceId: "00000000-0000-4000-8000-000000000002",
        key: put.objectKey,
        versionId: "s3-version-7",
      }),
      versionToken({
        purpose: "object",
        workspaceId,
        key: "creative/private/other/generated-output/other",
        versionId: "s3-version-7",
      }),
      versionToken({
        purpose: "object",
        workspaceId,
        key: put.objectKey,
        versionId: "null",
      }),
      "not-a-version-token",
    ];
    for (const objectVersion of badClaims) {
      await expect(
        storage.delete({ ...deleteInput, objectVersion }),
      ).rejects.toBeInstanceOf(GeneratedOutputStorageValidationError);
    }
    await expect(
      storage.delete({ ...deleteInput, jobId: "job_other" }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageValidationError);
    expect(requests).toHaveLength(1);
  });

  it("keeps provider 404 and transport loss as unknown cleanup outcomes", async () => {
    const missing = createStorage([
      putSuccess(),
      {
        statusCode: 404,
        headers: { "x-amz-request-id": "request-delete-404" },
        body: "<Error><Code>NoSuchVersion</Code></Error>",
      },
    ]);
    const put = await missing.storage.put(putInput());
    await expect(
      missing.storage.delete({
        workspaceId,
        jobId,
        writeAttemptKey,
        objectKey: put.objectKey,
        objectVersion: put.objectVersion,
      }),
    ).rejects.toMatchObject({
      name: "GeneratedOutputStorageUnknownError",
      kind: "unknown",
    });
    expect(missing.requests).toHaveLength(2);

    const lost = createStorage([putSuccess(), new Error("connection reset")]);
    const lostPut = await lost.storage.put(putInput());
    await expect(
      lost.storage.delete({
        workspaceId,
        jobId,
        writeAttemptKey,
        objectKey: lostPut.objectKey,
        objectVersion: lostPut.objectVersion,
      }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageUnknownError);
    expect(lost.requests).toHaveLength(2);
  });

  it("rejects invalid bytes/checksums locally without making an HTTP request", async () => {
    const { storage, requests } = createStorage([]);
    await expect(
      storage.put({ ...putInput(), checksumSha256: "f".repeat(64) }),
    ).rejects.toBeInstanceOf(GeneratedOutputStorageValidationError);
    expect(requests).toHaveLength(0);
  });

  it("fails closed for R2 generation output", () => {
    expect(() =>
      createS3GeneratedOutputStorage({
        provider: "r2",
        bucket: "private-media-test",
        region: "auto",
        sessionSecret: "0123456789abcdef0123456789abcdef",
        endpoint: "https://account.r2.cloudflarestorage.com",
      }),
    ).toThrow(GeneratedOutputStorageCapabilityError);
  });
});
