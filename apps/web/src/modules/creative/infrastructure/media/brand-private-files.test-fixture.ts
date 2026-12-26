import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, vi } from "vitest";
import type {
  MediaProbePort,
  PrivateObjectStoragePort,
} from "../../application/media-service";
import { runBoundedDecoderChild } from "./decoded-media-child";
import { inspectDecodedMediaPolicy } from "./decoded-media-policy";

const storageOrigin = "https://storage.test.invalid";
export const sha = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export const unused = (): never => {
  throw new Error("Unexpected media operation");
};

// Controlled single-part object storage. The browser upload adapter is the
// only writer. Both verification and private preview read the persisted file.
export function privateFileStorage(root: string) {
  const objects = new Map<
    string,
    { key: string; token: string; size: number; version?: string }
  >();
  const reads = new Map<string, string>();
  const key = ({
    workspaceId,
    uploadId,
  }: {
    workspaceId: string;
    uploadId: string;
  }) => `creative/private/${workspaceId}/uploads/${uploadId}`;
  const storage: PrivateObjectStoragePort = {
    uploadKey: key,
    async begin(input) {
      const objectKey = key(input);
      const uploadToken = randomUUID();
      objects.set(input.uploadId, {
        key: objectKey,
        token: uploadToken,
        size: input.declaredBytes,
      });
      return {
        objectKey,
        uploadToken,
        uploadTokenHash: sha(uploadToken),
        multipartUploadId: input.uploadId,
        expectedParts: 1,
        partSize: 8388608,
        storageOrigin,
        parts: [
          {
            partNumber: 1,
            url: `${storageOrigin}/${input.uploadId}`,
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
      };
    },
    async sealAndReadForVerification(input) {
      const object = objects.get(input.uploadId);
      if (
        !object ||
        object.key !== input.objectKey ||
        object.token !== input.uploadToken
      )
        throw new Error("Unknown upload");
      const bytes = await readFile(join(root, input.uploadId));
      expect(input.parts).toEqual([{ partNumber: 1, etag: sha(bytes) }]);
      expect(bytes.length).toBe(object.size);
      object.version = sha(bytes);
      return { bytes, objectVersion: object.version };
    },
    async issueRead(input) {
      const id = input.objectKey.split("/").at(-1) ?? "";
      const object = objects.get(id);
      if (
        !object ||
        object.key !== key({ workspaceId: input.workspaceId, uploadId: id }) ||
        object.version !== input.objectVersion
      )
        throw new Error("Wrong object version");
      expect(input.ttlSeconds).toBe(120);
      const location = `${storageOrigin}/preview/${randomUUID()}`;
      reads.set(location, id);
      return location;
    },
    async remove({ objectKey }) {
      for (const [id, object] of objects)
        if (object.key === objectKey) {
          await rm(join(root, id), { force: true });
          objects.delete(id);
        }
      return {};
    },
    putImmutable: unused,
    immutableKey: unused,
    readImmutable: unused,
    readRange: unused,
    readRangeImmutable: unused,
    recoverMultipart: unused,
  };
  vi.stubGlobal("fetch", async (target: string, init?: RequestInit) => {
    const readId = reads.get(target);
    if (readId) return new Response(await readFile(join(root, readId)));
    const destination = new URL(target);
    const id = destination.pathname.slice(1);
    if (
      destination.origin !== storageOrigin ||
      !objects.has(id) ||
      init?.method !== "PUT" ||
      !(init.body instanceof Blob)
    )
      throw new Error("Unexpected transport");
    expect(init.credentials).toBe("omit");
    const bytes = new Uint8Array(await init.body.arrayBuffer());
    await writeFile(join(root, id), bytes, { flag: "wx", mode: 0o600 });
    return new Response(null, { headers: { ETag: sha(bytes) } });
  });
  return storage;
}

const generated = new Set<string>();
// This is a controlled adapter for synthetic inputs. Run the production
// allowlist and full decode without requiring a deployment-specific sandbox.
// Never pass bytes from a caller or a downloaded sample to these processes.
export function fixtureProbe(root: string): MediaProbePort {
  return {
    async inspect(bytes, mime) {
      if (!generated.has(sha(bytes)))
        throw new Error("Only generated fixtures may be decoded");
      const file = join(root, randomUUID());
      await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      try {
        return await inspectDecodedMediaPolicy(
          bytes.length,
          mime,
          (program, args) =>
            runBoundedDecoderChild(
              program,
              args.map((arg) => arg.replace("/input/media", file)),
              {
                cwd: root,
                env: {
                  NODE_ENV: "test",
                  PATH: "/usr/bin:/bin",
                  LANG: "C",
                  LC_ALL: "C",
                  MAGICK_THREAD_LIMIT: "1",
                },
              },
            ),
        );
      } finally {
        await rm(file);
      }
    },
  };
}
export function sample(
  root: string,
  name: string,
  source: string,
  output: string[],
  type: string,
) {
  const dest = join(root, randomUUID());
  execFileSync(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      source,
      "-threads",
      "1",
      ...output,
      dest,
    ],
    { timeout: 10000 },
  );
  const bytes = readFileSync(dest);
  generated.add(sha(bytes));
  return new File([new Uint8Array(bytes)], name, { type });
}
