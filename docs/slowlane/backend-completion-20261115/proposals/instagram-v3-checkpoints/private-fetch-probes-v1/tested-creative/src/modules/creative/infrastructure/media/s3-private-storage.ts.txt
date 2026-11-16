import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  type DeleteObjectCommandOutput,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectVersionsCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type {
  MultipartPart,
  PrivateObjectStoragePort,
  UploadContext,
} from "@/modules/creative/application/media-service";
import { MediaValidationError } from "@/modules/creative/application/media-service";
import { MAX_MEDIA_UPLOAD_TOKEN_LENGTH } from "@/modules/creative/domain/media-upload-policy";
import {
  type MediaReadBudget,
  withMediaReadBudget,
} from "@/modules/creative/infrastructure/media/read-budget";

const STORAGE_PREFIX = "creative/private";
const PART_SIZE = 8 * 1024 * 1024;
const UPLOAD_CONTEXTS = new Set<UploadContext>([
  "library",
  "composer",
  "custom",
  "ai_reference",
  "persona_base",
  "product_image",
  "slideshow_member",
  "demo_video",
  "pronunciation_audio",
]);
const S3_REQUEST_TIMEOUT_MS = 10_000;
class R2VersionError extends Error {
  constructor() {
    super("R2 private media cannot use provider object versions.");
  }
}
type SessionClaim = {
  purpose: "upload";
  workspaceId: string;
  uploadId: string;
  objectKey: string;
  multipartUploadId: string;
  context: UploadContext;
  declaredBytes: number;
  partSize: number;
  expectedParts: number;
  expiresAt: number;
  nonce: string;
};
type VersionClaim = {
  purpose: "object";
  workspaceId: string;
  key: string;
  versionId?: string;
};
type GeneratedOutputClaim = {
  purpose: "generated-output";
  workspaceId: string;
  jobId: string;
  writeAttemptKey: string;
  key: string;
  mime: string;
  byteSize: number;
  checksumSha256: string;
  requestId: string;
};
type PrivateObjectClaim = VersionClaim | GeneratedOutputClaim;

function b64(value: Uint8Array | string) {
  return Buffer.from(value).toString("base64url");
}
function decode(value: string) {
  return Buffer.from(value, "base64url").toString("utf8");
}
function sign(payload: string, secret: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}
function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function makeToken(value: object, secret: string) {
  const payload = b64(JSON.stringify(value));
  return `${payload}.${sign(payload, secret)}`;
}
function parseToken<T>(token: string, secret: string): T {
  const [payload, signature, extra] = token.split(".");
  if (
    !payload ||
    !signature ||
    extra ||
    !safeEqual(signature, sign(payload, secret))
  )
    throw new Error("Invalid storage token.");
  return JSON.parse(decode(payload)) as T;
}
function encodeVersion(claim: VersionClaim) {
  return b64(JSON.stringify(claim));
}
function decodeVersion(value: string, workspaceId: string): VersionClaim {
  let claim: VersionClaim;
  try {
    claim = JSON.parse(decode(value)) as VersionClaim;
  } catch {
    throw new Error("Invalid immutable object version.");
  }
  if (
    claim.purpose !== "object" ||
    claim.workspaceId !== workspaceId ||
    !claim.key.startsWith(`${STORAGE_PREFIX}/${workspaceId}/`)
  )
    throw new Error("Immutable object scope mismatch.");
  return claim;
}
function decodeGeneratedOutputClaim(
  value: string,
  workspaceId: string,
  secret: string,
): GeneratedOutputClaim {
  try {
    const [payload, signature, extra] = value.split(".");
    if (
      !payload ||
      !signature ||
      extra ||
      !safeEqual(signature, sign(payload, secret))
    )
      throw new Error("Invalid generated output signature.");
    const claim = JSON.parse(decode(payload)) as Partial<GeneratedOutputClaim>;
    const expectedKey =
      typeof claim.jobId === "string" &&
      typeof claim.writeAttemptKey === "string"
        ? `${STORAGE_PREFIX}/${workspaceId}/generated-output/${createHmac(
            "sha256",
            secret,
          )
            .update(
              JSON.stringify([workspaceId, claim.jobId, claim.writeAttemptKey]),
            )
            .digest("hex")}`
        : undefined;
    if (
      claim.purpose !== "generated-output" ||
      claim.workspaceId !== workspaceId ||
      typeof claim.jobId !== "string" ||
      typeof claim.writeAttemptKey !== "string" ||
      typeof claim.key !== "string" ||
      typeof claim.mime !== "string" ||
      !(
        claim.mime === "image/jpeg" ||
        claim.mime === "image/png" ||
        claim.mime === "image/webp" ||
        claim.mime === "video/mp4" ||
        claim.mime === "video/quicktime"
      ) ||
      !Number.isSafeInteger(claim.byteSize) ||
      claim.byteSize! < 1 ||
      claim.byteSize! >
        (claim.mime.startsWith("image/")
          ? 10 * 1024 * 1024
          : 50 * 1024 * 1024) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(claim.jobId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(claim.writeAttemptKey) ||
      typeof claim.checksumSha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(claim.checksumSha256) ||
      typeof claim.requestId !== "string" ||
      claim.requestId.length === 0 ||
      claim.key !== expectedKey
    )
      throw new Error("Invalid generated output scope.");
    return claim as GeneratedOutputClaim;
  } catch {
    throw new Error("Invalid authenticated generated output identity.");
  }
}
function assertWorkspace(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value))
    throw new Error("Invalid workspace identifier.");
}
function canonicalUploadKey(workspaceId: string, uploadId: string) {
  assertWorkspace(workspaceId);
  if (!/^[0-9a-f-]{36}$/i.test(uploadId))
    throw new Error("Invalid upload identifier.");
  return `${STORAGE_PREFIX}/${workspaceId}/uploads/${uploadId}`;
}
function assertTtl(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 900)
    throw new Error("Signed URL lifetime must be at most 15 minutes.");
}
function isNotFound(error: unknown) {
  const code = (
    error as { name?: string; $metadata?: { httpStatusCode?: number } }
  )?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } })
    ?.$metadata?.httpStatusCode;
  return (
    code === "NotFound" ||
    code === "NoSuchKey" ||
    code === "NoSuchUpload" ||
    status === 404
  );
}
function isPrecondition(error: unknown) {
  const code = (
    error as { name?: string; $metadata?: { httpStatusCode?: number } }
  )?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } })
    ?.$metadata?.httpStatusCode;
  return code === "PreconditionFailed" || status === 412;
}

