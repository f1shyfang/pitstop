import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, DeleteObjectCommand, S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { PrivateObjectStoragePort, UploadContext } from "../../application/media-service";

const STORAGE_PREFIX = "creative/private";
type SessionClaim = { purpose: "upload"; workspaceId: string; uploadId: string; objectKey: string; expiresAt: number };
type VersionClaim = { purpose: "object"; workspaceId: string; key: string; versionId?: string };

function b64(value: Uint8Array | string) { return Buffer.from(value).toString("base64url"); }
function decode(value: string) { return Buffer.from(value, "base64url").toString("utf8"); }
function sign(payload: string, secret: string) { return createHmac("sha256", secret).update(payload).digest("base64url"); }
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
  if (!payload || !signature || extra || !safeEqual(signature, sign(payload, secret))) throw new Error("Invalid storage token.");
  return JSON.parse(decode(payload)) as T;
}
function encodeVersion(claim: VersionClaim) { return b64(JSON.stringify(claim)); }
function decodeVersion(value: string, workspaceId: string): VersionClaim {
  let claim: VersionClaim;
  try { claim = JSON.parse(decode(value)) as VersionClaim; } catch { throw new Error("Invalid immutable object version."); }
  if (claim.purpose !== "object" || claim.workspaceId !== workspaceId || !claim.key.startsWith(`${STORAGE_PREFIX}/${workspaceId}/`)) throw new Error("Immutable object scope mismatch.");
  return claim;
}
function assertWorkspace(value: string) {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new Error("Invalid workspace identifier.");
}
function assertTtl(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 900) throw new Error("Signed URL lifetime must be at most 15 minutes.");
}

export type S3PrivateStorageConfig = {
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
};

