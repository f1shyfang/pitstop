import { createHash, createHmac } from "node:crypto";
import {
  DeleteObjectCommand,
  type DeleteObjectCommandOutput,
  PutObjectCommand,
  type PutObjectCommandOutput,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import {
  type GeneratedOutputDelete,
  GeneratedOutputStorageCapabilityError,
  type GeneratedOutputStoragePort,
  GeneratedOutputStorageUnknownError,
  GeneratedOutputStorageValidationError,
  type GeneratedOutputWrite,
} from "../../application/generated-output-storage";

const STORAGE_PREFIX = "creative/private";
const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export type S3GeneratedOutputStorageConfig = {
  provider?: "s3" | "r2";
  bucket: string;
  region: string;
  sessionSecret: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
  /** Optional transport hook, primarily for controlled SDK tests. */
  requestHandler?: S3ClientConfig["requestHandler"];
};

type VersionClaim = {
  purpose: "object";
  workspaceId: string;
  key: string;
  versionId: string;
};

function validation(message: string): never {
  throw new GeneratedOutputStorageValidationError(message);
}

function assertScopePart(value: string, label: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value))
    validation(`Invalid generation ${label}.`);
}

function assertWorkspace(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value))
    validation("Invalid workspace identifier.");
}

function hashAttempt(
  secret: string,
  workspaceId: string,
  jobId: string,
  attempt: string,
) {
  return createHmac("sha256", secret)
    .update(JSON.stringify([workspaceId, jobId, attempt]))
    .digest("hex");
}

function encodeVersion(claim: VersionClaim) {
  // This is the same scoped immutable-version claim consumed by the existing
  // PrivateObjectStoragePort readImmutable/issueRead methods.
  return Buffer.from(JSON.stringify(claim)).toString("base64url");
}

function decodeVersion(value: string): VersionClaim {
  try {
    const claim = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<VersionClaim> | null;
    if (
      !claim ||
      claim.purpose !== "object" ||
      typeof claim.workspaceId !== "string" ||
      typeof claim.key !== "string" ||
      typeof claim.versionId !== "string" ||
      claim.versionId.length === 0 ||
      claim.versionId === "null"
    )
      validation("Invalid immutable generation version token.");
    return claim as VersionClaim;
  } catch (error) {
    if (error instanceof GeneratedOutputStorageValidationError) throw error;
    return validation("Invalid immutable generation version token.");
  }
}

function requestIdOf(value: { $metadata?: { requestId?: string } }) {
  return typeof value.$metadata?.requestId === "string"
    ? value.$metadata.requestId
    : undefined;
}