export type S3PrivateStorageConfig = {
  provider?: "s3" | "r2";
  bucket: string;
  region: string;
  sessionSecret: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
  presignSeconds?: number;
  client?: S3Client;
  operationBudget?: MediaReadBudget;
};

type S3PrivateMediaStorage = PrivateObjectStoragePort & {
  resume: NonNullable<PrivateObjectStoragePort["resume"]>;
};

export function createS3PrivateMediaStorage(
  config: S3PrivateStorageConfig,
): S3PrivateMediaStorage {
  if (
    !config.bucket ||
    !config.region ||
    Buffer.byteLength(config.sessionSecret) < 32
  )
    throw new Error(
      "Private media storage requires a bucket, region, and 32-byte session secret.",
    );
  if (
    (config.accessKeyId && !config.secretAccessKey) ||
    (!config.accessKeyId && config.secretAccessKey)
  )
    throw new Error("Both S3 access key fields must be configured together.");
  if (config.endpoint && !/^https:\/\//i.test(config.endpoint))
    throw new Error("The S3-compatible endpoint must use HTTPS.");
  if (config.provider === "r2" && !config.endpoint)
    throw new Error("R2 private media requires its account endpoint.");
  const clientConfig: S3ClientConfig = {
    region: config.provider === "r2" ? "auto" : config.region,
    ...(config.provider === "r2"
      ? {
          requestChecksumCalculation: "WHEN_REQUIRED",
          responseChecksumValidation: "WHEN_REQUIRED",
        }
      : {}),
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
  };
  const s3 = config.client ?? new S3Client(clientConfig);
  const presignSeconds = config.presignSeconds ?? 900;
  assertTtl(presignSeconds);

  function inheritedBudget(
    budget?: MediaReadBudget,
  ): MediaReadBudget | undefined {
    const original = config.operationBudget;
    if (!original) return budget;
    if (!budget) return original;
    return {
      deadlineAtMs: Math.min(original.deadlineAtMs, budget.deadlineAtMs),
      signal: AbortSignal.any([
        ...(original.signal ? [original.signal] : []),
        ...(budget.signal ? [budget.signal] : []),
      ]),
    };
  }
  async function send<T = any>(
    command: any,
    budget?: MediaReadBudget,
  ): Promise<T> {
    return withMediaReadBudget(
      inheritedBudget(budget),
      S3_REQUEST_TIMEOUT_MS,
      async (signal) => {
        const result = await s3.send(command, { abortSignal: signal });
        if (config.provider === "r2")
          delete (result as { VersionId?: string }).VersionId;
        return result as T;
      },
      undefined,
      (result) => {
        const body = (result as { Body?: { destroy?: () => void } })?.Body;
        body?.destroy?.();
      },
    );
  }

  function objectClaim(value: string, workspaceId: string): PrivateObjectClaim {
    if (config.provider === "r2" && value.includes("."))
      return decodeGeneratedOutputClaim(
        value,
        workspaceId,
        config.sessionSecret,
      );
    const claim = decodeVersion(value, workspaceId);
    if (config.provider === "r2" && claim.versionId) throw new R2VersionError();
    return claim;
  }

  async function deleteR2Object(key: string) {
    let responseRequestId: string | undefined;
    const command = new DeleteObjectCommand({
      Bucket: config.bucket,
      Key: key,
    });
    // Capture this command's final successful HTTP response, rather than a
    // shared last-response value that could belong to a concurrent operation.
    command.middlewareStack.add(
      (next) => async (args) => {
        const result = await next(args);
        const response = result.response as {
          statusCode?: number;
          headers?: Record<string, string>;
        };
        if (
          response.statusCode &&
          response.statusCode >= 200 &&
          response.statusCode < 300
        ) {
          responseRequestId =
            response.headers?.["x-amz-request-id"] ||
            response.headers?.["cf-ray"];
        }
        return result;
      },
      { step: "deserialize", priority: "high", name: "r2DeleteReceipt" },
    );
    const result = await send<DeleteObjectCommandOutput>(command);
    const providerRequestId = result.$metadata?.requestId || responseRequestId;
    if (!providerRequestId)
      throw new Error(
        "R2 object deletion did not return a provider request receipt.",
      );
    if (await headObject(key))
      throw new Error("Private object cleanup could not be confirmed.");
    return providerRequestId;
  }

  async function readBody(
    body: unknown,
    maxBytes: number,
    budget?: MediaReadBudget,
  ): Promise<Uint8Array> {
    if (!body || typeof body !== "object" || !(Symbol.asyncIterator in body))
      throw new Error("S3 returned a non-streaming body.");
    const stream = body as AsyncIterable<Uint8Array> & {
      destroy?: (error?: Error) => void;
    };
    return withMediaReadBudget(
      inheritedBudget(budget),
      S3_REQUEST_TIMEOUT_MS,
      async (signal) => {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const item of stream) {
          if (signal.aborted)
            throw new Error("Private media read deadline exhausted.");
          const chunk =
            item instanceof Uint8Array
              ? item
              : new Uint8Array(item as ArrayBuffer);
          size += chunk.byteLength;
          if (size > maxBytes) {
            stream.destroy?.();
            throw new Error("Stored media exceeds the configured byte limit.");
          }
          chunks.push(chunk);
        }
        const output = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          output.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return output;
      },
      () =>
        stream.destroy?.(new Error("Private media read deadline exhausted.")),
    );
  }

  function assertMarkerProgress(
    previous: readonly (string | undefined)[],
    next: readonly (string | undefined)[],
  ) {
    if (next.every((marker, index) => marker === previous[index]))
      throw new Error(
        "S3 returned a truncated page without advancing its marker.",
      );
  }

  async function listMultipartUploads(objectKey: string) {
    const uploads: Array<{ UploadId: string; Key: string }> = [];
    let KeyMarker: string | undefined;
    let UploadIdMarker: string | undefined;
    let more = true;
    while (more) {
      const page = await send<any>(
        new ListMultipartUploadsCommand({
          Bucket: config.bucket,
          Prefix: objectKey,
          KeyMarker,
          UploadIdMarker,
          MaxUploads: 1000,
        }),
      );
      for (const upload of page.Uploads ?? [])
        if (upload.Key === objectKey && upload.UploadId)
          uploads.push({ Key: upload.Key, UploadId: upload.UploadId });
      const nextMarkers = [page.NextKeyMarker, page.NextUploadIdMarker];
      more = page.IsTruncated === true;
      if (more) assertMarkerProgress([KeyMarker, UploadIdMarker], nextMarkers);
      [KeyMarker, UploadIdMarker] = nextMarkers;
    }
    return uploads;
  }

  async function listAllParts(key: string, uploadId: string) {
    const parts: Array<{ PartNumber?: number; ETag?: string; Size?: number }> =
      [];
    let PartNumberMarker: string | undefined;
    let more = true;
    while (more) {
      const page = await send<any>(
        new ListPartsCommand({
          Bucket: config.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker,
          MaxParts: 1000,
        }),
      );
      parts.push(...(page.Parts ?? []));
      const nextPartNumberMarker =
        page.NextPartNumberMarker === undefined
          ? undefined
          : String(page.NextPartNumberMarker);
      more = page.IsTruncated === true;
      if (more) {
        if (
          nextPartNumberMarker === undefined ||
          nextPartNumberMarker === PartNumberMarker
        )
          throw new Error(
            "S3 returned a truncated page without advancing its marker.",
          );
      }
      PartNumberMarker = nextPartNumberMarker;
    }
    return parts;
  }

  async function headObject(
    key: string,
    versionId?: string,
    budget?: MediaReadBudget,
  ) {
    try {
      return await send<any>(
        new HeadObjectCommand({
          Bucket: config.bucket,
          Key: key,
          ...(versionId ? { VersionId: versionId } : {}),
        }),
        budget,
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  function immutableObjectKey(input: {
    workspaceId: string;
    idempotencyKey: string;
  }) {
    assertWorkspace(input.workspaceId);
    if (!input.idempotencyKey || input.idempotencyKey.length > 500)
      throw new Error("A bounded immutable idempotency key is required.");
    const stable = createHash("sha256")
      .update(input.idempotencyKey)
      .digest("hex");
    return `${STORAGE_PREFIX}/${input.workspaceId}/objects/${stable}`;
  }

  async function listObjectVersions(key: string) {
    const entries: Array<{ Key?: string; VersionId?: string }> = [];
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    let more = true;
    while (more) {
      const page = await send<any>(
        new ListObjectVersionsCommand({
          Bucket: config.bucket,
          Prefix: key,
          KeyMarker,
          VersionIdMarker,
          MaxKeys: 1000,
        }),
      );
      entries.push(...(page.Versions ?? []), ...(page.DeleteMarkers ?? []));
      const nextMarkers = [page.NextKeyMarker, page.NextVersionIdMarker];
      more = page.IsTruncated === true;
      if (more) assertMarkerProgress([KeyMarker, VersionIdMarker], nextMarkers);
      [KeyMarker, VersionIdMarker] = nextMarkers;
    }
    return entries.filter((item) => item.Key === key);
  }

  async function deleteObjectVersions(key: string, exactVersionId?: string) {
    // Delete explicit versions and markers only. An unversioned DeleteObject
    // after this loop would create a fresh marker in versioned buckets.
    let providerRequestId: string | undefined;
    for (let pass = 0; pass < 20; pass += 1) {
      const entries = await listObjectVersions(key);
      if (!entries.length) break;
      for (let index = 0; index < entries.length; index += 1000) {
        const objects = entries.slice(index, index + 1000).map((item) => ({
          Key: key,
          ...(item.VersionId ? { VersionId: item.VersionId } : {}),
        }));
        const deleted = await send<any>(
          new DeleteObjectsCommand({
            Bucket: config.bucket,
            Delete: { Objects: objects, Quiet: true },
          }),
        );
        if (deleted.Errors?.length)
          throw new Error(
            "Private object version cleanup could not be confirmed.",
          );
        providerRequestId = deleted.$metadata?.requestId ?? providerRequestId;
      }
    }
    // A previous delete may have succeeded while its response was lost. A
    // version-specific delete is idempotent and gives this retry a real SDK
    // request receipt without creating a delete marker.
    if (!providerRequestId && exactVersionId) {
      const retried = await send<any>(
        new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: {
            Objects: [{ Key: key, VersionId: exactVersionId }],
            Quiet: true,
          },
        }),
      );
      if (retried.Errors?.length)
        throw new Error(
          "Private object version cleanup could not be confirmed.",
        );
      providerRequestId = retried.$metadata?.requestId;
    }
    if ((await listObjectVersions(key)).length || (await headObject(key)))
      throw new Error("Private object version cleanup could not be confirmed.");
    return providerRequestId;
  }

  async function readObject(
    key: string,
    workspaceId: string,
    maxBytes: number,
    versionId?: string,
    expectedGenerated?: GeneratedOutputClaim,
    budget?: MediaReadBudget,
  ) {
    const head = await headObject(key, undefined, budget);
    if (!head || head.Metadata?.workspace !== workspaceId)
      throw new Error("Stored media is not available in this workspace.");
    if (
      !Number.isSafeInteger(head.ContentLength) ||
      head.ContentLength! < 1 ||
      head.ContentLength! > maxBytes
    )
      throw new Error("Stored media exceeds the configured byte limit.");
    const strictR2Identity =
      config.provider === "r2" && Boolean(config.operationBudget);
    if (
      strictR2Identity &&
      (typeof head.ETag !== "string" ||
        head.ETag.length < 1 ||
        head.ETag.length > 256)
    )
      throw new Error("Bounded R2 object read lacks an immutable validator.");
    const result = await send<any>(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(versionId || head.VersionId
          ? { VersionId: versionId ?? head.VersionId }
          : {}),
        ...(config.provider === "r2" &&
        (expectedGenerated || strictR2Identity) &&
        head.ETag
          ? { IfMatch: head.ETag }
          : {}),
      }),
      budget,
    );
    const bytes = await readBody(result.Body, maxBytes, budget);
    if (
      bytes.byteLength !== head.ContentLength ||
      (strictR2Identity && result.ETag !== head.ETag) ||
      (expectedGenerated &&
        (head.ContentLength !== expectedGenerated.byteSize ||
          head.ContentType !== expectedGenerated.mime ||
          head.Metadata?.job !== expectedGenerated.jobId ||
          head.Metadata?.attempt !== expectedGenerated.writeAttemptKey ||
          head.Metadata?.sha256 !== expectedGenerated.checksumSha256 ||
          createHash("sha256").update(bytes).digest("hex") !==
            expectedGenerated.checksumSha256 ||
          result.ContentLength !== expectedGenerated.byteSize ||
          result.ContentType !== expectedGenerated.mime ||
          result.Metadata?.workspace !== workspaceId ||
          result.Metadata?.job !== expectedGenerated.jobId ||
          result.Metadata?.attempt !== expectedGenerated.writeAttemptKey ||
          result.Metadata?.sha256 !== expectedGenerated.checksumSha256 ||
          (result.ETag && result.ETag !== head.ETag)))
    )
      throw new Error("Stored media changed while being verified.");
    return { bytes, versionId: versionId ?? head.VersionId, head };
  }

  async function putImmutable(input: {
    workspaceId: string;
    bytes: Uint8Array;
    contentType: string;
    idempotencyKey?: string;
  }) {
    assertWorkspace(input.workspaceId);
    if (input.bytes.byteLength < 1 || input.bytes.byteLength > 104_857_600)
      throw new Error("Immutable media bytes exceed the configured limit.");
    const checksum = createHash("sha256").update(input.bytes).digest("hex");
    const key = input.idempotencyKey
      ? immutableObjectKey({
          workspaceId: input.workspaceId,
          idempotencyKey: input.idempotencyKey,
        })
      : `${STORAGE_PREFIX}/${input.workspaceId}/objects/${randomUUID()}`;
    try {
      const result = await send<any>(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: input.bytes,
          ContentLength: input.bytes.byteLength,
          ContentType: input.contentType,
          Metadata: { workspace: input.workspaceId, sha256: checksum },
          IfNoneMatch: "*",
        }),
      );
      return {
        objectKey: key,
        objectVersion: encodeVersion({
          purpose: "object",
          workspaceId: input.workspaceId,
          key,
          ...(result.VersionId ? { versionId: result.VersionId } : {}),
        }),
      };
    } catch (error) {
      if (!input.idempotencyKey || !isPrecondition(error)) throw error;
      const head = await headObject(key);
      if (
        !head ||
        head.Metadata?.workspace !== input.workspaceId ||
        head.Metadata?.sha256 !== checksum ||
        head.ContentLength !== input.bytes.byteLength
      )
        throw new Error(
          "Immutable idempotency key was reused with different bytes.",
        );
      return {
        objectKey: key,
        objectVersion: encodeVersion({
          purpose: "object",
          workspaceId: input.workspaceId,
          key,
          ...(head.VersionId ? { versionId: head.VersionId } : {}),
        }),
      };
    }
  }

  return {
    uploadKey(input) {
      assertWorkspace(input.workspaceId);
      if (!/^[0-9a-f-]{36}$/i.test(input.uploadId))
        throw new Error("Invalid upload identifier.");
      return `${STORAGE_PREFIX}/${input.workspaceId}/uploads/${input.uploadId}`;
    },

    async begin(input) {
      const objectKey = canonicalUploadKey(input.workspaceId, input.uploadId);
      const expectedParts = Math.ceil(input.declaredBytes / PART_SIZE);
      if (
        expectedParts < 1 ||
        expectedParts > 20 ||
        input.declaredBytes > 104_857_600
      )
        throw new Error("Upload size does not fit the multipart policy.");
      const created = await send<any>(
        new CreateMultipartUploadCommand({
          Bucket: config.bucket,
          Key: objectKey,
          ContentType: "application/octet-stream",
          Metadata: {
            workspace: input.workspaceId,
            upload: input.uploadId,
            context: input.context,
          },
        }),
      );
      if (!created.UploadId)
        throw new Error("S3 did not create a multipart upload session.");
      const expiresIn = Math.min(
        presignSeconds,
        Math.max(1, Math.ceil((input.expiresAt.getTime() - Date.now()) / 1000)),
      );
      const parts = await Promise.all(
        Array.from({ length: expectedParts }, async (_, index) => {
          const partNumber = index + 1;
          const start = index * PART_SIZE;
          const contentLength = Math.min(
            PART_SIZE,
            input.declaredBytes - start,
          );
          const command = new UploadPartCommand({
            Bucket: config.bucket,
            Key: objectKey,
            UploadId: created.UploadId,
            PartNumber: partNumber,
            ContentLength: contentLength,
          });
          const url = await getSignedUrl(s3, command, {
            expiresIn,
            signableHeaders: new Set(["content-length"]),
          });
          return {
            partNumber,
            url,
            headers: {
              "Content-Type": "application/octet-stream",
            },
          };
        }),
      );
      const claim: SessionClaim = {
        purpose: "upload",
        workspaceId: input.workspaceId,
        uploadId: input.uploadId,
        objectKey,
        multipartUploadId: created.UploadId,
        context: input.context,
        declaredBytes: input.declaredBytes,
        partSize: PART_SIZE,
        expectedParts,
        expiresAt: input.expiresAt.getTime(),
        nonce: randomBytes(32).toString("base64url"),
      };
      const uploadToken = makeToken(claim, config.sessionSecret);
      if (uploadToken.length > MAX_MEDIA_UPLOAD_TOKEN_LENGTH) {
        await send<any>(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: objectKey,
            UploadId: created.UploadId,
          }),
        );
        throw new Error("Multipart upload token exceeds the session limit.");
      }
      const storageOrigin = new URL(parts[0].url).origin;
      if (parts.some((part) => new URL(part.url).origin !== storageOrigin))
        throw new Error("S3 signer returned multiple storage origins.");
      return {
        objectKey,
        multipartUploadId: created.UploadId,
        partSize: PART_SIZE,
        expectedParts,
        parts,
        storageOrigin,
        uploadToken,
        uploadTokenHash: createHash("sha256").update(uploadToken).digest("hex"),
      };
    },

    async resume(input) {
      const objectKey = canonicalUploadKey(input.workspaceId, input.uploadId);
      const expiresAt =
        input.expiresAt instanceof Date
          ? input.expiresAt.getTime()
          : Number.NaN;
      const expectedParts = Math.ceil(input.declaredBytes / PART_SIZE);
      if (
        input.objectKey !== objectKey ||
        typeof input.multipartUploadId !== "string" ||
        input.multipartUploadId.length < 1 ||
        input.multipartUploadId.length > 1_024 ||
        !/^[\x21-\x7e]+$/.test(input.multipartUploadId) ||
        !UPLOAD_CONTEXTS.has(input.context) ||
        !Number.isSafeInteger(input.declaredBytes) ||
        input.declaredBytes < 1 ||
        input.declaredBytes > 104_857_600 ||
        expectedParts < 1 ||
        expectedParts > 20 ||
        input.partSize !== PART_SIZE ||
        input.expectedParts !== expectedParts ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now()
      ) {
        throw new MediaValidationError(
          "invalid_upload_token",
          "Persisted multipart session is invalid or expired.",
        );
      }
      const expiresIn = Math.min(
        presignSeconds,
        Math.floor((expiresAt - Date.now()) / 1000),
      );
      if (expiresIn < 1)
        throw new MediaValidationError(
          "invalid_upload_token",
          "Persisted multipart session is invalid or expired.",
        );
      const parts = await Promise.all(
        Array.from({ length: expectedParts }, async (_, index) => {
          const partNumber = index + 1;
          const start = index * PART_SIZE;
          const contentLength = Math.min(
            PART_SIZE,
            input.declaredBytes - start,
          );
          const command = new UploadPartCommand({
            Bucket: config.bucket,
            Key: objectKey,
            UploadId: input.multipartUploadId,
            PartNumber: partNumber,
            ContentLength: contentLength,
          });
          const url = await getSignedUrl(s3, command, {
            expiresIn,
            signableHeaders: new Set(["content-length"]),
          });
          return {
            partNumber,
            url,
            headers: {
              "Content-Type": "application/octet-stream",
            },
          };
        }),
      );
      const claim: SessionClaim = {
        purpose: "upload",
        workspaceId: input.workspaceId,
        uploadId: input.uploadId,
        objectKey,
        multipartUploadId: input.multipartUploadId,
        context: input.context,
        declaredBytes: input.declaredBytes,
        partSize: PART_SIZE,
        expectedParts,
        expiresAt,
        nonce: randomBytes(32).toString("base64url"),
      };
      const uploadToken = makeToken(claim, config.sessionSecret);
      if (uploadToken.length > MAX_MEDIA_UPLOAD_TOKEN_LENGTH)
        throw new Error("Multipart upload token exceeds the session limit.");
      const storageOrigin = new URL(parts[0]!.url).origin;
      if (parts.some((part) => new URL(part.url).origin !== storageOrigin))
        throw new Error("S3 signer returned multiple storage origins.");
      return {
        objectKey,
        multipartUploadId: input.multipartUploadId,
        partSize: PART_SIZE,
        expectedParts,
        parts,
        storageOrigin,
        uploadToken,
        uploadTokenHash: createHash("sha256").update(uploadToken).digest("hex"),
      };
    },

    async sealAndReadForVerification(input) {
      const claim = parseToken<SessionClaim>(
        input.uploadToken,
        config.sessionSecret,
      );
      if (
        claim.purpose !== "upload" ||
        claim.workspaceId !== input.workspaceId ||
        claim.uploadId !== input.uploadId ||
        claim.objectKey !== input.objectKey ||
        claim.multipartUploadId !== input.multipartUploadId ||
        claim.expiresAt <= Date.now()
      )
        throw new MediaValidationError(
          "invalid_upload_token",
          "Upload token is expired or out of scope.",
        );
      if (
        input.maxBytes < claim.declaredBytes ||
        input.parts.length !== claim.expectedParts
      )
        throw new MediaValidationError(
          "invalid_parts",
          "Multipart manifest does not match the declared upload.",
        );
      const uploaded = await listAllParts(
        input.objectKey,
        input.multipartUploadId,
      ).catch(async (error) => {
        if (!isNotFound(error)) throw error;
        const existing = await headObject(input.objectKey);
        if (
          existing?.Metadata?.workspace === input.workspaceId &&
          existing.Metadata.upload === input.uploadId &&
          existing.ContentLength === claim.declaredBytes
        )
          return null;
        throw error;
      });
      if (uploaded === null) {
        const stored = await readObject(
          input.objectKey,
          input.workspaceId,
          input.maxBytes,
        );
        return {
          bytes: stored.bytes,
          objectVersion: encodeVersion({
            purpose: "object",
            workspaceId: input.workspaceId,
            key: input.objectKey,
            ...(stored.versionId ? { versionId: stored.versionId } : {}),
          }),
        };
      }
      const actual = uploaded.sort(
        (a, b) => (a.PartNumber ?? 0) - (b.PartNumber ?? 0),
      );
      if (
        actual.length !== claim.expectedParts ||
        input.parts.length !== actual.length
      )
        throw new MediaValidationError(
          "invalid_parts",
          "Uploaded part count does not match the declared file.",
        );
      let total = 0;
      for (let index = 0; index < actual.length; index += 1) {
        const part = actual[index];
        const claimed = input.parts[index];
        const expectedSize =
          index === actual.length - 1
            ? claim.declaredBytes - index * claim.partSize
            : claim.partSize;
        if (
          !part.PartNumber ||
          part.PartNumber !== index + 1 ||
          !part.ETag ||
          !claimed ||
          claimed.partNumber !== part.PartNumber ||
          claimed.etag.replaceAll('"', "") !== part.ETag.replaceAll('"', "") ||
          part.Size !== expectedSize
        )
          throw new MediaValidationError(
            "invalid_parts",
            "Uploaded part manifest does not match S3.",
          );
        total += part.Size;
      }
      if (total !== claim.declaredBytes || total > input.maxBytes)
        throw new MediaValidationError(
          "size_mismatch",
          "Multipart total size does not match the upload session.",
        );
      try {
        await send(
          new CompleteMultipartUploadCommand({
            Bucket: config.bucket,
            Key: input.objectKey,
            UploadId: input.multipartUploadId,
            MultipartUpload: {
              Parts: actual.map((part) => ({
                ETag: part.ETag,
                PartNumber: part.PartNumber,
              })),
            },
          }),
        );
      } catch (error) {
        const existing = await headObject(input.objectKey);
        if (
          !existing ||
          existing.Metadata?.workspace !== input.workspaceId ||
          existing.Metadata.upload !== input.uploadId ||
          existing.ContentLength !== claim.declaredBytes
        )
          throw error;
      }
      const stored = await readObject(
        input.objectKey,
        input.workspaceId,
        input.maxBytes,
      );
      if (stored.head.Metadata?.upload !== input.uploadId)
        throw new Error("Completed object does not match this upload.");
      return {
        bytes: stored.bytes,
        objectVersion: encodeVersion({
          purpose: "object",
          workspaceId: input.workspaceId,
          key: input.objectKey,
          ...(stored.versionId ? { versionId: stored.versionId } : {}),
        }),
      };
    },

    async recoverMultipart(input) {
      if (
        !input.objectKey.startsWith(
          `${STORAGE_PREFIX}/${input.workspaceId}/uploads/`,
        )
      )
        throw new Error("Multipart recovery key scope mismatch.");
      if (
        input.declaredBytes < 1 ||
        input.declaredBytes > input.maxBytes ||
        !Number.isSafeInteger(input.partSize) ||
        !Number.isSafeInteger(input.expectedParts)
      )
        throw new Error("Multipart recovery bounds are invalid.");
      const existing = await headObject(input.objectKey);
      if (existing) {
        if (
          existing.Metadata?.workspace !== input.workspaceId ||
          existing.Metadata.upload !== input.uploadId ||
          existing.ContentLength !== input.declaredBytes
        )
          throw new Error(
            "Completed upload object does not match its durable intent.",
          );
        const stored = await readObject(
          input.objectKey,
          input.workspaceId,
          input.maxBytes,
          existing.VersionId,
        );
        return {
          state: "complete" as const,
          bytes: stored.bytes,
          objectVersion: encodeVersion({
            purpose: "object",
            workspaceId: input.workspaceId,
            key: input.objectKey,
            ...(stored.versionId ? { versionId: stored.versionId } : {}),
          }),
        };
      }
      let uploadId = input.multipartUploadId;
      if (!uploadId) {
        const matches = await listMultipartUploads(input.objectKey);
        if (matches.length !== 1) return { state: "incomplete" as const };
        uploadId = matches[0]!.UploadId;
      }
      let parts: Array<{ PartNumber?: number; ETag?: string; Size?: number }>;
      try {
        parts = await listAllParts(input.objectKey, uploadId);
      } catch (error) {
        if (isNotFound(error)) return { state: "incomplete" as const };
        throw error;
      }
      parts.sort((a, b) => (a.PartNumber ?? 0) - (b.PartNumber ?? 0));
      if (parts.length !== input.expectedParts)
        return { state: "incomplete" as const };
      let total = 0;
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        const expectedSize =
          index === parts.length - 1
            ? input.declaredBytes - index * input.partSize
            : input.partSize;
        if (
          part.PartNumber !== index + 1 ||
          !part.ETag ||
          part.Size !== expectedSize
        )
          return { state: "incomplete" as const };
        total += part.Size;
      }
      if (total !== input.declaredBytes || total > input.maxBytes)
        return { state: "incomplete" as const };
      try {
        await send(
          new CompleteMultipartUploadCommand({
            Bucket: config.bucket,
            Key: input.objectKey,
            UploadId: uploadId,
            MultipartUpload: {
              Parts: parts.map((part) => ({
                ETag: part.ETag!,
                PartNumber: part.PartNumber!,
              })),
            },
          }),
        );
      } catch (error) {
        const recovered = await headObject(input.objectKey);
        if (
          !recovered ||
          recovered.Metadata?.workspace !== input.workspaceId ||
          recovered.Metadata.upload !== input.uploadId ||
          recovered.ContentLength !== input.declaredBytes
        )
          throw error;
      }
      const stored = await readObject(
        input.objectKey,
        input.workspaceId,
        input.maxBytes,
      );
      if (stored.head.Metadata?.upload !== input.uploadId)
        throw new Error(
          "Recovered completed object does not match its upload.",
        );
      return {
        state: "complete" as const,
        bytes: stored.bytes,
        objectVersion: encodeVersion({
          purpose: "object",
          workspaceId: input.workspaceId,
          key: input.objectKey,
          ...(stored.versionId ? { versionId: stored.versionId } : {}),
        }),
      };
    },

    async remove(input) {
      assertWorkspace(input.workspaceId);
      if (
        !input.objectKey.startsWith(`${STORAGE_PREFIX}/${input.workspaceId}/`)
      )
        throw new Error("Storage key scope mismatch.");
      const claim = input.objectVersion
        ? objectClaim(input.objectVersion, input.workspaceId)
        : undefined;
      if (claim && claim.key !== input.objectKey)
        throw new Error("Storage key and object version do not match.");
      if (claim?.purpose === "generated-output")
        throw new Error(
          "Generated output cleanup must use its fenced generation storage adapter.",
        );
      let providerRequestId: string | undefined;
      if (input.multipartUploadId) {
        const aborted = await send<any>(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: input.objectKey,
            UploadId: input.multipartUploadId,
          }),
        ).catch((error) => {
          if (!isNotFound(error)) throw error;
          return null;
        });
        providerRequestId = aborted?.$metadata?.requestId ?? providerRequestId;
      }
      const pending = await listMultipartUploads(input.objectKey);
      for (const item of pending) {
        const aborted = await send<any>(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: item.Key,
            UploadId: item.UploadId,
          }),
        ).catch((error) => {
          if (!isNotFound(error)) throw error;
          return null;
        });
        providerRequestId = aborted?.$metadata?.requestId ?? providerRequestId;
      }
      if ((await listMultipartUploads(input.objectKey)).length)
        throw new Error("Multipart upload cleanup could not be confirmed.");
      if (config.provider === "r2") {
        return { providerRequestId: await deleteR2Object(input.objectKey) };
      }
      if (claim) {
        providerRequestId =
          (await deleteObjectVersions(
            claim.key,
            claim.purpose === "object" ? claim.versionId : undefined,
          )) ?? providerRequestId;
      } else {
        providerRequestId =
          (await deleteObjectVersions(input.objectKey)) ?? providerRequestId;
      }
      if (await headObject(input.objectKey))
        throw new Error("Private object cleanup could not be confirmed.");
      return { providerRequestId };
    },

    async issueRead(input) {
      assertWorkspace(input.workspaceId);
      assertTtl(input.ttlSeconds);
      const claim = objectClaim(input.objectVersion, input.workspaceId);
      if (claim.key !== input.objectKey)
        throw new Error("Storage key and object version do not match.");
      if (claim.purpose === "generated-output")
        await readObject(
          claim.key,
          input.workspaceId,
          claim.byteSize,
          undefined,
          claim,
        );
      return getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: claim.key,
          ...(claim.purpose === "object" && claim.versionId
            ? { VersionId: claim.versionId }
            : {}),
        }),
        { expiresIn: input.ttlSeconds },
      );
    },

    putImmutable,

    immutableKey(input) {
      return immutableObjectKey(input);
    },

    async readImmutable(input) {
      assertWorkspace(input.workspaceId);
      if (
        !Number.isSafeInteger(input.maxBytes) ||
        input.maxBytes < 1 ||
        input.maxBytes > 104_857_600
      )
        throw new Error("Invalid read limit.");
      const claim = objectClaim(input.objectVersion, input.workspaceId);
      if (claim.key !== input.objectKey)
        throw new Error("Object version and key do not match.");
      const stored = await readObject(
        claim.key,
        input.workspaceId,
        input.maxBytes,
        claim.purpose === "object" ? claim.versionId : undefined,
        claim.purpose === "generated-output" ? claim : undefined,
      );
      return stored.bytes;
    },

    async readRange(input) {
      assertWorkspace(input.workspaceId);
      const length = input.endInclusive - input.start + 1;
      if (
        !Number.isSafeInteger(input.start) ||
        !Number.isSafeInteger(input.endInclusive) ||
        input.start < 0 ||
        input.endInclusive < input.start ||
        !Number.isSafeInteger(input.maxBytes) ||
        input.maxBytes < 1 ||
        input.maxBytes > 8_388_608 ||
        length > input.maxBytes ||
        !/^[0-9a-f]{64}$/.test(input.expectedChecksumSha256)
      )
        throw new Error("Invalid private media range request.");
      const claim = objectClaim(input.objectVersion, input.workspaceId);
      if (claim.key !== input.objectKey)
        throw new Error("Object version and key do not match.");
      if (claim.purpose === "generated-output") {
        if (
          input.expectedChecksumSha256 !== claim.checksumSha256 ||
          input.endInclusive >= claim.byteSize
        )
          throw new Error("Generated output range identity does not match.");
        const stored = await readObject(
          claim.key,
          input.workspaceId,
          claim.byteSize,
          undefined,
          claim,
          input.budget,
        );
        const bytes = stored.bytes.slice(input.start, input.endInclusive + 1);
        if (bytes.byteLength !== length)
          throw new Error("Generated output range is unavailable.");
        return {
          bytes,
          start: input.start,
          endInclusive: input.endInclusive,
          totalBytes: claim.byteSize,
          objectVersion: input.objectVersion,
          checksumSha256: claim.checksumSha256,
        };
      }
      const head = await headObject(claim.key, claim.versionId, input.budget);
      if (
        !head ||
        head.Metadata?.workspace !== input.workspaceId ||
        (head.Metadata?.sha256 &&
          head.Metadata.sha256 !== input.expectedChecksumSha256) ||
        !Number.isSafeInteger(head.ContentLength) ||
        head.ContentLength < input.endInclusive + 1 ||
        (claim.versionId && head.VersionId !== claim.versionId)
      )
        throw new Error("Verified private media version is unavailable.");
      const result = await send<any>(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: claim.key,
          ...(claim.versionId ? { VersionId: claim.versionId } : {}),
          Range: `bytes=${input.start}-${input.endInclusive}`,
        }),
        input.budget,
      );
      const contentRange =
        typeof result.ContentRange === "string"
          ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(result.ContentRange)
          : null;
      if (
        !contentRange ||
        Number(contentRange[1]) !== input.start ||
        Number(contentRange[2]) !== input.endInclusive ||
        Number(contentRange[3]) !== Number(head.ContentLength) ||
        result.ContentLength !== length ||
        (claim.versionId && result.VersionId !== claim.versionId)
      )
        throw new Error("S3 returned a mismatched private media range.");
      const bytes = await readBody(result.Body, input.maxBytes, input.budget);
      if (bytes.byteLength !== length)
        throw new Error("S3 returned a truncated private media range.");
      return {
        bytes,
        start: input.start,
        endInclusive: input.endInclusive,
        totalBytes: Number(head.ContentLength),
        objectVersion: input.objectVersion,
        checksumSha256: input.expectedChecksumSha256,
      };
    },

    async readRangeImmutable(input) {
      if (
        !Number.isSafeInteger(input.endExclusive) ||
        input.endExclusive <= input.start
      )
        throw new Error("Invalid private media range request.");
      return this.readRange({ ...input, endInclusive: input.endExclusive - 1 });
    },
  };
}

export function createS3PrivateMediaStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  operationBudget?: MediaReadBudget,
): PrivateObjectStoragePort | null {
  const provider = env.CREATIVE_MEDIA_STORAGE_PROVIDER ?? "s3";
  if (provider !== "s3" && provider !== "r2")
    throw new Error("Unknown private media storage provider.");
  if (provider === "r2") {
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
    if (!/^[a-f0-9]{32}$/i.test(accountId))
      throw new Error("Invalid R2 account identifier.");
    return createS3PrivateMediaStorage({
      operationBudget,
      provider,
      bucket,
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      accessKeyId,
      secretAccessKey,
      sessionSecret,
    });
  }
  const bucket = env.CREATIVE_MEDIA_S3_BUCKET;
  const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  const sessionSecret = env.CREATIVE_MEDIA_SESSION_SECRET;
  if (!bucket || !region || !sessionSecret) return null;
  return createS3PrivateMediaStorage({
    operationBudget,
    bucket,
    region,
    sessionSecret,
    endpoint: env.CREATIVE_MEDIA_S3_ENDPOINT,
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    sessionToken: env.AWS_SESSION_TOKEN,
  });
}
