import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

/** Raw HTTP boundary only. The real AWS SDK serializes and parses every call. */
export function fixtureR2Transport(config) {
  const account = "0".repeat(32);
  const endpoint = `https://${account}.r2.cloudflarestorage.com`;
  const manifest = process.env.VERIFY_R2_OBJECTS_PATH;
  if (config.endpoint !== endpoint || !manifest || !path.isAbsolute(manifest))
    throw Error("The isolated R2 transport requires its exact owned endpoint.");
  appendFileSync(
    `${manifest}.clients.jsonl`,
    `${JSON.stringify({ endpoint })}\n`,
  );
  return {
    async handle(request, options = {}) {
      appendFileSync(
        `${manifest}.attempts.jsonl`,
        `${JSON.stringify({ method: request.method, hostname: request.hostname, path: request.path })}\n`,
      );
      if (options.abortSignal?.aborted) throw Error("Aborted fixture R2 read.");
      if (
        request.hostname !== `${account}.r2.cloudflarestorage.com` ||
        !["GET", "HEAD"].includes(request.method)
      )
        throw Error("Unexpected controlled R2 request.");
      const objects = JSON.parse(readFileSync(manifest, "utf8"));
      const object = objects.find(
        (entry) =>
          `/${entry.bucket}/${entry.objectKey}` ===
          decodeURIComponent(request.path),
      );
      if (!object) throw Error("Unknown controlled R2 object.");
      const ownedDirectory = `${realpathSync(path.dirname(manifest))}/producer-fixtures/`;
      const filepath = realpathSync(object.filepath);
      if (!filepath.startsWith(ownedDirectory))
        throw Error("Controlled R2 bytes escaped owned fixture storage.");
      const bytes = readFileSync(filepath);
      if (
        bytes.length !== object.byteSize ||
        createHash("sha256").update(bytes).digest("hex") !== object.sha256
      )
        throw Error("Controlled R2 immutable bytes changed.");
      const etag = `"${object.sha256}"`;
      if (request.headers["if-match"] && request.headers["if-match"] !== etag)
        throw Error("Controlled R2 validator changed.");
      let body = bytes;
      let statusCode = 200;
      const headers = {
        etag,
        "content-type": "video/mp4",
        "content-length": String(bytes.length),
        "x-amz-request-id": `fixture-read-${randomUUID()}`,
        "x-amz-meta-workspace": object.workspaceId,
        "x-amz-meta-job": object.jobId,
        "x-amz-meta-attempt": object.writeAttemptKey,
        "x-amz-meta-sha256": object.sha256,
      };
      if (request.headers.range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
        if (!match) throw Error("Unsupported controlled R2 range.");
        const start = Number(match[1]);
        const end = Math.min(
          Number(match[2] || bytes.length - 1),
          bytes.length - 1,
        );
        if (start < 0 || end < start || end - start + 1 > 8 * 1024 * 1024)
          throw Error("Controlled R2 range exceeds its bound.");
        body = bytes.subarray(start, end + 1);
        statusCode = 206;
        headers["content-range"] = `bytes ${start}-${end}/${bytes.length}`;
        headers["content-length"] = String(body.length);
      }
      appendFileSync(
        `${manifest}.reads.jsonl`,
        `${JSON.stringify({ method: request.method, path: request.path, statusCode })}\n`,
      );
      const stream = Readable.from(request.method === "HEAD" ? [] : [body]);
      const abort = () => stream.destroy(new Error("Aborted fixture R2 body."));
      options.abortSignal?.addEventListener("abort", abort, { once: true });
      stream.once("close", () =>
        options.abortSignal?.removeEventListener("abort", abort),
      );
      return { response: { statusCode, headers, body: stream } };
    },
    destroy() {},
  };
}
