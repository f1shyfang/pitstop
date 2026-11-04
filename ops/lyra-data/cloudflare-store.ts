import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ObjectStore } from "../../packages/datasets-infrastructure/src/storage";

/** CLI-only adapter using an existing Wrangler login; production keeps S3. */
export async function cloudflareStore(
  account: string,
  bucket: string,
  loginFile: string,
  workspace: string,
): Promise<ObjectStore> {
  if (!/^[a-f0-9]{32}$/.test(account) || !/^[a-z0-9-]+$/.test(bucket))
    throw new Error("Invalid R2 target");
  const login = await readFile(loginFile, "utf8");
  const token = login.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
  if (!token) throw new Error("An existing Wrangler login is required");
  const objectUrl = (key: string) => {
    if (!key.startsWith(`${workspace}/`) || !/^[a-zA-Z0-9/_\-.]+$/.test(key))
      throw new Error("Object is outside the admitted workspace");
    return `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${key}`;
  };
  const request = async (
    key: string,
    method: string,
    data?: Uint8Array,
    type?: string,
  ) => {
    const response = await fetch(objectUrl(key), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(type ? { "Content-Type": type } : {}),
      },
      ...(data ? { body: Buffer.from(data) } : {}),
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok && response.status !== 404)
      throw new Error(`R2 ${method} failed (${response.status})`);
    return response;
  };
  const bytes = async (key: string) => {
    const response = await request(key, "GET");
    if (response.status === 404) throw new Error("Source object is missing");
    return new Uint8Array(await response.arrayBuffer());
  };
  const unsupported = async (): Promise<never> => {
    throw new Error(
      "This admission adapter only reads and writes immutable corpus sources",
    );
  };
  return {
    async put(key, data, type) {
      const hash = createHash("sha256").update(data).digest("hex");
      if (!key.endsWith(`/source-${hash}.jsonl`))
        throw new Error("Source key does not match its bytes");
      const existing = await request(key, "GET");
      if (existing.status !== 404) {
        const previous = new Uint8Array(await existing.arrayBuffer());
        if (createHash("sha256").update(previous).digest("hex") !== hash)
          throw new Error("Existing source object changed");
        return;
      }
      await request(key, "PUT", data, type);
      if (
        createHash("sha256")
          .update(await bytes(key))
          .digest("hex") !== hash
      )
        throw new Error("Source upload verification failed");
    },
    bytes,
    size: async (key) => (await bytes(key)).byteLength,
    async stream(key, range) {
      const data = await bytes(key);
      return new ReadableStream({
        start(controller) {
          controller.enqueue(
            range ? data.slice(range.start, range.end + 1) : data,
          );
          controller.close();
        },
      });
    },
    copy: unsupported,
    remove: unsupported,
    list: unsupported,
  };
}
