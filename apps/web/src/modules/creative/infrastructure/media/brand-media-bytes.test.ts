import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { createBrandMediaBytes } from "./brand-media-bytes.test-fixture";

afterEach(() => vi.restoreAllMocks());
const workspaceId = "00000000-0000-4000-8000-000000000001";
const uploadId = "00000000-0000-4000-8000-000000000002";
it.each(["png", "black", "wav", "higher"] as const)(
  "roundtrips exact %s bytes through real signed R2 multipart and read",
  async (kind) => {
    const fixture = createBrandMediaBytes();
    const bytes = fixture[kind];
    const image = kind === "png" || kind === "black";
    const upload = await fixture.storage.begin({
      workspaceId,
      uploadId,
      context: image ? "product_image" : "pronunciation_audio",
      declaredBytes: bytes.length,
      expiresAt: new Date(Date.now() + 300_000),
    });
    const [part] = upload.parts;
    expect(upload.expectedParts).toBe(1);
    expect(part.headers).toEqual({
      "Content-Type": "application/octet-stream",
    });
    const signed = new URL(part.url);
    expect(signed.searchParams.get("X-Amz-Expires")).toBe("120");
    expect(signed.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;host",
    );
    expect(signed.searchParams.has("versionId")).toBe(false);
    const original = bytes.slice();
    const etag = fixture.put(part.url, bytes);
    expect(etag).toBe(`"${createHash("md5").update(bytes).digest("hex")}"`);
    bytes.fill(0);
    const verified = await fixture.storage.sealAndReadForVerification({
      workspaceId,
      uploadId,
      objectKey: upload.objectKey,
      multipartUploadId: upload.multipartUploadId,
      uploadToken: upload.uploadToken,
      parts: [{ partNumber: 1, etag }],
      maxBytes: original.length,
    });
    expect(verified.bytes).toEqual(original);
    const claim = JSON.parse(
      Buffer.from(verified.objectVersion, "base64url").toString(),
    );
    expect(claim).toEqual({
      purpose: "object",
      workspaceId,
      key: upload.objectKey,
    });
    const url = await fixture.storage.issueRead({
      workspaceId,
      objectKey: upload.objectKey,
      objectVersion: verified.objectVersion,
      ttlSeconds: 120,
    });
    expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("120");
    expect(fixture.read(url)).toEqual(original);
    const read = fixture.read(url);
    read.fill(0);
    expect(fixture.read(url)).toEqual(original);
    expect(
      await fixture.probe.inspect(original, image ? "image/png" : "audio/wav"),
    ).toEqual(
      image
        ? { kind: "image", mime: "image/png", width: 1, height: 1 }
        : { kind: "audio", mime: "audio/wav", durationMs: 1000 },
    );
  },
);
it("denies foreign/tampered URLs, bytes, manifests, tokens and object versions", async () => {
  const f = createBrandMediaBytes();
  const u = await f.storage.begin({
    workspaceId,
    uploadId,
    context: "product_image",
    declaredBytes: f.png.length,
    expiresAt: new Date(Date.now() + 300_000),
  });
  const url = u.parts[0].url;
  for (const bad of [
    "https://example.invalid/object",
    `${url}&extra=1`,
    url.replace(uploadId, "00000000-0000-4000-8000-000000000099"),
  ])
    expect(() => f.put(bad, f.png)).toThrow();
  expect(() => f.put(url, new Uint8Array(f.png.length))).toThrow();
  const etag = f.put(url, f.png);
  const input = {
    workspaceId,
    uploadId,
    objectKey: u.objectKey,
    multipartUploadId: u.multipartUploadId,
    uploadToken: u.uploadToken,
    parts: [{ partNumber: 1, etag }],
    maxBytes: f.png.length,
  };
  await expect(
    f.storage.sealAndReadForVerification({ ...input, uploadToken: "invalid" }),
  ).rejects.toThrow();
  await expect(
    f.storage.sealAndReadForVerification({
      ...input,
      parts: [{ partNumber: 1, etag: '"wrong"' }],
    }),
  ).rejects.toThrow();
  const v = await f.storage.sealAndReadForVerification(input);
  await expect(
    f.storage.issueRead({
      workspaceId,
      objectKey: `${u.objectKey}-other`,
      objectVersion: v.objectVersion,
      ttlSeconds: 120,
    }),
  ).rejects.toThrow();
  await expect(
    f.storage.issueRead({
      workspaceId,
      objectKey: u.objectKey,
      objectVersion: v.objectVersion,
      ttlSeconds: 60,
    }),
  ).rejects.toThrow();
  const read = await f.storage.issueRead({
    workspaceId,
    objectKey: u.objectKey,
    objectVersion: v.objectVersion,
    ttlSeconds: 120,
  });
  expect(() => f.read(`${read}&extra=1`)).toThrow();
  expect(() => f.read(url)).toThrow();
  await expect(f.probe.inspect(f.png, "audio/wav")).rejects.toThrow();
  await expect(
    f.probe.inspect(new Uint8Array([1, 2]), "image/png"),
  ).rejects.toThrow();
});
it("contains decodable PNG pixels and a real one-second PCM WAV", () => {
  const { png, black, wav, higher } = createBrandMediaBytes();
  expect(black).not.toEqual(png);
  expect(Buffer.from(higher).equals(wav)).toBe(false);
  const data = Buffer.from(png);
  let at = 8;
  let inflated: Buffer | undefined;
  while (at < data.length) {
    const length = data.readUInt32BE(at);
    const type = data.subarray(at + 4, at + 8).toString();
    expect(crc32(data.subarray(at + 4, at + 8 + length))).toBe(
      data.readUInt32BE(at + 8 + length),
    );
    if (type === "IDAT")
      inflated = inflateSync(data.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  expect(inflated).toEqual(Buffer.from([0, 255, 255]));
  const audio = Buffer.from(wav);
  expect(audio.toString("ascii", 0, 4)).toBe("RIFF");
  expect(audio.toString("ascii", 8, 12)).toBe("WAVE");
  expect(audio.readUInt16LE(20)).toBe(1);
  expect(audio.readUInt32LE(24)).toBe(8000);
  expect(audio.readUInt16LE(34)).toBe(16);
  expect(audio.readUInt32LE(40)).toBe(16000);
  expect(audio.length).toBe(16044);
  expect(audio.subarray(44).some((x) => x !== 0)).toBe(true);
});

it("expires exact signed PUT and GET capabilities without dispatch", async () => {
  const f = createBrandMediaBytes();
  const u = await f.storage.begin({
    workspaceId,
    uploadId,
    context: "product_image",
    declaredBytes: f.png.length,
    expiresAt: new Date(Date.now() + 300_000),
  });
  const etag = f.put(u.parts[0].url, f.png);
  const v = await f.storage.sealAndReadForVerification({
    workspaceId,
    uploadId,
    objectKey: u.objectKey,
    multipartUploadId: u.multipartUploadId,
    uploadToken: u.uploadToken,
    parts: [{ partNumber: 1, etag }],
    maxBytes: f.png.length,
  });
  const read = await f.storage.issueRead({
    workspaceId,
    objectKey: u.objectKey,
    objectVersion: v.objectVersion,
    ttlSeconds: 120,
  });
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 121_000);
  expect(() => f.put(u.parts[0].url, f.png)).toThrow();
  expect(() => f.read(read)).toThrow();
});

it("keeps simultaneous image and audio upload tokens and exact read paths separate", async () => {
  const f = createBrandMediaBytes();
  const image = await f.storage.begin({
    workspaceId,
    uploadId,
    context: "product_image",
    declaredBytes: f.png.length,
    expiresAt: new Date(Date.now() + 300_000),
  });
  const audioId = "00000000-0000-4000-8000-000000000003";
  const audio = await f.storage.begin({
    workspaceId,
    uploadId: audioId,
    context: "pronunciation_audio",
    declaredBytes: f.wav.length,
    expiresAt: new Date(Date.now() + 300_000),
  });
  const a = f.put(image.parts[0].url, f.png);
  const b = f.put(audio.parts[0].url, f.wav);
  const audioInput = {
    workspaceId,
    uploadId: audioId,
    objectKey: audio.objectKey,
    multipartUploadId: audio.multipartUploadId,
    uploadToken: audio.uploadToken,
    parts: [{ partNumber: 1, etag: b }],
    maxBytes: f.wav.length,
  };
  await expect(
    f.storage.sealAndReadForVerification({
      ...audioInput,
      uploadToken: image.uploadToken,
    }),
  ).rejects.toThrow();
  const verified = await Promise.all([
    f.storage.sealAndReadForVerification({
      workspaceId,
      uploadId,
      objectKey: image.objectKey,
      multipartUploadId: image.multipartUploadId,
      uploadToken: image.uploadToken,
      parts: [{ partNumber: 1, etag: a }],
      maxBytes: f.png.length,
    }),
    f.storage.sealAndReadForVerification(audioInput),
  ]);
  const urls = await Promise.all(
    [image, audio].map((u, i) =>
      f.storage.issueRead({
        workspaceId,
        objectKey: u.objectKey,
        objectVersion: verified[i].objectVersion,
        ttlSeconds: 120,
      }),
    ),
  );
  expect(f.read(urls[0])).toEqual(f.png);
  expect(f.read(urls[1])).toEqual(f.wav);
  await expect(
    f.storage.issueRead({
      workspaceId,
      objectKey: image.objectKey,
      objectVersion: verified[1].objectVersion,
      ttlSeconds: 120,
    }),
  ).rejects.toThrow();
});