export function createS3PrivateMediaStorage(config: S3PrivateStorageConfig): PrivateObjectStoragePort {
  if (!config.bucket || !config.region || Buffer.byteLength(config.sessionSecret) < 32) throw new Error("Private media storage requires a bucket, region, and 32-byte session secret.");
  if ((config.accessKeyId && !config.secretAccessKey) || (!config.accessKeyId && config.secretAccessKey)) throw new Error("Both S3 access key fields must be configured together.");
  if (config.endpoint && !/^https:\/\//i.test(config.endpoint)) throw new Error("The S3-compatible endpoint must use HTTPS.");
  const clientConfig: S3ClientConfig = {
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: config.forcePathStyle ?? true } : {}),
    ...(config.accessKeyId && config.secretAccessKey ? { credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}) } } : {}),
  };
  const s3 = config.client ?? new S3Client(clientConfig);
  const presignSeconds = config.presignSeconds ?? 900;
  assertTtl(presignSeconds);

  async function readBody(body: unknown, maxBytes: number): Promise<Uint8Array> {
    if (!body || typeof body !== "object" || !(Symbol.asyncIterator in body)) throw new Error("S3 returned a non-streaming body.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const item of body as AsyncIterable<Uint8Array>) {
      const chunk = item instanceof Uint8Array ? item : new Uint8Array(item as ArrayBuffer);
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error("Stored media exceeds the configured byte limit.");
      chunks.push(chunk);
    }
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
  }

  async function putImmutable(input: { workspaceId: string; bytes: Uint8Array; contentType: string }) {
    assertWorkspace(input.workspaceId);
    if (input.bytes.byteLength < 1 || input.bytes.byteLength > 104_857_600) throw new Error("Immutable media bytes exceed the configured limit.");
    const key = `${STORAGE_PREFIX}/${input.workspaceId}/objects/${randomUUID()}`;
    const result = await s3.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: input.bytes, ContentLength: input.bytes.byteLength, ContentType: input.contentType, IfNoneMatch: "*" }));
    return { objectKey: key, objectVersion: encodeVersion({ purpose: "object", workspaceId: input.workspaceId, key, ...(result.VersionId ? { versionId: result.VersionId } : {}) }) };
  }

  return {
    uploadKey(input) {
      assertWorkspace(input.workspaceId);
      if (!/^[0-9a-f-]{36}$/i.test(input.uploadId)) throw new Error("Invalid upload identifier.");
      return `${STORAGE_PREFIX}/${input.workspaceId}/uploads/${input.uploadId}`;
    },

    async begin(input: { workspaceId: string; uploadId: string; context: UploadContext; declaredBytes: number; expiresAt: Date }) {
      assertWorkspace(input.workspaceId);
      const objectKey = this.uploadKey({ workspaceId: input.workspaceId, uploadId: input.uploadId });
      const ttl = Math.max(1, Math.min(presignSeconds, Math.ceil((input.expiresAt.getTime() - Date.now()) / 1000)));
      if (ttl <= 0) throw new Error("Upload session is expired.");
      const { url, fields } = await createPresignedPost(s3, {
        Bucket: config.bucket,
        Key: objectKey,
        Expires: ttl,
        Conditions: [["content-length-range", 1, input.declaredBytes]],
        Fields: { "x-amz-meta-workspace": input.workspaceId, "x-amz-meta-upload": input.uploadId },
      });
      const uploadToken = makeToken({ purpose: "upload", workspaceId: input.workspaceId, uploadId: input.uploadId, objectKey, expiresAt: input.expiresAt.getTime() } satisfies SessionClaim, config.sessionSecret);
      return { objectKey, uploadUrl: url, uploadMethod: "POST" as const, uploadFields: fields, uploadToken };
    },

    async sealAndReadForVerification(input) {
      const claim = parseToken<SessionClaim>(input.uploadToken, config.sessionSecret);
      if (claim.purpose !== "upload" || claim.workspaceId !== input.workspaceId || claim.objectKey !== input.objectKey || claim.expiresAt <= Date.now()) throw new Error("Upload token is expired or out of scope.");
      const head = await s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: input.objectKey }));
      if (!Number.isSafeInteger(head.ContentLength) || head.ContentLength! < 1 || head.ContentLength! > input.maxBytes) throw new Error("Uploaded object is outside the allowed size range.");
      if (head.Metadata?.workspace !== input.workspaceId || head.Metadata?.upload !== claim.uploadId) throw new Error("Uploaded object metadata does not match the session.");
      const source = await s3.send(new GetObjectCommand({ Bucket: config.bucket, Key: input.objectKey, ...(head.VersionId ? { VersionId: head.VersionId } : {}) }));
      const bytes = await readBody(source.Body, input.maxBytes);
      if (bytes.byteLength !== head.ContentLength) throw new Error("Uploaded object changed during verification.");
      const promoted = await putImmutable({ workspaceId: input.workspaceId, bytes, contentType: "application/octet-stream" });
      await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: input.objectKey }));
      return { bytes, objectVersion: promoted.objectVersion };
    },

    async remove(input) {
      assertWorkspace(input.workspaceId);
      if (!input.objectKey.startsWith(`${STORAGE_PREFIX}/${input.workspaceId}/`)) throw new Error("Storage key scope mismatch.");
      await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: input.objectKey }));
      if (input.objectVersion) {
        const claim = decodeVersion(input.objectVersion, input.workspaceId);
        await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: claim.key, ...(claim.versionId ? { VersionId: claim.versionId } : {}) }));
      }
    },

    async issueRead(input) {
      assertWorkspace(input.workspaceId);
      assertTtl(input.ttlSeconds);
      const claim = decodeVersion(input.objectVersion, input.workspaceId);
      if (!input.objectKey.startsWith(`${STORAGE_PREFIX}/${input.workspaceId}/uploads/`) && !input.objectKey.startsWith(`${STORAGE_PREFIX}/${input.workspaceId}/objects/`)) throw new Error("Storage key scope mismatch.");
      return getSignedUrl(s3, new GetObjectCommand({ Bucket: config.bucket, Key: claim.key, ...(claim.versionId ? { VersionId: claim.versionId } : {}) }), { expiresIn: input.ttlSeconds });
    },

    async putImmutable,

    async readImmutable(input) {
      assertWorkspace(input.workspaceId);
      if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > 104_857_600) throw new Error("Invalid read limit.");
      const claim = decodeVersion(input.objectVersion, input.workspaceId);
      if (claim.key !== input.objectKey) throw new Error("Object version and key do not match.");
      const result = await s3.send(new GetObjectCommand({ Bucket: config.bucket, Key: claim.key, ...(claim.versionId ? { VersionId: claim.versionId } : {}) }));
      return readBody(result.Body, input.maxBytes);
    },
  };
}

export function createS3PrivateMediaStorageFromEnv(env: NodeJS.ProcessEnv = process.env): PrivateObjectStoragePort | null {
  const bucket = env.CREATIVE_MEDIA_S3_BUCKET;
  const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  const sessionSecret = env.CREATIVE_MEDIA_SESSION_SECRET;
  if (!bucket || !region || !sessionSecret) return null;
  return createS3PrivateMediaStorage({ bucket, region, sessionSecret, endpoint: env.CREATIVE_MEDIA_S3_ENDPOINT, accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN });
}
