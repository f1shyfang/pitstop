import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { crc32, deflateSync } from "node:zlib";
import { S3Client } from "@aws-sdk/client-s3";
import type {
  MediaProbePort,
  PrivateObjectStoragePort,
} from "../../application/media-service";
import { createS3PrivateMediaStorage } from "./s3-private-storage";

type Request = Parameters<S3Client["config"]["requestHandler"]["handle"]>[0];
const endpoint =
  "https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com";
const bucket = "synthetic-brand-media";
function requireFixture(value: unknown): asserts value {
  if (!value)
    throw new Error(
      "Controlled Brand media fixture rejected an unexpected operation.",
    );
}
function same(a: Uint8Array, b: Uint8Array) {
  return Buffer.from(a).equals(Buffer.from(b));
}
function pngBytes(gray: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 4; // 8-bit gray with alpha
  function chunk(type: string, bytes: Uint8Array) {
    const output = Buffer.alloc(12 + bytes.length);
    output.writeUInt32BE(bytes.length, 0);
    output.write(type, 4, "ascii");
    output.set(bytes, 8);
    output.writeUInt32BE(
      crc32(output.subarray(4, 8 + bytes.length)),
      8 + bytes.length,
    );
    return output;
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, gray, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function wavBytes(frequency: number) {
  const output = Buffer.alloc(44 + 16000);
  output.write("RIFF", 0);
  output.writeUInt32LE(output.length - 8, 4);
  output.write("WAVEfmt ", 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(8000, 24);
  output.writeUInt32LE(16000, 28);
  output.writeUInt16LE(2, 32);
  output.writeUInt16LE(16, 34);
  output.write("data", 36);
  output.writeUInt32LE(16000, 40);
  for (let sample = 0; sample < 8000; sample++)
    output.writeInt16LE(
      Math.round(1000 * Math.sin((2 * Math.PI * frequency * sample) / 8000)),
      44 + 2 * sample,
    );
  return output;
}

/** Synthetic transport only. No SDK default credential chain, socket or fetch is used. */
export function createBrandMediaBytes(): {
  storage: PrivateObjectStoragePort;
  probe: MediaProbePort;
  put: (url: string, bytes: Uint8Array) => string;
  read: (url: string) => Uint8Array;
  png: Uint8Array;
  black: Uint8Array;
  wav: Uint8Array;
  higher: Uint8Array;
} {
  const image = pngBytes(255),
    black = pngBytes(0),
    audio = wavBytes(440),
    higher = wavBytes(660);
  type ObjectFixture = {
    workspace: string;
    upload: string;
    context: string;
    multipart: string;
    bytes?: Uint8Array;
    etag?: string;
    sealed: boolean;
  };
  const objects = new Map<string, ObjectFixture>();
  const writes = new Map<
    string,
    { path: string; size: number; expires: number }
  >();
  const reads = new Map<string, { path: string; expires: number }>();
  const versions = new Map<string, string>();
  function expiry(url: URL) {
    const stamp = url.searchParams.get("X-Amz-Date");
    requireFixture(stamp && /^\d{8}T\d{6}Z$/.test(stamp));
    return (
      Date.parse(
        `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
      ) + 120_000
    );
  }
  const allowedBytes = (bytes: Uint8Array) =>
    [image, black, audio, higher].some((value) => same(bytes, value));
  const client = new S3Client({
    region: "auto",
    endpoint,
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: {
      accessKeyId: "synthetic-brand-test",
      secretAccessKey: "synthetic-brand-secret-never-live",
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: {
      async handle(request: Request) {
        requireFixture(
          request.protocol === "https:" &&
            request.hostname === new URL(endpoint).hostname,
        );
        requireFixture(
          /^AWS4-HMAC-SHA256 Credential=synthetic-brand-test\//.test(
            request.headers.authorization ?? "",
          ),
        );
        requireFixture(
          Boolean(request.headers["x-amz-date"]) &&
            request.headers.host === new URL(endpoint).hostname,
        );
        const auth = request.headers.authorization ?? "";
        requireFixture(
          /Signature=[0-9a-f]{64}$/.test(auth) &&
            /SignedHeaders=[^,]*host/.test(auth),
        );
        requireFixture(!("versionId" in (request.query ?? {})));
        const match = new RegExp(
          `^/${bucket}/creative/private/([0-9a-f-]{36})/uploads/([0-9a-f-]{36})$`,
          "i",
        ).exec(request.path);
        requireFixture(match);
        const query = request.query ?? {};
        let body: Uint8Array = Buffer.alloc(0);
        let headers: Record<string, string> = {
          "x-amz-request-id": "synthetic-transport",
        };
        if (request.method === "POST" && "uploads" in query) {
          requireFixture(!objects.has(request.path));
          requireFixture(
            request.headers["x-amz-meta-workspace"] === match[1] &&
              request.headers["x-amz-meta-upload"] === match[2],
          );
          const context = request.headers["x-amz-meta-context"];
          requireFixture(typeof context === "string" && context.length > 0);
          const multipart = `fixture-${objects.size + 1}`;
          objects.set(request.path, {
            workspace: match[1],
            upload: match[2],
            context,
            multipart,
            sealed: false,
          });
          body = Buffer.from(
            `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>creative/private/${match[1]}/uploads/${match[2]}</Key><UploadId>${multipart}</UploadId></InitiateMultipartUploadResult>`,
          );
        } else {
          const object = objects.get(request.path);
          requireFixture(object);
          if (request.method === "GET" && "uploadId" in query) {
            requireFixture(
              query.uploadId === object.multipart &&
                object.bytes &&
                object.etag &&
                !object.sealed,
            );
            body = Buffer.from(
              `<ListPartsResult><IsTruncated>false</IsTruncated><Part><PartNumber>1</PartNumber><ETag>${object.etag}</ETag><Size>${object.bytes.length}</Size></Part></ListPartsResult>`,
            );
          } else if (request.method === "POST" && "uploadId" in query) {
            requireFixture(
              query.uploadId === object.multipart &&
                object.bytes &&
                object.etag &&
                !object.sealed,
            );
            requireFixture(
              typeof request.body === "string" &&
                request.body.includes("<PartNumber>1</PartNumber>") &&
                request.body.includes(object.etag.replaceAll('"', "&quot;")),
            );
            object.sealed = true;
            body = Buffer.from(
              `<CompleteMultipartUploadResult><ETag>${object.etag}</ETag></CompleteMultipartUploadResult>`,
            );
          } else if (
            (request.method === "HEAD" || request.method === "GET") &&
            !("uploadId" in query)
          ) {
            requireFixture(object.sealed && object.bytes && object.etag);
            headers = {
              ...headers,
              "content-length": String(object.bytes.length),
              etag: object.etag,
              "x-amz-meta-workspace": object.workspace,
              "x-amz-meta-upload": object.upload,
              "x-amz-meta-context": object.context,
            };
            if (request.method === "GET") body = object.bytes;
          } else requireFixture(false);
        }
        return {
          response: {
            statusCode: 200,
            headers,
            body: Readable.from([Buffer.from(body)]),
          },
        };
      },
    },
  });
  const real = createS3PrivateMediaStorage({
    provider: "r2",
    bucket,
    region: "auto",
    endpoint,
    sessionSecret: "synthetic-brand-session-secret-at-least-32",
    presignSeconds: 120,
    client,
  });
  const storage: PrivateObjectStoragePort = {
    ...real,
    async begin(input) {
      requireFixture(
        input.declaredBytes === image.length ||
          input.declaredBytes === black.length ||
          input.declaredBytes === audio.length,
      );
      const result = await real.begin(input);
      requireFixture(result.parts.length === 1 && result.expectedParts === 1);
      const part = result.parts[0];
      const url = new URL(part.url);
      requireFixture(
        url.origin === endpoint &&
          url.pathname === `/${bucket}/${result.objectKey}` &&
          url.searchParams.get("uploadId") === result.multipartUploadId &&
          url.searchParams.get("partNumber") === "1" &&
          url.searchParams.get("X-Amz-Expires") === "120" &&
          url.searchParams.get("X-Amz-SignedHeaders") ===
            "content-length;host" &&
          /^[0-9a-f]{64}$/.test(
            url.searchParams.get("X-Amz-Signature") ?? "",
          ) &&
          !url.searchParams.has("versionId"),
      );
      writes.set(part.url, {
        path: url.pathname,
        size: input.declaredBytes,
        expires: expiry(url),
      });
      return result;
    },
    async sealAndReadForVerification(input) {
      const result = await real.sealAndReadForVerification(input);
      versions.set(`/${bucket}/${input.objectKey}`, result.objectVersion);
      return result;
    },
    async issueRead(input) {
      requireFixture(
        input.ttlSeconds === 120 &&
          versions.get(`/${bucket}/${input.objectKey}`) === input.objectVersion,
      );
      const url = await real.issueRead(input);
      const parsed = new URL(url);
      const object = objects.get(parsed.pathname);
      requireFixture(
        object?.sealed &&
          parsed.origin === endpoint &&
          parsed.pathname === `/${bucket}/${input.objectKey}` &&
          parsed.searchParams.get("X-Amz-Expires") === "120" &&
          parsed.searchParams.get("X-Amz-SignedHeaders") === "host" &&
          /^[0-9a-f]{64}$/.test(
            parsed.searchParams.get("X-Amz-Signature") ?? "",
          ) &&
          !parsed.searchParams.has("versionId"),
      );
      reads.set(url, { path: parsed.pathname, expires: expiry(parsed) });
      return url;
    },
  };
  return {
    storage,
    png: Uint8Array.from(image),
    black: Uint8Array.from(black),
    wav: Uint8Array.from(audio),
    higher: Uint8Array.from(higher),
    put(url, bytes) {
      const signed = writes.get(url);
      requireFixture(
        signed &&
          Date.now() < signed.expires &&
          bytes.length === signed.size &&
          allowedBytes(bytes),
      );
      const object = objects.get(signed.path);
      requireFixture(
        object &&
          !object.sealed &&
          (!object.bytes || same(object.bytes, bytes)),
      );
      object.bytes = Uint8Array.from(bytes);
      object.etag = `"${createHash("md5").update(bytes).digest("hex")}"`;
      return object.etag;
    },
    read(url) {
      const signed = reads.get(url);
      requireFixture(signed && Date.now() < signed.expires);
      const object = objects.get(signed.path);
      requireFixture(object?.sealed && object.bytes);
      return Uint8Array.from(object.bytes);
    },
    probe: {
      async inspect(bytes, hintedMime) {
        if (
          hintedMime === "image/png" &&
          (same(bytes, image) || same(bytes, black))
        )
          return { kind: "image", mime: "image/png", width: 1, height: 1 };
        if (
          hintedMime === "audio/wav" &&
          (same(bytes, audio) || same(bytes, higher))
        )
          return { kind: "audio", mime: "audio/wav", durationMs: 1000 };
        throw Error(
          "Controlled Brand media probe rejected unknown bytes or MIME.",
        );
      },
    },
  };
}