export function createS3GeneratedOutputStorage(
  config: S3GeneratedOutputStorageConfig,
): GeneratedOutputStoragePort {
  if (
    !config.bucket ||
    !config.region ||
    Buffer.byteLength(config.sessionSecret) < 32
  )
    validation(
      "Generation storage requires a bucket, region, and 32-byte key secret.",
    );
  if (
    (config.accessKeyId && !config.secretAccessKey) ||
    (!config.accessKeyId && config.secretAccessKey)
  )
    validation("Both S3 access key fields must be configured together.");
  if (config.endpoint && !/^https:\/\//i.test(config.endpoint))
    validation("The S3-compatible endpoint must use HTTPS.");
  if (config.provider === "r2")
    throw new GeneratedOutputStorageCapabilityError(
      "R2 generation output storage is unavailable until immutable provider versions can be acknowledged and deleted exactly. Brand reference reads remain supported.",
    );

  const clientConfig: S3ClientConfig = {
    region: config.region,
    maxAttempts: 1,
    ...(config.endpoint
      ? {
          endpoint: config.endpoint,
          forcePathStyle: config.forcePathStyle ?? true,
        }
      : {}),
    ...(config.accessKeyId && config.secretAccessKey
      ? {
          credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
            ...(config.sessionToken
              ? { sessionToken: config.sessionToken }
              : {}),
          },
        }
      : {}),
    ...(config.requestHandler ? { requestHandler: config.requestHandler } : {}),
  };
  // Own the client and retry policy so callers cannot inject a retry strategy
  // that outlives the persisted write-attempt quiescence contract.
  const s3 = new S3Client(clientConfig);

  function keyForAttempt(input: {
    workspaceId: string;
    jobId: string;
    writeAttemptKey: string;
  }) {
    assertWorkspace(input.workspaceId);
    assertScopePart(input.jobId, "job identifier");
    assertScopePart(input.writeAttemptKey, "write attempt identifier");
    const identity = hashAttempt(
      config.sessionSecret,
      input.workspaceId,
      input.jobId,
      input.writeAttemptKey,
    );
    return `${STORAGE_PREFIX}/${input.workspaceId}/generated-output/${identity}`;
  }

  async function sendOnce(
    command: PutObjectCommand | DeleteObjectCommand,
  ): Promise<PutObjectCommandOutput | DeleteObjectCommandOutput> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("Storage request timed out.")),
      REQUEST_TIMEOUT_MS,
    );
    try {
      return (await s3.send(command, { abortSignal: controller.signal })) as
        | PutObjectCommandOutput
        | DeleteObjectCommandOutput;
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    keyForAttempt,

    async put(input: GeneratedOutputWrite) {
      const objectKey = keyForAttempt(input);
      const image = input.mime.startsWith("image/");
      const maxBytes = image ? IMAGE_LIMIT : VIDEO_LIMIT;
      if (
        !(
          image ||
          input.mime === "video/mp4" ||
          input.mime === "video/quicktime"
        )
      )
        validation("Unsupported generated output media type.");
      if (
        !(input.bytes instanceof Uint8Array) ||
        input.bytes.byteLength < 1 ||
        input.bytes.byteLength > maxBytes
      )
        validation("Generated output bytes exceed the media size limit.");
      if (!/^[0-9a-f]{64}$/.test(input.checksumSha256))
        validation(
          "Generated output checksum must be a lowercase SHA-256 digest.",
        );
      const checksum = createHash("sha256").update(input.bytes).digest("hex");
      if (checksum !== input.checksumSha256)
        validation("Generated output checksum does not match its bytes.");
      let result: PutObjectCommandOutput | DeleteObjectCommandOutput;
      try {
        result = await sendOnce(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
            Body: input.bytes,
            ContentLength: input.bytes.byteLength,
            ContentType: input.mime,
            Metadata: { workspace: input.workspaceId, sha256: checksum },
            IfNoneMatch: "*",
          }),
        );
      } catch (error) {
        throw new GeneratedOutputStorageUnknownError(
          "Generation output PUT outcome is unknown; keep this write attempt held for reconciliation.",
          {
            operation: "put",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey,
            ...(requestIdOf(error as { $metadata?: { requestId?: string } })
              ? {
                  requestId: requestIdOf(
                    error as { $metadata?: { requestId?: string } },
                  ),
                }
              : {}),
          },
          { cause: error },
        );
      }

      const requestId = requestIdOf(result);
      const versionId = (result as { VersionId?: string }).VersionId;
      if (!requestId || !versionId || versionId === "null")
        throw new GeneratedOutputStorageUnknownError(
          "Generation output PUT did not return both a provider request receipt and an immutable S3 version.",
          {
            operation: "put",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey,
            ...(requestId ? { requestId } : {}),
          },
        );
      return {
        objectKey,
        objectVersion: encodeVersion({
          purpose: "object",
          workspaceId: input.workspaceId,
          key: objectKey,
          versionId,
        }),
        byteSize: input.bytes.byteLength,
        checksumSha256: checksum,
        requestId,
      };
    },

    async delete(input: GeneratedOutputDelete) {
      const expectedKey = keyForAttempt(input);
      const objectKey = expectedKey;
      const claim = decodeVersion(input.objectVersion);
      if (
        input.objectKey !== expectedKey ||
        claim.workspaceId !== input.workspaceId ||
        claim.key !== expectedKey
      )
        validation(
          "Generation object key, workspace, attempt, and version token do not match.",
        );
      let result: PutObjectCommandOutput | DeleteObjectCommandOutput;
      try {
        result = await sendOnce(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
            VersionId: claim.versionId,
          }),
        );
      } catch (error) {
        throw new GeneratedOutputStorageUnknownError(
          "Generation version deletion outcome is unknown; keep the cleanup attempt held for reconciliation.",
          {
            operation: "delete",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey,
            ...(requestIdOf(error as { $metadata?: { requestId?: string } })
              ? {
                  requestId: requestIdOf(
                    error as { $metadata?: { requestId?: string } },
                  ),
                }
              : {}),
          },
          { cause: error },
        );
      }
      const requestId = requestIdOf(result);
      if (!requestId)
        throw new GeneratedOutputStorageUnknownError(
          "Generation version deletion did not return its provider request receipt.",
          {
            operation: "delete",
            workspaceId: input.workspaceId,
            jobId: input.jobId,
            writeAttemptKey: input.writeAttemptKey,
            objectKey,
          },
        );
      return { deleted: true as const, requestId };
    },
  };
}

export function createS3GeneratedOutputStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GeneratedOutputStoragePort | null {
  const provider = env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "s3";
  if (provider !== "s3" && provider !== "r2")
    validation("Unknown private media storage provider.");
  if (provider === "r2")
    throw new GeneratedOutputStorageCapabilityError(
      "R2 generation output storage is unavailable until immutable provider versions can be acknowledged and deleted exactly. Brand reference reads remain supported.",
    );
  const bucket = env.CREATIVE_MEDIA_S3_BUCKET;
  const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  const sessionSecret = env.CREATIVE_MEDIA_SESSION_SECRET;
  if (!bucket || !region || !sessionSecret) return null;
  return createS3GeneratedOutputStorage({
    provider: "s3",
    bucket,
    region,
    sessionSecret,
    endpoint: env.CREATIVE_MEDIA_S3_ENDPOINT,
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    sessionToken: env.AWS_SESSION_TOKEN,
  });
}
