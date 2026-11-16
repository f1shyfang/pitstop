import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import {
  type GeneratedOutputDelete,
  type GeneratedOutputStoragePort,
  GeneratedOutputStorageUnknownError,
  GeneratedOutputStorageValidationError,
  type GeneratedOutputWrite,
} from "../../application/generated-output-storage";

const STORAGE_PREFIX = "creative/private";
const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

type R2Claim = {
  purpose: "generated-output";
  workspaceId: string;
  jobId: string;
  writeAttemptKey: string;
  key: string;
  mime: GeneratedOutputWrite["mime"];
  byteSize: number;
  checksumSha256: string;
  requestId: string;
};

export type R2GeneratedOutputStorageConfig = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionSecret: string;
  /** Optional transport hook for controlled SDK tests. */
  requestHandler?: S3ClientConfig["requestHandler"];
};

function validation(message: string): never {
  throw new GeneratedOutputStorageValidationError(message);
}

function assertWorkspace(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value))
    validation("Invalid workspace identifier.");
}

function assertScopePart(value: string, label: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value))
    validation(`Invalid generation ${label}.`);
}

function attemptDigest(
  secret: string,
  workspaceId: string,
  jobId: string,
  writeAttemptKey: string,
) {
  return createHmac("sha256", secret)
    .update(JSON.stringify([workspaceId, jobId, writeAttemptKey]))
    .digest("hex");
}

