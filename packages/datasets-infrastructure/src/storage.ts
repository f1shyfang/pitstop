import { randomUUID } from "node:crypto";
import {
  constants,
  createReadStream,
  createWriteStream,
  type Dirent,
} from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DatasetError } from "@repo/datasets";

export interface ObjectStore {
  put(key: string, data: Uint8Array, type?: string): Promise<void>;
  bytes(key: string): Promise<Uint8Array>;
  size(key: string): Promise<number>;
  copy(from: string, to: string): Promise<void>;
  remove(key: string): Promise<void>;
  list(prefix: string): Promise<Array<{ key: string; modifiedAt: Date }>>;
  stream(
    key: string,
    range?: { start: number; end: number },
  ): Promise<ReadableStream<Uint8Array>>;
  uploadUrl?(key: string, type: string, bytes: number): Promise<string>;
  receive?(
    key: string,
    body: ReadableStream<Uint8Array>,
    limit: number,
  ): Promise<void>;
}
export function localStore(root: string): ObjectStore {
  const base = resolve(root);
  const path = (key: string) => {
    if (!/^[a-zA-Z0-9/_\-.]+$/.test(key)) throw new Error("Invalid object key");
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new Error("Invalid object key");
    return p;
  };
  return {
    async put(key, data) {
      const p = path(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data, { flag: "wx", mode: 0o600 });
    },
    bytes: (key) => readFile(path(key)),
    size: async (key) => (await stat(path(key))).size,
    async copy(from, to) {
      await mkdir(dirname(path(to)), { recursive: true });
      await copyFile(path(from), path(to), constants.COPYFILE_EXCL);
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
    async list(prefix) {
      const objects: Array<{ key: string; modifiedAt: Date }> = [];
      async function walk(key: string) {
        let entries: Dirent[];
        try {
          entries = await readdir(path(key), { withFileTypes: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        for (const entry of entries) {
          const child = `${key}/${entry.name}`;
          if (entry.isDirectory()) await walk(child);
          else if (entry.isFile())
            objects.push({
              key: child,
              modifiedAt: (await stat(path(child))).mtime,
            });
        }
      }
      await walk(prefix.replace(/\/$/, ""));
      return objects;
    },
    async stream(key, range) {
      return Readable.toWeb(
        createReadStream(path(key), range),
      ) as ReadableStream<Uint8Array>;
    },
    async receive(key, body, limit) {
      const temp = path(`${key}.${randomUUID()}.part`);
      await mkdir(dirname(temp), { recursive: true });
      let length = 0;
      try {
        await pipeline(
          Readable.fromWeb(body as never),
          new Transform({
            transform(chunk, _encoding, callback) {
              length += chunk.length;
              callback(
                length > limit
                  ? new DatasetError(
                      "UPLOAD_TOO_LARGE",
                      413,
                      "Upload exceeds declared size.",
                    )
                  : null,
                chunk,
              );
            },
          }),
          createWriteStream(temp, { flags: "wx", mode: 0o600 }),
        );
        if (length !== limit)
          throw new DatasetError(
            "SIZE_MISMATCH",
            422,
            "Upload size differs from declaration.",
          );
        try {
          await copyFile(temp, path(key), constants.COPYFILE_EXCL);
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "EEXIST" ||
            (await stat(path(key))).size !== limit
          )
            throw error;
        }
      } finally {
        await rm(temp, { force: true });
      }
    },
  };
}
export function s3Store(options: {
  bucket: string;
  region: string;
  endpoint?: string;
}): ObjectStore {
  const client = new S3Client({
    region: options.region,
    endpoint: options.endpoint,
    forcePathStyle: Boolean(options.endpoint),
  });
  const input = (Key: string) => ({ Bucket: options.bucket, Key });
  return {
    async put(key, data, type) {
      await client.send(
        new PutObjectCommand({
          ...input(key),
          Body: data,
          ContentType: type,
          IfNoneMatch: "*",
        }),
      );
    },
    async bytes(key) {
      const r = await client.send(new GetObjectCommand(input(key)));
      if (!r.Body) throw new Error("Missing object body");
      return r.Body.transformToByteArray();
    },
    async size(key) {
      return (
        (await client.send(new HeadObjectCommand(input(key)))).ContentLength ??
        0
      );
    },
    async copy(from, to) {
      const source = await client.send(new HeadObjectCommand(input(from)));
      await client.send(
        new CopyObjectCommand({
          ...input(to),
          CopySource: `${options.bucket}/${from.split("/").map(encodeURIComponent).join("/")}`,
          CopySourceIfMatch: source.ETag,
        }),
      );
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand(input(key)));
    },
    async list(prefix) {
      const objects: Array<{ key: string; modifiedAt: Date }> = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: options.bucket,
            Prefix: `${prefix.replace(/\/$/, "")}/`,
            ContinuationToken: token,
          }),
        );
        for (const entry of page.Contents ?? [])
          if (entry.Key)
            objects.push({
              key: entry.Key,
              modifiedAt: entry.LastModified ?? new Date(0),
            });
        token = page.NextContinuationToken;
      } while (token);
      return objects;
    },
    async stream(key, range) {
      const r = await client.send(
        new GetObjectCommand({
          ...input(key),
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        }),
      );
      if (!r.Body) throw new Error("Missing object body");
      return r.Body.transformToWebStream() as ReadableStream<Uint8Array>;
    },
    uploadUrl: (key, type, bytes) =>
      getSignedUrl(
        client,
        new PutObjectCommand({
          ...input(key),
          ContentType: type,
          ContentLength: bytes,
        }),
        { expiresIn: 900 },
      ),
  };
}
export function parseRange(header: string | null, size: number) {
  if (!header) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2]))
    throw new DatasetError("INVALID_RANGE", 416, "Invalid byte range.");
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  )
    throw new DatasetError("INVALID_RANGE", 416, "Range not satisfiable.");
  return { start, end };
}
