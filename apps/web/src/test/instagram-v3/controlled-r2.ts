import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { S3Client } from "@aws-sdk/client-s3";
import type { MediaReadBudget } from "@/modules/creative/infrastructure/media/read-budget";
import { createS3PrivateMediaStorage } from "@/modules/creative/infrastructure/media/s3-private-storage";

const endpoint = `https://${"0".repeat(32)}.r2.cloudflarestorage.com`;
export function createControlledInstagramR2() {
  type ObjectRow = {
    bytes: Uint8Array;
    meta: Record<string, string>;
    etag: string;
  };
  const objects = new Map<string, ObjectRow>(),
    uploads = new Map<
      string,
      {
        key: string;
        meta: Record<string, string>;
        parts: Map<number, Uint8Array>;
      }
    >();
  const calls: Array<{ method: string; path: string }> = [];
  let serial = 0;
  let afterNextObjectBody: (() => Promise<void>) | undefined;
  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId: "controlled-access",
      secretAccessKey: "controlled-secret",
    },
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: {
      async handle(r: {
        method: string;
        hostname: string;
        protocol: string;
        path: string;
        query?: Record<string, string>;
        headers: Record<string, string>;
      }) {
        if (
          r.hostname !== new URL(endpoint).hostname ||
          r.protocol !== "https:" ||
          !r.path.startsWith("/slowlane-verify-fixture/")
        )
          throw new Error("uncontrolled_sdk_origin_or_bucket");
        calls.push({ method: r.method, path: r.path });
        const key = r.path.replace(/^\/slowlane-verify-fixture\//, "");
        let statusCode = 200,
          headers: Record<string, string> = {
            "cf-ray": "controlled-" + ++serial,
          },
          body: Uint8Array | string = "";
        if (r.method === "POST" && r.query && "uploads" in r.query) {
          const id = "controlled-multipart-" + serial;
          const meta = Object.fromEntries(
            Object.entries(r.headers)
              .filter(([k]) => k.startsWith("x-amz-meta-"))
              .map(([k, v]) => [k.slice(11), v]),
          );
          uploads.set(id, { key, meta, parts: new Map() });
          body = `<InitiateMultipartUploadResult><Bucket>private-bucket</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`;
        } else if (r.method === "GET" && r.query && "uploads" in r.query) {
          body = `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>${[
            ...uploads,
          ]
            .filter(
              ([, u]) => !r.query?.prefix || u.key.startsWith(r.query.prefix),
            )
            .map(
              ([id, u]) =>
                `<Upload><Key>${u.key}</Key><UploadId>${id}</UploadId></Upload>`,
            )
            .join("")}</ListMultipartUploadsResult>`;
        } else if (r.method === "DELETE") {
          if (r.query?.uploadId) {
            if (uploads.delete(r.query.uploadId)) statusCode = 204;
            else {
              statusCode = 404;
              body = "<Error><Code>NoSuchUpload</Code></Error>";
            }
          } else {
            objects.delete(key);
            statusCode = 204;
          }
        } else if (r.method === "GET" && r.query?.uploadId) {
          const u = uploads.get(r.query.uploadId);
          if (!u) throw new Error("unknown_mpu");
          body = `<ListPartsResult><IsTruncated>false</IsTruncated>${[...u.parts].map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><ETag>controlled-etag-${n}</ETag><Size>${b.byteLength}</Size></Part>`).join("")}</ListPartsResult>`;
        } else if (r.method === "POST" && r.query?.uploadId) {
          const u = uploads.get(r.query.uploadId);
          if (!u) throw new Error("unknown_mpu");
          const bytes = Uint8Array.from(
            Buffer.concat(
              [...u.parts.entries()]
                .sort(([a], [b]) => a - b)
                .map(([, b]) => Buffer.from(b)),
            ),
          );
          objects.set(key, {
            bytes,
            meta: u.meta,
            etag: '"controlled-object-' + serial + '"',
          });
          uploads.delete(r.query.uploadId);
          body = `<CompleteMultipartUploadResult><ETag>controlled-complete-${serial}</ETag></CompleteMultipartUploadResult>`;
        } else if (r.method === "HEAD" || r.method === "GET") {
          const object = objects.get(key);
          if (!object) {
            statusCode = 404;
            body = "<Error><Code>NoSuchKey</Code></Error>";
          } else {
            headers["content-type"] = "video/mp4";
            headers["content-length"] = String(object.bytes.byteLength);
            headers.etag = object.etag;
            for (const [k, v] of Object.entries(object.meta))
              headers["x-amz-meta-" + k] = v;
            if (r.method === "GET") {
              const m = /^bytes=(\d+)-(\d+)$/.exec(r.headers.range ?? "");
              if (m) {
                statusCode = 206;
                body = object.bytes.slice(Number(m[1]), Number(m[2]) + 1);
                headers["content-length"] = String(body.byteLength);
                headers["content-range"] =
                  `bytes ${m[1]}-${m[2]}/${object.bytes.byteLength}`;
              } else body = object.bytes;
            }
          }
        } else throw new Error("uncontrolled_sdk_" + r.method);
        return {
          response: {
            statusCode,
            headers,
            body: Readable.from(
              (async function* () {
                yield Buffer.from(body);
                if (
                  r.method === "GET" &&
                  !r.query?.uploadId &&
                  !(r.query && "uploads" in r.query)
                ) {
                  const after = afterNextObjectBody;
                  afterNextObjectBody = undefined;
                  await after?.();
                }
              })(),
            ),
          },
        };
      },
    },
  });
  const transport: typeof fetch = async (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    if (
      u.origin !== endpoint ||
      init?.method !== "PUT" ||
      !(init.body instanceof Blob)
    )
      throw new Error("uncontrolled_global_http");
    const upload = uploads.get(u.searchParams.get("uploadId") ?? "");
    if (!upload || u.pathname !== `/slowlane-verify-fixture/${upload.key}`)
      throw new Error("unbound_signed_part");
    const n = Number(u.searchParams.get("partNumber"));
    upload.parts.set(n, new Uint8Array(await init.body.arrayBuffer()));
    calls.push({ method: "PUT", path: u.pathname });
    return new Response(null, {
      status: 200,
      headers: { etag: `controlled-etag-${n}` },
    });
  };
  return {
    transport,
    calls,
    sdkRequestHandler: client.config.requestHandler,
    afterNextObjectBody(run: () => Promise<void>) {
      if (afterNextObjectBody)
        throw new Error("controlled_body_hook_already_pending");
      afterNextObjectBody = run;
    },
    corruptObjectKeepingMetadataAndValidator(objectKey: string) {
      const row = objects.get(objectKey);
      if (!row || row.bytes.byteLength < 1)
        throw new Error("actual_stored_object_required");
      const original = Uint8Array.from(row.bytes),
        corrupt = Uint8Array.from(row.bytes);
      corrupt[0] ^= 1;
      row.bytes = corrupt;
      return () => {
        row.bytes = Uint8Array.from(original);
      };
    },
    createStorage: (operationBudget?: MediaReadBudget) =>
      createS3PrivateMediaStorage({
        provider: "r2",
        bucket: "slowlane-verify-fixture",
        region: "auto",
        endpoint,
        sessionSecret: "slowlane-fixture-session-secret-0123456789",
        client,
        operationBudget,
      }),
    async loadProducedObject(manifestPath: string) {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      if (!Array.isArray(manifest) || manifest.length !== 1)
        throw new Error("actual_producer_manifest_required");
      const m = manifest[0],
        bytes = Uint8Array.from(await readFile(m.filepath));
      if (
        m.bucket !== "slowlane-verify-fixture" ||
        bytes.byteLength !== m.byteSize ||
        createHash("sha256").update(bytes).digest("hex") !== m.sha256
      )
        throw new Error("actual_producer_object_changed");
      objects.set(m.objectKey, {
        bytes,
        meta: {
          workspace: m.workspaceId,
          job: m.jobId,
          attempt: m.writeAttemptKey,
          sha256: m.sha256,
        },
        etag: `"${m.sha256}"`,
      });
      return m;
    },
  };
}