function sign(payload: string, secret: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function encodeClaim(claim: R2Claim, secret: string) {
  const payload = Buffer.from(JSON.stringify(claim)).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

function decodeClaim(value: string, secret: string): R2Claim {
  try {
    const [payload, signature, extra] = value.split(".");
    if (
      !payload ||
      !signature ||
      extra ||
      !safeEqual(signature, sign(payload, secret))
    )
      validation("Invalid authenticated R2 generation identity.");
    const claim = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Partial<R2Claim> | null;
    if (
      !claim ||
      claim.purpose !== "generated-output" ||
      typeof claim.workspaceId !== "string" ||
      typeof claim.jobId !== "string" ||
      typeof claim.writeAttemptKey !== "string" ||
      typeof claim.key !== "string" ||
      typeof claim.mime !== "string" ||
      !Number.isSafeInteger(claim.byteSize) ||
      typeof claim.checksumSha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(claim.checksumSha256) ||
      typeof claim.requestId !== "string" ||
      claim.requestId.length < 1
    )
      validation("Invalid authenticated R2 generation identity.");
    return claim as R2Claim;
  } catch (error) {
    if (error instanceof GeneratedOutputStorageValidationError) throw error;
    return validation("Invalid authenticated R2 generation identity.");
  }
}

function requestReceipt(command: { middlewareStack: { add: Function } }) {
  let headerReceipt: string | undefined;
  command.middlewareStack.add(
    (next: (args: unknown) => Promise<unknown>) => async (args: unknown) => {
      const result = (await next(args)) as {
        response?: { statusCode?: number; headers?: Record<string, string> };
      };
      const response = result.response;
      if (
        response?.statusCode !== undefined &&
        response.statusCode >= 200 &&
        response.statusCode < 300
      )
        headerReceipt =
          response.headers?.["x-amz-request-id"] ||
          response.headers?.["cf-ray"];
      return result;
    },
    { step: "deserialize", priority: "high", name: "r2GeneratedOutputReceipt" },
  );
  return () => headerReceipt;
}

function requestIdOf(
  result: { $metadata?: { requestId?: string } },
  responseReceipt?: string,
) {
  return result.$metadata?.requestId || responseReceipt;
}

function isNotFound(error: unknown) {
  const status = (error as { $metadata?: { httpStatusCode?: number } })
    ?.$metadata?.httpStatusCode;
  const name = (error as { name?: string })?.name;
  return status === 404 || name === "NotFound" || name === "NoSuchKey";
}

async function bytesOf(body: unknown, maxBytes: number) {
  if (!body || typeof body !== "object" || !(Symbol.asyncIterator in body))
    throw new Error("R2 returned an unreadable object body.");
  const stream = body as AsyncIterable<Uint8Array> & {
    destroy?: (error?: Error) => void;
    cancel?: (reason?: unknown) => Promise<void> | void;
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const consume = async () => {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream) {
      const part = Buffer.from(chunk);
      length += part.byteLength;
      if (length > maxBytes)
        throw new Error("R2 object exceeds its byte limit.");
      chunks.push(part);
    }
    return Buffer.concat(chunks, length);
  };
  try {
    return await Promise.race([
      consume(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          const error = new Error("R2 response stream timed out.");
          if (stream.destroy) {
            stream.destroy(error);
          } else {
            try {
              const cancelled = stream.cancel?.(error);
              if (cancelled) void cancelled.catch(() => undefined);
            } catch {
              // Cleanup must not replace the bounded read timeout.
            }
          }
          reject(error);
        }, REQUEST_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function createR2GeneratedOutputStorage(
  config: R2GeneratedOutputStorageConfig,
): GeneratedOutputStoragePort {
  if (
    !/^[a-f0-9]{32}$/i.test(config.accountId) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket) ||
    !config.accessKeyId ||
    !config.secretAccessKey ||
    Buffer.byteLength(config.sessionSecret) < 32
  )
    validation("R2 generation storage configuration is incomplete or invalid.");

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // Explicit Cloudflare credentials prevent ambient AWS credential fallback.
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    ...(config.requestHandler ? { requestHandler: config.requestHandler } : {}),
  });

  function keyForAttempt(input: {
    workspaceId: string;
    jobId: string;
    writeAttemptKey: string;
  }) {
    assertWorkspace(input.workspaceId);
    assertScopePart(input.jobId, "job identifier");
    assertScopePart(input.writeAttemptKey, "write attempt identifier");
    return `${STORAGE_PREFIX}/${input.workspaceId}/generated-output/${attemptDigest(
      config.sessionSecret,
      input.workspaceId,
      input.jobId,
      input.writeAttemptKey,
    )}`;
  }

  async function sendOnce<T>(command: {
    middlewareStack: { add: Function };
  }): Promise<{ result: T; requestId?: string }> {
    const responseReceipt = requestReceipt(command);
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("R2 request timed out.")),
      REQUEST_TIMEOUT_MS,
    );
    try {
      const result = (await s3.send(command as never, {
        abortSignal: controller.signal,
      })) as T & { $metadata?: { requestId?: string } };
      return { result, requestId: requestIdOf(result, responseReceipt()) };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function verifyIdentity(claim: R2Claim, expectedEtag?: string) {
    const { result: head } = await sendOnce<{
      ETag?: string;
      ContentLength?: number;
      ContentType?: string;
      Metadata?: Record<string, string>;
    }>(new HeadObjectCommand({ Bucket: config.bucket, Key: claim.key }));
    if (
      !head.ETag ||
      (expectedEtag && head.ETag !== expectedEtag) ||
      head.ContentLength !== claim.byteSize ||
      head.ContentType !== claim.mime ||
      head.Metadata?.workspace !== claim.workspaceId ||
      head.Metadata?.job !== claim.jobId ||
      head.Metadata?.attempt !== claim.writeAttemptKey ||
      head.Metadata?.sha256 !== claim.checksumSha256
    )
      throw new Error(
        "R2 object does not match the authenticated generation identity.",
      );
    const { result: object } = await sendOnce<{
      Body?: unknown;
      ContentLength?: number;
      ContentType?: string;
      ETag?: string;
      Metadata?: Record<string, string>;
    }>(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: claim.key,
        IfMatch: head.ETag,
      }),
    );
    if (
      object.ContentLength !== claim.byteSize ||
      object.ContentType !== claim.mime ||
      object.ETag !== head.ETag ||
      object.Metadata?.workspace !== claim.workspaceId ||
      object.Metadata?.job !== claim.jobId ||
      object.Metadata?.attempt !== claim.writeAttemptKey ||
      object.Metadata?.sha256 !== claim.checksumSha256
    )
      throw new Error("R2 object identity changed during verification.");
    const bytes = await bytesOf(
      object.Body,
      claim.mime.startsWith("image/") ? IMAGE_LIMIT : VIDEO_LIMIT,
    );
    if (
      bytes.byteLength !== claim.byteSize ||
      createHash("sha256").update(bytes).digest("hex") !== claim.checksumSha256
    )
      throw new Error(
        "R2 object bytes do not match the authenticated identity.",
      );
    return { etag: head.ETag, bytes };
  }

  return {
    keyForAttempt,

    async put(input: GeneratedOutputWrite) {
      const objectKey = keyForAttempt(input);
      const isImage =
        input.mime === "image/jpeg" ||
        input.mime === "image/png" ||
        input.mime === "image/webp";
      if (
        !(
          isImage ||
          input.mime === "video/mp4" ||
          input.mime === "video/quicktime"
        )
      )
        validation("Unsupported generated output media type.");
      if (
        !(input.bytes instanceof Uint8Array) ||
        input.bytes.byteLength < 1 ||
        input.bytes.byteLength > (isImage ? IMAGE_LIMIT : VIDEO_LIMIT)
      )
        validation("Generated output bytes exceed the media size limit.");
      if (!/^[0-9a-f]{64}$/.test(input.checksumSha256))
        validation(
          "Generated output checksum must be a lowercase SHA-256 digest.",
        );
      const checksum = createHash("sha256").update(input.bytes).digest("hex");
      if (checksum !== input.checksumSha256)
        validation("Generated output checksum does not match its bytes.");

      let result: { ETag?: string };
      let requestId: string | undefined;
      try {
        const response = await sendOnce<{ ETag?: string }>(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
            Body: input.bytes,
            ContentLength: input.bytes.byteLength,
            ContentType: input.mime,
            Metadata: {
              workspace: input.workspaceId,
              job: input.jobId,
              attempt: input.writeAttemptKey,
              sha256: checksum,
            },
            IfNoneMatch: "*",
          }),
        );
        result = response.result;
        requestId = response.requestId;
        if (!requestId || !result.ETag)
          throw new Error(
            "R2 PUT did not return its own request receipt and object validator.",
          );
        const claim: R2Claim = {
          purpose: "generated-output",
          workspaceId: input.workspaceId,
          jobId: input.jobId,
          writeAttemptKey: input.writeAttemptKey,
          key: objectKey,
          mime: input.mime,
          byteSize: input.bytes.byteLength,
          checksumSha256: checksum,
          requestId,
        };
        await verifyIdentity(claim, result.ETag);
        return {
          objectKey,
          objectVersion: encodeClaim(claim, config.sessionSecret),
          byteSize: input.bytes.byteLength,
          checksumSha256: checksum,
          requestId,
        };
      } catch (error) {
        throw new GeneratedOutputStorageUnknownError(
          "R2 generation output PUT or its identity verification is unknown; keep this write attempt held and do not replay it.",
          {
            operation: "put",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey,
            ...(requestId ? { requestId } : {}),
          },
          { cause: error },
        );
      }
    },

    async delete(input: GeneratedOutputDelete) {
      const expectedKey = keyForAttempt(input);
      const claim = decodeClaim(input.objectVersion, config.sessionSecret);
      if (
        input.objectKey !== expectedKey ||
        claim.workspaceId !== input.workspaceId ||
        claim.jobId !== input.jobId ||
        claim.writeAttemptKey !== input.writeAttemptKey ||
        claim.key !== expectedKey
      )
        validation(
          "R2 generation identity scope does not match the delete request.",
        );

      let requestId: string | undefined;
      try {
        // The caller must hold the persisted cleanup fence and prove all PUT
        // dispatches for this attempt are quiescent. R2 has no documented
        // conditional DeleteObject; never call this for an unknown PUT.
        await verifyIdentity(claim);
        const response = await sendOnce(
          new DeleteObjectCommand({ Bucket: config.bucket, Key: expectedKey }),
        );
        requestId = response.requestId;
        if (!requestId)
          throw new Error("R2 DELETE did not return its own request receipt.");
        try {
          await sendOnce(
            new HeadObjectCommand({ Bucket: config.bucket, Key: expectedKey }),
          );
          throw new Error("R2 object remains after DELETE.");
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
        return { deleted: true, requestId };
      } catch (error) {
        // After DELETE was dispatched, any exception is an ambiguous cleanup
        // outcome, including a lost response or failed absence confirmation.
        throw new GeneratedOutputStorageUnknownError(
          "R2 generation output cleanup is unknown; keep the cleanup attempt held for reconciliation.",
          {
            operation: "delete",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey: expectedKey,
            ...(requestId ? { requestId } : {}),
          },
          { cause: error },
        );
      }
    },
  };
}

export function createR2GeneratedOutputStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GeneratedOutputStoragePort | null {
  const provider = env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "r2";
  if (provider !== "r2") return null;
  const accountId = env.CREATIVE_MEDIA_R2_ACCOUNT_ID;
  const bucket = env.CREATIVE_MEDIA_R2_BUCKET;
  const accessKeyId = env.CREATIVE_MEDIA_R2_ACCESS_KEY_ID;
  const secretAccessKey = env.CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY;
  const sessionSecret = env.CREATIVE_MEDIA_SESSION_SECRET;
  if (
    !accountId ||
    !bucket ||
    !accessKeyId ||
    !secretAccessKey ||
    !sessionSecret
  )
    return null;
  return createR2GeneratedOutputStorage({
    accountId,
    bucket,
    accessKeyId,
    secretAccessKey,
    sessionSecret,
  });
}
