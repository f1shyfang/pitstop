import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import {
  atomicFixtureJson,
  fixtureR2Bucket,
  fixtureR2Hostname,
  fixtureR2MaxBytes,
  fixtureR2Origin,
  fixtureR2PartBytes,
  fixtureR2Paths,
  fixtureSha256,
  fixtureUploadIdentity,
  readFixtureObject,
  readFixtureObjects,
  withFixtureState,
} from "./fixture-r2-state.mjs";

const xml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const unxml = (value) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
async function bodyBytes(body, max, signal) {
  const chunks = [];
  let size = 0;
  const add = (value) => {
    if (signal?.aborted) throw Error("Aborted fixture R2 body.");
    const length =
      typeof value === "string" ? Buffer.byteLength(value) : value?.byteLength;
    if (!Number.isSafeInteger(length) || size + length > max)
      throw Error("Fixture R2 body exceeds its bound.");
    const copy = Buffer.from(value);
    size += copy.length;
    chunks.push(copy);
  };
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (typeof body === "string" || body instanceof Uint8Array) add(body);
  else if (body[Symbol.asyncIterator])
    for await (const chunk of body) add(chunk);
  else throw Error("Unsupported actual SDK body.");
  return Buffer.concat(chunks, size);
}
function completeParts(bytes) {
  const text = bytes
    .toString("utf8")
    .replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>/, "");
  const match =
    /^<CompleteMultipartUpload(?: xmlns="http:\/\/s3.amazonaws.com\/doc\/2006-03-01\/")?>(.*)<\/CompleteMultipartUpload>$/s.exec(
      text,
    );
  if (!match) throw Error("Unexpected SDK CompleteMultipartUpload XML.");
  const parts = [];
  let remaining = match[1];
  while (remaining) {
    const part =
      /^<Part><ETag>([^<]{1,200})<\/ETag><PartNumber>([1-9][0-9]?)<\/PartNumber><\/Part>/.exec(
        remaining,
      );
    if (!part) throw Error("Unexpected SDK multipart part XML.");
    parts.push({ etag: unxml(part[1]), number: Number(part[2]) });
    remaining = remaining.slice(part[0].length);
  }
  if (
    !parts.length ||
    parts.length > 20 ||
    parts.some((p, index) => p.number !== index + 1)
  )
    throw Error("Unbounded or reordered SDK part manifest.");
  return parts;
}
function response(statusCode, body, headers, signal) {
  const stream = Readable.from(body.length ? [body] : []),
    abort = () => stream.destroy(Error("Aborted fixture R2 response."));
  signal?.addEventListener("abort", abort, { once: true });
  stream.once("close", () => signal?.removeEventListener("abort", abort));
  return { response: { statusCode, headers, body: stream } };
}
function makeFixtureR2Transport(config, recordClient) {
  const manifest = process.env.VERIFY_R2_OBJECTS_PATH;
  if (
    config.endpoint !== fixtureR2Origin ||
    !manifest ||
    !path.isAbsolute(manifest)
  )
    throw Error("Exact owned dummy R2 endpoint required.");
  if (recordClient)
    appendFileSync(
      manifest + ".clients.jsonl",
      JSON.stringify({ endpoint: fixtureR2Origin }) + "\n",
    );
  return {
    async handle(request, options = {}) {
      appendFileSync(
        manifest + ".attempts.jsonl",
        JSON.stringify({
          method: request.method,
          hostname: request.hostname,
          path: request.path,
        }) + "\n",
      );
      if (options.abortSignal?.aborted)
        throw Error("Aborted fixture R2 request.");
      const method = request.method,
        pathname = decodeURIComponent(request.path),
        query = { ...request.query },
        headers = Object.fromEntries(
          Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]),
        );
      if (
        request.hostname !== fixtureR2Hostname ||
        request.protocol !== "https:" ||
        !pathname.startsWith("/" + fixtureR2Bucket + "/") ||
        !["GET", "HEAD", "POST", "PUT", "DELETE"].includes(method)
      )
        throw Error("Unowned controlled R2 request.");
      const paths = fixtureR2Paths(manifest),
        key = pathname.slice(fixtureR2Bucket.length + 2),
        requestId = "fixture-r2-" + randomUUID();
      const outputHeaders = {
        "x-amz-request-id": requestId,
        "cf-ray": requestId,
      };
      const failure = (code, status = 404) =>
        response(
          status,
          Buffer.from(
            `<Error><Code>${code}</Code><RequestId>${requestId}</RequestId></Error>`,
          ),
          outputHeaders,
          options.abortSignal,
        );
      if (method === "POST" && Object.hasOwn(query, "uploads")) {
        const identity = fixtureUploadIdentity(fixtureR2Bucket, key),
          metadata = Object.fromEntries(
            Object.entries(headers)
              .filter(([k]) => k.startsWith("x-amz-meta-"))
              .map(([k, v]) => [k.slice(11), v]),
          );
        if (
          metadata.workspace !== identity.workspaceId ||
          metadata.upload !== identity.uploadId ||
          metadata.context !== "library" ||
          Object.keys(metadata).length !== 3 ||
          headers["content-type"] !== "application/octet-stream"
        )
          throw Error("Original multipart metadata differs.");
        const id = "fixture-mpu-" + randomUUID();
        await withFixtureState(paths, options.abortSignal, (state) => {
          if (readFixtureObjects(paths).some((row) => row.objectKey === key))
            throw Error("Committed fixture object cannot be overwritten.");
          state.uploads[id] = {
            id,
            bucket: fixtureR2Bucket,
            key,
            metadata,
            contentType: headers["content-type"],
            plans: {},
            parts: {},
          };
        });
        return response(
          200,
          Buffer.from(
            `<InitiateMultipartUploadResult><Bucket>${fixtureR2Bucket}</Bucket><Key>${xml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
          ),
          outputHeaders,
          options.abortSignal,
        );
      }
      if (method === "GET" && Object.hasOwn(query, "uploads")) {
        fixtureUploadIdentity(fixtureR2Bucket, query.prefix);
        if (key !== "") throw Error("Unexpected multipart listing path.");
        const values = await withFixtureState(
          paths,
          options.abortSignal,
          (state) => {
            const known = [
              ...Object.values(state.uploads),
              ...Object.values(state.finished),
            ];
            if (!known.some((row) => row.key === query.prefix))
              throw Error("Unknown fixture upload prefix.");
            return Object.values(state.uploads)
              .filter((row) => row.key === query.prefix)
              .map((row) => ({ id: row.id, key: row.key }));
          },
        );
        return response(
          200,
          Buffer.from(
            `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>${values.map((row) => `<Upload><Key>${xml(row.key)}</Key><UploadId>${row.id}</UploadId></Upload>`).join("")}</ListMultipartUploadsResult>`,
          ),
          outputHeaders,
          options.abortSignal,
        );
      }
      if (query.uploadId) {
        fixtureUploadIdentity(fixtureR2Bucket, key);
        const uploadId = query.uploadId;
        if (!/^fixture-mpu-[0-9a-f-]{36}$/.test(uploadId))
          throw Error("Unowned remote multipart identity.");
        if (method === "PUT") {
          const number = Number(query.partNumber),
            bytes = await bodyBytes(
              request.body,
              fixtureR2PartBytes,
              options.abortSignal,
            );
          if (
            !Number.isInteger(number) ||
            number < 1 ||
            number > 20 ||
            bytes.length < 1 ||
            (headers["content-length"] !== undefined &&
              headers["content-length"] !== String(bytes.length))
          )
            throw Error("Actual SDK part body differs.");
          const etag = '"' + fixtureSha256(bytes) + '"';
          await withFixtureState(paths, options.abortSignal, (state) => {
            const upload = state.uploads[uploadId];
            if (!upload || upload.key !== key)
              throw Error("Unknown actual pending upload.");
            const prior = upload.parts[number];
            if (
              prior &&
              (prior.etag !== etag || prior.byteSize !== bytes.length)
            )
              throw Error("An original part cannot change bytes.");
            const dir = path.join(paths.directory, "r2-parts", uploadId);
            mkdirSync(dir, { recursive: true });
            const filepath = path.join(dir, number + ".bin");
            if (!existsSync(filepath))
              writeFileSync(filepath, bytes, { flag: "wx", mode: 0o600 });
            else if (!readFileSync(filepath).equals(bytes))
              throw Error("Original fixture part changed.");
            upload.parts[number] = {
              number,
              etag,
              byteSize: bytes.length,
              filepath,
            };
          });
          return response(
            200,
            Buffer.alloc(0),
            { ...outputHeaders, etag },
            options.abortSignal,
          );
        }
        if (method === "GET") {
          const parts = await withFixtureState(
            paths,
            options.abortSignal,
            (state) => {
              const upload = state.uploads[uploadId];
              if (!upload || upload.key !== key)
                throw Error("Unknown actual pending upload.");
              return Object.values(upload.parts).sort(
                (a, b) => a.number - b.number,
              );
            },
          );
          return response(
            200,
            Buffer.from(
              `<ListPartsResult><IsTruncated>false</IsTruncated>${parts.map((part) => `<Part><PartNumber>${part.number}</PartNumber><ETag>${xml(part.etag)}</ETag><Size>${part.byteSize}</Size></Part>`).join("")}</ListPartsResult>`,
            ),
            outputHeaders,
            options.abortSignal,
          );
        }
        if (method === "POST") {
          const requested = completeParts(
            await bodyBytes(request.body, 16384, options.abortSignal),
          );
          const committed = await withFixtureState(
            paths,
            options.abortSignal,
            (state) => {
              const upload = state.uploads[uploadId];
              if (!upload) {
                if (state.finished[uploadId]?.key === key) return null;
                throw Error("Unknown actual pending upload.");
              }
              if (upload.key !== key)
                throw Error("Original completion key differs.");
              const parts = Object.values(upload.parts).sort(
                (a, b) => a.number - b.number,
              );
              if (
                parts.length !== requested.length ||
                parts.some(
                  (part, index) =>
                    part.number !== requested[index].number ||
                    part.etag !== requested[index].etag ||
                    part.byteSize < 1 ||
                    (index < parts.length - 1 &&
                      part.byteSize !== fixtureR2PartBytes),
                )
              )
                throw Error("Complete differs from actual uploaded parts.");
              const total = parts.reduce((n, part) => n + part.byteSize, 0);
              if (total < 1 || total > fixtureR2MaxBytes)
                throw Error("Completed fixture bytes exceed bound.");
              const chunks = parts.map((part) => {
                const bytes = readFileSync(part.filepath);
                if (
                  bytes.length !== part.byteSize ||
                  '"' + fixtureSha256(bytes) + '"' !== part.etag
                )
                  throw Error("Uploaded part changed.");
                return bytes;
              });
              const bytes = Buffer.concat(chunks, total),
                sha256 = fixtureSha256(bytes),
                objects = readFixtureObjects(paths);
              if (
                objects.length >= 128 ||
                objects.some((row) => row.objectKey === key)
              )
                throw Error("Committed fixture identity already exists.");
              const dir = path.join(paths.directory, "r2-completed");
              mkdirSync(dir, { recursive: true });
              const filepath = path.join(dir, randomUUID() + ".bin");
              writeFileSync(filepath, bytes, { flag: "wx", mode: 0o600 });
              const object = {
                sourceKind: "sdk_multipart",
                committed: true,
                bucket: fixtureR2Bucket,
                objectKey: key,
                workspaceId: upload.metadata.workspace,
                uploadId: upload.metadata.upload,
                metadata: { ...upload.metadata },
                contentType: upload.contentType,
                filepath,
                byteSize: total,
                sha256,
                completionRequestId: requestId,
              };
              atomicFixtureJson(paths.manifest, [...objects, object]);
              state.finished[uploadId] = { key, status: "completed" };
              delete state.uploads[uploadId];
              return object;
            },
          );
          if (!committed) return failure("NoSuchUpload");
          return response(
            200,
            Buffer.from(
              `<CompleteMultipartUploadResult><Bucket>${fixtureR2Bucket}</Bucket><Key>${xml(key)}</Key><ETag>${xml('"' + committed.sha256 + '"')}</ETag></CompleteMultipartUploadResult>`,
            ),
            outputHeaders,
            options.abortSignal,
          );
        }
        if (method === "DELETE") {
          const changed = await withFixtureState(
            paths,
            options.abortSignal,
            (state) => {
              const upload = state.uploads[uploadId];
              if (!upload) {
                if (state.finished[uploadId]?.key === key) return false;
                throw Error("Unknown upload cannot prove absence.");
              }
              if (upload.key !== key)
                throw Error("Original abort key differs.");
              state.finished[uploadId] = { key, status: "aborted" };
              delete state.uploads[uploadId];
              return true;
            },
          );
          return changed
            ? response(204, Buffer.alloc(0), outputHeaders, options.abortSignal)
            : failure("NoSuchUpload");
        }
        throw Error("Unsupported original multipart method.");
      }
      if (method === "DELETE") {
        await withFixtureState(paths, options.abortSignal, (state) => {
          const objects = readFixtureObjects(paths),
            object = objects.find((row) => row.objectKey === key);
          if (
            !object &&
            !Object.values(state.finished).some((row) => row.key === key)
          )
            throw Error("Unknown object cannot prove deletion.");
          if (object) {
            atomicFixtureJson(
              paths.manifest,
              objects.filter((row) => row !== object),
            );
            state.finished["deleted-" + randomUUID()] = {
              key,
              status: "deleted",
            };
          }
        });
        return response(
          204,
          Buffer.alloc(0),
          outputHeaders,
          options.abortSignal,
        );
      }
      if (!["GET", "HEAD"].includes(method))
        throw Error("Unsupported controlled R2 object method.");
      let stored;
      try {
        stored = readFixtureObject(paths, key, query.versionId);
      } catch (error) {
        const known = await withFixtureState(
          paths,
          options.abortSignal,
          (state) =>
            Object.values(state.finished).some(
              (row) => row.key === key && row.status === "deleted",
            ),
        );
        if (known) return failure("NoSuchKey");
        throw error;
      }
      const { object, bytes, etag } = stored;
      if (headers["if-match"] && headers["if-match"] !== etag)
        return failure("PreconditionFailed", 412);
      let body = bytes,
        status = 200;
      const metadata =
        object.sourceKind === "sdk_multipart"
          ? object.metadata
          : {
              workspace: object.workspaceId,
              job: object.jobId,
              attempt: object.writeAttemptKey,
              sha256: object.sha256,
            };
      for (const [name, value] of Object.entries(metadata))
        if (typeof value === "string")
          outputHeaders["x-amz-meta-" + name] = value;
      Object.assign(outputHeaders, {
        etag,
        "content-type": object.contentType ?? "video/mp4",
        "content-length": String(bytes.length),
      });
      if (headers.range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(headers.range);
        if (!match) throw Error("Unsupported fixture range.");
        const start = Number(match[1]),
          end = Math.min(
            Number(match[2] || bytes.length - 1),
            bytes.length - 1,
          );
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end < start ||
          end - start + 1 > 8 * 1024 * 1024
        )
          throw Error("Fixture range exceeds bound.");
        body = bytes.subarray(start, end + 1);
        status = 206;
        outputHeaders["content-range"] =
          `bytes ${start}-${end}/${bytes.length}`;
        outputHeaders["content-length"] = String(body.length);
      }
      appendFileSync(
        manifest + ".reads.jsonl",
        JSON.stringify({ method, path: request.path, statusCode: status }) +
          "\n",
      );
      return response(
        status,
        method === "HEAD" ? Buffer.alloc(0) : body,
        outputHeaders,
        options.abortSignal,
      );
    },
    destroy() {},
  };
}

export function fixtureR2Transport(config) {
  return makeFixtureR2Transport(config, true);
}

/** Only an unchanged URL returned by the actual SDK presigner can enter here. */
export async function fixtureR2PresignedPut(input, init) {
  const url = new URL(input instanceof URL ? input.href : String(input)),
    paths = fixtureR2Paths();
  if (
    url.origin !== fixtureR2Origin ||
    init?.method !== "PUT" ||
    !(init.body instanceof Blob) ||
    init.signal?.aborted
  )
    throw Error("Unowned fixture presigned PUT.");
  const uploadId = url.searchParams.get("uploadId"),
    number = url.searchParams.get("partNumber");
  const actualHeaders = new Headers(init.headers);
  for (const [name, value] of actualHeaders) {
    if (name === "content-type" && value === "application/octet-stream")
      continue;
    if (name === "content-length" && value === String(init.body.size)) continue;
    throw Error("Unplanned presigned part header.");
  }
  const plan = await withFixtureState(paths, init.signal, (state) => {
    const upload = state.uploads[uploadId],
      part = upload?.plans[number];
    if (
      !upload ||
      !part ||
      part.url !== url.href ||
      part.method !== "PUT" ||
      part.contentLength !== init.body.size ||
      Date.now() >= part.expiresAtMs
    )
      throw Error("Presigned part was not issued by actual SDK.");
    return { ...part };
  });
  const bytes = new Uint8Array(await init.body.arrayBuffer());
  if (init.signal?.aborted || bytes.length !== plan.contentLength)
    throw Error("Original part body changed.");
  const result = await makeFixtureR2Transport(
    { endpoint: fixtureR2Origin },
    false,
  ).handle(
    {
      method: "PUT",
      protocol: "https:",
      hostname: fixtureR2Hostname,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: { "content-length": String(bytes.length) },
      body: bytes,
    },
    { abortSignal: init.signal },
  );
  result.response.body.destroy();
  return new Response(null, {
    status: result.response.statusCode,
    headers: result.response.headers,
  });
}
